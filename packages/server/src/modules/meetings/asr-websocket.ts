import type { IncomingMessage, Server } from 'node:http'
import type { Duplex } from 'node:stream'
import { WebSocketServer } from 'ws'
import { accessibleProfiles, currentProfile } from '../studio/middleware/account-auth'
import { acceptsRealtimeOrigin, realtimeRequestUrl } from '../studio/middleware/client-origin'
import { authenticateLoginToken, currentLoginIdentity, recordLoginActivity, trackRealtimeSession } from '../studio/services/login-sessions'
import { readDeviceConsent } from './device-consent'
import { bindDeviceCapture, deviceAudioSize } from './device-archive'
import { meetingConfiguration, readMeetingAsrSettings, selectedMeetingProvider } from './asr-settings'
import { asrFrameLimit, openDashscope, runAsrSession } from './asr-session'
import type { MeetingLive } from './live'
import { validMeetingId } from './meeting-id'
import { configuredDiarization } from './diarize-provider'
import { runChunkedMeetingSession } from './diarize-session'
import { miniMaxFileTranscription, miniMaxSettings } from './file-provider'
import { pcmWave } from '../speech/audio'
import { SpeechError } from '../speech/errors'
import { meetingSettingsVersion } from './settings-store'

export const asrWebSocketPath = '/ws/asr'
export const diarizeWebSocketPath = '/ws/diarize'
export const meetingBrowserProtocol = 'quant-meeting-asr'
const browserCredentialPrefix = 'quant.jwt.'
const connectionLimit = 32
const accountLimit = 3
const diarizationLimit = 4

export function setupMeetingAsrWebSocket(
  servers: Server[], connect = openDashscope, live?: MeetingLive, diarizationFactory = configuredDiarization, miniMaxRequest = fetch,
): () => Promise<void> {
  const wss = new WebSocketServer({ noServer: true, maxPayload: asrFrameLimit, perMessageDeflate: false,
    handleProtocols: protocols => protocols.has(meetingBrowserProtocol) ? meetingBrowserProtocol : (protocols.values().next().value ?? false),
  })
  const pending = new Set<Duplex>()
  const activeByAccount = new Map<number, number>()
  let diarizations = 0
  let closing = false

  const upgrade = async (request: IncomingMessage, socket: Duplex, head: Buffer) => {
    const url = realtimeRequestUrl(request)
    const diarize = url?.pathname === diarizeWebSocketPath
    if (!url || (url.pathname !== asrWebSocketPath && !diarize)) return
    const reject = (status: string) => socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`)
    const socketError = () => socket.destroy()
    socket.on('error', socketError)
    if (closing || pending.size + wss.clients.size >= connectionLimit) return reject('503 Service Unavailable')
    if (!acceptsRealtimeOrigin(request)) return reject('403 Forbidden')
    const device = request.headers['x-keli-device'] === 'h618'
    const native = device || request.headers.origin === undefined
    const queryTokens = url.searchParams.getAll('token')
    const supplied = request.headers.authorization
    const bearer = supplied && /^Bearer (\S+)$/i.exec(supplied)?.[1]
    const protocols = (request.headers['sec-websocket-protocol'] ?? '').split(',').map(value => value.trim())
    const browserAuth = protocols.some(value => value === meetingBrowserProtocol || value.startsWith(browserCredentialPrefix))
    const browserToken = protocols[1]?.startsWith(browserCredentialPrefix) ? protocols[1].slice(browserCredentialPrefix.length) : undefined
    if (browserAuth && (native || supplied !== undefined || queryTokens.length || protocols.length !== 2 ||
        protocols[0] !== meetingBrowserProtocol || !browserToken)) return reject('401 Unauthorized')
    const token = browserAuth ? browserToken : supplied === undefined ? queryTokens[0] : bearer
    if (!token || queryTokens.length > 1 || (bearer && queryTokens.length)) return reject('401 Unauthorized')
    const requested = url.searchParams.getAll('profile')
    const selectedHeader = request.headers['x-hermes-profile']
    if (requested.length > 1 || Array.isArray(selectedHeader) ||
        (selectedHeader !== undefined && requested.length && selectedHeader !== requested[0])) return reject('400 Bad Request')
    const meetingIds = url.searchParams.getAll('meetingId')
    const startedTimes = url.searchParams.getAll('startedAt')
    const id = meetingIds[0]
    const startedAt = Number(startedTimes[0])
    if (device && (diarize || !bearer || !validMeetingId(id) || meetingIds.length !== 1 || startedTimes.length !== 1 ||
        !Number.isSafeInteger(startedAt) || startedAt <= 0 || startedAt > 8.64e15)) return reject('400 Bad Request')

    pending.add(socket)
    const deadline = setTimeout(() => socket.destroy(), 5_000).unref()
    try {
      const identity = await authenticateLoginToken(token)
      if (!identity) return reject('401 Unauthorized')
      const userId = identity.user.id
      const profile = requested[0] ?? selectedHeader ?? currentProfile(identity.user)
      if (!profile || !accessibleProfiles(identity.user).includes(profile)) return reject('403 Forbidden')
      const { version, read } = await meetingConfiguration(profile)
      const provider = diarize ? 'dashscope' : selectedMeetingProvider(read)
      const permitted = () => {
        try {
          const current = currentLoginIdentity(identity)
          if (!current || !accessibleProfiles(current.user).includes(profile) || meetingSettingsVersion(profile) !== version) return false
          if (!native) return true
          const { provider: consentProvider, granted } = readDeviceConsent(userId, profile)
          return granted && consentProvider === provider
        } catch {
          return false
        }
      }
      if (!permitted()) return reject('403 Forbidden')

      const transcribe = diarize ? await diarizationFactory(profile) : undefined
      const settings = !diarize && provider === 'dashscope' ? readMeetingAsrSettings(read) : undefined
      const miniMax = provider === 'minimax' ? miniMaxSettings(read) : undefined
      if (closing || socket.destroyed) return socket.destroy()
      if (!transcribe && !miniMax && !settings?.apiKey) return reject('503 Service Unavailable')
      if (!permitted()) return reject('403 Forbidden')
      if (device && deviceAudioSize({ userId, profile }, id) !== undefined) return reject('409 Conflict')
      const active = activeByAccount.get(userId) ?? 0
      if (active >= accountLimit) return reject('429 Too Many Requests')
      if (diarize && diarizations >= diarizationLimit) return reject('503 Service Unavailable')
      if (device && live) bindDeviceCapture({ userId, profile }, id, startedAt)
      wss.handleUpgrade(request, socket, head, client => {
        socket.off('error', socketError)
        activeByAccount.set(userId, active + 1)
        if (diarize) diarizations++
        const untrack = trackRealtimeSession(identity, () => client.terminate(), permitted)
        const release = () => {
          untrack()
          if (diarize) diarizations--
          const left = (activeByAccount.get(userId) ?? 1) - 1
          if (left) activeByAccount.set(userId, left)
          else activeByAccount.delete(userId)
        }
        recordLoginActivity(identity)
        let lastActivity = Date.now()
        const touch = () => {
          const now = Date.now()
          if (now - lastActivity < 30_000) return
          recordLoginActivity(identity)
          lastActivity = now
        }
        if (transcribe) return runChunkedMeetingSession(client, transcribe, touch, release, 'dashscope')
        const capture = device ? live?.open({ userId, profile }, id, startedAt) : undefined
        if (device && !capture) {
          client.on('error', () => {})
          release()
          client.close(1008, 'Meeting capture unavailable')
          return
        }
        if (miniMax) {
          const recognize = miniMaxFileTranscription(miniMax, { engine: 'minimax', diarize: false }, miniMaxRequest)
          return runChunkedMeetingSession(client, async (pcm, _count, signal) => {
            return (await recognize(pcmWave(pcm), signal)).sentences
          }, touch, release, 'minimax', capture)
        }
        runAsrSession(client, settings!, touch, release, connect, capture)
      })
    } catch (err) {
      if (!socket.destroyed) reject(err instanceof SpeechError && err.status === 409 ? '409 Conflict' : '503 Service Unavailable')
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
