import type { Context, Middleware } from 'koa'
import { reportNamespace } from '../../speech-practice/reports'
import { acceptsToken, rejectUnauthorized, requireAuth } from '../../../services/auth'
import { listProfileNames } from '../../../services/hermes/hermes-profile'
import { hasAccounts } from '../repositories/accounts'
import type { Account } from '../repositories/accounts'
import { authenticateLoginToken, ensureLegacyOwner, recordLoginActivity } from '../services/login-sessions'
import type { LoginIdentity } from '../services/login-sessions'

export function loginIdentity(ctx: Context): LoginIdentity | undefined {
  return ctx.state.login as LoginIdentity | undefined
}

export function accessibleProfiles(user: Account): string[] {
  const known = listProfileNames()
  if (user.role === 'super_admin') return known
  const granted = JSON.parse(user.profiles) as string[]
  return known.filter(profile => granted.includes(profile))
}

export function currentProfile(user: Account): string | null {
  const profiles = accessibleProfiles(user)
  return user.active_profile && profiles.includes(user.active_profile) ? user.active_profile : profiles[0] ?? null
}

const profileCollection = new Set(['/api/hermes/profiles', '/api/app/profiles', '/api/hermes/profiles/runtime-statuses'])
const selfService = new Set([
  'GET /api/auth/me', 'POST /api/auth/logout',
  'POST /api/auth/change-password', 'POST /api/auth/change-username',
  'PUT /api/auth/active-profile',
])
const pollingPaths = new Set([
  '/api/hermes/profiles/runtime-statuses', '/api/hermes/kanban', '/api/hermes/kanban/stats',
  '/api/studio/sessions/count', '/api/studio/sessions/conversations', '/api/studio/usage/stats',
])
const speechRead = new Set([
  '/api/studio/stt/settings', '/api/studio/stt/local-model', '/api/studio/realtime-model/settings',
  '/api/studio/stt/profile-status', '/api/studio/stt/profile-status/missing-audio',
])

function scopedSpeechRoute(method: string, path: string): boolean {
  const route = path.replace(/\/+$/, '')
  if (method === 'GET' || method === 'HEAD') return speechRead.has(route)
  if (method === 'DELETE') return /^\/api\/studio\/stt\/local-stream\/[a-f\d-]{36}$/.test(route)
  return method === 'POST' && (route === '/api/studio/stt/transcribe' || route === '/api/studio/stt/local-stream' ||
    route === '/api/studio/mcu/voice-turn' ||
    /^\/api\/studio\/stt\/local-stream\/[a-f\d-]{36}\/(chunk|finish)$/.test(route) ||
    /^\/api\/studio\/voice\/proxy\/[A-Za-z0-9][A-Za-z0-9._-]*\/v1\/audio\/transcriptions$/.test(route))
}

function scopedMeetingRoute(method: string, path: string): boolean {
  const route = path.toLowerCase().replace(/\/$/, '')
  const read = method === 'GET' || method === 'HEAD'
  if (route === '/api/studio/meeting-asr/device-consent') return read || method === 'PUT'
  if (route === '/api/studio/meeting-asr/status' || route === '/api/studio/models/meeting-transcription') return read
  if (route === '/api/studio/realtime/agent-query' || route === '/api/studio/realtime/terminal-command' ||
      route === '/api/studio/speech-practice/omni-analysis' ||
      route === '/api/studio/speech-practice/report') return method === 'POST'
  if (route === '/api/studio/meeting-asr/start') return method === 'POST'
  if (route === '/api/studio/meeting-asr/transcribe/file') return method === 'POST'
  if (route === '/api/studio/meeting-asr/report/stream') return method === 'POST'
  if (/^\/api\/studio\/meeting-asr\/assist\/(start|sentence|context|analyze|stop)$/.test(route)) return method === 'POST'
  if (/^\/api\/studio\/meeting-asr\/transcribe\/status\/[^/]+$/.test(route)) return read
  if (route === '/api/studio/meeting-storage') return read
  if (/^\/api\/studio\/meeting-storage\/[^/]+\/transcript$/.test(route)) return read || method === 'PUT'
  if (/^\/api\/studio\/meeting-storage\/[^/]+\/audio$/.test(route)) return read || method === 'POST'
  if (/^\/api\/studio\/meeting-storage\/[^/]+\/json$/.test(route)) return read
  if (/^\/api\/studio\/meeting-storage\/[^/]+\/device-recording$/.test(route)) return method === 'PUT'
  return /^\/api\/studio\/meeting-storage\/[^/]+$/.test(route) && (read || method === 'PUT' || method === 'DELETE')
}

export function requireAccountOrBootstrap(serverToken: string | null): Middleware {
  const legacyAuth = requireAuth(serverToken)
  return async (ctx, next) => {
    if (!/^\/(?:api|v1|upload)/i.test(ctx.path)) return next()
    await ensureLegacyOwner()

    if (!hasAccounts()) {
      if (serverToken === null && ctx.path.toLowerCase().replace(/\/+$/, '') === '/api/auth/setup') {
        ctx.status = 403
        ctx.body = { error: 'Initial account setup requires a deployment token' }
        return
      }
      return legacyAuth(ctx, next)
    }

    const authorization = ctx.get('authorization')
    const bearer = /^Bearer (\S+)$/i.exec(authorization)?.[1]
    const path = String(ctx.state.studioPath || ctx.path)
    const queryTokenAllowed = ctx.method === 'GET' && /^\/api\/studio\/files\/download(?:\/|$)/.test(path)
    const token = bearer || (!authorization && queryTokenAllowed && typeof ctx.query.token === 'string'
      ? ctx.query.token : '')
    const identity = token ? await authenticateLoginToken(token) : null
    if (!identity) return rejectUnauthorized(ctx)

    ctx.state.login = identity
    ctx.state.user = { id: identity.user.id, role: identity.user.role, username: identity.user.username }
    const authorized = () => {
      const route = path.toLowerCase().replace(/\/+$/, '')
      const read = ctx.method === 'GET' || ctx.method === 'HEAD'
      const polls = pollingPaths.has(route) || /^\/api\/studio\/sessions\/conversations\/[^/]+\/messages$/.test(route) ||
        /^\/api\/studio\/meeting-asr\/transcribe\/status\/[^/]+$/.test(route)
      if (ctx.method !== 'OPTIONS' && !(read && polls)) recordLoginActivity(identity)
      return next()
    }

    if (selfService.has(`${ctx.method} ${path}`)) return authorized()
    const devicePath = path.toLowerCase().replace(/\/$/, '')
    if ((devicePath === '/api/mcu-devices' && ['GET', 'HEAD', 'POST'].includes(ctx.method)) ||
        (/^\/api\/mcu-devices\/[^/]+$/.test(devicePath) && ['PATCH', 'DELETE'].includes(ctx.method)) ||
        (ctx.method === 'POST' && /^\/api\/mcu-devices\/[^/]+\/remote-(?:connect|disconnect)$/.test(devicePath))) {
      return authorized()
    }
    if (identity.user.role === 'admin' && ctx.method === 'PUT' && path === '/api/hermes/profiles/active') return authorized()
    if (ctx.method === 'GET' && profileCollection.has(path)) return authorized()
    const body = ctx.request.body as { profile?: unknown } | undefined
    const practiceDownload = (ctx.method === 'GET' || ctx.method === 'HEAD') &&
      path.replace(/\/+$/, '') === '/api/studio/files/download' && typeof ctx.query.path === 'string' && ctx.query.path.startsWith(reportNamespace)
    const meetingRoute = scopedMeetingRoute(ctx.method, path) || practiceDownload
    const profile = ctx.get('x-hermes-profile') || ctx.query.profile || (meetingRoute ? undefined : body?.profile) || currentProfile(identity.user)
    const allowedProfiles = accessibleProfiles(identity.user)
    if (profile !== null && (typeof profile !== 'string' || !allowedProfiles.includes(profile))) {
      ctx.status = 403
      ctx.body = { error: 'Profile is not available for this user' }
      return
    }
    if (profile) ctx.state.profile = { name: profile }
    if (ctx.method === 'GET' && path === '/api/studio/sessions/count') return authorized()
    if (profile && (meetingRoute || scopedSpeechRoute(ctx.method, path))) return authorized()

    // Legacy resource controllers still use instance-wide data stores. Only
    // audited account and profile-list endpoints can accept a delegated user.
    const profileDetail = ctx.method === 'GET' ? /^\/api\/hermes\/profiles\/([A-Za-z0-9][A-Za-z0-9._-]*)\/?$/.exec(path)?.[1] : undefined
    if (profileDetail && !allowedProfiles.includes(profileDetail)) {
      ctx.status = 403
      ctx.body = { error: 'Profile is not available for this user' }
      return
    }
    if (identity.user.role !== 'super_admin' && !profileDetail) {
      ctx.status = 403
      ctx.body = { error: 'Super administrator privileges are required' }
      return
    }

    await authorized()
  }
}

export const requireSuperAdmin: Middleware = async (ctx, next) => {
  if (loginIdentity(ctx)?.user.role !== 'super_admin') {
    ctx.status = 403
    ctx.body = { error: 'Super administrator privileges are required' }
    return
  }
  await next()
}

export async function authorizeRealtime(token: unknown, serverToken: string | null): Promise<LoginIdentity | 'bootstrap' | null> {
  await ensureLegacyOwner()
  if (!hasAccounts()) return acceptsToken(serverToken, token) ? 'bootstrap' : null
  if (typeof token !== 'string') return null
  const identity = await authenticateLoginToken(token)
  return identity?.user.role === 'super_admin' ? identity : null
}
