import { randomUUID } from 'node:crypto'
import type { Recording } from '../audio'
import { SpeechError } from '../errors'
import { remoteDefaults } from '../settings'
import type { ProviderSettings, RemoteProvider } from '../settings'
import { sendAudio } from './transport'

export interface Transcript {
  text: string
  model: string
  language?: string
}

interface RemoteInput {
  audio: Recording
  settings: ProviderSettings
  apiKey?: string
  language?: string
  prompt?: string
  model?: string
}

export function remoteConfigured(provider: RemoteProvider, settings: ProviderSettings, apiKey?: string): boolean {
  return provider === 'custom' ? Boolean(settings.baseUrl) : Boolean(apiKey)
}

function endpoint(provider: RemoteProvider, base: string): URL {
  const { path } = remoteDefaults[provider]
  const url = new URL(base)
  const current = url.pathname.replace(/\/+$/, '')
  if (current.endsWith('/' + path)) return url
  const prefix = provider === 'custom' && !current ? '/v1' : current
  url.pathname = prefix + '/' + path
  return url
}

export async function remoteTranscript(provider: RemoteProvider, input: RemoteInput, signal: AbortSignal): Promise<Transcript> {
  const { audio, settings, apiKey } = input
  if (!remoteConfigured(provider, settings, apiKey)) throw new SpeechError(503, 'STT provider is not configured')
  const target = endpoint(provider, settings.baseUrl || remoteDefaults[provider].base)
  const model = input.model || settings.model || remoteDefaults[provider].model
  const language = input.language || settings.language
  const prompt = input.prompt || settings.prompt
  let json: Record<string, unknown>
  if (provider === 'doubao') {
    const result = await sendAudio(target, {
      'content-type': 'application/json',
      'x-api-key': apiKey!,
      'x-api-request-id': randomUUID(),
      'x-api-resource-id': 'volc.bigasr.auc_turbo',
      'x-api-sequence': '-1',
    }, Buffer.from(JSON.stringify({
      user: { uid: 'quant-studio' },
      audio: { data: audio.bytes.toString('base64'), ...(language ? { language } : {}) },
      request: { model_name: model },
    })), signal)
    const code = result.headers['x-api-status-code']
    if (code === '20000003') return { text: '', model, language }
    if (code !== '20000000') throw new SpeechError(502, 'Doubao transcription failed')
    json = result.json.result as Record<string, unknown>
  } else {
    const multipart = new FormData()
    multipart.append('file', new Blob([new Uint8Array(audio.bytes)], { type: audio.mediaType }), `recording.${audio.format}`)
    if (provider === 'elevenlabs') {
      multipart.append('model_id', model)
      if (language) multipart.append('language_code', language)
      if (settings.diarize) multipart.append('diarize', settings.diarize)
      if (settings.tagAudioEvents) multipart.append('tag_audio_events', settings.tagAudioEvents)
    } else {
      if (provider !== 'xai') multipart.append('model', model)
      if (language) multipart.append('language', language)
      if (prompt && provider === 'xai') multipart.append('keyterm', prompt)
      else if (prompt && provider !== 'mistral') multipart.append('prompt', prompt)
      if (provider === 'xai' && settings.format) multipart.append('format', settings.format)
      if (provider === 'mistral' && settings.diarize) {
        multipart.append('diarize', settings.diarize)
        if (settings.diarize === 'true') multipart.append('timestamp_granularities', 'segment')
      }
    }
    const request = new Request(target, { method: 'POST', body: multipart })
    const headers: Record<string, string> = { 'content-type': request.headers.get('content-type')! }
    if (apiKey) {
      if (provider === 'elevenlabs') headers['xi-api-key'] = apiKey
      else headers.authorization = `Bearer ${apiKey}`
    }
    const reply = await sendAudio(target, headers, Buffer.from(await request.arrayBuffer()), signal)
    json = reply.json
  }
  if (!json || typeof json.text !== 'string') throw new SpeechError(502, 'Invalid STT provider response')
  return {
    text: json.text.trim(),
    model,
    language: typeof json.language === 'string' ? json.language
      : typeof json.language_code === 'string' ? json.language_code : language,
  }
}
