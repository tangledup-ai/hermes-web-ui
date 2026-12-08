import type { Server, Socket } from 'socket.io'
import { accessibleProfiles, currentProfile } from '../studio/middleware/account-auth'
import { acceptsRealtimeOrigin } from '../studio/middleware/client-origin'
import { authenticateLoginToken, currentLoginIdentity, recordLoginActivity, trackRealtimeSession } from '../studio/services/login-sessions'
import type { LoginIdentity } from '../studio/services/login-sessions'
import { SpeechError } from './errors'
import type { McuEvent, McuPeer, McuTurns } from './mcu-turns'

const peerName = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/
const supported = [
  'mcu.ready', 'mcu.status', 'mcu.interrupt', 'mcu.session.clear',
  'voice.stream.start', 'voice.stream.chunk', 'voice.stream.end', 'voice.stream.abort',
  'audio.done', 'audio.interrupted', 'audio.dropped',
] as const

function eventPayload(value: unknown): McuEvent | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as McuEvent : undefined
}

function validName(value: unknown): value is string {
  return typeof value === 'string' && peerName.test(value)
}

interface Binding {
  peer: McuPeer
  identity: LoginIdentity
  token: string
}

async function bind(socket: Socket): Promise<Binding> {
  const { token, profile: requested, instanceId, deviceCode, device_code: legacyDevice } = socket.handshake.auth
  const device = deviceCode ?? legacyDevice
  if (!acceptsRealtimeOrigin(socket.request) || typeof token !== 'string' ||
      !validName(device) || !validName(instanceId)) throw new Error('Unauthorized MCU connection')
  const identity = await authenticateLoginToken(token)
  if (!identity) throw new Error('Unauthorized MCU connection')
  const profile = requested ?? currentProfile(identity.user)
  if (typeof profile !== 'string' || !accessibleProfiles(identity.user).includes(profile)) {
    throw new Error('MCU profile is not available')
  }
  const peer: McuPeer = {
    userId: identity.user.id, session: identity.sessionId, profile, device, instance: instanceId,
    emit: (event, payload) => { socket.emit(event, payload) },
  }
  return { peer, identity, token }
}

export function registerMcuSocket(io: Server, turns: McuTurns): void {
  const namespace = io.of('/global-agent')
  namespace.use(async (socket, next) => {
    try {
      socket.data.mcu = await bind(socket)
      next()
    } catch (err) {
      next(err instanceof Error ? err : new Error('MCU connection rejected'))
    }
  })
  namespace.on('connection', socket => {
    const { peer, identity, token } = socket.data.mcu as Binding
    try {
      turns.register(peer)
    } catch {
      socket.emit('mcu.error', { ok: false, error: 'MCU connection limit reached' })
      socket.disconnect()
      return
    }
    const permitted = () => {
      const current = currentLoginIdentity(identity)
      return current && accessibleProfiles(current.user).includes(peer.profile) ? current : null
    }
    const disconnect = () => {
      turns.disconnect(peer)
      socket.disconnect()
    }
    const untrack = trackRealtimeSession(identity, disconnect, () => Boolean(permitted()))
    socket.once('disconnect', () => {
      untrack()
      turns.disconnect(peer)
    })
    for (const name of supported) {
      socket.on(name, (input: unknown, reply?: (answer: McuEvent) => void) => {
        const payload = eventPayload(input)
        const current = permitted()
        if (!current || !payload || (payload.apiToken ?? payload.api_token ?? payload.authorization) !== token ||
            (payload.profile !== undefined && payload.profile !== peer.profile)) {
          socket.emit('auth.invalid', { error: 'Unauthorized MCU request' })
          disconnect()
          return
        }
        recordLoginActivity(current)
        try {
          if (payload.agentRuntime !== undefined && payload.agentRuntime !== 'hermes') {
            throw new SpeechError(400, 'MCU runtime is not configured')
          }
          turns.handle(peer, name, payload)
          if (typeof reply === 'function') reply({ ok: true })
        } catch (err) {
          const error = err instanceof SpeechError ? err.message : 'MCU request failed'
          const response = { interactionId: payload.interactionId, seq: payload.seq, ok: false, error }
          if (name === 'voice.stream.chunk') socket.emit('voice.stream.chunk.ack', response)
          else socket.emit('mcu.error', response)
          if (typeof reply === 'function') reply(response)
        }
      })
    }
  })
}
