import type { Context } from 'koa'
import { accessibleProfiles, loginIdentity } from '../studio/middleware/account-auth'
import { currentLoginIdentity, isRealtimeSessionActive, trackRealtimeSession } from '../studio/services/login-sessions'
import { getActiveProfileName, listProfileNames } from '../../services/hermes/hermes-profile'
import { SpeechError } from './errors'

export function speechProfile(ctx: Context, routeProfile?: string): string {
  const identity = loginIdentity(ctx)
  const selected = ctx.state.profile?.name as string | undefined
  const requested = typeof ctx.query.profile === 'string' ? ctx.query.profile : undefined
  const explicit = [ctx.get('x-hermes-profile'), requested].filter(Boolean)
  if (routeProfile && explicit.some(profile => profile !== routeProfile)) {
    throw new SpeechError(403, 'Profile is not available for this user')
  }
  if (routeProfile && (!identity || identity.user.role === 'super_admin') && !listProfileNames().includes(routeProfile)) {
    throw new SpeechError(404, 'Profile not found')
  }
  const profile = routeProfile || selected || (!identity ? explicit[0] || getActiveProfileName() : '')
  const allowed = identity ? accessibleProfiles(identity.user) : listProfileNames()
  if (!profile || !allowed.includes(profile)) throw new SpeechError(403, 'Profile is not available for this user')
  return profile
}

const inProgress = new Map<string, number>()
let requests = 0

export async function runSpeechRequest<T>(ctx: Context, profile: string, work: (signal: AbortSignal) => Promise<T>, timeoutMs = 45_000): Promise<T> {
  const identity = loginIdentity(ctx)
  const requester = identity ? String(identity.user.id) : 'bootstrap'
  const count = inProgress.get(requester) ?? 0
  if (requests >= 4 || count >= 2) throw new SpeechError(429, 'Too many active speech requests')
  requests += 1
  inProgress.set(requester, count + 1)
  const controller = new AbortController()
  const deadline = AbortSignal.timeout(timeoutMs)
  const signal = AbortSignal.any([controller.signal, deadline])
  const abort = () => controller.abort()
  const authorized = () => {
    if (!identity) return isRealtimeSessionActive('bootstrap') && listProfileNames().includes(profile)
    const current = currentLoginIdentity(identity)
    return Boolean(current && accessibleProfiles(current.user).includes(profile))
  }
  const untrack = trackRealtimeSession(identity ?? 'bootstrap', abort, authorized)
  ctx.res.once('close', abort)
  try {
    if (!authorized()) throw new SpeechError(403, 'Profile is not available for this user')
    const result = await work(signal)
    signal.throwIfAborted()
    if (!authorized()) throw new SpeechError(403, 'Profile is not available for this user')
    return result
  } catch (err) {
    if (controller.signal.aborted) throw new SpeechError(403, 'Speech request was cancelled')
    if (deadline.aborted) throw new SpeechError(504, 'Speech request timed out')
    if (err instanceof SpeechError) throw err
    throw new SpeechError(502, 'Speech processing failed')
  } finally {
    ctx.res.off('close', abort)
    untrack()
    requests -= 1
    const remaining = inProgress.get(requester)! - 1
    if (remaining) inProgress.set(requester, remaining)
    else inProgress.delete(requester)
  }
}
