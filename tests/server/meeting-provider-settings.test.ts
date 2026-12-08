import { once, on } from 'node:events'
import { chmod, mkdir, mkdtemp, readFile, rename, rm, stat, symlink, writeFile } from 'node:fs/promises'
import type { Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import WebSocket from 'ws'
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'

let home: string
let base: string
let server: Server
let closeSockets: () => Promise<void>
let db: typeof import('../../packages/server/src/db')
let auth: string
let delegated: string
let sessions: typeof import('../../packages/server/src/modules/studio/services/login-sessions')
let defaultKeyPath: string
const requests = vi.fn<typeof fetch>()
const sockets = new Set<WebSocket>()
const settings = '/api/studio/models/meeting-transcription'
const consent = '/api/studio/meeting-asr/device-consent'
const status = '/api/studio/meeting-asr/status'
const start = '/api/studio/meeting-asr/start'
const dashScope = 'profile-dashscope-fixture-key'
const miniMax = 'operations-minimax-fixture-key'
const ossSecret = 'operations-oss-fixture-secret'
const operations = 'operations'

function call(path: string, value?: unknown, token = auth, profile?: string, method = value === undefined ? 'GET' : 'PUT', device = false) {
  return fetch(base + path, {
    method,
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json',
      ...(profile ? { 'X-Hermes-Profile': profile } : {}), ...(device ? { 'X-Keli-Device': 'h618' } : {}) },
    body: value === undefined ? undefined : JSON.stringify(value),
  })
}

async function read(response: Promise<Response>, expected = 200) {
  const reply = await response
  expect(reply.status).toBe(expected)
  const body = await reply.text()
  for (const secret of [dashScope, miniMax, ossSecret, 'FixtureOssId']) expect(body).not.toContain(secret)
  return JSON.parse(body).setting
}

const captureStartedAt = Date.now()

function stream(device = false, id = 'meeting-minimax01') {
  const query = new URLSearchParams({ profile: operations })
  if (device) {
    query.set('meetingId', id)
    query.set('startedAt', String(captureStartedAt))
  } else query.set('token', auth)
  const socket = new WebSocket(`${base.replace('http:', 'ws:')}/ws/asr?${query}`, {
    headers: device ? { Authorization: `Bearer ${auth}`, 'X-Keli-Device': 'h618' } : { Origin: base },
  })
  sockets.add(socket)
  socket.once('close', () => sockets.delete(socket))
  const events = on(socket, 'message')
  return {
    socket,
    async next() { return JSON.parse((await events.next()).value[0].toString()) },
    send(payload: object) { socket.send(JSON.stringify(payload)) },
    rejected: new Promise(resolve => socket.once('unexpected-response', (_request, response) => {
      response.resume()
      resolve(response.statusCode)
    })),
  }
}

beforeAll(async () => {
  home = await mkdtemp(join(tmpdir(), 'quant-meeting-provider-settings-'))
  const studio = join(home, 'studio')
  defaultKeyPath = join(studio, 'meeting-settings.key')
  vi.stubEnv('HERMES_WEB_UI_HOME', studio)
  vi.stubEnv('HERMES_HOME', join(home, 'hermes'))
  vi.stubEnv('DASHSCOPE_API_KEY', dashScope)
  for (const key of ['DASHSCOPE_ASR_WS_URL', 'DASHSCOPE_DIARIZE_MODEL', 'DASHSCOPE_ASR_MODEL', 'DASHSCOPE_ASR_LANGUAGE_HINTS',
    'MINIMAX_API_KEY', 'MINIMAX_ASR_MODEL', 'MINIMAX_BASE_URL', 'OSS_BUCKET', 'OSS_ACCESS_KEY_ID', 'OSS_ACCESS_KEY_SECRET',
    'OSS_ENDPOINT', 'OSS_PATH_PREFIX', 'OSS_SECURITY_TOKEN', 'MEETING_ASR_PROVIDER']) vi.stubEnv(key, '')
  await mkdir(join(home, 'hermes', 'profiles', operations), { recursive: true })
  db = await import('../../packages/server/src/db')
  sessions = await import('../../packages/server/src/modules/studio/services/login-sessions')
  const { createHttpApp } = await import('../../packages/server/src/bootstrap/http')
  const { createAccount } = await import('../../packages/server/src/modules/studio/repositories/accounts')
  const { setupMeetingAsrWebSocket } = await import('../../packages/server/src/modules/meetings/asr-websocket')
  const { MeetingLive } = await import('../../packages/server/src/modules/meetings/live')
  const pass = { salt: 'fixture', password_hash: 'fixture', created_at: Date.now() }
  auth = (await sessions.issueLoginSession(createAccount({ ...pass, username: 'meeting-owner' }, 'super_admin', 'active', [], 'default')))!
  delegated = (await sessions.issueLoginSession(createAccount({ ...pass, username: 'meeting-delegate' }, 'admin', 'active', [operations], operations)))!
  const live = new MeetingLive()
  server = createHttpApp('unprivileged-deployment-token', home, undefined, live).listen(0, '127.0.0.1')
  await once(server, 'listening')
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`
  closeSockets = setupMeetingAsrWebSocket([server], undefined, live, undefined, requests)
})

beforeEach(async () => {
  await read(call(settings))
  db.getDb()!.exec('DELETE FROM meeting_provider_settings')
  requests.mockReset()
})

afterEach(() => {
  for (const socket of sockets) {
    socket.on('error', () => {})
    socket.terminate()
  }
})

afterAll(async () => {
  await closeSockets?.()
  if (server?.listening) await new Promise<void>(resolve => server.close(() => resolve()))
  db?.closeDb()
  vi.unstubAllEnvs()
  if (home) await rm(home, { recursive: true, force: true })
})

it('preserves the client contract, masks credentials and applies atomic independent Profile updates', async () => {
  const first = await call(settings)
  expect(first.headers.get('cache-control')).toBe('no-store')
  expect(await read(Promise.resolve(first))).toMatchObject({ saved: false, asrProvider: 'dashscope', dashscopeKeyConfigured: true })
  expect((await call(settings, { minimaxApiKey: miniMax }, delegated)).status).toBe(403)
  expect((await call(settings, { minimaxApiKey: miniMax }, 'unprivileged-deployment-token')).status).toBe(401)
  expect((await call(`${settings}?profile=default`, { minimaxApiKey: miniMax }, auth, operations)).status).toBe(403)
  expect(await read(call(settings, undefined, delegated))).toMatchObject({ saved: false, dashscopeKeyConfigured: false })

  const profileEnv = join(home, 'hermes', 'profiles', operations, '.env')
  await writeFile(profileEnv, 'OSS_SECURITY_TOKEN=expired-sts-fixture-token\n')
  const patches = [
    { dashscopeApiKey: dashScope, asrModel: 'fun-asr', paraformerModel: 'paraformer-realtime-v2', paraformerLanguageHints: 'zh,en' },
    { minimaxApiKey: miniMax, minimaxBaseUrl: 'https://api.minimax.io/v1' },
    { ossBucket: 'operations-bucket', ossEndpoint: 'oss-cn-hangzhou.aliyuncs.com', ossPathPrefix: '/meetings/asr/', ossAccessKeyId: 'FixtureOssId' },
  ]
  await Promise.all(patches.map(patch => read(call(settings, patch, auth, operations))))
  expect(await read(call(settings, undefined, delegated))).toMatchObject({
    saved: true, dashscopeKeyConfigured: true, minimaxKeyConfigured: true, asrModel: 'fun-asr',
    paraformerLanguageHints: 'zh,en', minimaxBaseUrl: 'https://api.minimax.io',
    ossEndpoint: 'https://oss-cn-hangzhou.aliyuncs.com', ossPathPrefix: 'meetings/asr',
    ossAccessKeyIdConfigured: true, ossAccessKeySecretConfigured: false, ossConfigured: false,
  })
  expect(await read(call(settings, { ossAccessKeySecret: ossSecret }, auth, operations))).toMatchObject({ ossConfigured: true })
  expect(await read(call(settings))).toMatchObject({ saved: false, minimaxKeyConfigured: false, ossConfigured: false })
  const { configuredFileProvider } = await import('../../packages/server/src/modules/meetings/file-provider')
  const { meetingOssSettings } = await import('../../packages/server/src/modules/meetings/diarize-provider')
  expect(await configuredFileProvider(operations, { engine: 'minimax', diarize: false })).toBeTypeOf('function')
  expect(await configuredFileProvider(operations, { engine: 'qwen', diarize: false })).toBeTypeOf('function')
  expect(await meetingOssSettings(operations)).toMatchObject({ secret: ossSecret, bucket: 'operations-bucket', securityToken: '' })
  await rm(profileEnv)
  expect((await stat(defaultKeyPath)).mode & 0o777).toBe(0o600)
  db.closeDb()
  const database = await readFile(db.getStoragePath())
  for (const secret of [dashScope, miniMax, ossSecret, 'FixtureOssId']) expect(database.includes(Buffer.from(secret))).toBe(false)
  expect(await read(call(settings, undefined, delegated))).toMatchObject({ saved: true, ossConfigured: true })

  expect(await read(call(settings, { dashscopeApiKey: '' }))).toMatchObject({ saved: true, dashscopeKeyConfigured: false })
  expect(await read(call(settings, { minimaxApiKey: '' }, auth, operations))).toMatchObject({ dashscopeKeyConfigured: true, minimaxKeyConfigured: false })
  expect(await configuredFileProvider(operations, { engine: 'minimax', diarize: false })).toBeUndefined()
})

it('imports browser settings once without overwriting a deployment key or a saved setting', async () => {
  const { meetingEnvironment } = await import('../../packages/server/src/modules/meetings/asr-settings')
  await read(call(settings, { migrateLegacy: true, dashscopeApiKey: 'legacy-key', minimaxApiKey: miniMax }))
  const environment = await meetingEnvironment('default')
  expect(environment('DASHSCOPE_API_KEY')).toBe(dashScope)
  expect(environment('MINIMAX_API_KEY')).toBe(miniMax)
  const second = await read(call(settings, { migrateLegacy: true, dashscopeApiKey: '', minimaxApiKey: 'stale-key' }))
  expect(second).toMatchObject({ saved: true, dashscopeKeyConfigured: true, minimaxKeyConfigured: true })
  expect((await meetingEnvironment('default'))('MINIMAX_API_KEY')).toBe(miniMax)
})

it('rolls back invalid changes and only exposes validated endpoints', async () => {
  await read(call(settings, { minimaxApiKey: miniMax }))
  const invalid = [
    [], { migrateLegacy: 'true' }, { provider: 'minimax' }, { asrModel: 'unknown' }, { asrProvider: 'other' },
    { ossEndpoint: 'https://oss-cn-hangzhou.aliyuncs.com.invalid' },
    { ossEndpoint: 'https://oss-cn-hangzhou.aliyuncs.com/#secret' }, { ossBucket: 'UPPERCASE' },
    { ossAccessKeyId: '***' }, { ossAccessKeySecret: 'white space' }, { ossPathPrefix: '../private' },
    { paraformerWsUrl: 'wss://dashboard.invalid/api-ws/v1/inference' },
    { paraformerLanguageHints: '中文' }, { paraformerLanguageHints: Array(13).fill('en').join(',') },
    { minimaxBaseUrl: 'https://user:password@api.minimax.cn' }, { minimaxAsrModel: 'unknown' },
    { dashscopeApiKey: 'invalid\nkey' }, { minimaxApiKey: 'a'.repeat(513) }, { minimaxBaseUrl: 42 },
  ]
  for (const patch of invalid) {
    const reply = await call(settings, patch)
    expect(reply.status, JSON.stringify(patch)).toBe(400)
    expect(await reply.text()).not.toContain('user:password')
  }
  expect(await read(call(settings))).toMatchObject({ saved: true, minimaxKeyConfigured: true, ossConfigured: false })
  const env = join(home, 'hermes', 'profiles', operations, '.env')
  await writeFile(env, 'OSS_ENDPOINT=https://user:password@oss-cn-beijing.aliyuncs.com\nMINIMAX_BASE_URL=https://user:password@api.minimax.cn\n')
  try {
    expect(await read(call(settings, undefined, delegated))).toMatchObject({ minimaxBaseUrl: '', ossEndpoint: '', ossConfigured: false })
  } finally {
    await rm(env)
  }
})

it('fails closed on a missing or malformed local encryption key and when ciphertext is moved between profiles', async () => {
  await read(call(settings, { minimaxApiKey: miniMax }))
  const backup = `${defaultKeyPath}.saved`
  await rename(defaultKeyPath, backup)
  try {
    await read(call(settings), 503)
    await read(call(settings, { minimaxApiKey: '' }), 503)
    await read(call(settings, { minimaxApiKey: miniMax }, auth, operations), 503)
    await symlink(backup, defaultKeyPath)
    await read(call(settings), 503)
    await read(call(settings, { minimaxApiKey: miniMax }, auth, operations), 503)
    await rm(defaultKeyPath)
    await writeFile(defaultKeyPath, Buffer.alloc(31), { mode: 0o600 })
    await read(call(settings), 503)
    await rm(defaultKeyPath)
  } finally {
    await rename(backup, defaultKeyPath)
  }
  await chmod(defaultKeyPath, 0o644)
  try { await read(call(settings), 503) } finally { await chmod(defaultKeyPath, 0o600) }
  db.getDb()!.exec("UPDATE meeting_provider_settings SET profile = 'operations' WHERE profile = 'default'")
  await read(call(settings, undefined, delegated), 503)
})

it('rejects writes when the existing key is malformed before the first settings row', async () => {
  await read(call(settings, { minimaxApiKey: miniMax }))
  db.getDb()!.exec('DELETE FROM meeting_provider_settings')
  const backup = `${defaultKeyPath}.saved`
  await rename(defaultKeyPath, backup)
  try {
    await writeFile(defaultKeyPath, Buffer.alloc(31), { mode: 0o600 })
    await read(call(settings, { minimaxApiKey: miniMax }), 503)
    expect((await stat(defaultKeyPath)).size).toBe(31)
    expect(await read(call(settings))).toMatchObject({ saved: false })
  } finally {
    await rename(backup, defaultKeyPath)
  }
})

it('reports unavailable settings when SQLite is unavailable', async () => {
  const { storedMeetingSettings } = await import('../../packages/server/src/modules/meetings/settings-store')
  const stub = vi.spyOn(db, 'getDb').mockReturnValueOnce(null)
  try {
    expect(() => storedMeetingSettings('default')).toThrow('Meeting settings require SQLite')
  } finally {
    stub.mockRestore()
  }
})

it('streams MiniMax segments and tail audio with timestamps, validates native consent and revokes on config changes', async () => {
  await read(call(settings, { asrProvider: 'minimax', dashscopeApiKey: dashScope }, auth, operations))
  const args = [auth, operations] as const
  const opts = (path: string, body: object = {}) => call(path, body, ...args, 'POST', true)
  const missing = await call(status, undefined, ...args)
  expect(await missing.json()).toMatchObject({ isRunning: false, error: 'MiniMax is not configured for this Profile' })
  expect(await stream().rejected).toBe(503)
  await call(consent, { provider: 'dashscope', granted: true }, ...args)
  expect((await opts(start)).status).toBe(403)
  expect(await stream(true).rejected).toBe(403)

  await read(call(settings, { minimaxApiKey: miniMax }, ...args))
  await call(consent, { provider: 'minimax', granted: true }, ...args)
  expect((await opts(start)).status).toBe(200)
  expect(await (await call(status, undefined, ...args)).json()).toMatchObject({ isRunning: true })
  requests.mockImplementation(async (url, options) => {
    expect(String(url)).toBe('https://api.minimax.cn/v1/speech_to_text')
    expect(options?.headers).toMatchObject({ Authorization: `Bearer ${miniMax}` })
    const file = (options?.body as FormData).get('file') as File
    expect(file.name).toBe('meeting.wav')
    const wav = Buffer.from(await file.arrayBuffer())
    expect(wav.toString('ascii', 0, 4)).toBe('RIFF')
    expect(wav.readUInt32LE(24)).toBe(16_000)
    const duration = (wav.length - 44) / 32_000
    return Response.json({ duration, segments: [{ start: 0.01, end: duration, text: '本机夹具字幕' }] })
  })
  const first = stream(true)
  expect(await first.next()).toMatchObject({ type: 'ready', provider: 'minimax' })
  first.send({ type: 'start' })
  expect(await first.next()).toEqual({ type: 'started' })
  first.send({ type: 'capture_offset', offsetMs: 500 })
  for (let index = 0; index < 10; index++) first.socket.send(Buffer.alloc(32_000))
  expect(await first.next()).toMatchObject({ type: 'final', text: '本机夹具字幕', begin_time: 10, end_time: 10_000 })
  const finished = once(first.socket, 'close')
  first.socket.send(Buffer.alloc(3200))
  first.send({ type: 'stop' })
  expect(await first.next()).toMatchObject({ type: 'final', begin_time: 10_010, end_time: 10_100 })
  expect(await first.next()).toEqual({ type: 'stopped' })
  expect((await finished)[0]).toBe(1000)
  expect(requests).toHaveBeenCalledTimes(2)

  const browser = stream()
  expect(await browser.next()).toMatchObject({ type: 'ready', provider: 'minimax' })
  browser.send({ type: 'start', sample_rate: 16000 })
  expect(await browser.next()).toEqual({ type: 'started' })
  browser.socket.send(Buffer.alloc(3200))
  browser.send({ type: 'stop' })
  expect(await browser.next()).toMatchObject({ type: 'final', begin_time: 10, end_time: 100 })
  expect(await browser.next()).toEqual({ type: 'stopped' })

  const duplicateOffset = stream(true, 'meeting-minimax02')
  expect(await duplicateOffset.next()).toMatchObject({ type: 'ready' })
  duplicateOffset.send({ type: 'start' })
  expect(await duplicateOffset.next()).toEqual({ type: 'started' })
  duplicateOffset.send({ type: 'capture_offset', offsetMs: 300 })
  duplicateOffset.send({ type: 'capture_offset', offsetMs: 500 })
  expect(await duplicateOffset.next()).toMatchObject({ type: 'error', message: 'Invalid capture offset' })

  const next = stream(true)
  expect(await next.next()).toMatchObject({ type: 'ready', provider: 'minimax' })
  const closed = once(next.socket, 'close')
  await read(call(settings, { asrProvider: 'dashscope' }, ...args))
  expect((await closed)[0]).toBe(1006)
  expect(await stream(true).rejected).toBe(403)
})
