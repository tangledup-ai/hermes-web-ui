import type { Context } from 'koa'
import { loginIdentity } from '../studio/middleware/account-auth'

export function meetingScope(ctx: Context) {
  ctx.set('Cache-Control', 'no-store')
  const identity = loginIdentity(ctx)
  if (!identity) {
    ctx.status = 401
    ctx.body = { error: 'A Studio login session is required' }
    return
  }
  const profile = ctx.state.profile?.name as string | undefined
  const requested = ctx.query.profile
  if (!profile || (requested !== undefined && requested !== profile)) {
    ctx.status = 403
    ctx.body = { error: 'Profile is not available for this user' }
    return
  }
  return { userId: identity.user.id, profile }
}
