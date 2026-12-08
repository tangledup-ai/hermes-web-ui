import type { GatewayManager } from '../../services/hermes/gateway-manager'
import { getGatewayManagerInstance } from '../../services/gateway-bootstrap'
import { extractResponseText } from '../../services/hermes/context-engine/gateway-client'
import { listProfileNames } from '../../services/hermes/hermes-profile'
import { providerJson } from '../meetings/diarize-provider'
import { SpeechError } from '../speech/errors'

type ProfileGateway = Pick<GatewayManager, 'getUpstream' | 'getApiKey'>

export async function queryProfileAgent(
  profile: string, question: string, signal: AbortSignal, gateway: ProfileGateway | null = getGatewayManagerInstance(), request = fetch,
) {
  if (!gateway) throw new SpeechError(503, 'Profile agent is unavailable')
  const endpoint = new URL('/v1/responses', gateway.getUpstream(profile))
  const key = gateway.getApiKey(profile)
  if (profile !== 'default') {
    const shared = listProfileNames().filter(name => name !== profile &&
      new URL('/v1/responses', gateway.getUpstream(name)).href === endpoint.href)
    if (shared.length) {
      if (!key || shared.some(name => gateway.getApiKey(name) === key)) {
        throw new SpeechError(503, 'Shared Profile gateway requires a distinct credential')
      }
      endpoint.pathname = `/p/${encodeURIComponent(profile)}/v1/responses`
    }
  }
  const response = await request(endpoint, {
    method: 'POST', redirect: 'error', signal,
    headers: { 'Content-Type': 'application/json', ...(key ? { Authorization: `Bearer ${key}` } : {}) },
    body: JSON.stringify({
      input: question, stream: false, store: false,
      instructions: 'Answer the question briefly in the user’s language. Return a plain-language response suited to a voice conversation.',
    }),
  })
  if (!response.ok) {
    await response.body?.cancel().catch(() => {})
    throw new SpeechError(response.status === 429 ? 429 : 502, 'Profile agent request failed')
  }
  const body = await providerJson(response, 1024 * 1024).catch(() => {
    throw new SpeechError(502, 'Invalid profile agent response')
  })
  if (body.error || (body.status && body.status !== 'completed')) throw new SpeechError(502, 'Profile agent did not complete')
  const text = extractResponseText(body).trim()
  if (!text) throw new SpeechError(502, 'Profile agent returned no text')
  const bytes = Buffer.from(text)
  const limit = 16 * 1024
  if (bytes.length <= limit) return text
  let end = limit
  while ((bytes[end] & 0xc0) === 0x80) end--
  return bytes.toString('utf8', 0, end)
}
