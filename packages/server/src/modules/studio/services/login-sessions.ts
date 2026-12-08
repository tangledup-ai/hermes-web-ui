import { randomUUID } from 'node:crypto'
import { SignJWT, jwtVerify } from 'jose'
import { getCredentials } from '../../../services/credentials'
import { accountById, createLoginSession, hasAccounts, initializeOwner, removeLoginSession, sessionById, signingKey, updateLoginActivity } from '../repositories/accounts'
import type { Account } from '../repositories/accounts'

const policy = {
  algorithms: ['HS256'],
  issuer: 'quant-studio',
  audience: 'hermes-studio',
  typ: 'quant-studio-session+jwt',
  maxTokenAge: '24h',
  requiredClaims: ['iss', 'aud', 'sub', 'jti', 'iat', 'exp'],
}
const sessionLifetimeSeconds = 12 * 60 * 60
const sessionIdleSeconds = 15 * 60

export interface LoginIdentity {
  user: Account
  sessionId: string
  expires: number
}

export async function ensureLegacyOwner(): Promise<void> {
  if (hasAccounts()) return
  const legacy = await getCredentials()
  if (legacy) {
    initializeOwner(legacy)
    closeInvalidRealtimeSessions()
  }
}

export async function issueLoginSession(account: Account, previousToken?: string): Promise<string | null> {
  const previous = previousToken ? await authenticateLoginToken(previousToken) : null
  const sessionId = randomUUID()
  const issued = Math.floor(Date.now() / 1000)
  const expires = issued + sessionLifetimeSeconds
  const token = await new SignJWT({})
    .setProtectedHeader({ alg: 'HS256', typ: policy.typ })
    .setIssuer(policy.issuer)
    .setAudience(policy.audience)
    .setSubject(String(account.id))
    .setJti(sessionId)
    .setIssuedAt(issued)
    .setExpirationTime(expires)
    .sign(signingKey())
  if (!createLoginSession(sessionId, account, expires, previous?.sessionId)) return null
  if (previous) closeInvalidRealtimeSessions()
  return token
}

function activeIdentity(sessionId: string, userId: number, expires: number): LoginIdentity | null {
  const session = sessionById(sessionId)
  const now = Math.floor(Date.now() / 1000)
  if (!session || session.user_id !== userId || session.expires_at !== expires ||
      expires <= now || session.last_activity_at <= now - sessionIdleSeconds) return null
  const user = accountById(userId)
  if (!user || user.status !== 'active' || user.revision !== session.revision) return null
  return { user, sessionId, expires }
}

export async function authenticateLoginToken(token: string): Promise<LoginIdentity | null> {
  if (token.length > 4096 || token.split('.').length !== 3 || !hasAccounts()) return null
  const key = signingKey()
  const verified = await jwtVerify(token, key, policy).catch(() => null)
  if (!verified) return null
  const { payload } = verified
  const userId = Number(payload.sub)
  if (!Number.isSafeInteger(userId) || String(userId) !== payload.sub || userId < 1 ||
      !payload.jti || !Number.isSafeInteger(payload.exp)) return null
  return activeIdentity(payload.jti, userId, payload.exp!)
}

export function revokeLoginSession(identity: LoginIdentity): void {
  removeLoginSession(identity.sessionId, identity.user.id)
  closeInvalidRealtimeSessions()
}

export type RealtimeIdentity = LoginIdentity | 'bootstrap'

export function recordLoginActivity(identity: RealtimeIdentity): void {
  if (identity === 'bootstrap') return
  const now = Math.floor(Date.now() / 1000)
  updateLoginActivity(identity.sessionId, identity.user.id, now, now - sessionIdleSeconds)
}

const connections = new Set<{ isActive: () => boolean; close: () => void }>()
let interval: ReturnType<typeof setInterval> | undefined

export function closeInvalidRealtimeSessions(): void {
  for (const { isActive, close } of connections) {
    if (!isActive()) close()
  }
}

export function trackRealtimeSession(
  identity: RealtimeIdentity, close: () => void, isActive = () => isRealtimeSessionActive(identity),
): () => void {
  const connection = { isActive, close }
  connections.add(connection)
  interval ??= setInterval(closeInvalidRealtimeSessions, 1000).unref()
  return () => {
    connections.delete(connection)
    if (!connections.size && interval) {
      clearInterval(interval)
      interval = undefined
    }
  }
}

export function isRealtimeSessionActive(identity: RealtimeIdentity): boolean {
  if (identity === 'bootstrap') return !hasAccounts()
  return currentLoginIdentity(identity)?.user.role === 'super_admin'
}

export function currentLoginIdentity(identity: LoginIdentity): LoginIdentity | null {
  return activeIdentity(identity.sessionId, identity.user.id, identity.expires)
}
