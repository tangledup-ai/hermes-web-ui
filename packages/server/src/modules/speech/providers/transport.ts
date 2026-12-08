import { lookup } from 'node:dns/promises'
import { request as requestHttp } from 'node:http'
import { request as requestHttps } from 'node:https'
import { isIP } from 'node:net'
import ipaddr from 'ipaddr.js'
import { ProviderHttpError, SpeechError } from '../errors'

function isPublic(address: string): boolean {
  const ip = ipaddr.process(address)
  if (ip.range() !== 'unicast') return false
  if (ip.kind() === 'ipv4') return true
  // The current globally routed IPv6 space excludes local-use and translation prefixes.
  return (ip as ipaddr.IPv6).match(ipaddr.IPv6.parse('2000::'), 3)
}

async function providerAddress(url: URL, signal: AbortSignal) {
  const privateOrigins = (process.env.QUANT_STT_PRIVATE_ORIGINS ?? '').split(',').map(origin => origin.trim())
  const trusted = privateOrigins.includes(url.origin)
  if ((!trusted && url.protocol !== 'https:') || !['https:', 'http:'].includes(url.protocol) ||
      url.username || url.password || url.hash || url.search) {
    throw new SpeechError(400, 'Provider endpoint is not allowed')
  }
  const hostname = url.hostname.replace(/^\[|\]$/g, '')
  const family = isIP(hostname)
  const addresses = family ? [{ address: hostname, family }] : await lookup(hostname, { all: true })
  signal.throwIfAborted()
  if (!addresses.length || (!trusted && addresses.some(({ address }) => !isPublic(address)))) {
    throw new SpeechError(400, 'Provider address is not allowed')
  }
  return addresses[0]
}

export interface ProviderReply {
  json: Record<string, unknown>
  headers: import('node:http').IncomingHttpHeaders
}

export async function sendAudio(
  url: URL, headers: Record<string, string>, body: Buffer, signal: AbortSignal,
): Promise<ProviderReply> {
  const { address, family } = await providerAddress(url, signal)
  const send = url.protocol === 'https:' ? requestHttps : requestHttp
  return new Promise((resolve, reject) => {
    const request = send(url, {
      method: 'POST',
      agent: false,
      family,
      lookup: (_hostname, _options, callback) => callback(null, address, family),
      headers: { ...headers, 'content-length': String(body.length), accept: 'application/json' },
      signal,
    }, response => {
      const status = response.statusCode ?? 502
      if (status < 200 || status >= 300) {
        response.destroy()
        const mapped = status === 429 ? 429 : [400, 413, 415, 422].includes(status) ? status : 502
        reject(new ProviderHttpError(status, mapped))
        return
      }
      const chunks: Buffer[] = []
      let length = 0
      response.on('data', (chunk: Buffer) => {
        length += chunk.length
        if (length > 1024 * 1024) {
          response.destroy()
          reject(new SpeechError(502, 'STT provider response is too large'))
        } else chunks.push(chunk)
      })
      response.once('error', reject)
      response.once('end', () => {
        try {
          const parsed: unknown = length ? JSON.parse(Buffer.concat(chunks, length).toString('utf8')) : {}
          if (!parsed || Array.isArray(parsed) || typeof parsed !== 'object') throw new Error('Unexpected response')
          resolve({ json: parsed as Record<string, unknown>, headers: response.headers })
        } catch {
          reject(new SpeechError(502, 'Invalid STT provider response'))
        }
      })
    })
    request.once('error', reject)
    request.end(body)
  })
}
