import type { Recording } from '../speech/audio'
import { SpeechError } from '../speech/errors'
import { meetingAudioFlac } from '../speech/providers/ffmpeg'
import { meetingEnvironment, readMeetingAsrSettings } from './asr-settings'
import { dashScopeFileRecognition, providerJson, providerObject, readMeetingOssSettings } from './diarize-provider'

export type TranscriptionEngine = 'qwen' | 'minimax'

export interface FileOptions {
  engine: TranscriptionEngine
  diarize: boolean
  speakerCount?: number
  language?: string
}

interface FileSentence {
  text: string
  begin_ms: number
  end_ms: number
  speaker_id: number
  sentence_id: number
}

export interface FileResult {
  engine: TranscriptionEngine
  diarize: boolean
  duration_sec: number
  sample_rate: number
  sentences: FileSentence[]
  speakers: number[]
  text: string
  warnings: string[]
}

export type TranscribeFile = (recording: Recording, signal: AbortSignal) => Promise<FileResult>
export type FileProvider = (profile: string, options: FileOptions) => Promise<TranscribeFile | undefined>

const responseLimit = 8 * 1024 * 1024
const qwenModels = new Set(['qwen-audio-3.1-asr-flash-filetrans', 'qwen-audio-3.0-asr-flash-filetrans'])
const miniMaxOrigins = new Set(['api.minimax.cn', 'api.minimax.io', 'api.minimaxi.com'])

export function miniMaxConfiguration(read: (key: string) => string) {
  const apiKey = read('MINIMAX_API_KEY')
  const base = URL.parse(read('MINIMAX_BASE_URL') || 'https://api.minimax.cn')
  const model = read('MINIMAX_ASR_MODEL') || 'asr-1.0'
  if (!base || base.protocol !== 'https:' || !miniMaxOrigins.has(base.hostname) || base.port || base.username || base.password ||
      base.search || base.hash || !['/', '/v1', '/v1/'].includes(base.pathname) || model !== 'asr-1.0' || (apiKey && !/^[\x21-\x7e]{1,512}$/.test(apiKey))) {
    throw new SpeechError(503, 'Invalid MiniMax file transcription configuration')
  }
  return { apiKey, model, url: new URL('/v1/speech_to_text', base) }
}

export function miniMaxSettings(read: (key: string) => string) {
  if (read('MINIMAX_API_KEY')) return miniMaxConfiguration(read)
}

const secondsLimit = 24 * 60 * 60
function timestamp(value: unknown, scale: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value * scale > secondsLimit * 1000) {
    throw new SpeechError(502, 'Invalid file transcription timestamps')
  }
  return Math.round(value * scale)
}

function fileSentence(text: unknown, begin: unknown, end: unknown, speaker: number, id: number, scale: number): FileSentence {
  const start = timestamp(begin, scale)
  const finish = timestamp(end, scale)
  if (typeof text !== 'string' || text.length > 16_384 || finish < start) throw new SpeechError(502, 'Invalid file transcription sentence')
  return { text: text.trim(), begin_ms: start, end_ms: finish, speaker_id: speaker, sentence_id: id }
}

function inputRows(value: unknown): unknown[] {
  if (!Array.isArray(value) || value.length > 4_000) throw new SpeechError(502, 'Invalid file transcription segments')
  return value
}

function result(options: FileOptions, rows: FileSentence[], durationMs: number, sampleRate: number, warnings: string[]): FileResult {
  const sentences = rows.filter(row => row.text).sort((first, second) => first.begin_ms - second.begin_ms)
  const speakers = [...new Set(sentences.map(row => row.speaker_id).filter(speaker => speaker >= 0))].sort((a, b) => a - b)
  if (sentences.reduce((size, row) => size + Buffer.byteLength(row.text), 0) > 128 * 1024) {
    throw new SpeechError(502, 'File transcript exceeds its size limit')
  }
  const end = sentences.reduce((max, row) => Math.max(max, row.end_ms), durationMs)
  return { engine: options.engine, diarize: options.diarize, duration_sec: end / 1000, sample_rate: sampleRate,
    sentences, speakers, text: sentences.map(row => row.text).join('\n'), warnings }
}

export function qwenFileResult(output: Record<string, unknown>, options: FileOptions): FileResult {
  const transcripts = inputRows(output.transcripts)
  if (transcripts.length > 1) throw new SpeechError(502, 'Expected one file transcription channel')
  const channel = transcripts.length ? providerObject(transcripts[0]) : { sentences: [] }
  const rows = inputRows(channel.sentences).map((raw, index) => {
    const { text, begin_time, end_time, speaker_id } = providerObject(raw)
    if (options.diarize && (typeof speaker_id !== 'number' || !Number.isSafeInteger(speaker_id) || speaker_id < 0 || speaker_id > 99)) {
      throw new SpeechError(502, 'Missing file transcription speaker label')
    }
    return fileSentence(text, begin_time, end_time, options.diarize ? speaker_id as number : -1, index, 1)
  })
  const header = output.properties ? providerObject(output.properties) : {}
  const duration = timestamp(header.original_duration_in_milliseconds ?? channel.content_duration_in_milliseconds ?? 0, 1)
  const rate = header.original_sampling_rate
  return result(options, rows, duration, typeof rate === 'number' && rate > 0 ? rate : 16_000, [])
}

export function miniMaxFileTranscription(settings: NonNullable<ReturnType<typeof miniMaxSettings>>, options: FileOptions, request = fetch): TranscribeFile {
  return async (recording, signal) => {
    const audio = recording.format === 'webm' || recording.format === 'm4a' ? await meetingAudioFlac(recording, signal) : recording
    const form = new FormData()
    form.set('model', settings.model)
    form.set('file', new Blob([new Uint8Array(audio.bytes)], { type: audio.mediaType }), `meeting.${audio.format}`)
    form.set('response_format', 'verbose_json')
    form.set('timestamp_level', 'sentence')
    form.set('stream', 'false')
    const headers = { Authorization: `Bearer ${settings.apiKey}`, ...(options.language ? { language: options.language } : {}) }
    const response = await request(settings.url, { method: 'POST', redirect: 'error', signal, headers, body: form })
    if (!response.ok) {
      await response.body?.cancel().catch(() => {})
      const status = [400, 413, 422, 429].includes(response.status) ? response.status : 502
      throw new SpeechError(status, status === 400 ? 'MiniMax rejected this recording. It accepts up to 500 seconds per file.' : 'MiniMax file transcription failed')
    }
    const data = await providerJson(response, responseLimit)
    const speakers = new Map<string, number>()
    const rows = inputRows(data.segments).map((raw, index) => {
      const { text, start, end, speaker } = providerObject(raw)
      let label = -1
      if (options.diarize) {
        if (typeof speaker !== 'string' || !/^[A-Za-z0-9_-]{1,40}$/.test(speaker)) {
          throw new SpeechError(502, 'Missing file transcription speaker label')
        }
        if (!speakers.has(speaker)) speakers.set(speaker, speakers.size)
        label = speakers.get(speaker)!
      }
      return fileSentence(text, start, end, label, index, 1000)
    })
    const warnings = options.speakerCount ? ['MiniMax estimates the number of speakers automatically.'] : []
    return result(options, rows, timestamp(data.duration, 1000), audio.format === 'flac' && audio !== recording ? 16_000 : 0, warnings)
  }
}

export function qwenFileTranscription(options: FileOptions, model: string, recognize: ReturnType<typeof dashScopeFileRecognition>): TranscribeFile {
  return async (recording, signal) => {
    const audio = recording.format === 'webm' || options.diarize ? await meetingAudioFlac(recording, signal) : recording
    const parameters = { channel_id: [0], diarization_enabled: options.diarize,
      ...(options.diarize && options.speakerCount ? { speaker_count: options.speakerCount } : {}),
      ...(options.language ? { language_hints: [options.language.split('-')[0].toLowerCase()] } : {}) }
    const output = await recognize(audio, model, parameters, signal, responseLimit)
    return qwenFileResult(output, options)
  }
}

export const configuredFileProvider: FileProvider = async (profile, options) => {
  const read = await meetingEnvironment(profile)
  if (options.engine === 'minimax') {
    const settings = miniMaxSettings(read)
    return settings && miniMaxFileTranscription(settings, options)
  }
  const asr = readMeetingAsrSettings(read)
  const oss = readMeetingOssSettings(read)
  if (!asr.apiKey || !oss) return
  const model = read('DASHSCOPE_FILE_ASR_MODEL') || 'qwen-audio-3.1-asr-flash-filetrans'
  if (!qwenModels.has(model)) throw new SpeechError(503, 'Invalid Qwen file transcription model')
  const recognize = dashScopeFileRecognition(new URL(`https://${asr.url.hostname}`), asr.apiKey, oss)
  return qwenFileTranscription(options, model, recognize)
}
