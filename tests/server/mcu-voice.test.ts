import { spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import type { Server as HttpServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { crc32 } from 'node:zlib'
import { setTimeout as delay } from 'node:timers/promises'
import { Server } from 'socket.io'
import { io } from 'socket.io-client'
import type { Socket } from 'socket.io-client'
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { identifyAudio, localPcm, pcmWave } from '../../packages/server/src/modules/speech/audio'
import { decodeHadp, readMcuFrame } from '../../packages/server/src/modules/speech/mcu-audio'

const fixture = vi.hoisted(() => ({
  manager: vi.fn(), synthesize: vi.fn(),
}))
vi.mock('../../packages/server/src/services/gateway-bootstrap', () => ({ getGatewayManagerInstance: fixture.manager }))
vi.mock('../../packages/server/src/services/hermes/tts', () => ({ textToSpeech: fixture.synthesize }))

const expectedText = 'Speech received.'
const expectedAnswer = 'The device heard your message.'
const framePcm = Buffer.alloc(3200, 0x08)
const wav = pcmWave(framePcm).bytes
const path = '/api/studio/mcu/voice-turn'
const streamParameters = {
  mimeType: 'audio/x-ima-adpcm', frameFormat: 'hadp-chunk-v1', sampleRate: 16000, channels: 1, bitsPerSample: 16,
}
type BoundSocket = { socket: Socket; emit: (name: string, fields: object) => Promise<any>; events: Array<{ name: string; data: any }> }

let home: string
let server: HttpServer
let provider: HttpServer
let realtime: Server
let upstream: string
let base: string
let token: string
let restoreToken: string
let delegated: string
let mode: string
let audio: Buffer
let requests: Array<{ path: string; key: string | undefined; content: Buffer }>
let outbound: typeof import('../../packages/server/src/modules/speech/mcu-backend').mcuBackend
let sessions: typeof import('../../packages/server/src/modules/studio/services/login-sessions')
let closeDb: () => void

async function listen(server: HttpServer) {
  await once(server.listen(0, '127.0.0.1'), 'listening')
  const info = server.address()
  if (!info || typeof info === 'string') throw new Error('Missing fixture listener')
  return `http://127.0.0.1:${info.port}`
}

beforeAll(async () => {
  home = await mkdtemp(join(tmpdir(), 'quant-mcu-'))
  vi.stubEnv('HERMES_WEB_UI_HOME', join(home, 'studio'))
  vi.stubEnv('HERMES_HOME', join(home, 'hermes'))
  const ffmpeg = spawnSync('ffmpeg', ['-nostdin', '-v', 'error', '-i', 'pipe:0', '-f', 'mp3', 'pipe:1'], { input: wav })
  expect(ffmpeg.status).toBe(0)
  audio = ffmpeg.stdout
  provider = createServer(async (req, res) => {
    const chunks: Buffer[] = []
    for await (const chunk of req) chunks.push(chunk)
    requests.push({ path: req.url!, key: req.headers.authorization, content: Buffer.concat(chunks) })
    res.setHeader('content-type', 'application/json')
    if (mode === 'overflow') {
      res.end(JSON.stringify({ text: 'x'.repeat(1024 * 1024 + 1) }))
    } else if (mode === 'unavailable') {
      res.writeHead(503).end('{}')
    } else if (req.url === '/v1/responses') {
      res.end(JSON.stringify({ output_text: mode === 'large-text' ? 'x'.repeat(5001) : expectedAnswer }))
    } else {
      res.end(JSON.stringify({ text: mode === 'silence' ? '' : expectedText }))
    }
  })
  upstream = await listen(provider)
  vi.stubEnv('QUANT_STT_PRIVATE_ORIGINS', upstream)
  const { createHttpApp } = await import('../../packages/server/src/bootstrap/http')
  const { registerMcuSocket } = await import('../../packages/server/src/modules/speech/mcu-socket')
  const { McuTurns } = await import('../../packages/server/src/modules/speech/mcu-turns')
  const { createAccount } = await import('../../packages/server/src/modules/studio/repositories/accounts')
  sessions = await import('../../packages/server/src/modules/studio/services/login-sessions')
  ;({ closeDb } = await import('../../packages/server/src/db'))
  ;({ mcuBackend: outbound } = await import('../../packages/server/src/modules/speech/mcu-backend'))
  const creds = { salt: 'fixture', password_hash: 'fixture', created_at: Date.now() }
  const owner = createAccount({ ...creds, username: 'owner' }, 'super_admin', 'active', [], 'default')
  const admin = createAccount({ ...creds, username: 'delegate' }, 'admin', 'active', ['default'], 'default')
  token = (await sessions.issueLoginSession(owner))!
  restoreToken = (await sessions.issueLoginSession(owner))!
  delegated = (await sessions.issueLoginSession(admin))!
  const turns = new McuTurns(outbound)
  server = createServer(createHttpApp('bootstrap-test', home, turns).callback())
  realtime = new Server(server)
  registerMcuSocket(realtime, turns)
  base = await listen(server)
})

beforeEach(async () => {
  requests = []
  mode = 'ok'
  fixture.manager.mockReturnValue({ getUpstream: () => upstream, getApiKey: () => 'isolated-agent-key' })
  fixture.synthesize.mockClear()
  fixture.synthesize.mockResolvedValue({ audio, engine: 'fixture' })
  expect((await updateProfile('custom', upstream + '/v1')).status).toBe(200)
})

afterAll(async () => {
  await realtime?.close()
  provider?.closeAllConnections()
  if (provider?.listening) await new Promise<void>(resolve => provider.close(() => resolve()))
  closeDb?.()
  vi.unstubAllEnvs()
  await rm(home, { force: true, recursive: true })
})

function request(endpoint: string, options: RequestInit = {}, bearer = token) {
  return fetch(base + endpoint, {
    ...options, headers: { authorization: `Bearer ${bearer}`, ...options.headers },
    signal: AbortSignal.timeout(8000),
  })
}

function updateProfile(provider: string, url: string) {
  return request('/api/studio/stt/settings/' + provider, {
    method: 'PUT', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ settings: { baseUrl: url }, secrets: { apiKey: 'fixture-stt-key' }, activeProvider: provider }),
  })
}

function makeFrame(size = 1600, sample = 4096) {
  const bytes = Buffer.alloc(20 + Math.ceil((size - 1) / 2))
  bytes.write('HADP')
  bytes[4] = bytes[5] = 1
  bytes.writeUInt32LE(16000, 8)
  bytes.writeUInt32LE(size, 12)
  bytes.writeInt16LE(sample, 16)
  return bytes
}

function packet(interactionId: string, bytes = makeFrame()) {
  return { interactionId, seq: 0, offset: 0, bytes: bytes.length, crc32: crc32(bytes), data: bytes.toString('base64') }
}

async function connect(auth: object = {}, extraHeaders?: Record<string, string>): Promise<BoundSocket> {
  const key = 'token' in auth ? auth.token : token
  const socket = io(base + '/global-agent', {
    transports: ['websocket'], reconnection: false, timeout: 5000, extraHeaders, autoConnect: false,
    auth: { token, deviceCode: 'dev-1', instanceId: 'gateway-1', ...auth },
  })
  const events: BoundSocket['events'] = []
  socket.onAny((name, data) => events.push({ name, data }))
  try {
    await new Promise<void>((resolve, reject) => {
      socket.once('connect', resolve)
      socket.once('connect_error', reject)
      socket.connect()
    })
  } catch (err) {
    socket.close()
    throw err
  }
  return { socket, events, emit: (name, fields) => socket.timeout(5000).emitWithAck(name, { apiToken: key, ...fields }) }
}

async function status(peer: BoundSocket, id: string, desired: string) {
  return vi.waitFor(() => {
    const matched = peer.events.find(({ name, data }) => name === 'interaction.status' && data.interactionId === id && data.status === desired)
    expect(matched).toBeDefined()
    return matched!.data
  }, { timeout: 5000, interval: 20 })
}

it('completes an authenticated turn through real socket, transcription request, agent request and audio playback', async () => {
  const peer = await connect({ token: delegated, profile: 'default' })
  try {
    expect(await peer.emit('mcu.ready', { agentRuntime: 'hermes', deviceConnected: true })).toEqual({ ok: true })
    const interactionId = 'device-turn'
    expect(await peer.emit('voice.stream.start', { ...streamParameters, interactionId })).toEqual({ ok: true })
    const frame = packet(interactionId)
    expect(await peer.emit('voice.stream.chunk', frame)).toEqual({ ok: true })
    expect(peer.events).toContainEqual({ name: 'voice.stream.chunk.ack', data: { interactionId, seq: 0, ok: true } })
    expect(await peer.emit('voice.stream.end', { interactionId, bytes: frame.bytes })).toEqual({ ok: true })
    expect(await status(peer, interactionId, 'transcribing')).toMatchObject({ interactionId })
    expect(await status(peer, interactionId, 'thinking')).toMatchObject({ text: expectedText })
    expect(await status(peer, interactionId, 'speaking')).toMatchObject({ text: expectedAnswer })
    const { segmentId, url } = await vi.waitFor(() => {
      const result = peer.events.find(({ name }) => name === 'audio.enqueue')
      expect(result).toBeDefined()
      return result!.data
    })
    const playback = await fetch(base + url)
    expect(playback.status).toBe(200)
    expect(playback.headers.get('cache-control')).toBe('no-store')
    expect(localPcm(identifyAudio(Buffer.from(await playback.arrayBuffer()), 'audio/wav')).length).toBeGreaterThan(0)
    expect(await peer.emit('audio.done', { interactionId, segmentId })).toEqual({ ok: true })
    expect(await status(peer, interactionId, 'completed')).toMatchObject({ text: expectedAnswer })
    expect((await fetch(base + url)).status).toBe(404)
    expect(requests[0].key).toBe('Bearer fixture-stt-key')
    expect(requests[1].key).toBe('Bearer isolated-agent-key')
    expect(JSON.parse(requests[1].content.toString())).toMatchObject({ input: expectedText, conversation_history: [], store: false })
    expect(await peer.emit('voice.stream.start', { ...streamParameters, interactionId })).toMatchObject({ ok: false })
    expect(await peer.emit('mcu.session.clear', {})).toEqual({ ok: true })
  } finally {
    peer.socket.close()
  }
})

it('accepts HTTP PTT only for a connected session, isolates devices and preserves text-only completion', async () => {
  const upload = (device: string, headers: object = {}) => request(path, {
    method: 'POST', body: new Uint8Array(wav),
    headers: { 'content-type': 'audio/wav', 'x-hermes-mcu-device-id': device, 'x-hermes-mcu-speech-enabled': 'false', ...headers },
  })
  expect((await upload('absent')).status).toBe(409)
  expect((await upload('', { 'x-hermes-mcu-agent-runtime': 'ekko' })).status).toBe(400)
  const first = await connect()
  const second = await connect({ device_code: 'dev-2', deviceCode: undefined, instanceId: 'gateway-2' })
  try {
    expect((await upload('')).status).toBe(409)
    const accepted = await upload('gateway-1', { 'x-hermes-mcu-interaction-id': 'http-turn' })
    expect(await accepted.json()).toMatchObject({ accepted: true, interactionId: 'http-turn' })
    await status(first, 'http-turn', 'completed')
    expect(second.events).toEqual([])
    expect(fixture.synthesize).not.toHaveBeenCalled()
    await first.emit('mcu.session.clear', {})
    mode = 'silence'
    const legacy = path.replace('/studio/', '/hermes/')
    const result = await request(legacy, {
      method: 'POST', body: new Uint8Array(framePcm),
      headers: { 'content-type': 'audio/x-pcm', 'x-hermes-mcu-device-id': 'dev-2' },
    })
    expect(result.headers.get('x-hermes-studio-canonical-path')).toBe(path)
    const { interactionId } = await result.json() as { interactionId: string }
    await status(second, interactionId, 'completed')
    expect(second.events.some(event => event.data.status === 'thinking')).toBe(false)
    expect((await request(path, { method: 'POST' }, 'invalid-token')).status).toBe(401)
    expect((await request('/api/studio/stt/settings/active', {
      method: 'PUT', headers: { 'content-type': 'application/json' }, body: '{"provider":"browser"}',
    })).status).toBe(200)
    expect(await (await upload('dev-1')).json()).toMatchObject({ ok: false, audio: { mimeType: 'audio/x-pcm' } })
  } finally {
    first.socket.close()
    second.socket.close()
  }
})

async function registerDevice(deviceCode: string, bearer = token) {
  const response = await request('/api/mcu-devices', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: '台架设备', device_code: deviceCode }),
  }, bearer)
  expect(response.status).toBe(200)
}

async function isDeviceOnline(deviceCode: string, bearer = token) {
  const response = await request('/api/mcu-devices', {}, bearer)
  expect(response.status).toBe(200)
  const { devices } = await response.json() as { devices: { device_code: string; lan_connected: boolean }[] }
  const device = devices.find(item => item.device_code === deviceCode)
  expect(device).toBeDefined()
  return device?.lan_connected
}

it('reports live MCU presence only for the owning account and active gateway', async () => {
  await registerDevice('dev-1')
  await registerDevice('dev-1', delegated)
  const first = await connect()
  const second = await connect({ instanceId: 'gateway-2' })
  try {
    expect(await isDeviceOnline('dev-1')).toBe(false)
    await first.emit('mcu.ready', { deviceConnected: false })
    expect(await isDeviceOnline('dev-1')).toBe(false)
    await first.emit('mcu.status', { deviceConnected: true })
    expect(await isDeviceOnline('dev-1')).toBe(true)
    expect(await isDeviceOnline('dev-1', delegated)).toBe(false)
    await second.emit('mcu.ready', {})
    await first.emit('mcu.status', { deviceConnected: false })
    expect(await isDeviceOnline('dev-1')).toBe(true)
    second.socket.close()
    await vi.waitFor(async () => expect(await isDeviceOnline('dev-1')).toBe(false))
  } finally {
    first.socket.close()
    second.socket.close()
  }
})

it('rejects malformed handshake, events and stream frames, and revokes connected gateways', async () => {
  await expect(connect({ token: 'not-a-login' })).rejects.toThrow('Unauthorized')
  await expect(connect({ token: ['not-a-login'] })).rejects.toThrow('Unauthorized')
  await expect(connect({ deviceCode: 'invalid device' })).rejects.toThrow('Unauthorized')
  await expect(connect({ instanceId: '' })).rejects.toThrow('Unauthorized')
  await expect(connect({ profile: 'absent' })).rejects.toThrow('profile')
  await expect(connect({}, { Origin: 'https://invalid.example' })).rejects.toThrow('Unauthorized')
  await registerDevice('dev-1')
  const peer = await connect({ token: restoreToken })
  try {
    expect(await peer.emit('mcu.ready', { agentRuntime: 'ekko' })).toMatchObject({ ok: false })
    for (const [key, value] of Object.entries({ mimeType: 'audio/wav', frameFormat: 'invalid', sampleRate: 24000, channels: 2, bitsPerSample: 8 })) {
      expect(await peer.emit('voice.stream.start', { ...streamParameters, interactionId: 'bad-format', [key]: value })).toMatchObject({ ok: false })
    }
    expect(await peer.emit('voice.stream.start', streamParameters)).toMatchObject({ ok: false })
    expect(await peer.emit('voice.stream.start', { ...streamParameters, interactionId: 'invalid space' })).toMatchObject({ ok: false })
    const interactionId = 'guarded'
    expect(await peer.emit('voice.stream.start', { ...streamParameters, interactionId })).toEqual({ ok: true })
    const frame = packet(interactionId)
    for (const bad of [
      { ...frame, seq: 1 }, { ...frame, offset: 1 }, { ...frame, crc32: frame.crc32 ^ 1 },
    ]) {
      expect(await peer.emit('voice.stream.chunk', bad)).toMatchObject({ ok: false })
    }
    expect(await peer.emit('voice.stream.chunk', frame)).toEqual({ ok: true })
    expect(await peer.emit('voice.stream.end', { interactionId, bytes: 1 })).toMatchObject({ ok: false })
    await status(peer, interactionId, 'failed')
    expect(requests.length).toBe(0)
    const disconnected = once(peer.socket, 'disconnect')
    expect(await peer.emit('mcu.ready', { deviceConnected: true })).toEqual({ ok: true })
    expect(await isDeviceOnline('dev-1')).toBe(true)
    const logged = (await sessions.authenticateLoginToken(restoreToken))!
    sessions.revokeLoginSession(logged)
    await disconnected
    expect(await isDeviceOnline('dev-1')).toBe(false)
  } finally {
    peer.socket.close()
  }
  const bad = await connect()
  try {
    const dropped = once(bad.socket, 'disconnect')
    bad.socket.emit('mcu.ready', { apiToken: token, profile: 'other' })
    await dropped
    const malformed = await connect()
    try {
      const invalid = once(malformed.socket, 'disconnect')
      malformed.socket.emit('mcu.ready', [])
      await invalid
    } finally {
      malformed.socket.close()
    }
  } finally {
    bad.socket.close()
  }
})

it('checks HADP frame sizes and known positive and negative predictor steps', () => {
  const valid = makeFrame(3, 32764)
  valid[20] = 0x7f
  expect([...decodeHadp(valid)]).toEqual([252, 127, 241, 127, 255, 127])
  const base = packet('format', valid)
  expect(readMcuFrame(base.data, base.bytes, base.crc32)).toEqual(valid)
  for (const args of [
    [null, valid.length, crc32(valid)], [base.data + '==', valid.length, crc32(valid)],
    [base.data, valid.length + 1, crc32(valid)], [base.data, valid.length, 0],
    ['a'.repeat(40000), valid.length, crc32(valid)],
  ] as const) expect(() => readMcuFrame(...args)).toThrow('Invalid MCU audio frame')
  for (const mutate of [
    (buf: Buffer) => buf.write('WAVE'), (buf: Buffer) => { buf[4] = 2 }, (buf: Buffer) => { buf[5] = 2 },
    (buf: Buffer) => buf.writeUInt32LE(24000, 8), (buf: Buffer) => buf.writeUInt32LE(0, 12),
    (buf: Buffer) => buf.writeUInt32LE(48001, 12), (buf: Buffer) => { buf[18] = 89 }, (buf: Buffer) => buf.writeUInt32LE(8, 12),
  ]) {
    const invalid = Buffer.from(valid)
    mutate(invalid)
    expect(() => decodeHadp(invalid)).toThrow('Invalid MCU audio')
  }
  expect(() => decodeHadp(Buffer.alloc(19))).toThrow('Invalid MCU audio format')
})

it('bounds and sanitizes Hermes gateway failures', async () => {
  const signal = new AbortController().signal
  fixture.manager.mockReturnValueOnce(null)
  await expect(outbound.reply('default', 'voice', [], signal)).rejects.toMatchObject({ status: 503 })
  for (const fault of ['overflow', 'unavailable', 'large-text']) {
    mode = fault
    await expect(outbound.reply('default', 'voice', [], signal)).rejects.toMatchObject({ status: 502 })
  }
})

const whisper = process.env.QUANT_SPEC02_WHISPER_URL
const whisperAudio = process.env.QUANT_SPEC02_WHISPER_AUDIO

it.runIf(Boolean(whisper && whisperAudio))('transcribes a public speech sample with a real Whisper HTTP provider', { timeout: 20_000 }, async () => {
  vi.stubEnv('QUANT_STT_PRIVATE_ORIGINS', new URL(whisper!).origin)
  try {
    expect((await updateProfile('custom', whisper!)).status).toBe(200)
    const data = new FormData()
    data.set('audio', new Blob([new Uint8Array(await readFile(whisperAudio!))], { type: 'audio/wav' }), 'speech.wav')
    data.set('provider', 'custom')
    data.set('language', 'en')
    const response = await request('/api/studio/stt/transcribe', { method: 'POST', body: data })
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ provider: 'custom', text: expect.stringMatching(/country/i) })
  } finally {
    vi.stubEnv('QUANT_STT_PRIVATE_ORIGINS', upstream)
  }
})

const xiaozhi = process.env.QUANT_SPEC02_XIAOZHI_GATEWAY
it.runIf(Boolean(xiaozhi && whisper && whisperAudio))('round trips the existing XiaoZhi gateway and real Opus through Studio and Whisper', { timeout: 55_000 }, async () => {
  const load = (path: string) => import(/* @vite-ignore */ pathToFileURL(join(xiaozhi!, path)).href)
  const { DeviceServer } = await load('src/device/device-server.js')
  const { createBridge } = await load('src/bridge/bridge.js')
  const { createLogger } = await load('src/observability/logger.js')
  const { runDeviceSession } = await load('test/integration/helpers/device-client.js')
  const { createOpusCodec } = await load('src/audio/opus-codec.js')
  const diagnostics: string[] = []
  const logger = createLogger({ level: 'warn', sink: { write(line: string) { diagnostics.push(line) } } })
  const device = new DeviceServer({ port: 0, host: '127.0.0.1', token: 'fixture-device-key', logger })
  await device.listen()
  const deviceCode = 'actual-xiaozhi-gateway'
  const bridge = createBridge({
    deviceServer: device, studioUrl: base, studioToken: token, instanceId: deviceCode, deviceCode,
    profile: 'default', agentRuntime: 'hermes', logger,
  })
  let closeClient: (() => void) | undefined
  let summarizeDevice = () => ''
  const codec = createOpusCodec()
  vi.stubEnv('QUANT_STT_PRIVATE_ORIGINS', new URL(whisper!).origin)
  try {
    if (process.env.QUANT_SPEC02_REAL_TTS === '1') {
      const real = await vi.importActual<typeof import('../../packages/server/src/services/hermes/tts')>(
        '../../packages/server/src/services/hermes/tts',
      )
      fixture.synthesize.mockImplementationOnce(async options => {
        const start = performance.now()
        try {
          const result = await real.textToSpeech(options)
          diagnostics.push(` Edge synthesis ${Math.round(performance.now() - start)} ms, ${result.audio.length} bytes.`)
          return result
        } catch (err) {
          diagnostics.push(` Edge synthesis failed after ${Math.round(performance.now() - start)} ms.`)
          throw err
        }
      })
    }
    expect((await updateProfile('custom', whisper!)).status).toBe(200)
    await registerDevice(deviceCode)
    await bridge.start()
    expect(await isDeviceOnline(deviceCode)).toBe(false)
    const { client, ready } = await runDeviceSession(device.address().port, { token: 'fixture-device-key' })
    closeClient = client.close
    summarizeDevice = () => JSON.stringify({
      markers: client.json.map((message: any) => message.status || message.state || message.type),
      audioPackets: client.binary.length,
    })
    await ready()
    await vi.waitFor(async () => expect(await isDeviceOnline(deviceCode)).toBe(true), { timeout: 5000 })
    await client.sendJson({ type: 'listen', state: 'start', mode: 'manual' })
    await client.waitForJson((message: any) => message.type === 'agent' && message.status === 'listening', 5000)
    const pcm = localPcm(identifyAudio(await readFile(whisperAudio!), 'audio/wav'))
    const frameBytes = 960 * 2
    for (let offset = 0; offset < pcm.length; offset += frameBytes) {
      const slice = pcm.subarray(offset, offset + frameBytes)
      const frame = slice.length < frameBytes ? Buffer.concat([slice, Buffer.alloc(frameBytes - slice.length)]) : slice
      await client.sendAudio(codec.encode(frame, 16000))
      await delay(60)
    }
    await client.sendJson({ type: 'listen', state: 'stop' })
    const recognized = await client.waitForJson((message: any) => message.type === 'stt', 12000)
    expect(recognized.text).toMatch(/country/i)
    const terminal = await client.waitForJson((message: any) => message.type === 'agent' &&
      ['completed', 'failed', 'aborted'].includes(message.status), 25_000)
    expect(terminal.status).toBe('completed')
    expect(client.json).toContainEqual(expect.objectContaining({ type: 'tts', state: 'sentence_start', text: expectedAnswer }))
    expect(client.binary.length).toBeGreaterThan(0)
    expect(client.json.some((message: any) => message.type === 'tts' && message.state === 'stop')).toBe(true)
    client.close()
    await vi.waitFor(async () => expect(await isDeviceOnline(deviceCode)).toBe(false), { timeout: 5000 })
  } catch (err) {
    throw new Error(`XiaoZhi round trip failed. ${diagnostics.join('').slice(0, 1800)} ${summarizeDevice()}`, { cause: err })
  } finally {
    vi.stubEnv('QUANT_STT_PRIVATE_ORIGINS', upstream)
    closeClient?.()
    codec.close()
    await bridge.stop()
    await device.close()
  }
})
