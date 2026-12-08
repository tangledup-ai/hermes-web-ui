import { once } from 'node:events'
import { scryptSync } from 'node:crypto'
import { mkdtemp, mkdir, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { decodeJwt, SignJWT } from 'jose'
import type { Context } from 'koa'
import { Server } from 'socket.io'
import { io } from 'socket.io-client'
import { expect, it, vi } from 'vitest'

vi.mock('../../packages/server/src/services/hermes/hermes-cli', () => ({
  listProfiles: async () => [{ name: 'default' }, { name: 'sales' }, { name: 'operations' }],
  getProfile: async (name: string) => ({ name }),
}))

vi.mock('../../packages/server/src/routes/hermes/proxy-handler', () => ({
  proxy: async (ctx: Context) => {
    if (ctx.path !== '/v1/test-stream') {
      ctx.body = { handledBy: 'gateway' }
      return
    }
    ctx.respond = false
    ctx.res.writeHead(200, { 'content-type': 'text/event-stream' })
    ctx.res.write('data: fixture\n\n')
    await once(ctx.res, 'close')
  },
}))

// This sequence performs multiple real scrypt operations and waits for idle session cleanup on H618.
it('migrates a legacy owner, enforces roles and profiles, and revokes connected sessions', { timeout: 45_000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'quant-accounts-'))
  vi.stubEnv('HERMES_WEB_UI_HOME', join(root, 'studio'))
  vi.stubEnv('HERMES_HOME', join(root, 'hermes'))
  vi.stubEnv('AUTH_TOKEN', 'bootstrap-fixture')
  vi.stubEnv('AUTH_DISABLED', 'false')
  await mkdir(join(root, 'hermes', 'profiles', 'sales'), { recursive: true })
  await mkdir(join(root, 'hermes', 'profiles', 'operations'), { recursive: true })
  const { closeDb, getDb } = await import('../../packages/server/src/db')
  const { initAllStores } = await import('../../packages/server/src/db/hermes/init')
  const { createSession } = await import('../../packages/server/src/db/hermes/session-store')
  const { createHttpApp } = await import('../../packages/server/src/bootstrap/http')
  const { ChatRunSocket } = await import('../../packages/server/src/services/hermes/chat-run-socket')
  const { authenticateLoginToken } = await import('../../packages/server/src/modules/studio/services/login-sessions')
  const { createLoginSession, removeAccount, removeLoginSession, signingKey } = await import('../../packages/server/src/modules/studio/repositories/accounts')
  const salt = '1'.repeat(32)
  const hash = scryptSync('owner-password', salt, 64).toString('hex')
  await mkdir(join(root, 'studio'), { recursive: true })
  await writeFile(join(root, 'studio', '.credentials'), JSON.stringify({
    username: 'owner', salt, password_hash: hash, created_at: Date.now(),
  }), { mode: 0o600 })
  const server = createHttpApp('bootstrap-fixture', root).listen(0, '127.0.0.1')
  const sockets = new Server(server)
  const chat = new ChatRunSocket(sockets, null)
  chat.init()

  try {
    await once(server, 'listening')
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Missing test listener')
    const base = `http://127.0.0.1:${address.port}`
    initAllStores()
    createSession({ id: 'default-session' })
    createSession({ id: 'sales-session', profile: 'sales' })
    createSession({ id: 'operations-session', profile: 'operations' })
    createSession({ id: 'retired-session', profile: 'retired' })
    const request = (path: string, token?: string, method = 'GET', data?: object, profile?: string) =>
      fetch(base + path, { method, signal: AbortSignal.timeout(8_000), headers: {
        'content-type': 'application/json',
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...(profile ? { 'x-hermes-profile': profile } : {}),
      }, body: data ? JSON.stringify(data) : undefined })
    const login = async (username: string, password: string) => {
      const response = await request('/api/auth/login', undefined, 'POST', { username, password })
      expect(response.status).toBe(200)
      expect(response.headers.get('cache-control')).toBe('no-store')
      return (await response.json() as { token: string }).token
    }
    const owner = await login('owner', 'owner-password')
    const { exp, iat } = decodeJwt(owner)
    expect(exp! - iat!).toBe(12 * 60 * 60)
    for (let attempt = 0; attempt < 4; attempt++) {
      expect((await request('/api/auth/me')).status).toBe(401)
      expect((await request('/api/auth/me', 'expired-client-session')).status).toBe(401)
    }
    const ownerIdentity = (await authenticateLoginToken(owner))!
    expect(ownerIdentity.user.role).toBe('super_admin')
    expect(ownerIdentity.user.salt).toMatch(/^s2:/)
    if (process.platform !== 'win32') {
      expect((await stat(join(root, 'studio', 'hermes-web-ui.db'))).mode & 0o777).toBe(0o600)
    }

    const sign = (issuer: string, audience: string, typ: string, expires: number, subject = String(ownerIdentity.user.id)) =>
      new SignJWT({}).setProtectedHeader({ alg: 'HS256', typ }).setIssuer(issuer).setAudience(audience)
        .setSubject(subject).setJti(ownerIdentity.sessionId).setIssuedAt()
        .setExpirationTime(expires).sign(signingKey())
    const type = 'quant-studio-session+jwt'
    expect(await authenticateLoginToken('')).toBeNull()
    expect(await authenticateLoginToken('a'.repeat(4100))).toBeNull()
    expect(await authenticateLoginToken(await sign('other', 'hermes-studio', type, ownerIdentity.expires))).toBeNull()
    expect(await authenticateLoginToken(await sign('quant-studio', 'other', type, ownerIdentity.expires))).toBeNull()
    expect(await authenticateLoginToken(await sign('quant-studio', 'hermes-studio', 'JWT', ownerIdentity.expires))).toBeNull()
    expect(await authenticateLoginToken(await sign('quant-studio', 'hermes-studio', type, 1))).toBeNull()
    expect(await authenticateLoginToken(await sign('quant-studio', 'hermes-studio', type, ownerIdentity.expires, 'invalid'))).toBeNull()
    expect(await authenticateLoginToken(await sign('quant-studio', 'hermes-studio', type, ownerIdentity.expires + 1))).toBeNull()
    expect(await authenticateLoginToken(owner.replace(/\.[^.]+$/, '.tampered'))).toBeNull()

    const me = await request('/api/auth/me', owner)
    expect(await me.json()).toMatchObject({ user: { username: 'owner', role: 'super_admin' } })
    expect(await (await request('/api/auth/users', owner)).json())
      .toMatchObject({ users: [{ username: 'owner' }], profiles: ['default', 'operations', 'sales'] })
    expect((await request('/api/auth/users/9999', owner, 'PUT', {})).status).toBe(404)
    expect((await request('/api/auth/users/9999', owner, 'DELETE')).status).toBe(404)
    expect((await request('/api/auth/me', 'bootstrap-fixture')).status).toBe(401)
    expect((await request(`/api/auth/users/${ownerIdentity.user.id}`, owner, 'PUT', { role: 'admin' })).status).toBe(409)
    expect((await request(`/api/auth/users/${ownerIdentity.user.id}`, owner, 'PUT', { status: 'disabled' })).status).toBe(400)
    expect((await request(`/api/auth/users/${ownerIdentity.user.id}`, owner, 'DELETE')).status).toBe(400)
    expect(removeAccount(ownerIdentity.user.id)).toBe(false)
    expect((await request('/api/auth/password', owner, 'DELETE')).status).toBe(400)
    expect((await request('/api/auth/setup', owner, 'POST', {})).status).toBe(400)
    for (const invalid of [{ role: 'other' }, { status: 'other' }, { profiles: 'sales' }, { profiles: [1] },
      { profiles: ['unknown'] }, { profiles: ['sales'], defaultProfile: 'operations' }]) {
      expect((await request('/api/auth/users', owner, 'POST', {
        username: 'invalid-settings', password: 'valid-password', ...invalid,
      })).status).toBe(400)
    }
    for (const password of ['12345678', 'Quant Studio 123!', 'sample-account2026!']) {
      const response = await request('/api/auth/users', owner, 'POST', { username: 'sample-account', password })
      expect(response.status).toBe(400)
      expect(await response.json()).toEqual({ error: 'Choose a stronger password' })
    }

    const create = await request('/api/auth/users', owner, 'POST', {
      username: 'delegate', password: 'delegate-password', role: 'admin', profiles: ['sales'], defaultProfile: 'sales',
    })
    expect(create.status).toBe(200)
    const { user } = await create.json() as { user: { id: number } }
    expect(user).not.toHaveProperty('password_hash')
    expect((await request('/api/auth/users', owner, 'POST', { username: 'DELEGATE', password: 'valid-password' })).status).toBe(409)
    expect((await request(`/api/auth/users/${user.id}`, owner, 'PUT', { password: 'short' })).status).toBe(400)
    expect((await request(`/api/auth/users/${user.id}`, owner, 'PUT', { password: '12345678' })).status).toBe(400)
    expect((await request(`/api/auth/users/${user.id}`, owner, 'PUT', { username: 'owner' })).status).toBe(409)
    const delegate = await login('delegate', 'delegate-password')
    const delegateIdentity = (await authenticateLoginToken(delegate))!
    expect(await (await request('/api/app/profiles', delegate)).json()).toEqual({ profiles: [{ name: 'sales', active: true }] })
    expect(await (await request('/api/hermes/profiles/runtime-statuses', delegate)).json())
      .toEqual({ profiles: [{ name: 'sales', active: true, gateway: { running: false } }] })
    const count = await request('/api/hermes/sessions/count', delegate)
    expect(count.headers.get('x-hermes-studio-canonical-path')).toBe('/api/studio/sessions/count')
    expect(await count.json()).toEqual({ count: 1 })
    expect(await (await request('/api/studio/sessions/count', owner)).json()).toEqual({ count: 3 })
    expect(await (await request('/api/studio/sessions/count?source=cli', owner)).json()).toEqual({ count: 0 })
    expect((await request('/api/hermes/sessions/count?profile=operations', delegate)).status).toBe(403)
    expect((await request('/api/hermes/profiles/sales', delegate)).status).toBe(200)
    expect((await request('/api/hermes/profiles/operations', delegate)).status).toBe(403)
    expect((await request('/api/auth/active-profile', delegate, 'PUT', { profile: 'operations' })).status).toBe(403)
    expect(await (await request('/api/auth/active-profile', delegate, 'PUT', { profile: 'sales' })).json())
      .toEqual({ success: true, activeProfile: 'sales' })
    expect(await (await request('/api/hermes/profiles/active', delegate, 'PUT', { name: 'sales' })).json())
      .toEqual({ success: true, activeProfile: 'sales' })
    expect((await request('/api/hermes/profiles/active', delegate, 'PUT', { name: 'operations' })).status).toBe(403)
    expect((await request('/api/auth/users', delegate)).status).toBe(403)
    const { authorizeRealtime } = await import('../../packages/server/src/modules/studio/middleware/account-auth')
    expect(await authorizeRealtime(delegate, 'bootstrap-fixture')).toBeNull()
    expect(await authorizeRealtime(null, 'bootstrap-fixture')).toBeNull()
    expect((await request('/api/hermes/tts', delegate, 'POST', {}, 'sales')).status).toBe(403)

    const former = await request('/api/hermes/tts?example=1', owner, 'POST', {})
    const canonical = await request('/api/studio/tts?example=1', owner, 'POST', {})
    expect(former.status).toBe(400)
    expect(canonical.status).toBe(former.status)
    expect(former.headers.get('x-hermes-studio-canonical-path')).toBe('/api/studio/tts')
    expect(await former.json()).toEqual(await canonical.json())
    const malformedRecording = await request('/api/hermes/stt/transcribe', owner, 'POST', {})
    expect(malformedRecording.status).toBe(400)
    expect(malformedRecording.headers.get('x-hermes-studio-canonical-path')).toBe('/api/studio/stt/transcribe')

    const client = io(`${base}/chat-run`, { forceNew: true, reconnection: false, auth: { token: owner } })
    try {
      await new Promise<void>((resolve, reject) => {
        client.once('connect', resolve)
        client.once('connect_error', reject)
      })
      const resumed = new Promise(resolve => client.once('resumed', resolve))
      client.emit('resume', { session_id: 'default-session' })
      expect(await resumed).toMatchObject({ session_id: 'default-session' })
      const stream = await fetch(`${base}/v1/test-stream`, {
        headers: { authorization: `Bearer ${owner}` }, signal: AbortSignal.timeout(2000),
      })
      const reader = stream.body!.getReader()
      expect(new TextDecoder().decode((await reader.read()).value)).toBe('data: fixture\n\n')
      const disconnected = new Promise(resolve => client.once('disconnect', resolve))
      expect((await request('/api/auth/logout', owner, 'POST')).status).toBe(200)
      await disconnected
      await expect(reader.read()).rejects.toThrow()
      expect(await authenticateLoginToken(owner)).toBeNull()
    } finally {
      client.disconnect()
    }

    const secondOwner = await login('owner', 'owner-password')
    getDb()!.exec('DROP TRIGGER studio_login_activity_cleanup; DROP TABLE studio_login_activity')
    closeDb()
    expect(await authenticateLoginToken(owner)).toBeNull()
    expect(await authenticateLoginToken(secondOwner)).not.toBeNull()
    expect((await request(`/api/auth/users/${user.id}`, secondOwner, 'PUT', { profiles: ['operations'] })).status).toBe(200)
    expect(createLoginSession('stale-account', delegateIdentity.user, delegateIdentity.expires)).toBe(false)
    expect(await authenticateLoginToken(delegate)).toBeNull()

    const changed = await login('delegate', 'delegate-password')
    expect((await request('/api/hermes/profiles/sales', changed)).status).toBe(403)
    expect((await request('/api/hermes/profiles/operations', changed)).status).toBe(200)
    expect((await request('/api/auth/change-password', changed, 'POST', {
      currentPassword: 'incorrect-password', newPassword: 'updated-password',
    })).status).toBe(400)
    expect((await request('/api/auth/change-password', changed, 'POST', {
      currentPassword: 'delegate-password', newPassword: 'short',
    })).status).toBe(400)
    expect((await request('/api/auth/change-password', changed, 'POST', {
      currentPassword: 'delegate-password', newPassword: '12345678',
    })).status).toBe(400)
    expect((await request('/api/auth/change-password', changed, 'POST', {
      currentPassword: 'delegate-password', newPassword: 'updated-password',
    })).status).toBe(200)
    expect(await authenticateLoginToken(changed)).toBeNull()
    const updated = await login('delegate', 'updated-password')
    const rename = (currentPassword: string, newUsername: string) =>
      request('/api/auth/change-username', updated, 'POST', { currentPassword, newUsername })
    expect((await rename('updated-password', ' invalid ')).status).toBe(400)
    expect((await rename('incorrect-password', 'renamed-delegate')).status).toBe(400)
    expect((await rename('updated-password', 'owner')).status).toBe(409)
    expect((await rename('updated-password', 'renamed-delegate')).status).toBe(200)
    expect(await authenticateLoginToken(updated)).toBeNull()
    const renamed = await login('renamed-delegate', 'updated-password')
    expect((await request(`/api/auth/users/${user.id}`, secondOwner, 'PUT', { status: 'disabled' })).status).toBe(200)
    expect(await authenticateLoginToken(renamed)).toBeNull()
    expect((await request('/api/auth/login', undefined, 'POST', {
      username: 'renamed-delegate', password: 'updated-password',
    })).status).toBe(401)
    expect((await request(`/api/auth/users/${user.id}`, secondOwner, 'DELETE')).status).toBe(200)

    const serverIdentity = (await authenticateLoginToken(secondOwner))!
    const activity = (timestamp: number) => getDb()!.prepare(
      'UPDATE studio_login_activity SET last_activity_at = ? WHERE session_id = ?',
    ).run(timestamp, serverIdentity.sessionId)
    const lastActivity = () => getDb()!.prepare(
      'SELECT last_activity_at FROM studio_login_activity WHERE session_id = ?',
    ).get(serverIdentity.sessionId)?.last_activity_at
    const recent = Math.floor(Date.now() / 1000) - 600
    activity(recent)
    expect((await request('/api/hermes/sessions/count', secondOwner)).status).toBe(200)
    expect((await request('/api/studio/sessions/count', secondOwner)).status).toBe(200)
    expect(lastActivity()).toBe(recent)
    expect((await request('/api/auth/me', secondOwner)).status).toBe(200)
    expect(Number(lastActivity())).toBeGreaterThan(recent)

    const stillConnected = io(`${base}/chat-run`, { forceNew: true, reconnection: false, auth: { token: secondOwner } })
    try {
      await new Promise<void>((resolve, reject) => {
        stillConnected.once('connect', resolve)
        stillConnected.once('connect_error', reject)
      })
      activity(recent)
      stillConnected.emit('abort', { session_id: 'default-session' })
      await expect.poll(() => Number(lastActivity())).toBeGreaterThan(recent)
      const disconnected = new Promise(resolve => stillConnected.once('disconnect', resolve))
      activity(Math.floor(Date.now() / 1000) - 900)
      expect(await disconnected).toBe('io server disconnect')
      closeDb()
      expect((await request('/api/auth/me', secondOwner)).status).toBe(401)
      expect((await request('/api/hermes/sessions/count', secondOwner)).status).toBe(401)
    } finally {
      stillConnected.disconnect()
    }

    const packetToken = await login('owner', 'owner-password')
    const packetIdentity = (await authenticateLoginToken(packetToken))!
    const packetClient = io(`${base}/chat-run`, { forceNew: true, reconnection: false, auth: { token: packetToken } })
    try {
      await new Promise<void>((resolve, reject) => {
        packetClient.once('connect', resolve)
        packetClient.once('connect_error', reject)
      })
      const disconnected = new Promise(resolve => packetClient.once('disconnect', resolve))
      removeLoginSession(packetIdentity.sessionId, packetIdentity.user.id)
      packetClient.emit('resume', { session_id: 'default-session' })
      expect(await disconnected).toBe('io server disconnect')
    } finally {
      packetClient.disconnect()
    }

    getDb()!.prepare("UPDATE studio_auth_settings SET value = 'invalid' WHERE key = 'jwt-key'").run()
    expect(() => signingKey()).toThrow('Invalid Studio signing key')
  } finally {
    chat.close()
    await sockets.close()
    closeDb()
    vi.unstubAllEnvs()
    await rm(root, { recursive: true, force: true })
  }
})

it('enrolls a first administrator, validates credentials and recovers from login throttling', { timeout: 15000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'quant-enrollment-'))
  vi.stubEnv('HERMES_WEB_UI_HOME', join(root, 'studio'))
  vi.stubEnv('HERMES_HOME', join(root, 'hermes'))
  vi.resetModules()
  const { createHttpApp } = await import('../../packages/server/src/bootstrap/http')
  const { closeDb } = await import('../../packages/server/src/db')
  const server = createHttpApp('setup-fixture', root).listen(0, '127.0.0.1')
  try {
    await once(server, 'listening')
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Missing test listener')
    const base = `http://127.0.0.1:${address.port}/api/auth`
    const call = (path: string, method: string, token?: string, body?: unknown) => fetch(base + path, {
      method,
      headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    const enroll = (token: string, username: string, password = 'fixture-password') =>
      call('/setup', 'POST', token, { username, password })

    const rejected = await enroll('incorrect-token', 'intruder')
    expect(rejected.status).toBe(401)
    await rejected.body?.cancel()
    expect((await call('/me', 'GET', 'setup-fixture')).status).toBe(404)
    expect(await (await call('/status', 'GET')).json()).toMatchObject({ hasPasswordLogin: false })
    for (const path of ['/logout', '/change-username', '/change-password']) {
      expect((await call(path, 'POST', 'setup-fixture', {})).status).toBe(401)
    }
    expect((await call('/active-profile', 'PUT', 'setup-fixture', {})).status).toBe(401)
    expect((await enroll('setup-fixture', 'tp_reserved')).status).toBe(400)
    expect((await enroll('setup-fixture', 'first-owner', 'seven!!')).status).toBe(400)
    expect((await enroll('setup-fixture', 'first-owner', '🧪'.repeat(7))).status).toBe(400)

    const first = await enroll('setup-fixture', 'first-owner')
    expect(first.status).toBe(200)
    expect(await first.json()).toEqual({ success: true })
    expect(await (await call('/status', 'GET')).json()).toMatchObject({ hasPasswordLogin: true, username: null })

    const reuse = await enroll('setup-fixture', 'second-owner')
    expect(reuse.status).toBe(401)
    await reuse.body?.cancel()

    const login = (username: unknown, password: unknown, previous?: string) =>
      call('/login', 'POST', previous, { username, password })
    for (const invalid of [[[], 'valid-password'], ['', 'valid-password'], ['x'.repeat(129), 'valid-password'],
      ['first-owner', ''], ['first-owner', 'x'.repeat(1025)], ['first-owner', 123]]) {
      expect((await login(invalid[0], invalid[1])).status).toBe(400)
    }
    const owner = await login('first-owner', 'fixture-password')
    expect(owner.status).toBe(200)
    const { token } = await owner.json() as { token: string }
    for (let attempt = 0; attempt < 3; attempt++) {
      expect((await login('unknown-account', 'fixture-password')).status).toBe(401)
    }
    expect((await login('first-owner', 'fixture-password')).status).toBe(429)
    const locks = await (await call('/locked-ips', 'GET', token)).json() as { locks: Array<{ ip: string }> }
    expect(locks.locks).toMatchObject([{ ip: '127.0.0.1', type: 'password', failures: 3 }])
    const lockPath = '/locked-ips?ip=' + encodeURIComponent(locks.locks[0].ip)
    expect((await call(lockPath, 'DELETE', token)).status).toBe(200)
    expect((await call(lockPath, 'DELETE', token)).status).toBe(404)
    expect(await (await call('/locked-ips', 'DELETE', token)).json()).toEqual({ success: true, count: 0 })

    const otherSession = await login('first-owner', 'fixture-password')
    expect(otherSession.status).toBe(200)
    const { token: otherToken } = await otherSession.json() as { token: string }
    expect((await login('first-owner', 'wrong-password', token)).status).toBe(401)
    expect((await call('/me', 'GET', token)).status).toBe(200)

    const renewed = await login('first-owner', 'fixture-password', token)
    expect(renewed.status).toBe(200)
    const { token: renewedToken } = await renewed.json() as { token: string }
    expect(renewedToken).not.toBe(token)
    expect((await call('/me', 'GET', token)).status).toBe(401)
    expect((await call('/me', 'GET', renewedToken)).status).toBe(200)
    expect((await call('/me', 'GET', otherToken)).status).toBe(200)
    expect((await login('first-owner', 'fixture-password', token)).status).toBe(200)
  } finally {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
    closeDb()
    vi.unstubAllEnvs()
    await rm(root, { recursive: true, force: true })
  }
})
