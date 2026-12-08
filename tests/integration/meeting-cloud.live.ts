import { createHash, randomUUID } from 'node:crypto'
import { on, once } from 'node:events'
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises'
import type { Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { Server as SocketServer } from 'socket.io'
import { io } from 'socket.io-client'
import WebSocket, { type RawData } from 'ws'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import type { FileResult, TranscriptionEngine } from '../../packages/server/src/modules/meetings/file-provider'
import type { MeetingFileJobs } from '../../packages/server/src/modules/meetings/file-jobs'
import type { MeetingAssist } from '../../packages/server/src/modules/meetings/assist'

const speechInput = 'QUANT_MEETING_CLOUD_WAV'
const expectedInput = 'QUANT_MEETING_CLOUD_EXPECTED'
const dashScopeKey = 'DASHSCOPE_API_KEY'
const miniMaxKey = 'MINIMAX_API_KEY'
const ossKeys = ['OSS_BUCKET', 'OSS_ACCESS_KEY_ID', 'OSS_ACCESS_KEY_SECRET']
const selector = 'MEETING_REPORT_MODEL'
const jobsPath = '/api/studio/meeting-asr/transcribe'
const reportPath = '/api/studio/meeting-asr/report/stream'
const settingsPath = '/api/studio/models/meeting-transcription'
let home: string | undefined
let base: string
let server: Server | undefined
let token: string
let closeSockets: (() => Promise<void>) | undefined
let jobs: MeetingFileJobs | undefined
let closeDb: (() => void) | undefined
let assist: MeetingAssist | undefined
let assistSockets: SocketServer | undefined

function requireSettings(...keys: string[]) {
  const missing = keys.filter(key => !process.env[key]?.trim())
  if (missing.length) throw new Error(`Missing live test configuration: ${missing.join(', ')}`)
}

function request(path: string, options: RequestInit = {}, authorization = token) {
  const headers = new Headers(options.headers)
  if (authorization) headers.set('Authorization', `Bearer ${authorization}`)
  return fetch(new URL(path, base), { ...options, headers, redirect: 'error', signal: options.signal ?? AbortSignal.timeout(35_000) })
}

function json(path: string, method: string, value: object, authorization = token) {
  return request(path, { method, body: JSON.stringify(value), headers: { 'Content-Type': 'application/json' } }, authorization)
}

async function sample() {
  requireSettings(speechInput, expectedInput)
  const { identifyAudio, localPcm, hasSignal } = await import('../../packages/server/src/modules/speech/audio')
  const bytes = await readFile(process.env[speechInput]!)
  const pcm = localPcm(identifyAudio(bytes, 'audio/wav'))
  if (pcm.length < 32_000 || pcm.length > 480_000 || !hasSignal(pcm)) {
    throw new Error('Use 1–15 seconds of speech in 16 kHz mono PCM WAV for the live test')
  }
  return { bytes, pcm, durationMs: pcm.length / 32 }
}

const sha256 = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')

function recognizable(text: string) {
  const normalized = (value: string) => value.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')
  const expected = normalized(process.env[expectedInput] ?? '')
  if (expected.length < 4) throw new Error('The expected transcript needs at least four letters or digits')
  // Report the comparison result without printing transcript text in CI.
  expect(normalized(text).includes(expected), 'recognizable words in vendor transcript').toBe(true)
}

beforeAll(async () => {
  home = await mkdtemp(join(tmpdir(), 'quant-meeting-cloud-'))
  await mkdir(join(home, 'hermes'))
  vi.stubEnv('HERMES_HOME', join(home, 'hermes'))
  vi.stubEnv('HERMES_WEB_UI_HOME', join(home, 'studio'))
  vi.stubEnv('MEETING_ASR_PROVIDER', 'dashscope')
  const { createHttpApp } = await import('../../packages/server/src/bootstrap/http')
  const { MeetingFileJobs } = await import('../../packages/server/src/modules/meetings/file-jobs')
  const { setupMeetingAsrWebSocket } = await import('../../packages/server/src/modules/meetings/asr-websocket')
  const { MeetingAssist } = await import('../../packages/server/src/modules/meetings/assist')
  ;({ closeDb } = await import('../../packages/server/src/db'))
  jobs = new MeetingFileJobs()
  assist = new MeetingAssist()
  const bootstrapToken = randomUUID()
  server = createHttpApp(bootstrapToken, home, undefined, undefined, jobs, assist).listen(0, '127.0.0.1')
  await once(server, 'listening')
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`
  closeSockets = setupMeetingAsrWebSocket([server])
  const account = { username: 'cloud-gate', password: `Aa@!${randomUUID()}` }
  const setup = await json('/api/auth/setup', 'POST', account, bootstrapToken)
  expect(setup.status).toBe(200)
  await setup.body?.cancel()
  const login = await json('/api/auth/login', 'POST', account)
  expect(login.status).toBe(200)
  token = (await login.json()).token
  expect(typeof token).toBe('string')
})

afterAll(async () => {
  // Revocation signals file jobs before shutting down the local listener.
  if (base && token) await request('/api/auth/logout', { method: 'POST' }).then(r => r.body?.cancel()).catch(() => {})
  jobs?.close()
  assist?.close()
  await closeSockets?.()
  if (assistSockets) await new Promise<void>(resolve => assistSockets!.close(() => resolve()))
  if (server?.listening) await new Promise<void>(resolve => server!.close(() => resolve()))
  closeDb?.()
  if (home) await rm(home, { recursive: true, force: true })
  vi.unstubAllEnvs()
})

it('OSS stores a private object, serves its signed bytes, and deletes it', async () => {
  requireSettings(...ossKeys)
  const { meetingOssSettings } = await import('../../packages/server/src/modules/meetings/diarize-provider')
  const { ossObject } = await import('../../packages/server/src/modules/meetings/oss-object')
  const { pcmWave } = await import('../../packages/server/src/modules/speech/audio')
  const oss = await meetingOssSettings('default')
  if (!oss) throw new Error('OSS test storage is not configured')
  const object = ossObject(oss, `acceptance-${randomUUID()}.wav`)
  // Use synthetic bytes for the storage test, independent of the spoken fixture.
  const wave = pcmWave(Buffer.alloc(3200)).bytes
  const call = (url: URL, options: RequestInit = {}) =>
    fetch(url, { ...options, redirect: 'error', signal: AbortSignal.timeout(15_000) })
  try {
    const written = await call(object.url, { method: 'PUT', headers: object.headers('PUT'), body: new Uint8Array(wave) })
    await written.body?.cancel()
    expect(written.status, 'OSS PUT status').toBe(200)

    const publicRead = await call(object.url)
    await publicRead.body?.cancel()
    expect([401, 403, 404], 'private objects deny anonymous reads').toContain(publicRead.status)

    const signed = await call(object.downloadUrl())
    expect(signed.status, 'signed OSS GET status').toBe(200)
    expect(sha256(Buffer.from(await signed.arrayBuffer()))).toBe(sha256(wave))
  } finally {
    const deleted = await call(object.url, { method: 'DELETE', headers: object.headers('DELETE') })
    await deleted.body?.cancel()
    expect([204, 404], 'OSS DELETE status').toContain(deleted.status)
    const afterDelete = await call(object.downloadUrl())
    await afterDelete.body?.cancel()
    expect(afterDelete.status, 'signed read after object deletion').toBe(404)
  }
})

async function transcribeFile(engine: TranscriptionEngine) {
  const { bytes, durationMs } = await sample()
  const response = await request(`${jobsPath}/file?engine=${engine}&diarize=true`, {
    method: 'POST', headers: { 'Content-Type': 'audio/wav' }, body: new Uint8Array(bytes),
  })
  expect(response.status, `${engine} submit HTTP status`).toBe(200)
  const { job_id: job } = await response.json()
  expect(job).toMatch(/^[a-f\d-]{36}$/)
  const deadline = Date.now() + 120_000
  const poll = AbortSignal.timeout(120_000)
  while (Date.now() < deadline) {
    const status = await request(`${jobsPath}/status/${job}`)
    expect(status.status).toBe(200)
    const receipt = await status.json()
    if (receipt.status === 'error') throw new Error(`${engine} transcription did not succeed: ${receipt.error}`)
    if (receipt.status === 'done') {
      const result = receipt.result as FileResult
      expect(result).toMatchObject({ engine, diarize: true })
      recognizable(result.text)
      expect(Math.abs(result.duration_sec * 1000 - durationMs)).toBeLessThan(1000)
      expect(result.sentences.length).toBeGreaterThan(0)
      let last = 0
      for (const { begin_ms: begin, end_ms: end, speaker_id: speaker } of result.sentences) {
        expect(Number.isInteger(speaker) && speaker >= 0).toBe(true)
        expect(Number.isSafeInteger(begin) && begin >= last).toBe(true)
        expect(Number.isSafeInteger(end) && end > begin && end <= durationMs + 1000).toBe(true)
        last = begin
      }
      return
    }
    await delay(1_000, undefined, { signal: poll })
  }
  throw new Error(`${engine} file transcription did not finish within the test window`)
}

it('DashScope Qwen reads a private OSS audio file and returns timed speaker segments', async () => {
  requireSettings(dashScopeKey, ...ossKeys)
  await transcribeFile('qwen')
})

it('MiniMax returns timed speaker segments for the public API upload contract', async () => {
  requireSettings(miniMaxKey)
  await transcribeFile('minimax')
})

interface Caption {
  type: string
  provider?: string
  text?: string
  begin_time?: number
  end_time?: number
  sentences?: Array<{ begin_ms: number; end_ms: number; speaker_id: number; text: string }>
}

async function realtime(path: '/ws/asr' | '/ws/diarize', provider: 'dashscope' | 'minimax') {
  const { pcm, durationMs } = await sample()
  const ws = new WebSocket(new URL(path, base.replace('http:', 'ws:')), {
    handshakeTimeout: 5000, headers: { Origin: base, Authorization: `Bearer ${token}` },
  })
  const frames = on(ws, 'message', { close: ['close'], signal: AbortSignal.timeout(150_000) })
  const text: string[] = []
  const read = async (): Promise<Caption> => {
    const message = await frames.next()
    if (message.done) throw new Error(`${provider} ${path} closed before sending its terminal frame`)
    const frame = JSON.parse((message.value[0] as RawData).toString()) as Caption
    if (frame.type === 'error') throw new Error(`${provider} ${path} reported a transcription error`)
    return frame
  }
  const waitForClose = new Promise<number>((resolve, reject) => {
    ws.once('close', resolve)
    ws.once('error', reject)
  })
  // The iterator can observe an error before the close result is awaited.
  void waitForClose.catch(() => {})
  try {
    expect(await read()).toMatchObject({ type: 'ready', provider })
    ws.send(JSON.stringify({ type: 'start', sample_rate: 16_000 }))
    expect(await read()).toMatchObject({ type: 'started' })
    for (let offset = 0; offset < pcm.length; offset += 3200) {
      ws.send(pcm.subarray(offset, offset + 3200))
      if (path === '/ws/asr' && provider === 'dashscope') await delay(100)
    }
    ws.send(JSON.stringify({ type: 'stop' }))
    for (;;) {
      const frame = await read()
      if (frame.type === 'stopped') break
      if (frame.type === 'final') {
        expect(Number.isSafeInteger(frame.begin_time) && frame.begin_time! >= 0).toBe(true)
        expect(Number.isSafeInteger(frame.end_time) && frame.end_time! > frame.begin_time! && frame.end_time! <= durationMs + 1000).toBe(true)
        text.push(frame.text ?? '')
      }
      if (frame.type === 'transcript') {
        for (const row of frame.sentences ?? []) {
          expect(Number.isSafeInteger(row.speaker_id) && row.speaker_id >= 0).toBe(true)
          expect(row.begin_ms >= 0 && row.end_ms > row.begin_ms && row.end_ms <= durationMs + 1000).toBe(true)
          text.push(row.text)
        }
      }
    }
    expect(await waitForClose).toBe(1000)
    recognizable(text.join(' '))
  } finally {
    ws.terminate()
    await frames.return?.()
  }
}

it('DashScope realtime ASR sends timestamped final captions and stops cleanly', async () => {
  requireSettings(dashScopeKey)
  await realtime('/ws/asr', 'dashscope')
})

it('DashScope diarization reads the short WAV tail and assigns speaker labels', async () => {
  requireSettings(dashScopeKey, ...ossKeys)
  await realtime('/ws/diarize', 'dashscope')
})

it('MiniMax realtime ASR drains file recognition after closing the PCM stream', async () => {
  requireSettings(miniMaxKey)
  const updated = await json(settingsPath, 'PUT', { asrProvider: 'minimax' })
  expect(updated.status).toBe(200)
  await updated.body?.cancel()
  try {
    await realtime('/ws/asr', 'minimax')
  } finally {
    const reset = await json(settingsPath, 'PUT', { asrProvider: 'dashscope' })
    await reset.body?.cancel()
    expect(reset.status).toBe(200)
  }
})

it('DashScope report selection is genuinely remote and saved references match source captions', async () => {
  requireSettings(dashScopeKey, selector)
  const id = `cloud-report-${randomUUID()}`
  const meeting = `/api/studio/meeting-storage/${id}`
  const now = Date.now()
  const captions = [
    { text: 'We agreed to publish on Friday.', timestamp: now + 2500, startTime: 2500, endTime: 4900 },
    { text: 'Kim will check the audio by Thursday.', timestamp: now + 7500, startTime: 7500, endTime: 9800 },
    { text: 'Is the fallback process ready?', timestamp: now + 14_750, startTime: 14_750, endTime: 16_500 },
  ]
  const created = await json(meeting, 'PUT', { title: 'Synthetic acceptance meeting', sentences: captions })
  expect(created.status).toBe(200)
  await created.body?.cancel()
  const response = await json(reportPath, 'POST', { sessionId: id, profile: 'default' })
  expect(response.status).toBe(200)
  expect(response.headers.get('Content-Type')).toContain('text/event-stream')
  const messages = (await response.text()).split('\n').filter(line => line.startsWith('data: ')).map(line => line.slice(6))
  expect(messages.pop()).toBe('[DONE]')
  expect(messages.length).toBe(1)
  const report = JSON.parse(messages[0])
  expect(report.method, 'report must come from remote selection').toBe('selected')
  const references = report.references as { index: number; startMs: number }[]
  expect(references.length).toBeGreaterThan(0)
  for (const { index, startMs } of references) {
    expect(captions[index - 1]?.startTime).toBe(startMs)
    expect(report.text).toContain(`(#meeting-source-${index})`)
  }
  const archive = await request(`${meeting}/json`)
  expect(archive.status).toBe(200)
  expect(await archive.json()).toMatchObject({ method: 'selected', references, transcriptSha256: report.transcriptSha256 })
})


it('DashScope Omni analyzes a spoken practice sample and produces a completed report stream', async () => {
  if (!process.env.DASHSCOPE_REALTIME_API_KEY?.trim()) requireSettings(dashScopeKey)
  const { bytes } = await sample()
  const text = process.env[expectedInput]!
  const config = { language: 'English', direction: 'conversation', difficulty: 'intermediate' }
  const response = await request('/api/studio/speech-practice/omni-analysis', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(85_000),
    body: JSON.stringify({ config, turns: [{ role: 'user', text }],
      audioSegments: [{ index: 1, text, wavBase64: bytes.toString('base64') }], frames: [], stream: true }),
  })
  expect(response.status).toBe(200)
  expect(response.headers.get('Content-Type')).toContain('text/event-stream')
  const events = (await response.text()).split('\n').filter(line => line.startsWith('data: ')).map(line => JSON.parse(line.slice(6)))
  expect(events[0]).toMatchObject({ type: 'meta', model: 'qwen3.5-omni-plus', audioSegments: 1, frames: 0 })
  expect(events.at(-1)).toEqual({ type: 'done' })
  expect(events.some(event => event.type === 'error')).toBe(false)
  expect(events.filter(event => event.type === 'delta').map(event => event.text).join('').trim().length).toBeGreaterThan(0)
})

it('DashScope meeting assistant returns a live analysis through the existing Socket.IO contract', async () => {
  const model = process.env.MEETING_ASSIST_MODEL?.trim() || process.env[selector]?.trim()
  requireSettings(dashScopeKey)
  if (!model) requireSettings(selector)
  const { registerMeetingAssistSocket } = await import('../../packages/server/src/modules/meetings/assist-socket')
  assistSockets = new SocketServer(server)
  registerMeetingAssistSocket(assistSockets, assist!)
  const sessionId = `cloud-assist-${randomUUID()}`
  const path = '/api/studio/meeting-asr/assist/'
  const invoke = async (action: string, payload = {}) => {
    const response = await json(path + action, 'POST', { sessionId, ...payload })
    await response.body?.cancel()
    expect(response.status).toBe(200)
  }
  const socket = io(base + '/meeting-assist', { auth: { token, profile: 'default' }, transports: ['websocket'], reconnection: false })
  try {
    await once(socket, 'connect', { signal: AbortSignal.timeout(5000) })
    expect(await socket.timeout(2000).emitWithAck('join', sessionId)).toBe(true)
    await invoke('start', { sceneTemplate: 'general', provider: 'alibaba', model })
    const outcome = new Promise<Record<string, unknown>>((resolve, reject) => {
      socket.once('analysis', resolve)
      socket.once('error', () => reject(new Error('Meeting assistant must return remote analysis without fallback')))
    })
    const caption = 'We agreed to release the test build on Friday. Kim will check the audio before that.'
    const [, round] = await Promise.all([invoke('sentence', { text: caption }).then(() => invoke('analyze')), outcome])
    expect(round).toMatchObject({ id: expect.any(String), keyPoint: expect.any(String), analysis: expect.any(String) })
    expect(`${round.keyPoint} ${round.analysis}`).toMatch(/friday|kim/i)
  } finally {
    socket.disconnect()
    const stopped = await json(path + 'stop', 'POST', { sessionId })
    await stopped.body?.cancel()
  }
})
