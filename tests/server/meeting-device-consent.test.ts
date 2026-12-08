import { once } from 'node:events'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import type { Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'

const consentRoute = '/api/studio/meeting-asr/device-consent'
const storageRoute = '/api/studio/meeting-storage'
let home: string
let server: Server
let base: string
let first: string
let second: string
let owner: string
let closeDb: () => void

function meetingRequest(path: string, method: string, token?: string, profile?: string, update?: unknown) {
  const headers = new Headers()
  if (token) headers.set('Authorization', `Bearer ${token}`)
  if (profile) headers.set('X-Hermes-Profile', profile)
  if (update !== undefined) headers.set('Content-Type', 'application/json')
  return fetch(base + path, {
    headers,
    method,
    body: update === undefined ? undefined : JSON.stringify(update),
  })
}

function request(token?: string, profile?: string, update?: unknown, query = '') {
  return meetingRequest(consentRoute + query, update === undefined ? 'GET' : 'PUT', token, profile, update)
}

beforeAll(async () => {
  home = await mkdtemp(join(tmpdir(), 'quant-meeting-consent-'))
  vi.stubEnv('HERMES_WEB_UI_HOME', join(home, 'studio'))
  vi.stubEnv('HERMES_HOME', join(home, 'hermes'))
  await mkdir(join(home, 'hermes', 'profiles', 'operations'), { recursive: true })
  const { createHttpApp } = await import('../../packages/server/src/bootstrap/http')
  const { createAccount } = await import('../../packages/server/src/modules/studio/repositories/accounts')
  const { issueLoginSession } = await import('../../packages/server/src/modules/studio/services/login-sessions')
  ;({ closeDb } = await import('../../packages/server/src/db'))
  server = createHttpApp('test-deployment-token', home).listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Missing test listener')
  base = `http://127.0.0.1:${address.port}`

  for (const [method, path] of [
    ['GET', consentRoute], ['PUT', consentRoute], ['GET', storageRoute],
    ['GET', `${storageRoute}/fixture-abc`], ['PUT', `${storageRoute}/fixture-abc`], ['DELETE', `${storageRoute}/fixture-abc`],
  ]) {
    const bootstrap = await meetingRequest(path, method, 'test-deployment-token', 'default')
    expect(bootstrap.status).toBe(401)
    await bootstrap.body?.cancel()
  }

  const credentials = { salt: 'fixture', password_hash: 'fixture', created_at: Date.now() }
  first = (await issueLoginSession(createAccount({ ...credentials, username: 'first' }, 'admin', 'active', ['default'], 'default')))!
  second = (await issueLoginSession(createAccount({ ...credentials, username: 'second' }, 'admin', 'active', ['default'], 'default')))!
  owner = (await issueLoginSession(createAccount({ ...credentials, username: 'owner' }, 'super_admin', 'active', [], 'default')))!
})

afterAll(async () => {
  if (server?.listening) await new Promise<void>(resolve => server.close(() => resolve()))
  closeDb?.()
  vi.unstubAllEnvs()
  if (home) await rm(home, { recursive: true, force: true })
})

it('requires a login and separates consent by account and profile', async () => {
  expect((await request()).status).toBe(401)
  const initial = await request(first)
  expect(initial.status).toBe(200)
  expect(initial.headers.get('cache-control')).toBe('no-store')
  expect(await initial.json()).toEqual({ profile: 'default', provider: 'dashscope', granted: false })
  const grant = await request(first, 'default', { provider: 'minimax', granted: true })
  expect(grant.status).toBe(200)
  expect(await grant.json()).toEqual({ profile: 'default', provider: 'minimax', granted: true })
  closeDb()
  expect(await (await request(first)).json()).toEqual({ profile: 'default', provider: 'minimax', granted: true })
  expect(await (await request(second)).json()).toEqual({ profile: 'default', provider: 'dashscope', granted: false })
  expect(await (await request(owner)).json()).toEqual({ profile: 'default', provider: 'dashscope', granted: false })
  expect((await request(first, 'operations')).status).toBe(403)
  const otherProfile = await request(owner, undefined, { provider: 'minimax', granted: true }, '?profile=operations')
  expect(await otherProfile.json()).toEqual({ profile: 'operations', provider: 'minimax', granted: true })
  expect(await (await request(owner)).json()).toEqual({ profile: 'default', provider: 'dashscope', granted: false })
})

it('rejects conflicting selectors and invalid consent updates', async () => {
  expect((await request(owner, 'default', undefined, '?profile=operations')).status).toBe(403)
  expect((await request(owner, 'default', undefined, '?profile=default&profile=operations')).status).toBe(403)
  for (const payload of [null, {}, { provider: 'unknown', granted: true }, { provider: 'dashscope', granted: 'true' }]) {
    expect((await request(first, 'default', payload)).status).toBe(400)
  }
  const withBodyProfile = await request(second, undefined, { provider: 'dashscope', granted: false, profile: 'operations' })
  expect(await withBodyProfile.json()).toEqual({ profile: 'default', provider: 'dashscope', granted: false })
})

it('persists revoke and replaces the selected provider only with explicit consent', async () => {
  await request(first, 'default', { provider: 'minimax', granted: true })
  const revoke = await request(first, 'default', { provider: 'minimax', granted: false })
  expect(await revoke.json()).toEqual({ profile: 'default', provider: 'minimax', granted: false })
  const switched = await request(first, 'default', { provider: 'dashscope', granted: false })
  expect(await switched.json()).toEqual({ profile: 'default', provider: 'dashscope', granted: false })
  closeDb()
  expect(await (await request(first)).json()).toEqual({ profile: 'default', provider: 'dashscope', granted: false })
})

it('stores, lists and deletes metadata only within the logged-in account and profile', async () => {
  const id = 'fixture-abc'
  const path = `${storageRoute}/${id}`
  const data = { id, title: '测试会议', profile: 'operations', metadata: { duration: 12 }, markers: [] }
  expect(await (await meetingRequest(storageRoute, 'GET', first)).json()).toEqual({ meetings: [] })
  for (let attempt = 0; attempt < 2; attempt++) {
    const saved = await meetingRequest(path, 'PUT', first, undefined, data)
    expect(saved.status).toBe(200)
    expect(await saved.json()).toEqual({ success: true })
  }
  closeDb()
  const stored = await meetingRequest(path, 'GET', first)
  expect(stored.headers.get('cache-control')).toBe('no-store')
  expect(await stored.json()).toEqual(data)
  expect(await (await meetingRequest(storageRoute, 'GET', first)).json()).toEqual({ meetings: [id] })
  expect(await (await meetingRequest(storageRoute, 'GET', second)).json()).toEqual({ meetings: [] })
  expect((await meetingRequest(path, 'GET', second)).status).toBe(404)
  expect((await meetingRequest(path, 'GET', owner)).status).toBe(404)
  expect((await meetingRequest(path, 'GET', first, 'operations')).status).toBe(403)

  expect((await meetingRequest(path, 'PUT', owner, 'operations', { title: '另一场会议' })).status).toBe(200)
  expect(await (await meetingRequest(path, 'GET', owner, 'operations')).json()).toEqual({ id, title: '另一场会议' })
  expect(await (await meetingRequest(storageRoute, 'GET', owner)).json()).toEqual({ meetings: [] })
  expect((await meetingRequest(path, 'PUT', second, 'default', { title: '同名编号' })).status).toBe(200)
  expect((await meetingRequest(path, 'PUT', second, 'default', { title: '更新标题' })).status).toBe(200)
  for (let attempt = 0; attempt < 2; attempt++) {
    expect(await (await meetingRequest(path, 'DELETE', first)).json()).toEqual({ success: true })
  }
  expect(await (await meetingRequest(storageRoute, 'GET', first)).json()).toEqual({ meetings: [] })
  expect((await meetingRequest(path, 'GET', first)).status).toBe(404)
  expect(await (await meetingRequest(path, 'GET', second)).json()).toEqual({ id, title: '更新标题' })
})

it('validates storage IDs, profile selection and metadata body', async () => {
  const path = `${storageRoute}/fixture-abc`
  expect((await meetingRequest(storageRoute, 'GET')).status).toBe(401)
  expect((await meetingRequest(`${path}?profile=operations`, 'GET', owner, 'default')).status).toBe(403)
  expect((await meetingRequest(`${storageRoute}/bad%20id`, 'GET', first)).status).toBe(400)
  for (const payload of [[], { id: 'other-meeting' }]) {
    expect((await meetingRequest(path, 'PUT', first, 'default', payload)).status).toBe(400)
  }
  expect((await meetingRequest(path, 'PUT', first, 'default')).status).toBe(400)
  expect(await (await meetingRequest(storageRoute, 'GET', first)).json()).toEqual({ meetings: [] })
})

it('fails closed when the meeting database is unavailable', async () => {
  const database = await import('../../packages/server/src/db')
  const { readDeviceConsent, writeDeviceConsent } = await import('../../packages/server/src/modules/meetings/device-consent')
  const { listMeetingIds, storeMeeting } = await import('../../packages/server/src/modules/meetings/metadata')
  const { deviceAudioSize } = await import('../../packages/server/src/modules/meetings/device-archive')
  const unavailable = vi.spyOn(database, 'getDb').mockReturnValue(null)
  try {
    expect(() => readDeviceConsent(1, 'default')).toThrow('requires SQLite')
    expect(() => writeDeviceConsent(1, 'default', 'dashscope', true)).toThrow('requires SQLite')
    expect(() => listMeetingIds(1, 'default')).toThrow('requires SQLite')
    expect(() => storeMeeting(1, 'default', 'fixture', {})).toThrow('requires SQLite')
    expect(() => deviceAudioSize({ userId: 1, profile: 'default' }, 'fixture')).toThrow('requires SQLite')
  } finally {
    unavailable.mockRestore()
  }
})
