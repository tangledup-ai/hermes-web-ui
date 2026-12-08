import { once, on } from 'node:events'
import { createHash } from 'node:crypto'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import type { Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import WebSocket, { WebSocketServer, type RawData } from 'ws'
import { Server as SocketServer } from 'socket.io'
import { io, type Socket } from 'socket.io-client'
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest'

let home: string
let server: Server
let upstream: WebSocketServer
let socketServer: SocketServer
let base: string
let token: string
let other: string
let closeAsr: () => Promise<void>
let closeDb: () => void
let upstreamAuthorization: string | undefined
let upstreamLanguageHints: string[] | undefined
let upstreamFault: 'reject' | 'finish' | 'wrong-task' | 'early-result' | 'disconnect' | 'duplicate' | undefined
let rejectUpstreamConnection = false
const clients = new Set<WebSocket>()
const viewers = new Set<Socket>()
const consent = '/api/studio/meeting-asr/device-consent'

function connect(query: Record<string, string> | URLSearchParams = { token }, origin = base, authorization?: string, path = '/ws/asr', device = false,
  protocols: string[] = [],
) {
  const headers = { ...(origin ? { Origin: origin } : {}), ...(authorization ? { Authorization: authorization } : {}),
    ...(device ? { 'X-Keli-Device': 'h618', 'X-Hermes-Profile': 'default' } : {}) }
  const client = new WebSocket(`${base.replace(/^http/, 'ws')}${path}?${new URLSearchParams(query)}`, protocols, { headers })
  clients.add(client)
  client.once('close', () => clients.delete(client))
  return client
}

function viewer(account = token, profile = 'default', origin = base) {
  const socket = io(`${base}/meeting-live`, { forceNew: true, reconnection: false, transports: ['websocket'],
    autoConnect: false, auth: { token: account, profile }, extraHeaders: { Origin: origin } })
  viewers.add(socket)
  const events: unknown[] = []
  socket.on('session', event => events.push(event))
  const snapshot = new Promise((resolve, reject) => {
    socket.once('sessions', resolve)
    socket.once('connect_error', reject)
  })
  socket.connect()
  return { socket, snapshot, events }
}

async function expectRejected(client: WebSocket, status: number) {
  const response = await new Promise<number | undefined>((resolve, reject) => {
    client.once('open', () => reject(new Error('Upgrade was accepted')))
    client.once('error', reject)
    client.once('unexpected-response', (_request, reply) => {
      reply.resume()
      resolve(reply.statusCode)
    })
  })
  expect(response).toBe(status)
}

async function exchange(client: WebSocket) {
  const events = on(client, 'message')
  const next = async () => {
    const { value } = await events.next()
    return JSON.parse((value[0] as RawData).toString())
  }
  expect(await next()).toMatchObject({ type: 'ready', provider: 'dashscope', session_id: expect.any(String) })
  return next
}

it('uses the browser meeting subprotocol without reflecting the credential or accepting ambiguous authentication', async () => {
  const protocol = 'quant-meeting-asr'
  const credential = `quant.jwt.${token}`
  const browser = (offer: string[], query = {}, origin = base, auth?: string, device = false) =>
    connect(query, origin, auth, '/ws/asr', device, offer)
  await Promise.all([
    browser([protocol]), browser([credential]), browser([credential, protocol]), browser([protocol, 'invalid']),
    browser([protocol, credential, 'invalid']), browser([protocol, 'quant.jwt.not-a-session']),
    browser([protocol, credential], { token }), browser([protocol, credential], {}, base, `Bearer ${token}`),
    browser([protocol, credential], {}, ''), browser([protocol, credential], {}, base, undefined, true),
  ].map(socket => expectRejected(socket, 401)))
  await expectRejected(browser([protocol, credential], {}, 'https://unrelated.example'), 403)
  const socket = browser([protocol, credential], { profile: 'default' })
  const next = await exchange(socket)
  expect(socket.protocol).toBe(protocol)
  socket.send(JSON.stringify({ type: 'start', sample_rate: 16_000 }))
  socket.send(Buffer.alloc(3200))
  expect(await next()).toEqual({ type: 'started' })
  expect(await next()).toMatchObject({ type: 'partial' })
  socket.send(JSON.stringify({ type: 'stop' }))
  expect(await next()).toMatchObject({ type: 'final' })
  expect(await next()).toEqual({ type: 'stopped' })
  const legacy = browser(['legacy-asr'], { token })
  await exchange(legacy)
  expect(legacy.protocol).toBe('legacy-asr')
  legacy.close()
})

function request(path: string, bearer = token, options: RequestInit = {}) {
  return fetch(base + path, {
    ...options,
    headers: { Authorization: `Bearer ${bearer}`, 'Content-Type': 'application/json', ...options.headers },
  })
}

async function saveConsent(granted: boolean, provider = 'dashscope') {
  const reply = await request(consent, token, { method: 'PUT', body: JSON.stringify({ granted, provider }) })
  expect(reply.status).toBe(200)
  expect(await reply.json()).toMatchObject({ granted, provider })
}

beforeAll(async () => {
  home = await mkdtemp(join(tmpdir(), 'quant-meeting-asr-'))
  vi.stubEnv('HERMES_WEB_UI_HOME', join(home, 'studio'))
  vi.stubEnv('HERMES_HOME', join(home, 'hermes'))
  vi.stubEnv('DASHSCOPE_API_KEY', 'fixture-dashscope')
  vi.stubEnv('DASHSCOPE_ASR_MODEL', '')
  vi.stubEnv('DASHSCOPE_ASR_WS_URL', '')
  vi.stubEnv('MEETING_REPORT_MODEL', '')
  const profile = join(home, 'hermes', 'profiles', 'operations')
  await mkdir(profile, { recursive: true })

  upstream = new WebSocketServer({ host: '127.0.0.1', port: 0 })
  await once(upstream, 'listening')
  const upstreamUrl = new URL(`ws://127.0.0.1:${(upstream.address() as { port: number }).port}`)
  upstream.on('connection', (socket, request) => {
    upstreamAuthorization = request.headers.authorization
    const fault = upstreamFault
    let taskId = ''
    let audioBytes = 0
    const event = (name: string, payload = {}) => socket.send(JSON.stringify({
      header: { task_id: taskId, event: name }, payload,
    }))
    socket.on('message', (data, binary) => {
      if (binary) {
        audioBytes += (data as Buffer).length
        event('result-generated', { output: { sentence: { heartbeat: true, text: 'heartbeat' } } })
        event('result-generated', { output: { sentence: { text: '草稿', sentence_end: false, begin_time: 0 } } })
        return
      }
      const command = JSON.parse(data.toString())
      if (command.header.action === 'run-task') {
        taskId = command.header.task_id
        upstreamLanguageHints = command.payload.parameters.language_hints
        if (fault === 'reject') return event('task-failed')
        if (fault === 'finish') return event('task-finished')
        if (fault === 'early-result') return event('result-generated')
        if (fault === 'disconnect') return socket.terminate()
        if (fault === 'wrong-task') {
          taskId = 'mismatched-task'
          return event('task-started')
        }
        if (command.payload.parameters.format !== 'pcm' || command.payload.parameters.sample_rate !== 16000 ||
            command.payload.model !== 'paraformer-realtime-v2') return event('task-failed')
        setTimeout(() => {
          if (socket.readyState !== WebSocket.OPEN) return
          event('task-started')
          if (fault === 'duplicate') event('task-started')
        }, 35)
      } else {
        if (!audioBytes || command.header.action !== 'finish-task' || command.header.task_id !== taskId) return event('task-failed')
        event('result-generated', { output: { sentence: { text: '最终字幕', sentence_end: true, begin_time: 0, end_time: audioBytes / 32 } } })
        event('task-finished')
      }
    })
  })

  const { createHttpApp } = await import('../../packages/server/src/bootstrap/http')
  const { setupMeetingAsrWebSocket } = await import('../../packages/server/src/modules/meetings/asr-websocket')
  const { MeetingLive, registerMeetingLiveSocket } = await import('../../packages/server/src/modules/meetings/live')
  const { openDashscope } = await import('../../packages/server/src/modules/meetings/asr-session')
  const { createAccount } = await import('../../packages/server/src/modules/studio/repositories/accounts')
  const { issueLoginSession } = await import('../../packages/server/src/modules/studio/services/login-sessions')
  ;({ closeDb } = await import('../../packages/server/src/db'))
  const live = new MeetingLive()
  server = createHttpApp('fixture-bootstrap', home, undefined, live).listen(0, '127.0.0.1')
  await once(server, 'listening')
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`
  closeAsr = setupMeetingAsrWebSocket([server], settings => {
    if (rejectUpstreamConnection) throw new Error('Synthetic connection setup failure')
    return openDashscope({ ...settings, url: upstreamUrl })
  }, live)
  socketServer = new SocketServer(server, { destroyUpgrade: false })
  registerMeetingLiveSocket(socketServer, live)
  server.on('upgrade', (request, socket) => {
    if (request.url?.startsWith('/unregistered?')) socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n')
  })
  const credentials = { salt: 'fixture', password_hash: 'fixture', created_at: Date.now() }
  token = (await issueLoginSession(createAccount({ ...credentials, username: 'meeting' }, 'admin', 'active', ['default', 'operations'], 'default')))!
  other = (await issueLoginSession(createAccount({ ...credentials, username: 'other' }, 'admin', 'active', ['default', 'operations'], 'operations')))!
})

afterEach(async () => {
  upstreamFault = undefined
  rejectUpstreamConnection = false
  for (const viewer of viewers) viewer.disconnect()
  viewers.clear()
  const closed = [...clients].map(client => {
    client.once('error', () => {})
    const closed = new Promise<void>(resolve => client.once('close', () => resolve()))
    client.terminate()
    return closed
  })
  await Promise.all(closed)
})

afterAll(async () => {
  await closeAsr?.()
  if (upstream) await new Promise<void>(resolve => upstream.close(() => resolve()))
  await socketServer?.close()
  if (server?.listening) await new Promise<void>(resolve => server.close(() => resolve()))
  closeDb?.()
  vi.unstubAllEnvs()
  if (home) await rm(home, { recursive: true, force: true })
})

it('starts from the existing HTTP and WebSocket contract and drains the final result after stop', async () => {
  const status = await request('/api/studio/meeting-asr/status')
  expect(await status.json()).toMatchObject({ isRunning: true, error: null })
  const started = await request('/api/studio/meeting-asr/start', token, { method: 'POST', body: '{}' })
  expect(await started.json()).toMatchObject({ status: 'already_running', isRunning: true })
  const settings = await request('/api/studio/models/meeting-transcription')
  const info = await settings.text()
  expect(JSON.parse(info).setting).toMatchObject({ asrProvider: 'dashscope', dashscopeKeyConfigured: true })
  expect(info).not.toContain('fixture-dashscope')

  const client = connect()
  const next = await exchange(client)
  client.send(JSON.stringify({ type: 'start' }))
  client.send(Buffer.alloc(3200))
  expect(await next()).toEqual({ type: 'started' })
  expect(await next()).toMatchObject({ type: 'partial', text: '草稿' })
  client.send(Buffer.alloc(3200))
  expect(await next()).toMatchObject({ type: 'partial', text: '草稿' })
  client.send(JSON.stringify({ type: 'stop' }))
  expect(await next()).toEqual({ type: 'final', text: '最终字幕', begin_time: 0, end_time: 200 })
  expect(await next()).toEqual({ type: 'stopped' })
  expect(await once(client, 'close')).toEqual([1000, Buffer.alloc(0)])
  expect(upstreamAuthorization).toBe('Bearer fixture-dashscope')
})

it('sends valid Profile language hints in the DashScope upstream payload', async () => {
  const env = join(home, 'hermes', 'profiles', 'operations', '.env')
  await writeFile(env, 'DASHSCOPE_API_KEY=fixture-language\nDASHSCOPE_ASR_LANGUAGE_HINTS=zh,en\n')
  try {
    const client = connect({ token: other })
    const next = await exchange(client)
    client.send(JSON.stringify({ type: 'start' }))
    expect(await next()).toEqual({ type: 'started' })
    expect(upstreamLanguageHints).toEqual(['zh', 'en'])
  } finally {
    await rm(env)
  }
})

it('supports stopping during provider startup and connecting again with a fresh task', async () => {
  const original = connect()
  const next = await exchange(original)
  original.send(JSON.stringify({ type: 'start' }))
  original.send(Buffer.alloc(3200))
  original.send(JSON.stringify({ type: 'stop' }))
  original.send(Buffer.alloc(3200))
  for (const type of ['started', 'partial', 'final', 'stopped']) expect(await next()).toMatchObject({ type })

  const fresh = connect()
  const nextFresh = await exchange(fresh)
  fresh.send(JSON.stringify({ type: 'stop' }))
  expect(await nextFresh()).toEqual({ type: 'stopped' })
})

it('requires login, a permitted Origin, a matching Profile and usable provider configuration', async () => {
  await expectRejected(connect({ token }, base, undefined, '/unregistered'), 404)
  await expectRejected(connect({}), 401)
  await expectRejected(connect({ token: 'fixture-bootstrap' }), 401)
  await expectRejected(connect({ token }, 'https://other.example'), 403)
  await expectRejected(connect({ token, profile: 'restricted' }), 403)
  await expectRejected(connect({ token }, base, `Bearer ${token}`), 401)
  await expectRejected(connect(new URLSearchParams(`token=${token}&profile=default&profile=operations`)), 400)
  await expectRejected(connect({ token: other }), 503)
  const missing = await request('/api/studio/meeting-asr/start', other, { method: 'POST', body: '{}' })
  expect(missing.status).toBe(503)
  const arbitrary = await request('/api/studio/meeting-asr/start', token, { method: 'POST', body: '{"asrProvider":"minimax"}' })
  expect(arbitrary.status).toBe(400)
  expect((await request('/api/studio/meeting-asr/start', token, { method: 'POST', body: '[]' })).status).toBe(400)

  const conflictingScope: RequestInit = { headers: { 'X-Hermes-Profile': 'default' } }
  for (const path of ['/api/studio/meeting-asr/status', '/api/studio/models/meeting-transcription']) {
    expect((await request(`${path}?profile=operations`, token, conflictingScope)).status).toBe(403)
  }
  expect((await request('/api/studio/meeting-asr/start?profile=operations', token, { ...conflictingScope, method: 'POST' })).status).toBe(403)
  const env = join(home, 'hermes', 'profiles', 'operations', '.env')
  await writeFile(env, 'DASHSCOPE_API_KEY=fixture-other\nDASHSCOPE_ASR_WS_URL=wss://other.example/api-ws/v1/inference\n')
  try {
    await expectRejected(connect({ token: other }), 503)
    expect((await request('/api/studio/models/meeting-transcription', other)).status).toBe(503)
    expect(await (await request('/api/studio/meeting-asr/status', other)).json()).toMatchObject({ isRunning: false, error: 'Invalid DashScope configuration for this Profile' })
  } finally {
    await rm(env)
  }
  await mkdir(env)
  try {
    await expectRejected(connect({ token: other }), 503)
  } finally {
    await rm(env, { recursive: true })
  }
})

it('uses the selected Profile credentials without borrowing the default deployment key', async () => {
  const env = join(home, 'hermes', 'profiles', 'operations', '.env')
  await writeFile(env, 'DASHSCOPE_API_KEY="another-fixture-key"\n')
  try {
    const client = connect({ token: other })
    const next = await exchange(client)
    client.send(JSON.stringify({ type: 'start' }))
    expect(await next()).toEqual({ type: 'started' })
    expect(upstreamAuthorization).toBe('Bearer another-fixture-key')
  } finally {
    await rm(env)
  }
})

it('closes cleanly on provider rejection, wrong task, unexpected output or disconnect', async () => {
  const failures = [
    ['reject', 'Transcription provider rejected the task'],
    ['finish', 'Transcription provider stopped unexpectedly'],
    ['wrong-task', 'Invalid transcription provider response'],
    ['early-result', 'Unexpected transcription provider response'],
    ['disconnect', 'Transcription provider disconnected'],
  ] as const
  for (const [fault, message] of failures) {
    upstreamFault = fault
    const client = connect()
    const next = await exchange(client)
    client.send(JSON.stringify({ type: 'start' }))
    expect(await next()).toEqual({ type: 'error', message })
    expect((await once(client, 'close'))[0]).toBe(1011)
  }
  upstreamFault = 'duplicate'
  const duplicate = connect()
  const nextDuplicate = await exchange(duplicate)
  duplicate.send(JSON.stringify({ type: 'start' }))
  expect(await nextDuplicate()).toEqual({ type: 'started' })
  expect(await nextDuplicate()).toMatchObject({ type: 'error', message: 'Unexpected transcription provider response' })

  rejectUpstreamConnection = true
  const failed = connect()
  const nextFailed = await exchange(failed)
  failed.send(JSON.stringify({ type: 'start' }))
  expect(await nextFailed()).toMatchObject({ type: 'error', message: 'Could not connect to the transcription provider' })
})

it('requires matching native consent and closes a live stream when consent is revoked', async () => {
  const native = () => connect({ profile: 'default' }, '', `Bearer ${token}`)
  await expectRejected(native(), 403)
  await saveConsent(true, 'minimax')
  await expectRejected(native(), 403)
  await saveConsent(true)
  const device = native()
  const next = await exchange(device)
  device.send(JSON.stringify({ type: 'start' }))
  expect(await next()).toEqual({ type: 'started' })
  const disconnected = once(device, 'close')
  await saveConsent(false)
  expect((await disconnected)[0]).toBe(1006)
  await expectRejected(native(), 403)
})

// A self-contained 100 ms silent Opus file encoded by FFmpeg in a seekable WebM container.
const webm = Buffer.from('GkXfo59ChoEBQveBAULygQRC84EIQoKEd2VibUKHgQRChYECGFOAZwEAAAAAAAIhEU2bdLpNu4tTq4QVSalmU6yBoU27i1OrhBZUrmtTrIHYTbuMU6uEElTDZ1OsggFCTbuMU6uEHFO7a1OsggIL7AEAAAAAAABZAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAVSalmsirXsYMPQkBNgI1MYXZmNjAuMTYuMTAwV0GNTGF2ZjYwLjE2LjEwMESJiEBbAAAAAAAAFlSua+WuAQAAAAAAAFzXgQFzxYjsImJI0S4rNJyBACK1nIN1bmSIgQCGhkFfT1BVU1aqg2MuoFa7hATEtACDgQLhkZ+BAbWIQM9AAAAAAABiZIEQY6KTT3B1c0hlYWQBATgBgD4AAAAAABJUw2f9c3OgY8CAZ8iaRaOHRU5DT0RFUkSHjUxhdmY2MC4xNi4xMDBzc9djwItjxYjsImJI0S4rNGfIokWjh0VOQ09ERVJEh5VMYXZjNjAuMzEuMTAyIGxpYm9wdXNnyKFFo4hEVVJBVElPTkSHkzAwOjAwOjAwLjEwODAwMDAwMAAfQ7Z1wueBAKOHgQAAgLj//qOHgQAVgLj//qOHgQApgLj//qOHgQA9gLj//qOHgQBRgLj//qCQoYeBAGUAuP/+daKEAM3+YBxTu2uRu4+zgQC3iveBAfGCAcTwgQM=', 'base64')

it('replays scoped H618 captions after reconnect and atomically publishes an archive for browser playback', async () => {
  const id = 'h618-fixture'
  const startedAt = Date.now()
  const path = `/api/studio/meeting-storage/${id}`
  const device = { 'X-Keli-Device': 'h618', 'X-Hermes-Profile': 'default' }
  const ws = (extra: Record<string, string> = {}) => connect({ meetingId: id, startedAt: String(startedAt), profile: 'default', ...extra }, '', `Bearer ${token}`, '/ws/asr', true)
  const put = (suffix: string, input: unknown, headers = device) => request(path + suffix, token,
    { method: 'PUT', body: JSON.stringify(input), headers })
  const upload = (body: Buffer, key = id) => request(path + '/device-recording', token,
    { method: 'PUT', body: new Uint8Array(body), headers: { ...device, 'Content-Type': 'audio/webm', 'X-Keli-Idempotency-Key': key } })
  const asrStart = '/api/studio/meeting-asr/start'

  const noConsent = await request(asrStart, token, { method: 'POST', headers: device, body: '{}' })
  expect(noConsent.status).toBe(403)
  expect(await noConsent.json()).toMatchObject({ error: 'device_consent_required' })
  await saveConsent(true)
  await expectRejected(ws({ profile: 'operations' }), 400)
  await expectRejected(ws({ startedAt: 'not-a-timestamp' }), 400)
  expect((await request(asrStart, token, { method: 'POST', headers: device, body: '{}' })).status).toBe(200)

  await expect(viewer('invalid').snapshot).rejects.toThrow('Unauthorized')
  await expect(viewer(token, 'unknown').snapshot).rejects.toThrow('Forbidden')
  await expect(viewer(token, 'default', 'https://unrelated.example').snapshot).rejects.toThrow('Unauthorized')
  const original = viewer()
  const wrongAccount = viewer(other)
  const wrongProfile = viewer(token, 'operations')
  for (const current of [original, wrongAccount, wrongProfile]) expect(await current.snapshot).toEqual([])

  const capture = ws()
  const next = await exchange(capture)
  const occupied = ws()
  expect((await once(occupied, 'close'))[0]).toBe(1008)
  capture.send(JSON.stringify({ type: 'start', sample_rate: 16_000 }))
  capture.send(JSON.stringify({ type: 'capture_offset', offsetMs: 2_500 }))
  capture.send(Buffer.alloc(3200))
  expect(await next()).toEqual({ type: 'started' })
  expect(await next()).toMatchObject({ type: 'partial' })
  await expect.poll(() => original.events).toContainEqual({ type: 'partial', id, text: '草稿' })
  original.socket.disconnect()
  capture.send(JSON.stringify({ type: 'stop' }))
  expect(await next()).toMatchObject({ type: 'final', begin_time: 0, end_time: 100 })
  expect(await next()).toEqual({ type: 'stopped' })

  closeDb()
  await expectRejected(ws({ startedAt: String(startedAt + 1) }), 409)
  expect((await put('', { title: 'Browser cannot replace a live capture' }, {})).status).toBe(409)
  const reconnected = viewer()
  const sentence = { text: '最终字幕', startTime: 2500, endTime: 2600, timestamp: expect.any(Number) }
  expect(await reconnected.snapshot).toEqual([{ id, startedAt, source: 'h618', status: 'syncing', partial: '', sentences: [sentence] }])
  const resumed = ws()
  const nextResumed = await exchange(resumed)
  resumed.send(JSON.stringify({ type: 'start', sample_rate: 16_000 }))
  resumed.send(JSON.stringify({ type: 'capture_offset', offsetMs: 9_800 }))
  resumed.send(Buffer.alloc(3200))
  expect(await nextResumed()).toEqual({ type: 'started' })
  expect(await nextResumed()).toMatchObject({ type: 'partial' })
  resumed.send(JSON.stringify({ type: 'stop' }))
  expect(await nextResumed()).toMatchObject({ type: 'final', end_time: 100 })
  expect(await nextResumed()).toMatchObject({ type: 'stopped' })
  await expect.poll(() => reconnected.events).toContainEqual({ type: 'final', id,
    sentence: { text: '最终字幕', startTime: 9800, endTime: 9900, timestamp: expect.any(Number) } })
  expect(wrongAccount.events).toEqual([])
  expect(wrongProfile.events).toEqual([])

  const recording = { id, source: 'h618', title: 'Fixture', createdAt: startedAt, audioDuration: 0.1, markers: [{ offsetMs: 80 }] }
  const archived = [{ text: '正式字幕', timestamp: startedAt, startTime: 0, endTime: 100 }]
  expect((await put('/transcript', archived)).status).toBe(409)
  expect((await upload(webm)).status).toBe(409)
  expect((await put('', { ...recording, markers: [{ offsetMs: 200 }] })).status).toBe(400)
  for (const createdAt of [0, startedAt + 0.5]) {
    expect((await put('', { ...recording, createdAt })).status).toBe(400)
  }
  expect((await put('', { ...recording, createdAt: startedAt + 1 })).status).toBe(409)
  expect((await put('', recording)).status).toBe(200)
  const scopeWrite = { method: 'PUT', body: JSON.stringify({ ...recording, createdAt: startedAt + 1 }) }
  expect((await request(path, other, { ...scopeWrite, headers: device })).status).toBe(200)
  expect((await request(path, token, { ...scopeWrite, headers: { ...device, 'X-Hermes-Profile': 'operations' } })).status).toBe(200)
  expect((await request(path, other, { method: 'DELETE', headers: device })).status).toBe(200)
  expect((await request(path, token, { method: 'DELETE', headers: { 'X-Hermes-Profile': 'operations' } })).status).toBe(200)
  expect((await put('', recording, { 'X-Keli-Device': '', 'X-Hermes-Profile': 'default' })).status).toBe(409)
  expect((await request(path)).status).toBe(404)
  expect((await request(path + '/transcript')).status).toBe(404)
  expect((await upload(webm)).status).toBe(409)
  expect((await put('/transcript', [{}])).status).toBe(400)
  expect((await put('/transcript', archived)).status).toBe(200)
  expect((await upload(Buffer.alloc(0))).status).toBe(400)
  expect((await upload(webm, 'invalid key')).status).toBe(400)
  expect((await upload(webm.subarray(0, webm.length - 2))).status).toBe(415)
  expect((await request(path + '/audio')).status).toBe(404)
  expect(await (await request('/api/studio/meeting-storage')).json()).toEqual({ meetings: [] })
  expect(await (await request('/api/studio/meeting-storage?view=summary')).json()).toEqual({ meetings: [], details: [] })

  const { getDb } = await import('../../packages/server/src/db')
  const db = getDb()!
  db.exec("CREATE TEMP TRIGGER fail_archive_commit BEFORE INSERT ON meeting_metadata BEGIN SELECT RAISE(ABORT, 'fixture rollback'); END")
  try {
    expect((await upload(webm)).status).toBe(500)
    expect((await request(path)).status).toBe(404)
    expect((await request(path + '/audio')).status).toBe(404)
  } finally {
    db.exec('DROP TRIGGER fail_archive_commit')
  }

  const { prepareDeviceUpload, publishDeviceRecording } = await import('../../packages/server/src/modules/meetings/device-archive')
  const me = await (await request('/api/auth/me')).json()
  const owner = { userId: me.user.id, profile: 'default' }
  const expected = prepareDeviceUpload(owner, id, id)
  expect((await put('/transcript', [])).status).toBe(200)
  expect(() => publishDeviceRecording(owner, id, id, webm, expected)).toThrow('Staged recording changed during upload')
  expect((await request(path)).status).toBe(404)
  expect((await put('/transcript', archived)).status).toBe(200)

  const receipt = { status: 'ok', meetingId: id, bytes: webm.length, sha256: createHash('sha256').update(webm).digest('hex') }
  const responses = await Promise.all([upload(webm), upload(webm)])
  const receipts = await Promise.all(responses.map(reply => reply.json()))
  expect(receipts).toContainEqual({ ...receipt, reused: false })
  expect(receipts).toContainEqual({ ...receipt, reused: true })
  expect((await upload(webm, 'different-key')).status).toBe(409)
  const differentAudio = Buffer.from(webm)
  differentAudio[differentAudio.indexOf(Buffer.from('Lavf'))] ^= 1
  expect((await upload(differentAudio)).status).toBe(409)
  expect((await put('', { ...recording, title: 'Late device retry' })).status).toBe(200)
  expect((await put('', { ...recording, createdAt: startedAt + 1 })).status).toBe(409)
  expect((await put('/transcript', [])).status).toBe(200)
  expect(publishDeviceRecording(owner, id, id, webm, prepareDeviceUpload(owner, id, id))).toEqual({ receipt: { ...receipt, reused: true } })
  // Existing archives created before the capture binding table keep their upload receipts.
  db.prepare('DELETE FROM meeting_device_capture WHERE user_id = ? AND profile = ? AND meeting_id = ?').run(owner.userId, owner.profile, id)
  expect(await (await upload(webm)).json()).toEqual({ ...receipt, reused: true })
  await expect.poll(() => reconnected.events).toContainEqual({ type: 'upsert', session: {
    id, startedAt, source: 'h618', status: 'saved', partial: '', sentences: archived,
  } })
  expect(reconnected.events.filter(event => (event as { session?: { status: string } }).session?.status === 'saved')).toHaveLength(1)
  closeDb()
  await expectRejected(ws(), 409)
  expect(await (await request(path)).json()).toMatchObject({ ...recording, sentences: archived })
  const summaries = '/api/studio/meeting-storage?view=summary'
  expect(await (await request(summaries)).json()).toEqual({ meetings: [id], details: [{ id, title: recording.title,
    source: 'h618', createdAt: startedAt }] })
  expect(await (await request(summaries, other)).json()).toEqual({ meetings: [], details: [] })
  expect(await (await request(summaries, token, { headers: { 'X-Hermes-Profile': 'operations' } })).json()).toEqual({ meetings: [], details: [] })
  expect(await (await request(path + '/transcript')).json()).toEqual({ sentences: archived })
  const reportPath = '/api/studio/meeting-asr/report/stream'
  const report = () => request(reportPath, token, { method: 'POST', body: JSON.stringify({ sessionId: id, transcript: '[1] [59:55] 草稿' }) })
  expect(await (await report()).text()).toContain('正式字幕 [00:00](#meeting-source-1)')
  expect((await request(path + '/json')).status).toBe(200)
  const edited = [{ ...archived[0], text: '补转写后的字幕', startTime: 60 }]
  const browser = { 'X-Hermes-Profile': 'default' }
  expect((await put('', { title: 'Edited', source: 'web', createdAt: 1, markers: [] }, browser)).status).toBe(200)
  expect((await put('/transcript', edited, browser)).status).toBe(200)
  expect(await (await request(path)).json()).toMatchObject({ ...recording, title: 'Edited', sentences: edited })
  expect((await request(path + '/json')).status).toBe(404)
  expect(await (await report()).text()).toContain('补转写后的字幕 [00:00](#meeting-source-1)')
  expect(Buffer.from(await (await request(path + '/audio')).arrayBuffer())).toEqual(webm)
  const ranged = await request(path + '/audio', token, { headers: { Range: 'bytes=2-5' } })
  expect(ranged.status).toBe(206)
  expect(ranged.headers.get('Content-Range')).toBe(`bytes 2-5/${webm.length}`)
  expect(Buffer.from(await ranged.arrayBuffer())).toEqual(webm.subarray(2, 6))
  const head = await request(path + '/audio', token, { method: 'HEAD' })
  expect(head.status).toBe(200)
  expect(head.headers.get('Content-Length')).toBe(String(webm.length))
  const suffix = await request(path + '/audio', token, { headers: { Range: 'bytes=-3' } })
  expect(suffix.status).toBe(206)
  expect(Buffer.from(await suffix.arrayBuffer())).toEqual(webm.subarray(-3))
  expect((await request(path + '/audio', token, { headers: { Range: 'bytes=9999-' } })).status).toBe(416)
  expect((await request(path + '/audio', other, { headers: { 'X-Hermes-Profile': 'default' } })).status).toBe(404)
  expect((await request(path + '/audio', token, { headers: { 'X-Hermes-Profile': 'operations' } })).status).toBe(404)

  const reopened = getDb()!
  reopened.exec("CREATE TEMP TRIGGER fail_archive_delete BEFORE DELETE ON meeting_metadata BEGIN SELECT RAISE(ABORT, 'fixture rollback'); END")
  try {
    expect((await request(path, token, { method: 'DELETE' })).status).toBe(500)
    expect((await request(path)).status).toBe(200)
    expect((await request(path + '/audio')).status).toBe(200)
  } finally {
    reopened.exec('DROP TRIGGER fail_archive_delete')
  }
  expect((await request(path, token, { method: 'DELETE' })).status).toBe(200)
  expect((await request(path + '/audio')).status).toBe(404)
  await expect.poll(() => reconnected.events).toContainEqual({ type: 'remove', id })
  expect((await put('', recording)).status).toBe(200)
  expect((await put('/transcript', archived)).status).toBe(200)
  expect(() => publishDeviceRecording(owner, id, id, webm, expected)).toThrow('Staged recording changed during upload')
  expect((await request(path, token, { method: 'DELETE' })).status).toBe(200)
  expect((await put('', { ...recording, createdAt: startedAt + 1 })).status).toBe(200)
  expect(() => publishDeviceRecording(owner, id, id, webm, expected)).toThrow('Device metadata and transcript must be staged first')
  expect((await request(path, token, { method: 'DELETE' })).status).toBe(200)
  await saveConsent(false)
})

it('preserves existing browser transcripts and rejects conflicting or unauthorized archive operations', async () => {
  const path = '/api/studio/meeting-storage/browser-recording'
  const write = { method: 'PUT', body: JSON.stringify([{ text: 'Browser', timestamp: Date.now() }]) }
  expect((await request(path + '/transcript', token, write)).status).toBe(404)
  expect((await request(path, token, { method: 'PUT', body: '{"source":"h618"}' })).status).toBe(409)
  expect((await request(path, token, { method: 'PUT', body: '{"title":"Browser"}' })).status).toBe(200)
  expect(await (await request(path + '/transcript')).json()).toEqual({ sentences: [] })
  expect((await request(path + '/transcript', token, write)).status).toBe(200)
  expect(await (await request(path + '/transcript')).json()).toEqual({ sentences: JSON.parse(write.body) })
  expect((await request(path, token, { method: 'PUT', headers: { 'X-Keli-Device': 'h618' },
    body: JSON.stringify({ source: 'h618', createdAt: Date.now(), audioDuration: 0 }) })).status).toBe(409)

  const upload = { method: 'PUT', headers: { 'X-Keli-Idempotency-Key': 'browser-recording', 'Content-Type': 'text/plain' }, body: 'example' }
  expect((await request(path + '/device-recording', token, upload)).status).toBe(403)
  expect((await request(path + '/device-recording', token, { ...upload, headers: { ...upload.headers, 'X-Keli-Device': 'h618' } })).status).toBe(415)
  for (const [suffix, method] of [['/audio', 'GET'], ['/device-recording', 'PUT'], ['/transcript', 'GET'], ['/transcript', 'PUT']]) {
    expect((await request(`${path}${suffix}?profile=operations`, token,
      { method, headers: { 'X-Hermes-Profile': 'default' } })).status).toBe(403)
  }
  expect((await request(path, token, { method: 'DELETE' })).status).toBe(200)
})

it('rejects incompatible device PCM settings and invalid repeated offsets', async () => {
  await saveConsent(true)
  const device = (id: string) => connect({ meetingId: id, startedAt: String(Date.now()) }, '', `Bearer ${token}`, '/ws/asr', true)
  const wrongSample = device('h618-sample')
  const next = await exchange(wrongSample)
  wrongSample.send(JSON.stringify({ type: 'start', sample_rate: 8000 }))
  expect(await next()).toMatchObject({ type: 'error', message: 'Expected 16 kHz mono PCM' })

  const invalid = device('h618-offset')
  const offsetNext = await exchange(invalid)
  invalid.send(JSON.stringify({ type: 'start' }))
  invalid.send(JSON.stringify({ type: 'capture_offset', offsetMs: 0 }))
  invalid.send(JSON.stringify({ type: 'capture_offset', offsetMs: 100 }))
  expect(await offsetNext()).toMatchObject({ type: 'error', message: 'Invalid capture offset' })
  await saveConsent(false)
  for (const id of ['h618-sample', 'h618-offset']) {
    expect((await request(`/api/studio/meeting-storage/${id}`, token, { method: 'DELETE' })).status).toBe(200)
  }
})

it('rejects audio outside the stream state, malformed control frames and oversized startup audio', async () => {
  for (const frame of [Buffer.alloc(3200), '{', JSON.stringify([])]) {
    const client = connect()
    const next = await exchange(client)
    client.send(frame)
    expect(await next()).toMatchObject({ type: 'error' })
    expect((await once(client, 'close'))[0]).toBe(1008)
  }
  const client = connect()
  const next = await exchange(client)
  client.send(JSON.stringify({ type: 'start' }))
  for (let index = 0; index < 5; index++) client.send(Buffer.alloc(32 * 1024))
  expect(await next()).toMatchObject({ type: 'error', message: 'Transcription startup buffer is full' })
  expect((await once(client, 'close'))[0]).toBe(1013)
  const oversized = connect()
  await exchange(oversized)
  oversized.send(Buffer.alloc(32 * 1024 + 2))
  expect((await once(oversized, 'close'))[0]).toBe(1009)
})

it('enforces the shared connection limit across accounts', async () => {
  const { createAccount } = await import('../../packages/server/src/modules/studio/repositories/accounts')
  const { issueLoginSession } = await import('../../packages/server/src/modules/studio/services/login-sessions')
  const credentials = { salt: 'fixture', password_hash: 'fixture', created_at: Date.now() }
  const tokens = await Promise.all(Array.from({ length: 11 }, (_, index) => issueLoginSession(createAccount(
    { ...credentials, username: `capacity-${index}` }, 'admin', 'active', ['default'], 'default',
  ))))
  for (let index = 0; index < 32; index++) await exchange(connect({ token: tokens[Math.floor(index / 3)]! }))
  await expectRejected(connect({ token: tokens[10]! }), 503)
})

it('applies the account connection limit and closes existing connections on logout', async () => {
  const connections = []
  for (let index = 0; index < 3; index++) {
    const client = connect()
    await exchange(client)
    connections.push(client)
  }
  await expectRejected(connect(), 429)
  const browser = viewer()
  expect(await browser.snapshot).toEqual([])
  const unsubscribed = new Promise(resolve => browser.socket.once('disconnect', resolve))
  const closed = connections.map(client => once(client, 'close'))
  expect((await request('/api/auth/logout', token, { method: 'POST', body: '{}' })).status).toBe(200)
  expect((await Promise.all(closed)).map(([code]) => code)).toEqual([1006, 1006, 1006])
  expect(await unsubscribed).toBe('io server disconnect')
  await expectRejected(connect(), 401)
})
