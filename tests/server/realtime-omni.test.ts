import { once, on } from 'node:events'
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import type { Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import WebSocket, { WebSocketServer } from 'ws'
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'

let home: string
let server: Server
let origin: string
let owner: string
let delegate: string
let newToken: () => Promise<string>
let provider: WebSocketServer
let closeOmni: () => Promise<void>
let attachOmni: () => () => Promise<void>
let database: typeof import('../../packages/server/src/db')
const clients = new Set<WebSocket>()
const settings = '/api/studio/realtime-model/settings'
const browserSocket = '/ws/omni-realtime'
const fixtureKey = 'realtime-profile-fixture-key'
const delegateProfile = 'hermes-ops'

function http(path: string, method = 'GET', value?: unknown, token = owner, profile?: string) {
  return fetch(origin + path, {
    method,
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json',
      ...(profile ? { 'X-Hermes-Profile': profile } : {}) },
    body: value === undefined ? undefined : JSON.stringify(value),
  })
}

function socket(query = new URLSearchParams({ token: owner }), requestOrigin = origin, authorization?: string, profile?: string) {
  const ws = new WebSocket(`${origin.replace('http:', 'ws:')}${browserSocket}?${query}`, {
    headers: { ...(requestOrigin ? { Origin: requestOrigin } : {}), ...(authorization ? { Authorization: authorization } : {}),
      ...(profile ? { 'X-Hermes-Profile': profile } : {}) },
  })
  clients.add(ws)
  ws.once('close', () => clients.delete(ws))
  return ws
}

function reader(socket: WebSocket) {
  const frames = on(socket, 'message', { close: ['close'], signal: AbortSignal.timeout(5000) })
  return async () => {
    const next = await frames.next()
    if (next.done) throw new Error('Expected a WebSocket frame')
    const [data, binary] = next.value
    return binary ? Buffer.from(data) : JSON.parse(data.toString())
  }
}

const send = (socket: WebSocket, value: object) => socket.send(JSON.stringify(value))

async function rejected(ws: WebSocket, status: number) {
  const code = await new Promise((resolve, reject) => {
    ws.once('open', () => reject(new Error('Upgrade unexpectedly succeeded')))
    ws.once('error', reject)
    ws.once('unexpected-response', (_request, reply) => {
      reply.resume()
      resolve(reply.statusCode)
    })
  })
  expect(code).toBe(status)
}

async function pair(start: object = {}, ws = socket(), acknowledge = true) {
  const peerPromise = once(provider, 'connection')
  const downstream = reader(ws)
  await once(ws, 'open')
  send(ws, { type: 'start', ...start })
  const [peer, request] = await peerPromise
  const commands = reader(peer)
  const upstream = async () => {
    const { event_id: eventId, ...command } = await commands()
    expect(eventId).toMatch(/^event_[a-f0-9]{32}$/)
    return command
  }
  const initial = await upstream()
  if (acknowledge) {
    send(peer, { type: 'session.created' })
    send(peer, { type: 'session.updated' })
    expect(await downstream()).toEqual({ type: 'ready' })
  }
  return { ws, peer, initial, upstream, downstream, request }
}

beforeAll(async () => {
  home = await mkdtemp(join(tmpdir(), 'quant-realtime-'))
  vi.stubEnv('HERMES_WEB_UI_HOME', join(home, 'studio'))
  vi.stubEnv('HERMES_HOME', join(home, 'hermes'))
  vi.stubEnv('DASHSCOPE_REALTIME_API_KEY', fixtureKey)
  for (const key of ['DASHSCOPE_REALTIME_WS_URL', 'DASHSCOPE_REALTIME_MODEL', 'DASHSCOPE_REALTIME_VOICE',
    'DASHSCOPE_API_KEY', 'MINIMAX_API_KEY', 'MINIMAX_ASR_MODEL', 'MINIMAX_BASE_URL', 'MEETING_ASR_PROVIDER']) vi.stubEnv(key, '')
  await mkdir(join(home, 'hermes', 'profiles', delegateProfile), { recursive: true })
  const { createHttpApp } = await import('../../packages/server/src/bootstrap/http')
  const { setupOmniRealtime } = await import('../../packages/server/src/modules/realtime/websocket')
  const { openOmniProvider } = await import('../../packages/server/src/modules/realtime/session')
  const { createAccount } = await import('../../packages/server/src/modules/studio/repositories/accounts')
  const { issueLoginSession } = await import('../../packages/server/src/modules/studio/services/login-sessions')
  database = await import('../../packages/server/src/db')
  provider = new WebSocketServer({ host: '127.0.0.1', port: 0 })
  await once(provider, 'listening')
  server = createHttpApp('bootstrap-only', home).listen(0, '127.0.0.1')
  await once(server, 'listening')
  origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`
  const url = new URL(`ws://127.0.0.1:${(provider.address() as { port: number }).port}/api-ws/v1/realtime`)
  attachOmni = () => setupOmniRealtime([server], (config, model) => openOmniProvider({ ...config, url }, model))
  server.on('upgrade', (request, socket) => {
    if (request.url === '/unregistered') socket.end('HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n')
  })
  const credentials = { created_at: Date.now(), password_hash: 'fixture', salt: 'fixture' }
  const admin = createAccount({ ...credentials, username: 'omni-admin' }, 'super_admin', 'active', [], 'default')
  newToken = async () => (await issueLoginSession(admin))!
  owner = await newToken()
  const delegated = createAccount({ ...credentials, username: 'omni-delegate' }, 'admin', 'active', [delegateProfile], delegateProfile)
  delegate = (await issueLoginSession(delegated))!
  expect((await http(settings)).status).toBe(200)
})

beforeEach(() => {
  database.getDb()!.exec("DELETE FROM meeting_provider_settings WHERE profile LIKE 'realtime:%'")
  closeOmni = attachOmni()
})

afterEach(async () => {
  await Promise.all([...clients].map(async client => {
    const closed = new Promise<void>(resolve => client.once('close', () => resolve()))
    client.on('error', () => {})
    client.terminate()
    await closed
  }))
  await closeOmni()
})

afterAll(async () => {
  if (provider) await new Promise<void>(resolve => provider.close(() => resolve()))
  if (server?.listening) await new Promise<void>(resolve => server.close(() => resolve()))
  database?.closeDb()
  vi.unstubAllEnvs()
  if (home) await rm(home, { recursive: true, force: true })
})

it('uses the existing settings shape and masks credentials on reads, writes and retries', async () => {
  const status = await http('/api/studio/meeting-asr/status')
  expect(await status.json()).toMatchObject({ isRunning: true })
  const response = await http(settings)
  expect(response.headers.get('cache-control')).toBe('no-store')
  expect(await response.json()).toMatchObject({ setting: { settings: { model: 'qwen3.8-omni-flash-realtime', voice: 'Tina' },
    secrets: { apiKey: '[stored]' }, updatedAt: 0 } })
  const before = await http(settings, 'GET', undefined, delegate)
  expect(await before.json()).toEqual({ setting: null })

  const body = { settings: { model: 'qwen3-omni-flash-realtime', voice: 'Cherry', asrProvider: 'minimax',
    minimaxAsrModel: 'asr-1.0', minimaxBaseUrl: 'https://api.minimax.io/v1' },
    secrets: { apiKey: 'fixture-ops-key', minimaxApiKey: 'fixture-mini-key' } }
  const save = await http(settings, 'PUT', body, owner, delegateProfile)
  const saveText = await save.text()
  expect(save.status).toBe(200)
  expect(saveText).not.toContain('fixture-ops-key')
  expect(saveText).not.toContain('fixture-mini-key')
  const stored = JSON.parse(saveText).setting
  expect(stored).toMatchObject({ profile: delegateProfile, settings: body.settings,
    secrets: { apiKey: '[stored]', minimaxApiKey: '[stored]' }, createdAt: expect.any(Number) })
  const change = await http(settings, 'PUT', { settings: { voice: 'Tina' }, secrets: stored.secrets }, owner, delegateProfile)
  expect(await change.json()).toMatchObject({ setting: { settings: { model: 'qwen3-omni-flash-realtime', voice: 'Tina' },
    createdAt: stored.createdAt, secrets: stored.secrets } })
  database.closeDb()
  const bytes = await readFile(database.getStoragePath())
  for (const secret of ['fixture-ops-key', 'fixture-mini-key']) expect(bytes.includes(Buffer.from(secret))).toBe(false)
  const { realtimeConfiguration } = await import('../../packages/server/src/modules/realtime/settings')
  expect(await realtimeConfiguration(delegateProfile)).toMatchObject({ apiKey: 'fixture-ops-key' })
  expect(await realtimeConfiguration('default')).toMatchObject({ apiKey: fixtureKey })
  expect((await http(settings, 'PUT', { secrets: { apiKey: '' } }, owner, delegateProfile)).status).toBe(200)
  expect(await (await http(settings, 'GET', undefined, delegate)).json()).toMatchObject({ setting: { secrets: { minimaxApiKey: '[stored]' } } })
  expect(await realtimeConfiguration(delegateProfile)).toMatchObject({ apiKey: '' })
  expect(await (await http(settings, 'DELETE', undefined, owner, delegateProfile)).json()).toEqual({ success: true })
  expect(await (await http(settings, 'GET', undefined, delegate)).json()).toEqual({ setting: null })
})

it('authorizes Profile reads and restricts writes and resets to the super administrator', async () => {
  expect((await http(settings, 'PUT', {}, delegate)).status).toBe(403)
  expect((await http(settings, 'DELETE', undefined, delegate)).status).toBe(403)
  expect((await http(settings + '?profile=default', 'GET', undefined, delegate)).status).toBe(403)
  expect((await http(settings + '?profile=default', 'GET', undefined, owner, delegateProfile)).status).toBe(403)
  expect((await http(settings + '?profile=default', 'PUT', {}, owner, delegateProfile)).status).toBe(403)
  expect((await http(settings + '?profile=default', 'DELETE', undefined, owner, delegateProfile)).status).toBe(403)
  expect((await http(settings, 'GET', undefined, 'bootstrap-only')).status).toBe(401)
  for (const patch of [
    [], { key: 'value' }, { settings: [] }, { secrets: null }, { settings: { unknown: '' } },
    { settings: { voice: 'a/b' } }, { settings: { model: 'arbitrary-model' } }, { settings: { asrProvider: 'other' } },
    { settings: { minimaxAsrModel: 'unlisted' } }, { settings: { minimaxBaseUrl: 'https://lookalike.example/v1' } },
    { settings: { voice: 123 } }, { secrets: { apiKey: 'invalid key' } }, { secrets: { apiKey: 'invalid\nkey' } },
  ]) expect((await http(settings, 'PUT', patch)).status, JSON.stringify(patch)).toBe(400)
})

it('rejects unchecked WebSocket upgrades before dialing the provider', async () => {
  await rejected(new WebSocket(origin.replace('http:', 'ws:') + '/unregistered'), 404)
  await rejected(socket(new URLSearchParams()), 401)
  await rejected(socket(new URLSearchParams({ token: 'bootstrap-only' })), 401)
  await rejected(socket(new URLSearchParams({ token: owner }), 'https://different-origin.example'), 403)
  await rejected(socket(new URLSearchParams({ token: owner }), ''), 401)
  await rejected(socket(new URLSearchParams({ token: owner }), origin, `Bearer ${owner}`), 401)
  await rejected(socket(new URLSearchParams([`token=${owner}`, `token=${owner}`].join('&'))), 401)
  await rejected(socket(new URLSearchParams({ token: owner, profile: 'default' }), origin, undefined, delegateProfile), 400)
  await rejected(socket(new URLSearchParams({ token: delegate, profile: 'default' })), 403)
  await rejected(socket(new URLSearchParams({ token: delegate })), 503)
  expect(provider.clients.size).toBe(0)
})

it('forwards buffered PCM, JPEG and text through the official event shape and delivers captions in order', async () => {
  const argumentsForStart = { voice: 'Tina', instructions: 'Simulate a friendly interviewer.' }
  const { ws, peer, initial, upstream, downstream, request } = await pair(argumentsForStart, socket(), false)
  expect(request.headers.authorization).toBe(`Bearer ${fixtureKey}`)
  expect(new URL(request.url, 'http://localhost').searchParams.get('model')).toBe('qwen3.8-omni-flash-realtime')
  expect(initial).toMatchObject({ type: 'session.update', session: { ...argumentsForStart,
    audio: { input: { format: { type: 'pcm', sample_rate: 16000 } }, output: { format: { type: 'pcm', sample_rate: 24000 } } },
    turn_detection: { type: 'server_vad' }, modalities: ['text', 'audio'] } })
  const pcm = Buffer.from([0, 12, 1, 14])
  ws.send(pcm)
  send(peer, { type: 'session.updated' })
  expect(await downstream()).toEqual({ type: 'ready' })
  expect(await upstream()).toEqual({ type: 'input_audio_buffer.append', audio: pcm.toString('base64') })
  const jpeg = Buffer.from([255, 216, 255, 217]).toString('base64')
  send(ws, { type: 'image', image: `data:image/jpeg;base64,${jpeg}` })
  expect(await upstream()).toEqual({ type: 'input_image_buffer.append', image: jpeg })
  send(peer, { type: 'input_audio_buffer.speech_started' })
  expect(await downstream()).toEqual({ type: 'listening' })
  send(peer, { type: 'input_audio_buffer.speech_stopped' })
  expect(await downstream()).toEqual({ type: 'speech_stopped' })
  send(peer, { type: 'input_audio_buffer.committed' })
  send(peer, { type: 'conversation.item.input_audio_transcription.completed', transcript: '你好' })
  expect(await downstream()).toEqual({ type: 'user_transcript', text: '你好' })
  send(peer, { type: 'response.created', response: { id: 'turn-one' } })
  send(peer, { type: 'response.audio.delta', response_id: 'turn-one', delta: pcm.toString('base64') })
  send(peer, { type: 'response.audio_transcript.delta', response_id: 'turn-one', delta: '欢迎' })
  send(peer, { type: 'response.audio_transcript.done', response_id: 'turn-one', transcript: '欢迎' })
  send(peer, { type: 'response.done', response: { id: 'turn-one', status: 'completed' } })
  expect(await downstream()).toEqual({ type: 'response_started' })
  expect(await downstream()).toEqual(pcm)
  expect(await downstream()).toEqual({ type: 'transcript_delta', text: '欢迎' })
  expect(await downstream()).toEqual({ type: 'transcript', text: '欢迎' })
  expect(await downstream()).toEqual({ type: 'response_done' })
  send(ws, { type: 'text', text: '练习第一题' })
  expect(await upstream()).toMatchObject({ type: 'conversation.item.create', item: { role: 'user', content: [{ type: 'input_text', text: '练习第一题' }] } })
  expect(await upstream()).toEqual({ type: 'response.create' })
  const peerClosed = once(peer, 'close')
  send(ws, { type: 'stop' })
  expect(await downstream()).toEqual({ type: 'stopped' })
  await peerClosed
})

it('supports manual commit and discards cancelled audio and transcripts while a turn drains', async () => {
  const { ws, peer, initial, upstream, downstream } = await pair({ model: 'qwen3-omni-flash-realtime', turnDetection: 'manual' })
  expect(initial.session).toMatchObject({ turn_detection: null, input_audio_format: 'pcm', output_audio_format: 'pcm' })
  send(ws, { type: 'ping' })
  expect(await downstream()).toEqual({ type: 'pong' })
  ws.send(Buffer.alloc(3200))
  expect(await upstream()).toMatchObject({ type: 'input_audio_buffer.append' })
  send(ws, { type: 'commit' })
  expect(await upstream()).toEqual({ type: 'input_audio_buffer.commit' })
  expect(await upstream()).toEqual({ type: 'response.create' })
  send(peer, { type: 'response.created', response: { id: 'aborted' } })
  expect(await downstream()).toEqual({ type: 'response_started' })
  send(ws, { type: 'cancel' })
  expect(await upstream()).toEqual({ type: 'response.cancel' })
  send(peer, { type: 'response.audio.delta', response_id: 'aborted', delta: 'AAAA' })
  send(peer, { type: 'response.audio_transcript.done', response_id: 'aborted', transcript: 'Discard this' })
  send(peer, { type: 'response.done', response: { id: 'aborted', status: 'cancelled' } })
  expect(await downstream()).toEqual({ type: 'response_done' })
  send(peer, { type: 'response.created', response: { id: 'next' } })
  send(peer, { type: 'response.audio_transcript.delta', response_id: 'aborted', delta: 'Discard late frame' })
  send(peer, { type: 'response.text.done', response_id: 'next', text: 'Accepted' })
  expect(await downstream()).toEqual({ type: 'response_started' })
  expect(await downstream()).toEqual({ type: 'transcript', text: 'Accepted' })
})

it('relays only declared tool calls and waits for response completion before requesting the continuation', async () => {
  const tool = { type: 'function', name: 'practice_score', description: 'Score the practice answer', parameters: { type: 'object' } }
  const session = await pair({ tools: [tool] })
  expect(session.initial.session.tools).toEqual([tool])
  send(session.peer, { type: 'response.created', response: { id: 'tool-turn' } })
  send(session.peer, { type: 'response.function_call_arguments.done', response_id: 'tool-turn',
    call_id: 'call-score', name: tool.name, arguments: '{}' })
  expect(await session.downstream()).toEqual({ type: 'response_started' })
  expect(await session.downstream()).toEqual({ type: 'function_call', name: tool.name, call_id: 'call-score', arguments: '{}' })
  send(session.ws, { type: 'tool_result', call_id: 'call-score', output: '{"ok":true}' })
  expect(await session.upstream()).toMatchObject({ type: 'conversation.item.create', item: { type: 'function_call_output', call_id: 'call-score' } })
  send(session.peer, { type: 'response.done', response: { id: 'tool-turn', status: 'completed' } })
  expect(await session.downstream()).toEqual({ type: 'response_done' })
  expect(await session.upstream()).toEqual({ type: 'response.create' })
  send(session.peer, { type: 'response.created', response: { id: 'continuation' } })
  expect(await session.downstream()).toEqual({ type: 'response_started' })
  send(session.peer, { type: 'response.function_call_arguments.done', response_id: 'continuation',
    call_id: 'call-score', name: tool.name, arguments: '{}' })
  send(session.ws, { type: 'tool_result', call_id: 'call-score', output: 'duplicate' })
  send(session.ws, { type: 'ping' })
  expect(await session.downstream()).toEqual({ type: 'pong' })
  send(session.ws, { type: 'tool_result', call_id: 'unsolicited', output: 'invalid' })
  expect(await session.downstream()).toEqual({ type: 'error', message: 'Invalid realtime tool result' })
})

it('closes both sockets on credential changes and when the authenticated session is revoked', async () => {
  const profile = await pair()
  const browserClosed = once(profile.ws, 'close')
  const providerClosed = once(profile.peer, 'close')
  expect((await http(settings, 'PUT', { secrets: { apiKey: 'new-fixture-key' } })).status).toBe(200)
  await Promise.all([browserClosed, providerClosed])

  const login = await newToken()
  const session = await pair({}, socket(new URLSearchParams({ token: login })))
  const kicked = once(session.ws, 'close')
  const drained = once(session.peer, 'close')
  expect((await http('/api/auth/logout', 'POST', {}, login)).status).toBe(200)
  await Promise.all([kicked, drained])
  await rejected(socket(new URLSearchParams({ token: login })), 401)
})

it('sanitizes provider errors and prevents redirects through Profile endpoint settings', async () => {
  const { peer, downstream } = await pair()
  send(peer, { type: 'error', error: { message: fixtureKey } })
  expect(await downstream()).toEqual({ type: 'error', message: 'Realtime provider rejected the session or event' })
  const path = join(home, 'hermes', 'profiles', delegateProfile, '.env')
  await writeFile(path, 'DASHSCOPE_REALTIME_WS_URL=wss://invalid.example/api-ws/v1/realtime\nDASHSCOPE_API_KEY=fixture-ops-key\n')
  try {
    expect((await http(settings, 'GET', undefined, delegate)).status).toBe(503)
    await rejected(socket(new URLSearchParams({ token: delegate })), 503)
  } finally {
    await rm(path)
  }
})

it('enforces per-account connection limits and releases slots after close', async () => {
  const first = socket()
  const second = socket()
  await Promise.all([once(first, 'open'), once(second, 'open')])
  await rejected(socket(), 429)
  const closed = once(first, 'close')
  first.close()
  await closed
  await once(socket(), 'open')
})

it.each([
  { type: 'start', model: 'unknown' },
  { type: 'start', tools: {} },
  { type: 'start', tools: [{ type: 'function', name: '/', parameters: {} }] },
  { type: 'start', apiKey: 'raw-key-from-client' },
  { type: 'text', text: 'before start' },
])('rejects invalid start or early control at the client boundary', async value => {
  const ws = socket()
  const read = reader(ws)
  await once(ws, 'open')
  send(ws, value)
  expect(await read()).toMatchObject({ type: 'error' })
})

it('fails closed for a persisted configuration whose encryption key is missing', async () => {
  const response = await http(settings, 'PUT', { secrets: { apiKey: fixtureKey } })
  expect(response.status).toBe(200)
  const path = join(home, 'studio', 'meeting-settings.key')
  await rename(path, path + '.hidden')
  try {
    expect((await http(settings, 'GET')).status).toBe(503)
    expect((await http(settings, 'PUT', { settings: { voice: 'Cherry' } })).status).toBe(503)
    expect((await http(settings, 'DELETE')).status).toBe(503)
  } finally {
    await rename(path + '.hidden', path)
  }
  expect((await http(settings, 'GET')).status).toBe(200)
})

it('stops the previous response when cancellation reaches the server before the provider starts it', async () => {
  const { ws, peer, upstream, downstream } = await pair()
  send(ws, { type: 'cancel' })
  send(ws, { type: 'commit' })
  send(ws, { type: 'image', image: 'no-audio-yet' })
  send(ws, { type: 'text', text: 'Start the turn now' })
  expect(await upstream()).toMatchObject({ type: 'conversation.item.create' })
  expect(await upstream()).toEqual({ type: 'response.create' })
  send(ws, { type: 'cancel' })
  send(ws, { type: 'ping' })
  expect(await downstream()).toEqual({ type: 'pong' })
  send(peer, { type: 'response.done', response: { id: 'unrelated' } })
  send(peer, { type: 'response.created', response: { id: 'pending' } })
  expect(await upstream()).toEqual({ type: 'response.cancel' })
  send(peer, { type: 'response.done', response: { id: 'pending', status: 'cancelled' } })
  expect(await downstream()).toEqual({ type: 'response_done' })
})

it.each([
  [{ type: 'response.created', response: { id: [] } }, 'Invalid realtime response identifier'],
  [{ type: 'response.audio.delta', delta: '??' }, 'Invalid realtime audio response'],
  [{ type: 'response.audio.delta', delta: 'AA==' }, 'Invalid realtime audio response'],
  [{ type: 'response.done', response: { id: 'test-turn', status: 'failed' } }, 'Realtime response failed'],
  [{ type: 'response.function_call_arguments.done', call_id: 'tool-call', name: 'undeclared_tool' }, 'Invalid realtime function call'],
  [null, 'Invalid realtime provider event'],
])('rejects invalid provider data without forwarding a broken frame', async (event, error) => {
  const { peer, downstream } = await pair()
  if (event?.type !== 'response.created') {
    send(peer, { type: 'response.created', response: { id: 'test-turn' } })
    expect(await downstream()).toEqual({ type: 'response_started' })
  }
  peer.send(JSON.stringify(event))
  expect(await downstream()).toEqual({ type: 'error', message: error })
})

it.each([
  [Buffer.alloc(3), 'Expected 16 kHz PCM audio after start'],
  [JSON.stringify({ type: 'text', text: '\n' }), 'Invalid realtime text'],
  [JSON.stringify({ type: 'unsupported' }), 'Unsupported realtime control frame'],
  [JSON.stringify({ type: 'image', image: 'QUJD' }), 'Invalid realtime JPEG image'],
  [JSON.stringify({ type: 'image', image: 13 }), 'Invalid realtime image'],
  ['[]', 'Invalid realtime control frame'],
  [JSON.stringify({ type: 'text', text: 'a'.repeat(65_536) }), 'Invalid realtime control frame'],
])('handles malformed and oversized browser frames', async (frame, error) => {
  const { ws, upstream, downstream } = await pair()
  ws.send(Buffer.alloc(3200))
  expect(await upstream()).toMatchObject({ type: 'input_audio_buffer.append' })
  ws.send(frame)
  expect(await downstream()).toEqual({ type: 'error', message: error })
})

it('rejects audio replay sent faster than the connection limit', async () => {
  const { ws, downstream } = await pair()
  for (let index = 0; index < 8; index++) ws.send(Buffer.alloc(32 * 1024))
  expect(await downstream()).toEqual({ type: 'error', message: 'Realtime audio rate limit exceeded' })
})

it('queues a closing practice prompt until the previous voice turn finishes', async () => {
  const { ws, peer, upstream, downstream } = await pair()
  send(peer, { type: 'response.created', response: { id: 'active' } })
  expect(await downstream()).toEqual({ type: 'response_started' })
  send(ws, { type: 'text', text: 'Give me closing feedback.' })
  send(ws, { type: 'ping' })
  expect(await downstream()).toEqual({ type: 'pong' })
  send(peer, { type: 'response.done', response: { id: 'active', status: 'completed' } })
  expect(await downstream()).toEqual({ type: 'response_done' })
  expect(await upstream()).toMatchObject({ type: 'conversation.item.create', item: { content: [{ text: 'Give me closing feedback.' }] } })
  expect(await upstream()).toEqual({ type: 'response.create' })
})
