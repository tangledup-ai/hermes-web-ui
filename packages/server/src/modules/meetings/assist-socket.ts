import type { Server, Socket } from 'socket.io'
import { accessibleProfiles, currentProfile } from '../studio/middleware/account-auth'
import { acceptsRealtimeOrigin } from '../studio/middleware/client-origin'
import { authenticateLoginToken, currentLoginIdentity, trackRealtimeSession, type LoginIdentity } from '../studio/services/login-sessions'
import { assistKey, type MeetingAssist } from './assist'
import { validAssistId } from './assist-input'

interface Subscriber {
  identity: LoginIdentity
  profile: string
  permitted: () => boolean
  key?: string
}

export function registerMeetingAssistSocket(io: Server, assist: MeetingAssist): void {
  const namespace = io.of('/meeting-assist')
  const subscribers = new Map<Socket, Subscriber>()
  assist.subscribe((key, event) => {
    const [name, payload] = event
    for (const [socket, subscriber] of subscribers) {
      if (subscriber.key !== key) continue
      if (subscriber.permitted()) socket.emit(name, payload)
      else socket.disconnect()
    }
  })
  namespace.use(async (socket, next) => {
    try {
      const { token, profile: requested } = socket.handshake.auth
      const { authorization, 'x-hermes-profile': header } = socket.request.headers
      const query = socket.handshake.query.profile
      if (!acceptsRealtimeOrigin(socket.request) || typeof token !== 'string' ||
          (authorization && /^Bearer (\S+)$/i.exec(authorization)?.[1] !== token)) return next(new Error('Unauthorized'))
      const identity = await authenticateLoginToken(token)
      if (!identity) return next(new Error('Unauthorized'))
      const profile = requested ?? header ?? query ?? currentProfile(identity.user)
      if (typeof profile !== 'string' || [requested, header, query].some(value => value !== undefined && value !== profile) ||
          !accessibleProfiles(identity.user).includes(profile)) return next(new Error('Forbidden'))
      const permitted = () => {
        try {
          const current = currentLoginIdentity(identity)
          return current !== null && accessibleProfiles(current.user).includes(profile)
        } catch {
          return false
        }
      }
      socket.data.meetingAssistant = { identity, profile, permitted } satisfies Subscriber
      next()
    } catch {
      next(new Error('Meeting assistant subscriptions unavailable'))
    }
  })
  namespace.on('connection', socket => {
    const subscriber = socket.data.meetingAssistant as Subscriber
    const owner = { userId: subscriber.identity.user.id, profile: subscriber.profile }
    if (!subscriber.permitted() || subscribers.size >= 64 ||
        Array.from(subscribers.values()).filter(item => item.identity.user.id === owner.userId).length >= 8) {
      return socket.disconnect()
    }
    const untrack = trackRealtimeSession(subscriber.identity, () => socket.disconnect(), subscriber.permitted)
    subscribers.set(socket, subscriber)
    socket.on('join', (id: unknown, ack?: unknown) => {
      const accepted = validAssistId(id) && subscriber.permitted()
      if (accepted) subscriber.key = assistKey(owner, id)
      if (typeof ack === 'function') ack(accepted)
      if (accepted && assist.isAnalyzing(subscriber.key!)) socket.emit('analyzing', true)
    })
    socket.on('leave', (id: unknown) => {
      if (validAssistId(id) && subscriber.key === assistKey(owner, id)) subscriber.key = undefined
    })
    socket.once('disconnect', () => {
      untrack()
      subscribers.delete(socket)
    })
  })
}
