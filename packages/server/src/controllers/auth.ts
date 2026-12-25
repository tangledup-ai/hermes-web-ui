import type { Context } from 'koa'
import { buildCredentials, isLegacyPassword, passwordMatches } from '../services/credentials'
import { checkPassword, recordPasswordFailure, recordPasswordSuccess, extractIp, getLockedIps, unlockIp, unlockAll } from '../services/login-limiter'
import { listProfileNames } from '../services/hermes/hermes-profile'
import { accessibleProfiles, currentProfile, loginIdentity } from '../modules/studio/middleware/account-auth'
import { accountById, accountByUsername, changeAccount, createAccount, hasAccounts, initializeOwner, listAccounts, removeAccount, selectAccountProfile } from '../modules/studio/repositories/accounts'
import type { Account, AccountRole, AccountStatus } from '../modules/studio/repositories/accounts'
import { closeInvalidRealtimeSessions, currentLoginIdentity, ensureLegacyOwner, issueLoginSession, revokeLoginSession } from '../modules/studio/services/login-sessions'
import { isBlockedPassword } from '../modules/studio/services/password-policy'

function publicAccount(user: Account) {
  const { id, username, role, status, created_at, updated_at, last_login_at } = user
  const activeProfile = currentProfile(user)
  return { id, username, role, status, created_at, updated_at, last_login_at,
    activeProfile, active_profile: activeProfile, profiles: accessibleProfiles(user) }
}

function fail(ctx: Context, status: number, error: string): void {
  ctx.status = status
  ctx.body = { error }
}

function credentialsBody(ctx: Context): Record<string, unknown> {
  const value = ctx.request.body
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

function validUsername(value: unknown): value is string {
  return typeof value === 'string' && value.trim() === value && value.length >= 2 &&
    value.length <= 128 && !/[\p{Cc}]/u.test(value) && !/^tp_/i.test(value)
}

function boundedPassword(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && Buffer.byteLength(value) <= 1024
}

function validNewPassword(value: unknown): value is string {
  return boundedPassword(value) && Array.from(value).length >= 8
}

const blockedPasswordError = 'Choose a stronger password'

const unknownAccount = { username: '', salt: 's2:' + '0'.repeat(32), password_hash: '0'.repeat(128), created_at: 0 }

export async function authStatus(ctx: Context) {
  await ensureLegacyOwner()
  const configured = hasAccounts()
  ctx.body = { hasPasswordLogin: configured, hasUsers: configured, username: null, wechatLoginEnabled: false }
}

export type CredentialsCheckResult =
  | { ok: true; account: Account }
  | { ok: false; status: number; error: string }

export async function verifyAccountCredentials(username: unknown, password: unknown, ip: string): Promise<CredentialsCheckResult> {
  if (typeof username !== 'string' || !username || username.length > 128 || !boundedPassword(password)) {
    return { ok: false, status: 400, error: 'Username and password are required' }
  }
  const limit = checkPassword(ip)
  if (!limit.allowed) return { ok: false, status: limit.status, error: 'Too many login attempts, please try again later' }

  await ensureLegacyOwner()
  let account = accountByUsername(username)
  const valid = await passwordMatches(account ?? unknownAccount, password)
  if (!valid || account?.status !== 'active') {
    recordPasswordFailure(ip)
    return { ok: false, status: 401, error: 'Invalid username or password' }
  }

  if (isLegacyPassword(account)) {
    const { password_hash, salt } = await buildCredentials(account.username, password)
    if (!changeAccount({ ...account, password_hash, salt }, true)) {
      return { ok: false, status: 401, error: 'Invalid username or password' }
    }
    account = accountById(account.id)
    if (!account) return { ok: false, status: 401, error: 'Invalid username or password' }
    closeInvalidRealtimeSessions()
  }
  recordPasswordSuccess(ip)
  return { ok: true, account }
}

export async function login(ctx: Context) {
  const { username, password } = credentialsBody(ctx)
  const checked = await verifyAccountCredentials(username, password, extractIp(ctx))
  if (!checked.ok) return fail(ctx, checked.status, checked.error)

  const previousToken = /^Bearer (\S+)$/i.exec(ctx.get('authorization'))?.[1]
  const token = await issueLoginSession(checked.account, previousToken)
  if (!token) return fail(ctx, 401, 'Invalid username or password')
  ctx.set('Cache-Control', 'no-store')
  ctx.body = {
    token,
    userId: checked.account.id,
    profiles: accessibleProfiles(checked.account),
    activeProfile: currentProfile(checked.account),
  }
}

export async function mcuLogin(ctx: Context) {
  const body = credentialsBody(ctx)
  const { account, password, id, device_code: deviceCode, remote, relayMode, url } = body
  if (url !== undefined && (typeof url !== 'string' || url.trim())) {
    return fail(ctx, 400, 'Custom relay URL is not supported')
  }
  const wantsRemote = relayMode === 'remote' || remote === true
  const code = typeof deviceCode === 'string' ? deviceCode.trim() : ''
  if (wantsRemote && (!code || code.length > 128)) {
    return fail(ctx, 400, 'Valid device_code is required for remote MCU login')
  }
  const checked = await verifyAccountCredentials(account, password, extractIp(ctx))
  if (!checked.ok) return fail(ctx, checked.status, checked.error)

  const connectionId = typeof id === 'string' && id.trim() ? id.trim().slice(0, 128) : (code || 'mcu')
  ctx.set('Cache-Control', 'no-store')
  if (wantsRemote) {
    const relay = ctx.state.mcuRelay as { eligible(userId: number, code: string): boolean; issueVoiceToken(userId: number, code: string): string | null } | undefined
    if (!relay?.eligible(checked.account.id, code)) {
      return fail(ctx, 403, 'The device is not authorized for this relay')
    }
    const voiceToken = relay.issueVoiceToken(checked.account.id, code)
    if (!voiceToken) return fail(ctx, 409, 'Remote relay is not connected')
    ctx.body = {
      token: voiceToken,
      profiles: accessibleProfiles(checked.account),
      relay: { connected: true, remote: true, id: connectionId, device_code: code },
    }
    return
  }

  const token = await issueLoginSession(checked.account)
  if (!token) return fail(ctx, 401, 'Invalid username or password')
  ctx.body = {
    token,
    profiles: accessibleProfiles(checked.account),
    relay: { connected: false, id: connectionId, ...(code ? { device_code: code } : {}) },
  }
}

export async function setupPassword(ctx: Context) {
  await ensureLegacyOwner()
  if (hasAccounts()) return fail(ctx, 400, 'Password login is managed by user accounts')
  const { username, password } = credentialsBody(ctx)
  if (!validUsername(username) || !validNewPassword(password)) {
    return fail(ctx, 400, 'A valid username and a password of at least 8 characters are required')
  }
  if (isBlockedPassword(password, username)) return fail(ctx, 400, blockedPasswordError)
  const credentials = await buildCredentials(username, password)
  initializeOwner(credentials)
  if (accountByUsername(username)?.password_hash !== credentials.password_hash) {
    return fail(ctx, 409, 'Studio is already configured')
  }
  closeInvalidRealtimeSessions()
  ctx.body = { success: true }
}

export function currentUser(ctx: Context) {
  const user = loginIdentity(ctx)?.user
  if (!user) return fail(ctx, 404, 'User not found')
  ctx.set('Cache-Control', 'no-store')
  ctx.body = { user: publicAccount(user) }
}

export function logout(ctx: Context) {
  const identity = loginIdentity(ctx)
  if (!identity) return fail(ctx, 401, 'Unauthorized')
  revokeLoginSession(identity)
  ctx.body = { success: true }
}

export function selectProfile(ctx: Context) {
  updateActiveProfile(ctx, credentialsBody(ctx).profile)
}

export function selectLegacyProfile(ctx: Context) {
  updateActiveProfile(ctx, credentialsBody(ctx).name)
}

function updateActiveProfile(ctx: Context, profile: unknown) {
  const user = loginIdentity(ctx)?.user
  if (!user) return fail(ctx, 401, 'Unauthorized')
  if (typeof profile !== 'string' || !accessibleProfiles(user).includes(profile)) {
    return fail(ctx, 403, 'Profile is not available for this user')
  }
  if (!selectAccountProfile(user, profile)) return fail(ctx, 409, 'Account has changed')
  ctx.body = { success: true, activeProfile: profile }
}

export async function changePassword(ctx: Context) {
  const identity = loginIdentity(ctx)
  if (!identity) return fail(ctx, 401, 'Unauthorized')
  const { user } = identity
  const { currentPassword, newPassword } = credentialsBody(ctx)
  if (!boundedPassword(currentPassword) || !validNewPassword(newPassword)) {
    return fail(ctx, 400, 'Current password and a new password of at least 8 characters are required')
  }
  if (!(await passwordMatches(user, currentPassword))) return fail(ctx, 400, 'Current password is incorrect')
  if (isBlockedPassword(newPassword, user.username)) return fail(ctx, 400, blockedPasswordError)
  const { password_hash, salt } = await buildCredentials(user.username, newPassword)
  if (!currentLoginIdentity(identity)) return fail(ctx, 401, 'Unauthorized')
  if (!changeAccount({ ...user, password_hash, salt }, true)) return fail(ctx, 409, 'Account has changed')
  closeInvalidRealtimeSessions()
  ctx.body = { success: true }
}

export async function changeUsername(ctx: Context) {
  const identity = loginIdentity(ctx)
  if (!identity) return fail(ctx, 401, 'Unauthorized')
  const { user } = identity
  const { currentPassword, newUsername } = credentialsBody(ctx)
  if (!boundedPassword(currentPassword) || !validUsername(newUsername)) return fail(ctx, 400, 'Invalid username or password')
  if (!(await passwordMatches(user, currentPassword))) return fail(ctx, 400, 'Current password is incorrect')
  if (!currentLoginIdentity(identity)) return fail(ctx, 401, 'Unauthorized')
  const existing = accountByUsername(newUsername)
  if (existing && existing.id !== user.id) return fail(ctx, 409, 'Username already exists')
  if (!changeAccount({ ...user, username: newUsername }, true)) return fail(ctx, 409, 'Account has changed')
  closeInvalidRealtimeSessions()
  ctx.body = { success: true }
}

export function removePassword(ctx: Context) {
  fail(ctx, 400, 'Password login cannot be removed for user accounts')
}

function accountList() {
  return listAccounts().map(publicAccount)
}

export function listManagedUsers(ctx: Context) {
  ctx.body = { users: accountList(), profiles: listProfileNames() }
}

interface Settings {
  role: AccountRole
  status: AccountStatus
  profiles: string[]
  activeProfile: string | null
}

function readSettings(body: Record<string, unknown>, user?: Account): Settings | null {
  const { role = user?.role ?? 'admin', status = user?.status ?? 'active',
    profiles = user ? JSON.parse(user.profiles) : [], defaultProfile = user?.active_profile ?? null } = body
  const known = listProfileNames()
  if ((role !== 'super_admin' && role !== 'admin') || (status !== 'active' && status !== 'disabled') ||
      !Array.isArray(profiles) || profiles.some(profile => typeof profile !== 'string' || !known.includes(profile))) return null
  const activeProfile = typeof defaultProfile === 'string' && (role === 'super_admin' ? known : profiles).includes(defaultProfile)
    ? defaultProfile : null
  if ('defaultProfile' in body && defaultProfile !== null && !activeProfile) return null
  return { role, status, profiles: [...new Set<string>(profiles)], activeProfile }
}

export async function createManagedUser(ctx: Context) {
  const body = credentialsBody(ctx)
  const { username, password } = body
  const settings = readSettings(body)
  if (!validUsername(username) || !validNewPassword(password) || !settings) {
    return fail(ctx, 400, 'Invalid user account or profile settings')
  }
  if (isBlockedPassword(password, username)) return fail(ctx, 400, blockedPasswordError)
  const credentials = await buildCredentials(username, password)
  if (!isCurrentManager(ctx)) return fail(ctx, 403, 'Super administrator privileges are required')
  if (accountByUsername(username)) return fail(ctx, 409, 'Username already exists')
  const user = createAccount(credentials, settings.role, settings.status, settings.profiles, settings.activeProfile)
  ctx.body = { user: publicAccount(user), users: accountList() }
}

function isCurrentManager(ctx: Context): boolean {
  const identity = loginIdentity(ctx)
  return Boolean(identity && currentLoginIdentity(identity)?.user.role === 'super_admin')
}

export async function updateManagedUser(ctx: Context) {
  const user = accountById(Number(ctx.params.id))
  if (!user) return fail(ctx, 404, 'User not found')
  const body = credentialsBody(ctx)
  const { username = user.username, password } = body
  const settings = readSettings(body, user)
  if (!validUsername(username) || !settings || ('password' in body && !validNewPassword(password))) {
    return fail(ctx, 400, 'Invalid user account or profile settings')
  }
  if (typeof password === 'string' && isBlockedPassword(password, username)) return fail(ctx, 400, blockedPasswordError)
  if (user.id === loginIdentity(ctx)?.user.id && settings.status === 'disabled') {
    return fail(ctx, 400, 'You cannot disable your own account')
  }
  const credentials = typeof password === 'string' ? await buildCredentials(username, password) : user
  if (!isCurrentManager(ctx)) return fail(ctx, 403, 'Super administrator privileges are required')
  const existing = accountByUsername(username)
  if (existing && existing.id !== user.id) {
    return fail(ctx, 409, 'Username already exists')
  }
  const updated = { ...user, username, salt: credentials.salt, password_hash: credentials.password_hash,
    role: settings.role, status: settings.status, profiles: JSON.stringify(settings.profiles), active_profile: settings.activeProfile }
  if (!changeAccount(updated, true)) return fail(ctx, 409, 'Account changed or active super administrator is required')
  closeInvalidRealtimeSessions()
  ctx.body = { user: publicAccount(accountById(user.id)!), users: accountList() }
}

export function deleteManagedUser(ctx: Context) {
  const id = Number(ctx.params.id)
  if (!accountById(id)) return fail(ctx, 404, 'User not found')
  if (id === loginIdentity(ctx)?.user.id) return fail(ctx, 400, 'You cannot delete your own account')
  if (!removeAccount(id)) return fail(ctx, 409, 'At least one active super administrator is required')
  closeInvalidRealtimeSessions()
  ctx.body = { success: true, users: accountList() }
}

export function listLockedIps(ctx: Context) {
  ctx.body = { locks: getLockedIps() }
}

export function unlockIpHandler(ctx: Context) {
  const ip = ctx.query.ip
  if (typeof ip === 'string' && ip) {
    if (!unlockIp(ip)) return fail(ctx, 404, 'IP not locked')
    ctx.body = { success: true }
    return
  }
  ctx.body = { success: true, count: unlockAll() }
}
