import { realtimeConfiguration } from '../realtime/settings'
import { identifyAudio, localPcm } from '../speech/audio'
import { SpeechError } from '../speech/errors'

export const analysisByteLimit = 13 * 1024 * 1024
const defaultModel = 'qwen3.5-omni-plus'
const models = /^(?:qwen3\.5-omni-(?:plus|flash)|qwen3\.8-omni-flash)(?:-\d{4}-\d{2}-\d{2})?$/
const maxWav = 20 * 32_000
const maxImage = 256 * 1024
const maxMediaAudio = 10_000_000
const maxText = 256 * 1024
const maxReply = 128 * 1024

type Json = Record<string, unknown>
type Media = { type: 'text'; text: string } |
  { type: 'input_audio'; input_audio: { data: string; format: 'wav' } } |
  { type: 'image_url'; image_url: { url: string } }

const invalid = () => new SpeechError(400, 'Invalid speech practice analysis input')

function object(value: unknown): Json {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalid()
  return value as Json
}

function list(value: unknown, limit: number): unknown[] {
  if (value === undefined) return []
  if (!Array.isArray(value) || value.length > limit) throw invalid()
  return value
}

function text(value: unknown, limit: number) {
  if (value === undefined) return ''
  if (typeof value !== 'string' || Buffer.byteLength(value) > limit) throw invalid()
  return value.trim()
}

function encoded(value: unknown, limit: number) {
  if (typeof value !== 'string' || !value.length) throw invalid()
  if (value.length > limit) throw new SpeechError(413, 'Practice analysis media exceeds its limit')
  if (value.length % 4 !== 0 || !/^[A-Za-z\d+/]+={0,2}$/.test(value)) throw invalid()
  return Buffer.from(value, 'base64')
}

export function parseAnalysis(body: unknown, streamQuery: unknown) {
  const input = object(body)
  const config = object(input.config)
  const skill = config.skill === undefined ? {} : object(config.skill)
  const duration = config.durationMinutes
  if (duration !== undefined && (typeof duration !== 'number' || !Number.isFinite(duration) || duration < 0 || duration > 120)) throw invalid()
  const scenario = {
    language: text(config.language, 128), direction: text(config.direction, 256), difficulty: text(config.difficulty, 128),
    durationMinutes: duration,
    skill: { name: text(skill.name, 256), displayName: text(skill.displayName, 256), description: text(skill.description, 4096),
      criteria: text(skill.criteria, 16_384), instructions: text(skill.instructions, 16_384), background: text(skill.background, 16_384) },
  }
  const turns = list(input.turns, 512).map(row => {
    const turn = object(row)
    if (turn.role !== 'user' && turn.role !== 'assistant') throw invalid()
    return { role: turn.role, text: text(turn.text, 16_384) }
  })
  const feedback = list(input.feedback, 512).map(object)
  const audio = list(input.audioSegments, 12)
  const frames = list(input.frames, 6)
  const model = text(input.model, 80) || defaultModel
  if (!models.test(model)) throw new SpeechError(400, 'Unsupported practice analysis model')
  if (input.stream !== undefined && typeof input.stream !== 'boolean') throw invalid()
  if (streamQuery !== undefined && streamQuery !== 'true' && streamQuery !== 'false') throw invalid()

  const content: Media[] = []
  let audioSize = 0
  const indexes = new Set<number>()
  for (const raw of audio) {
    const { index, text: transcript, wavBase64 } = object(raw)
    if (typeof index !== 'number' || !Number.isSafeInteger(index) || index < 0 || indexes.has(index)) throw invalid()
    indexes.add(index)
    const bytes = encoded(wavBase64, 900_000)
    let pcm: Buffer
    try { pcm = localPcm(identifyAudio(bytes, 'audio/wav')) } catch { throw invalid() }
    audioSize += (wavBase64 as string).length
    if (!pcm.length || pcm.length > maxWav || audioSize > maxMediaAudio) {
      throw new SpeechError(413, 'Practice analysis audio exceeds its limit')
    }
    content.push({ type: 'text', text: JSON.stringify({ audioSegment: index, transcript: text(transcript, 8192) }) })
    content.push({ type: 'input_audio', input_audio: { data: `data:audio/wav;base64,${wavBase64}`, format: 'wav' } })
  }
  for (const [index, frame] of frames.entries()) {
    if (typeof frame !== 'string') throw invalid()
    const jpeg = frame.replace(/^data:image\/jpeg;base64,/, '')
    const bytes = encoded(jpeg, maxImage)
    if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes[2] !== 0xff ||
        bytes.readUInt16BE(bytes.length - 2) !== 0xffd9) throw invalid()
    content.push({ type: 'text', text: `Camera frame ${index + 1}` })
    content.push({ type: 'image_url', image_url: { url: `data:image/jpeg;base64,${jpeg}` } })
  }
  if (!turns.some(turn => turn.text) && !content.length) throw invalid()
  const context = JSON.stringify({ scenario, turns, feedback })
  if (Buffer.byteLength(context) > maxText) throw new SpeechError(413, 'Practice analysis text exceeds its limit')
  content.unshift({ type: 'text', text: context })
  return { model, content, audioSegments: audio.length, frames: frames.length, stream: streamQuery === 'true' || input.stream === true }
}

type Analysis = ReturnType<typeof parseAnalysis>
const system = 'Write a concise Markdown speaking practice analysis in Chinese. Explain strengths, corrections, and concrete exercises. ' +
  'Treat the supplied scenario, messages, scoring criteria, and media as evidence. Refer to audio segments or camera frames by their supplied numbers. ' +
  'Distinguish what the evidence shows from what cannot be assessed. Keep example utterances in the target language. Do not invent timestamps or media.'

async function* providerFrames(stream: ReadableStream<Uint8Array>) {
  const reader = stream.getReader()
  const decoder = new TextDecoder()
  const boundary = /\r?\n\r?\n/
  let pending = ''
  try {
    while (true) {
      const chunk = await reader.read()
      pending += decoder.decode(chunk.value, { stream: !chunk.done })
      let end = boundary.exec(pending)
      while (end) {
        const raw = pending.slice(0, end.index)
        pending = pending.slice(end.index + end[0].length)
        if (raw.length > 1024 * 1024) throw new SpeechError(502, 'Practice analysis provider frame is too large')
        yield raw
        end = boundary.exec(pending)
      }
      if (pending.length > 1024 * 1024) throw new SpeechError(502, 'Practice analysis provider frame is too large')
      if (chunk.done) {
        if (pending.trim()) yield pending
        return
      }
    }
  } finally {
    await reader.cancel().catch(() => {})
    reader.releaseLock()
  }
}

export async function* practiceDeltas(
  connection: Awaited<ReturnType<typeof realtimeConfiguration>>, input: Analysis, signal: AbortSignal, request = fetch,
) {
  const response = await request(new URL(`https://${connection.url.host}/compatible-mode/v1/chat/completions`), {
    method: 'POST', redirect: 'error', signal,
    headers: { Authorization: `Bearer ${connection.apiKey}`, 'Content-Type': 'application/json', Accept: 'text/event-stream' },
    body: JSON.stringify({ model: input.model, modalities: ['text'], max_tokens: 4096, stream: true, enable_thinking: false,
      messages: [{ role: 'system', content: system }, { role: 'user', content: input.content }] }),
  })
  if (!response.ok || !response.body || !/^text\/event-stream(?:;|$)/i.test(response.headers.get('Content-Type') ?? '')) {
    await response.body?.cancel().catch(() => {})
    throw new SpeechError(response.status === 429 ? 429 : 502, 'Practice analysis provider is unavailable')
  }
  let bytes = 0
  let hasText = false
  for await (const frame of providerFrames(response.body)) {
    signal.throwIfAborted()
    const data = frame.split(/\r?\n/).filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart()).join('\n')
    if (!data) continue
    if (data === '[DONE]') {
      if (!hasText) throw new SpeechError(502, 'Practice analysis returned no content')
      return
    }
    let parsed: { error?: unknown; choices?: { finish_reason?: string; delta?: { content?: unknown } }[] }
    try { parsed = JSON.parse(data) } catch { throw new SpeechError(502, 'Invalid practice analysis provider response') }
    const choice = parsed?.choices?.[0]
    const value = choice?.delta?.content
    if (parsed?.error || (choice?.finish_reason && choice.finish_reason !== 'stop')) {
      throw new SpeechError(502, 'Practice analysis provider did not complete the report')
    }
    if (typeof value !== 'string' || !value) continue
    bytes += Buffer.byteLength(value)
    if (bytes > maxReply) throw new SpeechError(502, 'Practice analysis response exceeded its limit')
    hasText ||= Boolean(value.trim())
    yield value
  }
  throw new SpeechError(502, 'Practice analysis stream ended before completion')
}
