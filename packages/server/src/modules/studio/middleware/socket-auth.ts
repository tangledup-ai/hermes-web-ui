import type { Socket } from 'socket.io'
import { getToken } from '../../../services/auth'
import { authorizeRealtime } from './account-auth'
import { isRealtimeSessionActive, recordLoginActivity, trackRealtimeSession } from '../services/login-sessions'

const interactiveEvents = new Set(['run', 'abort', 'cancel_queued_run', 'message'])

export async function authenticateSocket(socket: Socket, token: unknown): Promise<boolean> {
  const identity = await authorizeRealtime(token, await getToken())
  if (!identity) return false
  socket.data.studioUserId = identity === 'bootstrap' ? undefined : identity.user.id
  socket.once('disconnect', trackRealtimeSession(identity, () => socket.disconnect(true)))
  socket.use(([event], next) => {
    if (!isRealtimeSessionActive(identity)) {
      socket.disconnect(true)
      return
    }
    if (interactiveEvents.has(event)) recordLoginActivity(identity)
    next()
  })
  return true
}
