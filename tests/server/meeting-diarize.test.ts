import { once, on } from 'node:events'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import type { Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import WebSocket from 'ws'
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest'
import type { Diarize } from '../../packages/server/src/modules/meetings/diarize-provider'

let dir: string
let base: string
let server: Server
let token: string
let issue: () => Promise<string>
let close: () => Promise<void>
let closeDb: () => void
const clients = new Set<WebSocket>()
const upstream = vi.fn<Diarize>()
const chunkDuration = 60

function socket(profile: string | undefined = 'default', auth = token, origin = base) {
  const path = new URL('/ws/diarize', base.replace('http:', 'ws:'))
  if (profile) path.searchParams.set('profile', profile)
  if (auth) path.searchParams.set('token', auth)
  const client = new WebSocket(path, { headers: { Origin: origin } })
  clients.add(client)
  client.once('close', () => clients.delete(client))
  const stream = on(client, 'message')
  const frame = async () => JSON.parse((await stream.next()).value[0].toString())
  return { client, frame, send: (data: object) => client.send(JSON.stringify(data)) }
}

async function rejected(client: WebSocket) {
  const [, reply] = await once(client, 'unexpected-response')
  reply.resume()
  return reply.statusCode
}

function logout(auth: string) {
  return fetch(`${base}/api/auth/logout`, { method: 'POST', headers: { Authorization: `Bearer ${auth}` } })
}

async function stopAfterStart(speakers: unknown, audio?: Buffer) {
  const stream = socket()
  expect(await stream.frame()).toMatchObject({ type: 'ready', provider: 'dashscope' })
  stream.send({ type: 'start', sample_rate: 16000, speaker_count: speakers })
  expect(await stream.frame()).toEqual({ type: 'started' })
  if (audio) stream.client.send(audio)
  stream.send({ type: 'stop' })
  return stream
}

function sendPcm(client: WebSocket, bytes: number) {
  const frame = Buffer.alloc(16_000)
  for (let sent = 0; sent < bytes; sent += frame.length) client.send(frame.subarray(0, Math.min(frame.length, bytes - sent)))
}

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'quant-meeting-diarize-'))
  vi.stubEnv('HERMES_WEB_UI_HOME', join(dir, 'studio'))
  vi.stubEnv('HERMES_HOME', join(dir, 'hermes'))
  for (const key of ['DASHSCOPE_API_KEY', 'DASHSCOPE_ASR_WS_URL', 'OSS_BUCKET', 'OSS_ENDPOINT', 'OSS_ACCESS_KEY_ID',
    'OSS_ACCESS_KEY_SECRET', 'OSS_SECURITY_TOKEN', 'OSS_PATH_PREFIX']) vi.stubEnv(key, '')
  await mkdir(join(dir, 'hermes', 'profiles', 'operations'), { recursive: true })
  const { createHttpApp } = await import('../../packages/server/src/bootstrap/http')
  const { setupMeetingAsrWebSocket } = await import('../../packages/server/src/modules/meetings/asr-websocket')
  const { createAccount } = await import('../../packages/server/src/modules/studio/repositories/accounts')
  const { issueLoginSession } = await import('../../packages/server/src/modules/studio/services/login-sessions')
  ;({ closeDb } = await import('../../packages/server/src/db'))
  server = createHttpApp('fixture-bootstrap', dir).listen(0, '127.0.0.1')
  await once(server, 'listening')
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`
  close = setupMeetingAsrWebSocket([server], undefined, undefined, async profile => profile === 'default' ? upstream : undefined)
  let fixtureId = 0
  issue = async () => (await issueLoginSession(createAccount({ salt: 'fixture', password_hash: 'fixture',
    created_at: Date.now(), username: `diarize-${fixtureId++}` }, 'admin', 'active', ['default', 'operations'], 'default')))!
  token = await issue()
})

afterAll(async () => {
  await close?.()
  if (server?.listening) await new Promise<void>(resolve => server.close(() => resolve()))
  closeDb?.()
  vi.unstubAllEnvs()
  if (dir) await rm(dir, { recursive: true, force: true })
})

afterEach(async () => {
  await Promise.all([...clients].map(client => new Promise<void>(resolve => {
    client.once('close', () => resolve())
    client.on('error', () => {})
    client.terminate()
  })))
  upstream.mockReset()
})

it('checks login, Origin, Profile permission and provider readiness before accepting audio', async () => {
  for (const [profile, auth, origin, status] of [
    ['default', '', base, 401], ['default', 'fixture-bootstrap', base, 401],
    ['default', token, 'https://outside.example', 403], ['other', token, base, 403], ['operations', token, base, 503],
  ] as const) {
    const { client } = socket(profile, auth, origin)
    expect(await rejected(client)).toBe(status)
  }
  expect(upstream).not.toHaveBeenCalled()
})

it('submits complete chunks and drains the tail in order with offsets and distinct labels', async () => {
  upstream.mockResolvedValue([{ text: '发言', begin_ms: 0, end_ms: 100, speaker_id: 0 }])
  const stream = socket()
  expect(await stream.frame()).toMatchObject({ type: 'ready' })
  stream.send({ type: 'start', sample_rate: 16000, speaker_count: 2 })
  expect(await stream.frame()).toEqual({ type: 'started' })
  sendPcm(stream.client, chunkDuration * 32_000 + 3_200)
  stream.send({ type: 'stop' })
  const frames = []
  while (true) {
    const message = await stream.frame()
    if (message.type === 'stopped') break
    frames.push(message)
  }
  expect(frames.filter(frame => frame.type === 'chunk_queued').map(frame => frame.chunk_index)).toEqual([0, 1])
  expect(frames.filter(frame => frame.type === 'chunk_submitted').map(frame => frame.chunk_index)).toEqual([0, 1])
  expect(frames.filter(frame => frame.type === 'transcript')).toEqual([
    { type: 'transcript', chunk_index: 0, offset_sec: 0, sentences: [{ text: '发言', begin_ms: 0, end_ms: 100, speaker_id: 1 }] },
    { type: 'transcript', chunk_index: 1, offset_sec: 60, sentences: [{ text: '发言', begin_ms: 0, end_ms: 100, speaker_id: 101 }] },
  ])
  expect(upstream.mock.calls.map(([pcm, speakers]) => [pcm.length, speakers])).toEqual([[1_920_000, 2], [3_200, 2]])
  expect((await once(stream.client, 'close'))[0]).toBe(1000)
})

it('accepts auto and one-speaker input and skips provider calls for empty audio', async () => {
  upstream.mockResolvedValue([])
  for (const count of ['auto', 0, 1, undefined]) {
    const stream = await stopAfterStart(count, Buffer.alloc(3200))
    for (const type of ['chunk_queued', 'chunk_submitted', 'transcript', 'stopped']) expect(await stream.frame()).toMatchObject({ type })
  }
  expect(upstream.mock.calls.map(([, speakers]) => speakers)).toEqual([undefined, undefined, undefined, undefined])
  const empty = await stopAfterStart('auto')
  expect(await empty.frame()).toEqual({ type: 'stopped' })
  expect(upstream).toHaveBeenCalledTimes(4)
})

it('keeps recording after a completed chunk and ignores duplicate stop or late PCM while draining', async () => {
  const tail = Promise.withResolvers<Awaited<ReturnType<Diarize>>>()
  upstream.mockResolvedValueOnce([]).mockImplementationOnce(() => tail.promise)
  const stream = socket()
  expect(await stream.frame()).toMatchObject({ type: 'ready' })
  stream.send({ type: 'start', sample_rate: 16000 })
  expect(await stream.frame()).toEqual({ type: 'started' })
  sendPcm(stream.client, chunkDuration * 32_000)
  for (const type of ['chunk_queued', 'chunk_submitted', 'transcript']) expect(await stream.frame()).toMatchObject({ type, chunk_index: 0 })
  stream.client.send(Buffer.alloc(3200))
  stream.send({ type: 'stop' })
  for (const type of ['chunk_queued', 'chunk_submitted']) expect(await stream.frame()).toMatchObject({ type, chunk_index: 1 })
  stream.client.send(Buffer.alloc(3200))
  stream.send({ type: 'stop' })
  // Flush both control frames through the same WebSocket connection before completing upstream work.
  const pong = once(stream.client, 'pong')
  stream.client.ping()
  await pong
  tail.resolve([])
  expect(await stream.frame()).toMatchObject({ type: 'transcript', chunk_index: 1 })
  expect(await stream.frame()).toEqual({ type: 'stopped' })
  expect(upstream.mock.calls.map(([audio]) => audio.length)).toEqual([1_920_000, 3_200])
})

it('bounds transcript messages and refuses additional connections after four diarization sessions', async () => {
  upstream.mockResolvedValue(Array.from({ length: 40 }, () => ({ text: 'x'.repeat(8_192), begin_ms: 0, end_ms: 100, speaker_id: 0 })))
  const oversized = await stopAfterStart('auto', Buffer.alloc(3200))
  for (const type of ['chunk_queued', 'chunk_submitted']) expect(await oversized.frame()).toMatchObject({ type })
  expect(await oversized.frame()).toEqual({ type: 'error', message: 'Diarization client is too slow' })
  expect((await once(oversized.client, 'close'))[0]).toBe(1013)
  const tokens = await Promise.all(Array.from({ length: 5 }, issue))
  for (const auth of tokens.slice(0, 4)) {
    const stream = socket('default', auth)
    expect(await stream.frame()).toMatchObject({ type: 'ready' })
  }
  expect(await rejected(socket('default', tokens[4]).client)).toBe(503)
})

it('rejects invalid control, PCM and speaker count', async () => {
  for (const [input, expected] of [
    ['{', 'Invalid diarization control frame'],
    [JSON.stringify({ type: 'start', sample_rate: 48000 }), 'Expected a single 16 kHz diarization start message'],
    [JSON.stringify({ type: 'start', sample_rate: 16000, speaker_count: 101 }), 'Invalid diarization speaker count'],
    [Buffer.alloc(2), 'Expected 16 kHz mono PCM after start'],
  ] as const) {
    const stream = socket()
    expect(await stream.frame()).toMatchObject({ type: 'ready' })
    stream.client.send(input)
    expect(await stream.frame()).toEqual({ type: 'error', message: expected })
    expect((await once(stream.client, 'close'))[0]).toBe(1008)
  }
  expect(upstream).not.toHaveBeenCalled()
})

it('bounds the queue and aborts outstanding work without sending a false stopped receipt', async () => {
  const aborted = Promise.withResolvers<void>()
  upstream.mockImplementation((_pcm, _count, signal) => new Promise((_resolve, reject) => {
    signal.addEventListener('abort', () => { aborted.resolve(); reject(signal.reason) }, { once: true })
  }))
  const stream = socket()
  expect(await stream.frame()).toMatchObject({ type: 'ready' })
  stream.send({ type: 'start', sample_rate: 16000 })
  expect(await stream.frame()).toEqual({ type: 'started' })
  sendPcm(stream.client, 4 * chunkDuration * 32_000)
  for (const type of ['chunk_queued', 'chunk_submitted', 'chunk_queued', 'chunk_queued']) {
    expect(await stream.frame()).toMatchObject({ type })
  }
  expect(await stream.frame()).toEqual({ type: 'error', message: 'Diarization audio queue is full' })
  await aborted.promise
  expect((await once(stream.client, 'close'))[0]).toBe(1013)
  expect(upstream).toHaveBeenCalledTimes(1)
})

it('sanitizes provider failure and cancels a draining job when login is revoked', async () => {
  upstream.mockRejectedValueOnce(new Error('hidden upstream credential'))
  const failed = await stopAfterStart('auto', Buffer.alloc(3200))
  for (const type of ['chunk_queued', 'chunk_submitted']) expect(await failed.frame()).toMatchObject({ type })
  expect(await failed.frame()).toEqual({ type: 'error', message: 'Diarization provider could not complete the audio chunk' })

  const auth = await issue()
  const aborted = Promise.withResolvers<void>()
  upstream.mockImplementation((_pcm, _count, signal) => new Promise((_resolve, reject) => {
    signal.addEventListener('abort', () => { aborted.resolve(); reject(signal.reason) }, { once: true })
  }))
  const stream = socket('default', auth)
  expect(await stream.frame()).toMatchObject({ type: 'ready' })
  stream.send({ type: 'start', sample_rate: 16000 })
  expect(await stream.frame()).toEqual({ type: 'started' })
  stream.client.send(Buffer.alloc(3200))
  stream.send({ type: 'stop' })
  for (const type of ['chunk_queued', 'chunk_submitted']) expect(await stream.frame()).toMatchObject({ type })
  const disconnected = once(stream.client, 'close')
  expect((await logout(auth)).status).toBe(200)
  await aborted.promise
  expect((await disconnected)[0]).toBe(1006)
})

it('reads OSS credentials from the selected Profile and exposes only routing and availability settings', async () => {
  const opsEnv = join(dir, 'hermes', 'profiles', 'operations', '.env')
  const api = '/api/studio/models/meeting-transcription'
  const settings = async (profile: string) => {
    const response = await fetch(`${base}${api}?profile=${profile}`, { headers: { Authorization: `Bearer ${token}` } })
    return response.text()
  }
  await writeFile(opsEnv, 'DASHSCOPE_API_KEY=ops-fixture-key\nOSS_BUCKET=ops-bucket\nOSS_ENDPOINT=oss-cn-hangzhou.aliyuncs.com\n' +
    'OSS_ACCESS_KEY_ID=OpsKeyId\nOSS_ACCESS_KEY_SECRET=ops-fixture-secret\nOSS_PATH_PREFIX=meetings/test\n')
  try {
    const document = await settings('operations')
    expect(JSON.parse(document).setting).toMatchObject({ ossBucket: 'ops-bucket', ossEndpoint: 'https://oss-cn-hangzhou.aliyuncs.com',
      ossPathPrefix: 'meetings/test', ossConfigured: true, dashscopeKeyConfigured: true })
    for (const secret of ['ops-fixture-key', 'OpsKeyId', 'ops-fixture-secret']) expect(document).not.toContain(secret)
    expect(JSON.parse(await settings('default')).setting).toMatchObject({ ossBucket: '', ossConfigured: false })
    const { configuredDiarization, meetingOssSettings } = await import('../../packages/server/src/modules/meetings/diarize-provider')
    expect(await configuredDiarization('operations')).toBeTypeOf('function')
    expect(await configuredDiarization('default')).toBeUndefined()
    await writeFile(opsEnv, 'OSS_BUCKET=ops-bucket\nOSS_ENDPOINT=https://not-oss.example\nOSS_ACCESS_KEY_ID=OpsKeyId\nOSS_ACCESS_KEY_SECRET=fixture\n')
    await expect(meetingOssSettings('operations')).rejects.toThrow('Invalid meeting OSS configuration')
    expect(JSON.parse(await settings('operations')).setting).toMatchObject({ ossConfigured: false })
  } finally {
    await rm(opsEnv)
  }
})
