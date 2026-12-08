import { ApiError, getApiKey, getBaseUrlValue, requestResponse } from '@/api/client'

export interface MeetingSummary {
  id: string
  title: string | null
  source: 'h618' | 'browser'
  createdAt: number
}

export interface MeetingSentence {
  text: string
  timestamp: number
  startTime?: number | null
  endTime?: number | null
  speaker?: string
}

export interface MeetingArchive extends MeetingSummary {
  audioDuration?: number
  transcriptIncomplete?: boolean
  sentences?: MeetingSentence[]
  markers?: { offsetMs: number }[]
}

export interface LiveMeeting {
  id: string
  startedAt: number
  status: 'connecting' | 'transcribing' | 'disconnected' | 'syncing' | 'saved'
  partial: string
  sentences: MeetingSentence[]
}

export type LiveMeetingEvent =
  | { type: 'upsert'; session: LiveMeeting }
  | { type: 'partial'; id: string; text: string }
  | { type: 'final'; id: string; sentence: MeetingSentence }
  | { type: 'remove'; id: string }

export interface MeetingReference { index: number; startMs: number | null }

export interface MeetingReport {
  markdown: string
  transcriptSha256: string
  method: 'selected' | 'extractive'
  references: MeetingReference[]
}

export type FileEngine = 'qwen' | 'minimax'
type DeviceEngine = 'dashscope' | 'minimax'

export interface MeetingFileJob {
  job_id: string
  status: 'pending' | 'running' | 'done' | 'error'
  progress: number
  result?: {
    duration_sec: number
    sentences: { text: string; begin_ms: number | null; end_ms: number | null; speaker_id?: number }[]
  } | null
}

interface DeviceConsent { granted: boolean; profile: string; provider: DeviceEngine }

const storage = '/api/studio/meeting-storage'
const transcription = '/api/studio/meeting-asr'
const identify = (id: string) => `${storage}/${encodeURIComponent(id)}`
const pending = (response: Response) => response.json()
export const meetingAudioLimit = 24 * 1024 * 1024

export function createMeetingId(): string {
  const suffix = Array.from(crypto.getRandomValues(new Uint8Array(16)), value => value.toString(16).padStart(2, '0')).join('')
  return `meeting-${suffix}`
}

// A report is committed only after the terminal event, even if a preceding frame contains Markdown.
export function decodeMeetingReportStream(received: string): MeetingReport {
  const messages = received.split(/\r?\n\r?\n/).flatMap(frame => {
    const data = frame.split(/\r?\n/).filter(line => line.startsWith('data:'))
    return data.length ? [data.map(line => line.slice(5).replace(/^ /, '')).join('\n')] : []
  })
  if (messages.length !== 2 || messages[1] !== '[DONE]') throw new Error('Meeting report did not complete')
  const report = JSON.parse(messages[0])
  if (typeof report?.text !== 'string' || !report.text.length || !/^[a-f\d]{64}$/.test(report.transcriptSha256) ||
      !['selected', 'extractive'].includes(report.method) || !Array.isArray(report.references)) {
    throw new Error('Invalid meeting report')
  }
  return { markdown: report.text, transcriptSha256: report.transcriptSha256, method: report.method, references: report.references }
}

export function meetingApi(profile: string) {
  const token = getApiKey()
  const base = getBaseUrlValue()
  const send = async (path: string, signal: AbortSignal, options: RequestInit = {}) => {
    signal.throwIfAborted()
    if (getApiKey() !== token || getBaseUrlValue() !== base) throw new DOMException('Meeting session changed', 'AbortError')
    const response = await requestResponse(path, { ...options, signal }, profile)
    if (getApiKey() !== token || getBaseUrlValue() !== base) {
      await response.body?.cancel().catch(() => {})
      throw new DOMException('Meeting session changed', 'AbortError')
    }
    return response
  }
  const get = <T>(path: string, signal: AbortSignal): Promise<T> => send(path, signal).then(pending)
  const optional = <T>(result: Promise<T>) => result.catch((error: unknown) => {
    if (error instanceof ApiError && error.status === 404) return null
    throw error
  })
  const write = <T>(path: string, method: string, body: unknown, signal: AbortSignal): Promise<T> =>
    send(path, signal, { method, body: JSON.stringify(body) }).then(pending)
  const audio = (file: Blob): RequestInit => ({ method: 'POST', body: file,
    headers: { 'Content-Type': file.type.startsWith('audio/') ? file.type : 'application/octet-stream' } })

  return {
    list: (signal: AbortSignal) => get<{ meetings: string[]; details: MeetingSummary[] }>(`${storage}?view=summary`, signal),
    archive: (id: string, signal: AbortSignal) => get<MeetingArchive>(identify(id), signal),
    audio: (id: string, signal: AbortSignal) => optional(send(`${identify(id)}/audio`, signal).then(reply => reply.blob())),
    report: (id: string, signal: AbortSignal) => optional(get<MeetingReport>(`${identify(id)}/json`, signal)),
    createReport: async (id: string, signal: AbortSignal) => {
      const response = await send(`${transcription}/report/stream`, signal, { method: 'POST', body: JSON.stringify({ sessionId: id }) })
      return decodeMeetingReportStream(await response.text())
    },
    consent: (signal: AbortSignal) => get<DeviceConsent>(`${transcription}/device-consent`, signal),
    provider: (signal: AbortSignal) => get<{ setting: { asrProvider: DeviceEngine } }>('/api/studio/models/meeting-transcription', signal),
    setConsent: (granted: boolean, provider: DeviceEngine, signal: AbortSignal) =>
      write<DeviceConsent>(`${transcription}/device-consent`, 'PUT', { granted, provider }, signal),
    submitFile: (file: File, engine: FileEngine, diarize: boolean, signal: AbortSignal): Promise<MeetingFileJob> =>
      send(`${transcription}/transcribe/file?${new URLSearchParams({ engine, diarize: String(diarize) })}`, signal, audio(file)).then(pending),
    fileJob: (id: string, signal: AbortSignal) => get<MeetingFileJob>(`${transcription}/transcribe/status/${encodeURIComponent(id)}`, signal),
    publish: (archive: MeetingArchive, file: Blob, signal: AbortSignal): Promise<{ success: true }> => {
      const body = new FormData()
      body.set('metadata', JSON.stringify(archive))
      body.set('audio', file.type.startsWith('audio/') ? file : file.slice(0, file.size, 'application/octet-stream'))
      return send(`${identify(archive.id)}/audio`, signal, { method: 'POST', body }).then(pending)
    },
  }
}
