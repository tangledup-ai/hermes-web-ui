import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { pcmWave } from '../../packages/server/src/modules/speech/audio'
import type * as providers from '../../packages/server/src/modules/meetings/file-provider'
import type * as reports from '../../packages/server/src/modules/meetings/report'

const recording = pcmWave(Buffer.alloc(3200))
const signal = () => new AbortController().signal
let home: string
let file: typeof providers
let report: typeof reports
let read: (profile: string) => Promise<(key: string) => string>

beforeAll(async () => {
  home = await mkdtemp(join(tmpdir(), 'quant-report-provider-'))
  vi.stubEnv('HERMES_HOME', home)
  vi.stubEnv('HERMES_WEB_UI_HOME', join(home, 'studio'))
  for (const key of ['DASHSCOPE_API_KEY', 'DASHSCOPE_ASR_WS_URL', 'DASHSCOPE_ASR_MODEL', 'DASHSCOPE_FILE_ASR_MODEL', 'OSS_BUCKET', 'OSS_ACCESS_KEY_ID',
    'OSS_ACCESS_KEY_SECRET', 'MINIMAX_API_KEY', 'MINIMAX_BASE_URL', 'MINIMAX_ASR_MODEL', 'MEETING_REPORT_MODEL']) vi.stubEnv(key, '')
  await mkdir(join(home, 'profiles', 'operations'), { recursive: true })
  file = await import('../../packages/server/src/modules/meetings/file-provider')
  report = await import('../../packages/server/src/modules/meetings/report')
  read = (await import('../../packages/server/src/modules/meetings/asr-settings')).meetingEnvironment
})

afterAll(async () => {
  vi.unstubAllEnvs()
  if (home) await rm(home, { recursive: true, force: true })
})

it('uses profile credentials for each file engine and rejects unapproved provider configuration', async () => {
  const env = join(home, 'profiles', 'operations', '.env')
  const miniMax = { engine: 'minimax', diarize: false } as const
  const qwen = { engine: 'qwen', diarize: false } as const
  expect(await file.configuredFileProvider('default', miniMax)).toBeUndefined()
  expect(await file.configuredFileProvider('default', qwen)).toBeUndefined()
  await writeFile(env, 'MINIMAX_API_KEY=fixture-minimax\nMINIMAX_BASE_URL=https://api.minimax.io/v1\n' +
    'DASHSCOPE_API_KEY=fixture-dashscope\nOSS_BUCKET=fixture-bucket\nOSS_ACCESS_KEY_ID=FixtureKey\nOSS_ACCESS_KEY_SECRET=fixture-oss\n')
  expect(await file.configuredFileProvider('operations', miniMax)).toBeTypeOf('function')
  expect(await file.configuredFileProvider('operations', qwen)).toBeTypeOf('function')
  expect(file.miniMaxSettings(await read('operations'))?.url.href).toBe('https://api.minimax.io/v1/speech_to_text')
  await writeFile(env, 'MINIMAX_API_KEY=fixture-minimax\nMINIMAX_BASE_URL=https://unapproved.example\n')
  await expect(file.configuredFileProvider('operations', miniMax)).rejects.toMatchObject({ status: 503 })
  await writeFile(env, 'DASHSCOPE_API_KEY=fixture-dashscope\nOSS_BUCKET=fixture-bucket\nOSS_ACCESS_KEY_ID=FixtureKey\n' +
    'OSS_ACCESS_KEY_SECRET=fixture-oss\nDASHSCOPE_FILE_ASR_MODEL=unknown-model\n')
  await expect(file.configuredFileProvider('operations', qwen)).rejects.toMatchObject({ status: 503 })
})

it('submits Qwen file options, normalizes mono input, and retains timestamps and speaker zero', async () => {
  const response = { properties: { original_sampling_rate: 16_000, original_duration_in_milliseconds: 250 },
    transcripts: [{ content_duration_in_milliseconds: 150,
    sentences: [{ text: ' 第一行 ', begin_time: 10, end_time: 50, speaker_id: 0 },
      { text: '另一人', begin_time: 60, end_time: 140, speaker_id: 1 }] }] }
  const call = vi.fn(async () => response)
  const model = 'qwen-audio-3.1-asr-flash-filetrans'
  const options = { engine: 'qwen', diarize: true, speakerCount: 2, language: 'zh-CN' } as const
  const result = await file.qwenFileTranscription(options, model, async (media, name, params, cancel, limit) => {
    expect(media.format).toBe('flac')
    expect(media.bytes.subarray(0, 4).toString()).toBe('fLaC')
    expect(name).toBe(model)
    expect(params).toEqual({ channel_id: [0], diarization_enabled: true, speaker_count: 2, language_hints: ['zh'] })
    expect(cancel.aborted).toBe(false)
    expect(limit).toBe(8 * 1024 * 1024)
    return call()
  })(recording, signal())
  expect(result).toMatchObject({ engine: 'qwen', diarize: true, text: '第一行\n另一人', duration_sec: 0.25, speakers: [0, 1] })
  expect(result.sentences[0]).toEqual({ text: '第一行', begin_ms: 10, end_ms: 50, speaker_id: 0, sentence_id: 0 })
  const legacy = file.qwenFileResult({ transcripts: response.transcripts }, options)
  expect(legacy).toMatchObject({ duration_sec: 0.15 })
  const plain = await file.qwenFileTranscription({ engine: 'qwen', diarize: false }, model, async (media, _model, params) => {
    expect(media).toBe(recording)
    expect(params).toEqual({ channel_id: [0], diarization_enabled: false })
    return response
  })(recording, signal())
  expect(plain.speakers).toEqual([])
  expect(plain.sentences[0].speaker_id).toBe(-1)
})

it('validates Qwen response shape, timeline, speaker labels and total text size', () => {
  const options = { engine: 'qwen', diarize: true } as const
  expect(file.qwenFileResult({ transcripts: [] }, options)).toMatchObject({ sentences: [], duration_sec: 0, text: '' })
  for (const data of [{}, { transcripts: [null, null] }, { transcripts: [{ sentences: 'not an array' }] },
    { transcripts: [{ sentences: [{ text: 'x', begin_time: 0, end_time: 1 }] }] },
    { transcripts: [{ sentences: [{ text: 'x', begin_time: -1, end_time: 1, speaker_id: 0 }] }] },
    { transcripts: [{ sentences: [{ text: 'x', begin_time: 2, end_time: 1, speaker_id: 0 }] }] },
    { transcripts: [{ sentences: Array.from({ length: 10 }, () => ({ text: 'x'.repeat(16_000), begin_time: 0, end_time: 1, speaker_id: 0 })) }] }]) {
    expect(() => file.qwenFileResult(data, options)).toThrow()
  }
})

it('sends MiniMax multipart file and converts seconds to millisecond references with scoped speaker IDs', async () => {
  const options = { engine: 'minimax', diarize: true, speakerCount: 3, language: 'en-US' } as const
  const settings = { apiKey: 'fixture-key', model: 'asr-1.0', url: new URL('https://api.minimax.cn/v1/speech_to_text') }
  const request = vi.fn<typeof fetch>(async (url, init) => {
    expect(String(url)).toBe(settings.url.href)
    expect(new Headers(init?.headers).get('authorization')).toBe('Bearer fixture-key')
    expect(new Headers(init?.headers).get('language')).toBe('en-US')
    expect(init?.redirect).toBe('error')
    const form = init?.body as FormData
    const input = form.get('file') as File
    expect(input.name).toBe('meeting.wav')
    expect(Buffer.from(await input.arrayBuffer())).toEqual(recording.bytes)
    expect(form.get('model')).toBe('asr-1.0')
    expect(form.get('response_format')).toBe('verbose_json')
    expect(form.get('timestamp_level')).toBe('sentence')
    return Response.json({ duration: 1.3, segments: [{ text: 'Decide Friday', start: 0.125, end: 1.28, speaker: 'S1' },
      { text: 'I agree', start: 0.5, end: 1.05, speaker: 'S2' }] })
  })
  const data = await file.miniMaxFileTranscription(settings, options, request)(recording, signal())
  expect(data).toMatchObject({ duration_sec: 1.3, warnings: [expect.any(String)], speakers: [0, 1], engine: 'minimax' })
  expect(data.sentences[0]).toEqual({ text: 'Decide Friday', begin_ms: 125, end_ms: 1280, speaker_id: 0, sentence_id: 0 })
  const plain = await file.miniMaxFileTranscription(settings, { engine: 'minimax', diarize: false }, async () =>
    Response.json({ duration: 1, segments: [{ text: 'Plain', start: 0, end: 1 }] }))(recording, signal())
  expect(plain.sentences[0].speaker_id).toBe(-1)
  expect(plain.warnings).toEqual([])
})

it('sanitizes MiniMax failures, preserves provider input limits, and refuses missing labels', async () => {
  const settings = { apiKey: 'fixture-key', model: 'asr-1.0', url: new URL('https://api.minimax.cn/v1/speech_to_text') }
  const options = { engine: 'minimax', diarize: true } as const
  for (const [providerStatus, status] of [[400, 400], [413, 413], [429, 429], [401, 502]]) {
    const transcribe = file.miniMaxFileTranscription(settings, options, async () => new Response('secret diagnostic', { status: providerStatus }))
    await expect(transcribe(recording, signal())).rejects.toMatchObject({ status, message: expect.not.stringContaining('secret diagnostic') })
  }
  const transcribe = file.miniMaxFileTranscription(settings, options, async () =>
    Response.json({ duration: 1, segments: [{ text: 'Missing', start: 0, end: 1 }] }))
  await expect(transcribe(recording, signal())).rejects.toMatchObject({ status: 502 })
})

it('accepts only existing model-selected references and falls back on bad output or failure', async () => {
  const sources = [{ index: 1, text: '决定周五上线', startMs: 1280 }, { index: 3, text: 'Lin 负责清单 [文档](https://example.test)', startMs: null }]
  const outline = { overview: [3, 3], actions: [1], decisions: [], questions: [] }
  const chosen = await report.buildMeetingReport('default', '标题', sources, signal(), async () => outline)
  expect(chosen.method).toBe('selected')
  expect(chosen.markdown).toContain('[字幕 3](#meeting-source-3)')
  expect(chosen.markdown).toContain('\\[文档\\]\\(https://example.test\\)')
  expect(chosen.references).toEqual([{ index: 3, startMs: null }, { index: 1, startMs: 1280 }])
  for (const selection of [{ ...outline, overview: [999] }, { ...outline, overview: [] }, undefined]) {
    const data = await report.buildMeetingReport('default', '', sources, signal(), async () => selection)
    expect(data.method).toBe('extractive')
    expect(data.markdown).toContain('[00:01](#meeting-source-1)')
    expect(data.markdown).not.toContain('#meeting-source-999')
  }
  expect((await report.buildMeetingReport('default', '', sources, signal(), async () => { throw Error('provider diagnostic') })).method).toBe('extractive')
  const aborted = new AbortController()
  aborted.abort()
  await expect(report.buildMeetingReport('default', '', sources, aborted.signal, async () => outline)).rejects.toMatchObject({ name: 'AbortError' })
  await expect(report.buildMeetingReport('default', '', [], signal(), async () => outline)).rejects.toMatchObject({ status: 400 })
  await expect(report.buildMeetingReport('default', '', [{ index: 1, startMs: 0, text: 'x'.repeat(384 * 1024 + 1) }], signal())).rejects.toMatchObject({ status: 413 })
})

it('requests a tool-free JSON selection from the configured Profile and recognizes model failures', async () => {
  const env = join(home, 'profiles', 'operations', '.env')
  const sources = [{ index: 1, text: '原句', startMs: 9000 }]
  expect(await report.configuredReportSelector('default', sources, signal())).toBeUndefined()
  await writeFile(env, 'MEETING_REPORT_MODEL=qwen-plus\n')
  expect(await report.configuredReportSelector('operations', sources, signal())).toBeUndefined()
  await writeFile(env, 'MEETING_REPORT_MODEL=qwen-plus\nDASHSCOPE_API_KEY=fixture-key\n')
  const outline = { overview: [1], actions: [], decisions: [], questions: [] }
  expect(await report.configuredReportSelector('operations', sources, signal(), async (url, init) => {
    expect(String(url)).toBe('https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions')
    expect(init?.redirect).toBe('error')
    const body = JSON.parse(String(init?.body))
    expect(body).toMatchObject({ model: 'qwen-plus', response_format: { type: 'json_object' }, stream: false })
    expect(body.tools).toBeUndefined()
    expect(JSON.parse(body.messages[1].content)).toEqual([{ index: 1, text: '原句' }])
    return Response.json({ choices: [{ message: { content: JSON.stringify(outline) } }] })
  })).toEqual(outline)
  for (const response of [new Response(null, { status: 502 }), Response.json({ choices: [] }), Response.json({ choices: [{ message: {} }] })]) {
    await expect(report.configuredReportSelector('operations', sources, signal(), async () => response)).rejects.toMatchObject({ status: 502 })
  }
})
