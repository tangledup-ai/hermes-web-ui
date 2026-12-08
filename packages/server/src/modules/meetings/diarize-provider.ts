import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { logger } from '../../services/logger'
import { pcmWave, type Recording } from '../speech/audio'
import { SpeechError } from '../speech/errors'
import { meetingEnvironment, readMeetingAsrSettings } from './asr-settings'
import { ossObject, type OssSettings } from './oss-object'

export interface DiarizedSentence {
  text: string
  begin_ms: number
  end_ms: number
  speaker_id: number
}

export type Diarize = (pcm: Buffer, count: number | undefined, signal: AbortSignal) => Promise<DiarizedSentence[]>
export type DiarizeFactory = (profile: string) => Promise<Diarize | undefined>

const models = new Set(['paraformer-v2', 'fun-asr', 'fun-asr-mtl'])

export function meetingDiarizationModel(read: (key: string) => string): string {
  const model = read('DASHSCOPE_DIARIZE_MODEL') || 'paraformer-v2'
  if (!models.has(model)) throw new Error('Invalid DashScope diarization model')
  return model
}
const submissionPath = '/api/v1/services/audio/asr/transcription'
const pollInterval = 1_000

export function readMeetingOssConfiguration(read: (key: string) => string): OssSettings {
  const bucket = read('OSS_BUCKET')
  const accessKey = read('OSS_ACCESS_KEY_ID')
  const secret = read('OSS_ACCESS_KEY_SECRET')
  const rawEndpoint = read('OSS_ENDPOINT') || 'oss-cn-beijing.aliyuncs.com'
  const url = new URL(rawEndpoint.includes('://') ? rawEndpoint : `https://${rawEndpoint}`)
  const region = /^oss-([a-z][a-z\d]*(?:-[a-z\d]+)+)\.aliyuncs\.com$/.exec(url.hostname)?.[1]
  const prefix = read('OSS_PATH_PREFIX').replace(/^\/+|\/+$/g, '') || 'quant-meeting/diarize'
  const securityToken = read('OSS_SECURITY_TOKEN')
  if (!region || url.protocol !== 'https:' || url.port || url.username || url.password || url.pathname !== '/' || url.search || url.hash ||
      (bucket && !/^[a-z\d][a-z\d-]{1,61}[a-z\d]$/.test(bucket)) || (accessKey && !/^[A-Za-z\d]{3,128}$/.test(accessKey)) ||
      (secret && !/^[\x21-\x7e]{1,512}$/.test(secret)) || (securityToken && !/^[\x21-\x7e]{1,4096}$/.test(securityToken)) ||
      prefix.length > 128 || !/^[A-Za-z\d_-]+(?:\/[A-Za-z\d_-]+)*$/.test(prefix)) {
    throw new Error('Invalid meeting OSS configuration')
  }
  return { bucket, region, accessKey, secret, securityToken, prefix }
}

export function readMeetingOssSettings(read: (key: string) => string): OssSettings | undefined {
  const config = readMeetingOssConfiguration(read)
  if (config.bucket && config.accessKey && config.secret) return config
}

export async function meetingOssSettings(profile: string): Promise<OssSettings | undefined> {
  return readMeetingOssSettings(await meetingEnvironment(profile))
}

export function invalidResponse(): SpeechError {
  return new SpeechError(502, 'Invalid diarization provider response')
}

export function providerObject(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw invalidResponse()
  return value as Record<string, unknown>
}

export async function providerJson(response: Response, limit = 1024 * 1024): Promise<Record<string, unknown>> {
  if (!response.body) throw invalidResponse()
  const reader = response.body.getReader()
  const chunks: Buffer[] = []
  let size = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.length
      if (size > limit) throw invalidResponse()
      chunks.push(Buffer.from(value))
    }
  } finally {
    await reader.cancel().catch(() => {})
  }
  try {
    return providerObject(JSON.parse(Buffer.concat(chunks, size).toString('utf8')))
  } catch {
    throw invalidResponse()
  }
}

function resultUrl(value: unknown): URL {
  const url = typeof value === 'string' ? URL.parse(value) : null
  if (!url || url.protocol !== 'https:' || url.port || url.username || url.password || url.hash ||
      !/^dashscope-result[a-z\d-]*\.oss-[a-z\d-]+\.aliyuncs\.com$/.test(url.hostname)) throw invalidResponse()
  return url
}

function sentences(json: Record<string, unknown>, duration: number): DiarizedSentence[] {
  const transcripts = json.transcripts
  if (!Array.isArray(transcripts) || transcripts.length > 1) throw invalidResponse()
  if (transcripts.length === 0) return []
  const rows = providerObject(transcripts[0]).sentences
  if (!Array.isArray(rows) || rows.length > 2_000) throw invalidResponse()
  return rows.map(raw => {
    const { text, begin_time: begin, end_time: end, speaker_id: speaker } = providerObject(raw)
    if (typeof text !== 'string' || text.length > 8_192 || typeof begin !== 'number' || typeof end !== 'number' ||
        !Number.isFinite(begin) || !Number.isFinite(end) || begin < 0 || end < begin ||
        typeof speaker !== 'number' || !Number.isSafeInteger(speaker) || speaker < 0 || speaker > 99) throw invalidResponse()
    return { text, begin_ms: Math.min(begin, duration), end_ms: Math.min(end, duration), speaker_id: speaker }
  }).filter(sentence => sentence.text.trim() && sentence.end_ms > sentence.begin_ms)
}

export function dashScopeFileRecognition(origin: URL, apiKey: string, oss: OssSettings, request = fetch, pollMs = pollInterval) {
  return async (recording: Recording, modelId: string, parameters: object, signal: AbortSignal, resultLimit?: number) => {
    const storage = ossObject(oss, `${randomUUID()}.${recording.format}`, recording.mediaType)
    const auth = { Authorization: `Bearer ${apiKey}` }
    let attemptedUpload = false
    const call = async (url: URL, options: RequestInit, deadline = signal): Promise<Response> => {
      const response = await request(url, { ...options, redirect: 'error', signal: deadline })
      if (response.ok || (options.method === 'DELETE' && response.status === 404)) return response
      await response.body?.cancel().catch(() => {})
      throw new SpeechError(response.status === 429 ? 429 : 502, 'Diarization provider request failed')
    }

    try {
      signal.throwIfAborted()
      attemptedUpload = true
      const put = await call(storage.url, { method: 'PUT', headers: storage.headers('PUT'), body: new Uint8Array(recording.bytes) })
      await put.body?.cancel()
      const submitted = providerObject((await providerJson(await call(new URL(submissionPath, origin), {
        method: 'POST', headers: { ...auth, 'Content-Type': 'application/json', 'X-DashScope-Async': 'enable' },
        body: JSON.stringify({ model: modelId, input: { file_urls: [storage.downloadUrl().href] }, parameters }),
      }))).output)
      const id = submitted.task_id
      if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{8,128}$/.test(id)) throw invalidResponse()
      const taskUrl = new URL(`/api/v1/tasks/${id}`, origin)
      while (true) {
        const task = providerObject((await providerJson(await call(taskUrl, { method: 'GET', headers: auth }))).output)
        if (task.task_id !== id) throw invalidResponse()
        if (task.task_status === 'PENDING' || task.task_status === 'RUNNING') {
          await delay(pollMs, undefined, { signal })
          continue
        }
        if (task.task_status !== 'SUCCEEDED' || !Array.isArray(task.results) || task.results.length !== 1) {
          throw new SpeechError(502, 'Diarization task did not succeed')
        }
        const result = providerObject(task.results[0])
        if (result.subtask_status !== 'SUCCEEDED') throw new SpeechError(502, 'Diarization task did not succeed')
        return providerJson(await call(resultUrl(result.transcription_url), { method: 'GET' }), resultLimit)
      }
    } finally {
      if (attemptedUpload) {
        try {
          const removed = await call(storage.url, { method: 'DELETE', headers: storage.headers('DELETE') }, AbortSignal.timeout(5_000))
          await removed.body?.cancel()
        } catch {
          logger.warn('Temporary diarization audio cleanup failed')
        }
      }
    }
  }
}

export function paraformerDiarization(origin: URL, apiKey: string, oss: OssSettings, request = fetch, pollMs = pollInterval, model = 'paraformer-v2'): Diarize {
  const recognize = dashScopeFileRecognition(origin, apiKey, oss, request, pollMs)
  return async (pcm, count, signal) => {
    const result = await recognize(pcmWave(pcm), model, {
      channel_id: [0], diarization_enabled: true, ...(count === undefined ? {} : { speaker_count: count }),
    }, signal)
    return sentences(result, pcm.length / 32)
  }
}

export const configuredDiarization: DiarizeFactory = async profile => {
  const read = await meetingEnvironment(profile)
  const { apiKey, url } = readMeetingAsrSettings(read)
  const oss = readMeetingOssSettings(read)
  if (!apiKey || !oss) return
  return paraformerDiarization(new URL(`https://${url.hostname}`), apiKey, oss, fetch, pollInterval, meetingDiarizationModel(read))
}
