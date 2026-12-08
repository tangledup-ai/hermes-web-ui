import type { IncomingMessage } from 'node:http'
import { TLSSocket } from 'node:tls'
import { config } from '../../../config'

const configuredOrigins = new Set(config.corsOrigins)

export function corsOrigin(origin: string | undefined): string | undefined {
  if (!origin) return undefined
  if (configuredOrigins.has('*')) return '*'
  if (configuredOrigins.has(origin)) return origin
}

export function acceptsRealtimeOrigin(request: IncomingMessage): boolean {
  const { origin, host } = request.headers
  if (origin === undefined) return true
  if (corsOrigin(origin)) return true
  const scheme = request.socket instanceof TLSSocket ? 'https' : 'http'
  return Boolean(host) && origin === `${scheme}://${host}`
}

export function realtimeRequestUrl(request: IncomingMessage): URL | null {
  const target = request.url
  if (!target?.startsWith('/') || target.startsWith('//') || target.includes('\\')) return null
  return URL.parse(target, 'http://localhost')
}
