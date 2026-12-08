import { once } from 'node:events'
import { mkdtemp, mkdir, rm } from 'node:fs/promises'
import { request as openHttpRequest, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest'
import { pcmWave } from '../../packages/server/src/modules/speech/audio'
import { SpeechError } from '../../packages/server/src/modules/speech/errors'
import type { FileProvider, FileResult, TranscribeFile } from '../../packages/server/src/modules/meetings/file-provider'
import type { MeetingFileJobs } from '../../packages/server/src/modules/meetings/file-jobs'

const transcription = '/api/studio/meeting-asr/transcribe'
const reportPath = '/api/studio/meeting-asr/report/stream'
const meetingPath = '/api/studio/meeting-storage/browser-event'
const wav = pcmWave(Buffer.alloc(3200)).bytes
const provider = vi.fn<FileProvider>()
const transcribe = vi.fn<TranscribeFile>()
const fileResult: FileResult = { engine: 'qwen', diarize: true, duration_sec: 1.2, sample_rate: 16000,
  speakers: [0], text: '确认周五上线', warnings: [],
  sentences: [{ text: '确认周五上线', begin_ms: 100, end_ms: 1200, speaker_id: 0, sentence_id: 0 }] }
let home: string
let base: string
let server: Server
let jobs: MeetingFileJobs
let first: string
let second: string
let login: () => Promise<string>
let closeDb: () => void

function request(path: string, auth = first, override: RequestInit = {}) {
  const headers = new Headers(override.headers)
  if (auth) headers.set('Authorization', `Bearer ${auth}`)
  return fetch(base + path, { ...override, headers })
}

function json(path: string, method: string, data: unknown, auth = first, profile?: string) {
  return request(path, auth, { method, body: JSON.stringify(data),
    headers: { 'Content-Type': 'application/json', ...(profile ? { 'X-Hermes-Profile': profile } : {}) } })
}

function upload(query = 'engine=qwen&diarize=true', auth = first, bytes = wav, headers = {}) {
  return request(`${transcription}/file?${query}`, auth, { method: 'POST', body: new Uint8Array(bytes),
    headers: { 'Content-Type': 'audio/wav', ...headers } })
}

function archiveForm(metadata: unknown, bytes: Buffer) {
  const body = new FormData()
  body.set('metadata', JSON.stringify(metadata))
  body.set('audio', new Blob([new Uint8Array(bytes)], { type: 'audio/wav' }))
  return body
}

function archiveRecording(id: string, metadata: unknown, bytes = wav, auth = first, headers = {}) {
  return request('/api/studio/meeting-storage/' + id + '/audio', auth, { method: 'POST', body: archiveForm(metadata, bytes), headers })
}

const jobStatus = (id: string, auth = first, profile?: string) => request(`${transcription}/status/${id}`, auth,
  { headers: profile ? { 'X-Hermes-Profile': profile } : {} })

function sse(body: string): Array<Record<string, unknown> | string> {
  return body.split('\n').filter(line => line.startsWith('data: ')).map(line => {
    const payload = line.slice(6)
    return payload === '[DONE]' ? payload : JSON.parse(payload)
  })
}

beforeAll(async () => {
  home = await mkdtemp(join(tmpdir(), 'quant-meeting-file-report-'))
  vi.stubEnv('HERMES_WEB_UI_HOME', join(home, 'studio'))
  vi.stubEnv('HERMES_HOME', join(home, 'hermes'))
  vi.stubEnv('MEETING_REPORT_MODEL', '')
  vi.stubEnv('DASHSCOPE_API_KEY', '')
  await mkdir(join(home, 'hermes', 'profiles', 'operations'), { recursive: true })
  const { createHttpApp } = await import('../../packages/server/src/bootstrap/http')
  const { MeetingFileJobs } = await import('../../packages/server/src/modules/meetings/file-jobs')
  const { createAccount } = await import('../../packages/server/src/modules/studio/repositories/accounts')
  const { issueLoginSession } = await import('../../packages/server/src/modules/studio/services/login-sessions')
  ;({ closeDb } = await import('../../packages/server/src/db'))
  let count = 0
  login = async () => (await issueLoginSession(createAccount({ username: `report-${count++}`, salt: 'fixture',
    password_hash: 'fixture', created_at: Date.now() }, 'admin', 'active', ['default', 'operations'], 'default')))!
  first = await login()
  second = await login()
  jobs = new MeetingFileJobs(provider)
  server = createHttpApp('fixture-service', home, undefined, undefined, jobs).listen(0, '127.0.0.1')
  await once(server, 'listening')
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`
})

afterEach(() => {
  provider.mockReset()
  transcribe.mockReset()
})

afterAll(async () => {
  jobs?.close()
  if (server?.listening) await new Promise<void>(resolve => server.close(() => resolve()))
  closeDb?.()
  vi.unstubAllEnvs()
  if (home) await rm(home, { recursive: true, force: true })
})

it('accepts an existing client upload, reports progress, and isolates job results by account and Profile', async () => {
  const finish = Promise.withResolvers<FileResult>()
  provider.mockResolvedValue(transcribe)
  transcribe.mockImplementation(() => finish.promise)
  const response = await upload('engine=qwen&diarize=true&speakerCount=3&language=zh-CN&sessionId=h618-fixture')
  expect(response.status).toBe(200)
  const receipt = await response.json()
  expect(receipt).toMatchObject({ status: 'pending', job_id: expect.any(String) })
  expect(provider).toHaveBeenCalledWith('default', { engine: 'qwen', diarize: true, speakerCount: 3, language: 'zh-CN' })
  expect(transcribe.mock.calls[0][0].bytes).toEqual(wav)
  const status = await jobStatus(receipt.job_id)
  expect(status.headers.get('Cache-Control')).toBe('no-store')
  expect(await status.json()).toMatchObject({ status: 'running', progress: 0.15, result: null })
  expect((await jobStatus(receipt.job_id, second)).status).toBe(404)
  expect((await jobStatus(receipt.job_id, first, 'operations')).status).toBe(404)
  expect((await upload()).status).toBe(429)
  finish.resolve(fileResult)
  await expect.poll(async () => (await (await jobStatus(receipt.job_id)).json()).status).toBe('done')
  expect(await (await jobStatus(receipt.job_id)).json()).toMatchObject({ progress: 1, error: null, result: fileResult })
})

it('validates file settings, media, volume, and tenant before dispatching the transcription', async () => {
  expect((await upload(undefined, '')).status).toBe(401)
  expect((await upload(undefined, 'fixture-service')).status).toBe(401)
  expect((await upload('engine=qwen&profile=ungranted')).status).toBe(403)
  expect((await upload('engine=qwen&profile=operations', first, wav, { 'X-Hermes-Profile': 'default' })).status).toBe(403)
  const params = ['engine=invalid', 'engine=minimax&diarize=yes', 'engine=qwen&speakerCount=101',
    'engine=qwen&speakerCount=2&speakerCount=3', 'engine=qwen&language=abc12', 'engine=qwen&sessionId=invalid%20id']
  for (const query of params) expect((await upload(query)).status).toBe(400)
  expect((await upload()).status).toBe(503)
  expect(transcribe).not.toHaveBeenCalled()
  provider.mockResolvedValue(transcribe)
  expect((await upload(undefined, first, Buffer.alloc(0))).status).toBe(400)
  expect((await upload(undefined, first, Buffer.from('not audio'))).status).toBe(415)
  expect((await upload(undefined, first, wav, { 'Content-Encoding': 'gzip' })).status).toBe(415)
  expect((await upload(undefined, first, Buffer.alloc(24 * 1024 * 1024 + 1))).status).toBe(413)
  expect(transcribe).not.toHaveBeenCalled()
})

it('cancels jobs on logout, confines concurrent work and sanitizes provider errors', async () => {
  provider.mockResolvedValue(transcribe)
  const stopped = Promise.withResolvers<void>()
  transcribe.mockImplementation((_input, signal) => new Promise((_resolve, reject) => {
    signal.addEventListener('abort', () => { stopped.resolve(); reject(signal.reason) }, { once: true })
  }))
  // Use separate sessions and accounts so the shared cap is distinct from the single-account cap.
  const [a, b, c] = await Promise.all([login(), login(), login()])
  const responseA = await upload('engine=minimax', a)
  const resultA = await responseA.json()
  const responseB = await upload('engine=qwen', b)
  expect(responseB.status).toBe(200)
  expect((await upload('engine=qwen', c)).status).toBe(429)
  expect((await json('/api/auth/logout', 'POST', {}, a)).status).toBe(200)
  await stopped.promise
  expect((await jobStatus(resultA.job_id, a)).status).toBe(401)
  expect((await json('/api/auth/logout', 'POST', {}, b)).status).toBe(200)
  transcribe.mockRejectedValueOnce(new Error('upstream-token-should-never-be-returned'))
  const job = await (await upload(undefined, c)).json()
  await expect.poll(async () => (await (await jobStatus(job.job_id, c)).json()).error).toBe('File transcription provider is unavailable')
  transcribe.mockRejectedValueOnce(new SpeechError(502, 'File provider rejected this recording'))
  const known = await (await upload(undefined, c)).json()
  await expect.poll(async () => (await (await jobStatus(known.job_id, c)).json()).error).toBe('File provider rejected this recording')
})

it('streams citations using the exact subtitle indices and durations, persists the digest, and invalidates stale reports', async () => {
  const time = Date.now()
  const captions = [
    { text: '决定周五上线', timestamp: time, startTime: 2500 },
    { text: ' ', timestamp: time, startTime: 3400 },
    { text: 'Lin 负责测试清单', timestamp: time, startTime: 3_725_020 },
    { text: '外部接口还存在风险？', timestamp: time },
  ]
  const metadata = { title: '上线会议 <b>', sentences: captions }
  expect((await json(meetingPath, 'PUT', metadata)).status).toBe(200)
  const transcript = '[1] [00:02] [主持人] 决定周五上线\n[3] [01:02:05] Lin 负责测试清单\n[4] 外部接口还存在风险？'
  const response = await json(reportPath, 'POST', { sessionId: 'browser-event', transcript, profile: 'default', agentType: 'hermes' })
  expect(response.status).toBe(200)
  expect(response.headers.get('Content-Type')).toContain('text/event-stream')
  const [body, done] = sse(await response.text()) as [{ text: string; transcriptSha256: string; references: object[] }, string]
  expect(done).toBe('[DONE]')
  expect(body.text).toContain('上线会议 &lt;b&gt;')
  expect(body.text).toContain('[00:02](#meeting-source-1)')
  expect(body.text).toContain('[01:02:05](#meeting-source-3)')
  expect(body.text).toContain('[字幕 4](#meeting-source-4)')
  expect(body.text).not.toContain('#meeting-source-2')
  expect(body.references).toEqual([{ index: 1, startMs: 2500 }, { index: 3, startMs: 3_725_020 }, { index: 4, startMs: null }])
  expect(body.transcriptSha256).toMatch(/^[a-f0-9]{64}$/)
  expect((await request(meetingPath + '/json', second)).status).toBe(404)
  expect((await request(meetingPath + '/json', first, { headers: { 'X-Hermes-Profile': 'operations' } })).status).toBe(404)
  closeDb()
  expect(await (await request(meetingPath + '/json')).json()).toMatchObject({ markdown: body.text, transcriptSha256: body.transcriptSha256 })
  expect((await json(meetingPath, 'PUT', { ...metadata, sentences: [{ ...captions[0], text: '决定下周上线' }] })).status).toBe(200)
  expect((await request(meetingPath + '/json')).status).toBe(404)
  expect((await json(meetingPath, 'DELETE', {})).status).toBe(200)
})

it('uses the archived H618 transcript and can render a browser snapshot before its first save', async () => {
  const id = 'h618-report-fixture'
  const path = `/api/studio/meeting-storage/${id}`
  const { storeMeeting } = await import('../../packages/server/src/modules/meetings/metadata')
  const me = await (await request('/api/auth/me')).json()
  const stored = { title: '设备会议', source: 'h618', createdAt: Date.now(),
    sentences: [{ text: '原始设备字幕', timestamp: Date.now(), startTime: 9000 }] }
  storeMeeting(me.user.id, 'default', id, stored)
  expect((await json(path, 'PUT', { title: '设备会议', source: 'web' })).status).toBe(200)
  expect(await (await request(path)).json()).toMatchObject(stored)
  const response = await json(reportPath, 'POST', { sessionId: id, transcript: '[1] [59:55] forged text' })
  const document = await response.text()
  expect(document).toContain('原始设备字幕 [00:09](#meeting-source-1)')
  expect(document).not.toContain('forged text')
  expect((await json(reportPath, 'POST', { sessionId: id }, second)).status).toBe(404)

  const pending = await json(reportPath, 'POST', { sessionId: 'pending-first-save', transcript: '[2] [00:07] 本地字幕 <img src=x>' })
  expect(await pending.text()).toContain('本地字幕 &lt;img src=x&gt; [00:07](#meeting-source-2)')
  expect((await request('/api/studio/meeting-storage/pending-first-save/json')).status).toBe(404)
  expect((await json(path, 'DELETE', {})).status).toBe(200)
})

it('publishes browser audio and captions together and accepts an identical retry without undoing later edits', async () => {
  const id = 'atomic-browser-recording'
  const path = '/api/studio/meeting-storage/' + id
  const initial = { id, title: 'Browser meeting', source: 'browser', createdAt: Date.now(), audioDuration: 0.1,
    transcriptIncomplete: true, sentences: [{ text: 'First caption', timestamp: Date.now(), startTime: 25, endTime: 80, speaker: '1' }] }
  const responses = await Promise.all([archiveRecording(id, initial), archiveRecording(id, initial)])
  for (const response of responses) expect(await response.json()).toEqual({ success: true })
  expect(await (await request(path)).json()).toEqual(initial)
  expect(await (await request(path + '/transcript')).json()).toEqual({ sentences: initial.sentences })
  expect(await (await request('/api/studio/meeting-storage?view=summary')).json()).toMatchObject({ meetings: expect.arrayContaining([id]) })
  const playback = await request(path + '/audio', first, { headers: { Range: 'bytes=0-11' } })
  expect(playback.status).toBe(206)
  expect(Buffer.from(await playback.arrayBuffer())).toEqual(wav.subarray(0, 12))
  expect((await request(path, second)).status).toBe(404)
  expect((await request(path + '/audio', first, { headers: { 'X-Hermes-Profile': 'operations' } })).status).toBe(404)
  const edit = { ...initial, title: 'Edited meeting' }
  expect((await json(path, 'PUT', edit)).status).toBe(200)
  closeDb()
  expect((await archiveRecording(id, initial)).status).toBe(200)
  expect(await (await request(path)).json()).toEqual(edit)
  expect((await archiveRecording(id, edit)).status).toBe(409)
  expect((await archiveRecording(id, initial, pcmWave(Buffer.alloc(3200, 1)).bytes)).status).toBe(409)
})

it('leaves no visible archive on invalid or failed upload and keeps the H618 route separate', async () => {
  const id = 'atomic-browser-failure'
  const path = '/api/studio/meeting-storage/' + id
  const metadata = { id, source: 'browser', title: 'Failed browser archive', createdAt: Date.now(), audioDuration: 0.1, sentences: [] }
  expect((await archiveRecording(id, metadata, wav, '')).status).toBe(401)
  expect((await archiveRecording(id, metadata, wav, first, { 'X-Hermes-Profile': 'ungranted' })).status).toBe(403)
  expect((await archiveRecording(id, { ...metadata, id: 'wrong' })).status).toBe(400)
  expect((await archiveRecording(id, { ...metadata, sentences: { unexpected: [] } })).status).toBe(400)
  expect((await archiveRecording(id, metadata, Buffer.from('not audio'))).status).toBe(415)
  expect((await request(path)).status).toBe(404)
  expect((await request(path + '/audio')).status).toBe(404)

  const { getDb } = await import('../../packages/server/src/db')
  const db = getDb()!
  db.exec(`CREATE TEMP TRIGGER reject_test_recording BEFORE INSERT ON meeting_browser_audio
    WHEN NEW.meeting_id = '${id}' BEGIN SELECT RAISE(ABORT, 'recording write failed'); END;`)
  try {
    expect((await archiveRecording(id, metadata)).status).toBe(500)
    expect((await request(path)).status).toBe(404)
    expect((await request(path + '/audio')).status).toBe(404)
  } finally {
    db.exec('DROP TRIGGER reject_test_recording')
  }
  expect((await archiveRecording(id, metadata)).status).toBe(200)

  const device = await request(path + '-device', first, { method: 'PUT', headers: { 'Content-Type': 'application/json', 'X-Keli-Device': 'h618' },
    body: JSON.stringify({ ...metadata, id: `${id}-device`, source: 'h618' }) })
  expect(device.status).toBe(200)
  expect((await archiveRecording(`${id}-device`, { ...metadata, id: `${id}-device` })).status).toBe(409)
})

it('does not restore a deleted archive when an in-flight retry finishes', async () => {
  const id = 'atomic-browser-deleted'
  const path = '/api/studio/meeting-storage/' + id
  const metadata = { id, source: 'browser', title: 'Deleted meeting', createdAt: Date.now(), audioDuration: 0.1,
    sentences: [{ text: 'Transcript '.repeat(600), timestamp: Date.now(), startTime: 10 }] }
  expect((await archiveRecording(id, metadata)).status).toBe(200)
  const form = new Request(base + path + '/audio', { method: 'POST', body: archiveForm(metadata, wav) })
  const bytes = Buffer.from(await form.arrayBuffer())
  const started = Promise.withResolvers<void>()
  server.once('request', req => {
    // Wait for the upload reader to start after the controller has captured the old receipt.
    req.on('newListener', event => { if (event === 'readable') started.resolve() })
  })
  const response = Promise.withResolvers<number | undefined>()
  const retry = openHttpRequest(form.url, { method: 'POST', headers: { Authorization: 'Bearer ' + first,
    'Content-Type': form.headers.get('content-type')!, 'Content-Length': bytes.length } }, reply => {
    reply.resume()
    response.resolve(reply.statusCode)
  })
  retry.on('error', response.reject)
  try {
    retry.write(bytes.subarray(0, 150))
    await Promise.race([started.promise, response.promise.then(status => { throw new Error('Upload ended early with status ' + status) })])
    expect((await json(path, 'DELETE', {})).status).toBe(200)
    retry.end(bytes.subarray(150))
    expect(await response.promise).toBe(409)
    expect((await request(path)).status).toBe(404)
    expect((await request(path + '/audio')).status).toBe(404)
  } finally {
    retry.destroy()
  }
})

it('rejects wrong credentials, conflicting Profile, malformed source references, and invalid identifiers', async () => {
  expect((await json(reportPath, 'POST', { sessionId: 'missing' }, '')).status).toBe(401)
  expect((await json(reportPath, 'POST', { sessionId: 'bad id' })).status).toBe(400)
  expect((await json(reportPath, 'POST', { sessionId: 'missing', profile: 'operations' })).status).toBe(403)
  expect((await json(reportPath + '?profile=operations', 'POST', { sessionId: 'missing' }, first, 'default')).status).toBe(403)
  expect((await request('/api/studio/meeting-storage/missing/json?profile=operations', first,
    { headers: { 'X-Hermes-Profile': 'default' } })).status).toBe(403)
  expect((await json(reportPath, 'POST', { sessionId: 'missing' })).status).toBe(404)
  expect((await json(meetingPath, 'PUT', { title: '空会议' })).status).toBe(200)
  expect((await json(reportPath, 'POST', { sessionId: 'browser-event' })).status).toBe(400)
  expect((await json(meetingPath, 'DELETE', {})).status).toBe(200)
  expect((await json(reportPath, 'POST', { sessionId: 'missing', transcript: null })).status).toBe(400)
  expect((await json(reportPath, 'POST', { sessionId: 'missing', transcript: 'a'.repeat(384 * 1024 + 1) })).status).toBe(413)
  for (const transcript of ['[1] [00:60] bad', '[1] one\n[1] repeated', '[1] one\nsecond', '[10001] out of range']) {
    expect((await json(reportPath, 'POST', { sessionId: 'missing', transcript })).status).toBe(400)
  }
  expect((await request('/api/studio/meeting-storage/bad%20id/json')).status).toBe(400)
})

it('terminates an in-flight SSE report when its stored transcript changes without saving stale references', async () => {
  const delivery = Promise.withResolvers<Response>()
  const upstream = Promise.withResolvers<void>()
  const actualFetch = fetch
  const gateway = vi.spyOn(globalThis, 'fetch').mockImplementation((url, init) => {
    if (new URL(String(url)).hostname !== 'dashscope.aliyuncs.com') return actualFetch(url, init)
    upstream.resolve()
    return delivery.promise
  })
  vi.stubEnv('MEETING_REPORT_MODEL', 'qwen-plus')
  vi.stubEnv('DASHSCOPE_API_KEY', 'fixture-test-credential')
  const time = Date.now()
  try {
    expect((await json(meetingPath, 'PUT', { sentences: [{ text: '原始字幕', startTime: 1500, timestamp: time }] })).status).toBe(200)
    const response = await json(reportPath, 'POST', { sessionId: 'browser-event' })
    expect(response.status).toBe(200)
    await upstream.promise
    expect((await json(meetingPath, 'PUT', { sentences: [{ text: '更新字幕', startTime: 4000, timestamp: time }] })).status).toBe(200)
    delivery.resolve(Response.json({ choices: [{ message: { content: '{"overview":[1],"decisions":[],"actions":[],"questions":[]}' } }] }))
    expect(sse(await response.text())).toEqual([{ error: { message: 'Meeting transcript changed while generating the report', type: 'meeting_report_failed' } }])
    expect((await request(meetingPath + '/json')).status).toBe(404)
    expect((await json(meetingPath, 'DELETE', {})).status).toBe(200)
  } finally {
    gateway.mockRestore()
    vi.stubEnv('MEETING_REPORT_MODEL', '')
    vi.stubEnv('DASHSCOPE_API_KEY', '')
  }
})

it('retains a bounded history, expires old receipts, and rejects inconsistent job ownership', async () => {
  const { authenticateLoginToken } = await import('../../packages/server/src/modules/studio/services/login-sessions')
  const { MeetingFileJobs } = await import('../../packages/server/src/modules/meetings/file-jobs')
  const identity = (await authenticateLoginToken(first))!
  const owner = { userId: identity.user.id, profile: 'default' }
  const options = { engine: 'qwen', diarize: true } as const
  const service = new MeetingFileJobs(provider)
  const audio = pcmWave(Buffer.alloc(3200))
  const now = Date.now()
  const clock = vi.spyOn(Date, 'now').mockReturnValue(now)
  try {
    expect(() => service.start({ ...owner, userId: owner.userId + 1 }, identity, options, audio, async () => fileResult))
      .toThrow('File transcription session is unavailable')
    const ids = []
    for (let index = 0; index < 33; index++) {
      const job = service.start(owner, identity, options, audio, async () => fileResult)
      ids.push(job.job_id)
      await new Promise(resolve => setImmediate(resolve))
      expect(service.get(owner, job.job_id)?.status).toBe('done')
    }
    expect(service.get(owner, ids[0])).toBeUndefined()
    expect(service.get(owner, ids[1])?.status).toBe('done')
    clock.mockReturnValue(now + 61 * 60_000)
    expect(service.get(owner, ids[1])).toBeUndefined()
  } finally {
    clock.mockRestore()
    service.close()
  }
})

it('settles an expired provider deadline with no partial transcript', async () => {
  const { authenticateLoginToken } = await import('../../packages/server/src/modules/studio/services/login-sessions')
  const { MeetingFileJobs } = await import('../../packages/server/src/modules/meetings/file-jobs')
  const identity = (await authenticateLoginToken(first))!
  const owner = { userId: identity.user.id, profile: 'default' }
  const service = new MeetingFileJobs(provider)
  const deadline = vi.spyOn(AbortSignal, 'timeout').mockReturnValueOnce(AbortSignal.abort(new DOMException('fixture deadline', 'TimeoutError')))
  try {
    const job = service.start(owner, identity, { engine: 'qwen', diarize: true }, pcmWave(Buffer.alloc(3200)), async () => fileResult)
    await new Promise(resolve => setImmediate(resolve))
    expect(service.get(owner, job.job_id)).toMatchObject({ status: 'error', error: 'File transcription timed out', result: null })
  } finally {
    deadline.mockRestore()
    service.close()
  }
})

it('persists the audio the existing file client sends concurrently with the first metadata write', async () => {
  const path = '/api/studio/meeting-storage/browser-upload'
  const upload = request(path + '/audio', first, { method: 'POST', body: new Uint8Array(wav), headers: { 'Content-Type': 'audio/wav' } })
  expect((await json(path, 'PUT', { title: '录音文件' })).status).toBe(200)
  expect((await upload).status).toBe(200)
  const audio = await request(path + '/audio')
  expect(audio.headers.get('Content-Type')).toContain('audio/wav')
  expect(Buffer.from(await audio.arrayBuffer())).toEqual(wav)
  const range = await request(path + '/audio', first, { headers: { Range: 'bytes=0-3' } })
  expect(range.status).toBe(206)
  expect(await range.text()).toBe('RIFF')
  expect((await request(path + '/audio', second)).status).toBe(404)
  expect((await request(path + '/audio', first, { headers: { 'X-Hermes-Profile': 'operations' } })).status).toBe(404)
  expect((await json(path, 'DELETE', {})).status).toBe(200)
  expect((await request(path + '/audio')).status).toBe(404)
  expect((await request(path + '/audio', first, { method: 'POST', body: new Uint8Array(wav), headers: { 'Content-Type': 'audio/wav' } })).status).toBe(404)
})
