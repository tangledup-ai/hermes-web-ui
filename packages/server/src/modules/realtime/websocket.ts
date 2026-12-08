import type { IncomingMessage, Server } from 'node:http'
import type { Duplex } from 'node:stream'
import { WebSocketServer } from 'ws'
import { accessibleProfiles, currentProfile } from '../studio/middleware/account-auth'
import { acceptsRealtimeOrigin, realtimeRequestUrl } from '../studio/middleware/client-origin'
import { authenticateLoginToken, currentLoginIdentity, recordLoginActivity, trackRealtimeSession } from '../studio/services/login-sessions'
import { realtimeConfiguration, realtimeVersion } from './settings'
import { openOmniProvider, realtimeFrameLimit, runOmniSession } from './session'

export const omniRealtimePath = '/ws/omni-realtime'

export function setupOmniRealtime(servers: Server[], connect = openOmniProvider): () => Promise<void> {
  const wss = new WebSocketServer({ noServer: true, maxPayload: realtimeFrameLimit, perMessageDeflate: false })
  const pending = new Set<Duplex>()
  const counts = new Map<number, number>()
  let closing = false

  const upgrade = async (request: IncomingMessage, socket: Duplex, head: Buffer) => {
    const url = realtimeRequestUrl(request)
    if (url?.pathname !== omniRealtimePath) return
    const reject = (status: string) => socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`)
    const onError = () => socket.destroy()
    socket.on('error', onError)
    if (closing || pending.size + wss.clients.size >= 16) return reject('503 Service Unavailable')
    if (!acceptsRealtimeOrigin(request)) return reject('403 Forbidden')

    const bearer = /^Bearer (\S+)$/i.exec(request.headers.authorization ?? '')?.[1]
    const tokens = url.searchParams.getAll('token')
    const token = request.headers.authorization === undefined && request.headers.origin ? tokens[0] : bearer
    if (!token || tokens.length > 1 || (bearer && tokens.length > 0)) return reject('401 Unauthorized')
    const selected = url.searchParams.getAll('profile')
    const header = request.headers['x-hermes-profile']
    if (selected.length > 1 || Array.isArray(header) || (selected.length && header !== undefined && header !== selected[0])) {
      return reject('400 Bad Request')
    }

    pending.add(socket)
    const deadline = setTimeout(() => socket.destroy(), 5000).unref()
    try {
      const identity = await authenticateLoginToken(token)
      if (!identity) return reject('401 Unauthorized')
      const user = identity.user.id
      const profile = selected[0] ?? header ?? currentProfile(identity.user)
      if (!profile || !accessibleProfiles(identity.user).includes(profile)) return reject('403 Forbidden')
      const config = await realtimeConfiguration(profile)
      if (closing || socket.destroyed) return socket.destroy()
      const allowed = () => {
        try {
          const current = currentLoginIdentity(identity)
          return Boolean(current && accessibleProfiles(current.user).includes(profile) && realtimeVersion(profile) === config.version)
        } catch { return false }
      }
      if (!allowed()) return reject('403 Forbidden')
      if (!config.apiKey) return reject('503 Service Unavailable')
      const count = counts.get(user) ?? 0
      if (count >= 2) return reject('429 Too Many Requests')
      wss.handleUpgrade(request, socket, head, client => {
        socket.off('error', onError)
        counts.set(user, count + 1)
        const untrack = trackRealtimeSession(identity, () => client.terminate(), allowed)
        const release = () => {
          untrack()
          const remaining = (counts.get(user) ?? 1) - 1
          if (remaining) counts.set(user, remaining)
          else counts.delete(user)
        }
        let lastActivity = Date.now()
        recordLoginActivity(identity)
        runOmniSession(client, config, () => {
          if (Date.now() - lastActivity >= 30_000) {
            recordLoginActivity(identity)
            lastActivity = Date.now()
          }
        }, release, connect)
      })
    } catch {
      if (!socket.destroyed) reject('503 Service Unavailable')
    } finally {
      clearTimeout(deadline)
      pending.delete(socket)
    }
  }
  for (const server of servers) server.on('upgrade', upgrade)
  return () => {
    closing = true
    for (const server of servers) server.off('upgrade', upgrade)
    for (const socket of pending) socket.destroy()
    for (const client of wss.clients) client.terminate()
    return new Promise<void>(resolve => wss.close(() => resolve()))
  }
}
