import { randomUUID } from 'node:crypto'
import WebSocket, { type RawData } from 'ws'
import { validModel, validVoice, type realtimeConfiguration } from './settings'

type Config = Awaited<ReturnType<typeof realtimeConfiguration>>
type Json = Record<string, unknown>

const bytesLimit = 512 * 1024
const startupLimit = 128 * 1024
const audioLimit = 32 * 1024
const imageLimit = 256 * 1024
const controlLimit = 64 * 1024
const maxTools = 32
const maxCalls = 512
const startTimeout = 8000
const setupTimeout = 12_000
const idleTimeout = 90_000
const lifetime = 120 * 60_000
const idPattern = /^[\w.-]{1,128}$/
const toolPattern = /^[A-Za-z_][A-Za-z\d_-]{0,63}$/
const base64 = /^[A-Za-z\d+/]+={0,2}$/

export const realtimeFrameLimit = imageLimit + 1024

function object(value: unknown): Json | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Json : undefined
}

function event(raw: RawData): Json | undefined {
  try { return object(JSON.parse(raw.toString())) } catch { return undefined }
}

function named(value: unknown, pattern: RegExp): value is string {
  return typeof value === 'string' && pattern.test(value)
}

function encoded(value: unknown, limit: number): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= limit && value.length % 4 === 0 && base64.test(value)
}

export function openOmniProvider(settings: Config, model: string) {
  const url = new URL(settings.url)
  url.searchParams.set('model', model)
  return new WebSocket(url, {
    headers: { Authorization: `Bearer ${settings.apiKey}` },
    handshakeTimeout: startTimeout,
    maxPayload: bytesLimit,
    perMessageDeflate: false,
  })
}

function sessionUpdate(start: Json, settings: Config) {
  const model = start.model ?? settings.settings.model
  const voice = start.voice ?? settings.settings.voice
  const instructions = start.instructions ?? ''
  const tools = start.tools ?? []
  const manual = start.turnDetection === 'manual'
  if (Object.keys(start).some(key => !['type', 'model', 'voice', 'instructions', 'tools', 'turnDetection'].includes(key))) return
  if (!validModel(model) || !validVoice(voice) || typeof instructions !== 'string' || Buffer.byteLength(instructions) > 24 * 1024 ||
      (start.turnDetection !== undefined && !manual && start.turnDetection !== 'server_vad') ||
      !Array.isArray(tools) || tools.length > maxTools ||
      tools.some(item => !object(item) || item.type !== 'function' || !named(item.name, toolPattern) ||
        typeof item.description !== 'string' || !object(item.parameters))) return
  const modern = /^qwen(?:3\.[5-9]|[4-9]\d*(?:\.\d+)?)-/.test(model)
  const audio = modern
    ? { audio: { input: { format: { type: 'pcm', sample_rate: 16_000 } }, output: { format: { type: 'pcm', sample_rate: 24_000 } } } }
    : { input_audio_format: 'pcm', output_audio_format: 'pcm' }
  const session = {
    ...audio, voice, instructions, modalities: ['text', 'audio'],
    tools: tools.map(({ name, description, parameters }) => ({ type: 'function', name, description, parameters })),
    input_audio_transcription: { model: null },
    turn_detection: manual ? null : { type: 'server_vad', threshold: 0.2, silence_duration_ms: 800 },
  }
  return { model, session, toolNames: new Set<string>(tools.map(tool => tool.name)) }
}

export function runOmniSession(client: WebSocket, settings: Config, touch: () => void, release: () => void, connect = openOmniProvider): void {
  let state: 'waiting' | 'opening' | 'ready' | 'closed' = 'waiting'
  let upstream: WebSocket | undefined
  let timer: ReturnType<typeof setTimeout>
  let audioSent = false
  let lastImage = 0
  let availableAudio = startupLimit
  let audioBudgetAt = Date.now()
  let audioBytes = 0
  let waitingForResponse = false
  let responseId: string | undefined
  let cancelled = false
  let pendingText: string | undefined
  let tools = new Set<string>()
  const seenCalls = new Set<string>()
  const pendingTools = new Set<string>()
  const answeredTools = new Set<string>()
  const startupAudio: Buffer[] = []

  const cleanup = () => {
    if (state === 'closed') return
    state = 'closed'
    clearTimeout(timer)
    clearTimeout(finalDeadline)
    startupAudio.length = 0
    upstream?.terminate()
    release()
  }
  const fail = (message: string, code = 1011) => {
    cleanup()
    if (client.readyState !== WebSocket.OPEN) return
    client.send(JSON.stringify({ type: 'error', message }))
    client.close(code)
  }
  const schedule = (ms: number, message: string) => {
    clearTimeout(timer)
    timer = setTimeout(() => fail(message, 1008), ms).unref()
  }
  const idle = () => schedule(idleTimeout, 'Realtime session is idle')
  const finalDeadline = setTimeout(() => fail('Realtime session duration limit reached', 1008), lifetime).unref()

  const down = (message: Json | Buffer) => {
    if (client.readyState !== WebSocket.OPEN) return
    const bytes = Buffer.isBuffer(message) ? message : JSON.stringify(message)
    if (client.bufferedAmount + Buffer.byteLength(bytes) > bytesLimit) return fail('Realtime client is too slow', 1013)
    client.send(bytes)
  }
  const up = (message: Json) => {
    if (!upstream || upstream.readyState !== WebSocket.OPEN) return fail('Realtime provider is disconnected')
    const bytes = JSON.stringify({ event_id: `event_${randomUUID().replaceAll('-', '')}`, ...message })
    if (upstream.bufferedAmount + Buffer.byteLength(bytes) > bytesLimit) return fail('Realtime provider is too slow', 1013)
    upstream.send(bytes)
  }
  const ask = () => {
    waitingForResponse = true
    up({ type: 'response.create' })
  }
  const sendAudio = (pcm: Buffer) => {
    up({ type: 'input_audio_buffer.append', audio: pcm.toString('base64') })
    audioSent = true
    audioBytes += pcm.length
  }
  const askText = (text: string) => {
    up({ type: 'conversation.item.create', item: { type: 'message', role: 'user', content: [{ type: 'input_text', text }] } })
    ask()
  }
  const advance = () => {
    if (waitingForResponse || responseId || pendingTools.size) return
    if (answeredTools.size) {
      answeredTools.clear()
      ask()
      return
    }
    if (pendingText !== undefined) {
      const text = pendingText
      pendingText = undefined
      askText(text)
    }
  }

  const receive = (raw: RawData, binary: boolean) => {
    if (state === 'closed') return
    const msg = !binary && event(raw)
    if (!msg || typeof msg.type !== 'string') return fail('Invalid realtime provider event')
    if (msg.type === 'error') return fail('Realtime provider rejected the session or event')
    if (msg.type === 'session.updated' && state === 'opening') {
      state = 'ready'
      idle()
      down({ type: 'ready' })
      audioBytes = 0
      for (const chunk of startupAudio) sendAudio(chunk)
      startupAudio.length = 0
      return
    }
    if (state !== 'ready') return
    idle()
    switch (msg.type) {
      case 'input_audio_buffer.speech_started':
        down({ type: 'listening' })
        return
      case 'input_audio_buffer.speech_stopped':
        down({ type: 'speech_stopped' })
        return
      case 'input_audio_buffer.committed':
        audioBytes = 0
        return
      case 'conversation.item.input_audio_transcription.completed':
        if (typeof msg.transcript === 'string') down({ type: 'user_transcript', text: msg.transcript })
        return
      case 'response.created': {
        const id = object(msg.response)?.id
        if (!named(id, idPattern)) return fail('Invalid realtime response identifier')
        waitingForResponse = false
        responseId = id
        if (cancelled) up({ type: 'response.cancel' })
        else down({ type: 'response_started' })
        return
      }
      case 'response.done': {
        if (!responseId || object(msg.response)?.id !== responseId) return
        const status = object(msg.response)?.status
        if (status === 'failed') return fail('Realtime response failed')
        responseId = undefined
        cancelled = false
        down({ type: 'response_done' })
        advance()
        return
      }
    }
    if (!responseId || cancelled || (msg.response_id !== undefined && msg.response_id !== responseId)) return
    switch (msg.type) {
      case 'response.audio.delta':
      case 'response.output_audio.delta': {
        if (!encoded(msg.delta, bytesLimit)) return fail('Invalid realtime audio response')
        const pcm = Buffer.from(msg.delta, 'base64')
        if (!pcm.length || pcm.length % 2) return fail('Invalid realtime audio response')
        down(pcm)
        return
      }
      case 'response.output_audio_transcript.delta':
      case 'response.audio_transcript.delta':
      case 'response.text.delta':
        if (typeof msg.delta === 'string') down({ type: 'transcript_delta', text: msg.delta })
        return
      case 'response.output_audio_transcript.done':
      case 'response.audio_transcript.done':
      case 'response.text.done': {
        const text = msg.type === 'response.text.done' ? msg.text : msg.transcript
        if (typeof text === 'string') down({ type: 'transcript', text })
        return
      }
      case 'response.function_call_arguments.done': {
        const { name, call_id: callId, arguments: args } = msg
        if (typeof name !== 'string' || !tools.has(name) || !named(callId, idPattern) || typeof args !== 'string' ||
            Buffer.byteLength(args) > controlLimit) {
          return fail('Invalid realtime function call')
        }
        if (seenCalls.has(callId)) return
        if (seenCalls.size >= maxCalls || pendingTools.size + answeredTools.size >= maxTools) {
          return fail('Realtime function call limit reached', 1013)
        }
        seenCalls.add(callId)
        pendingTools.add(callId)
        down({ type: 'function_call', name, call_id: callId, arguments: args })
        return
      }
    }
  }

  client.on('error', cleanup)
  client.once('close', cleanup)
  schedule(startTimeout, 'No realtime start request received')
  client.on('message', (raw, binary) => {
    if (state === 'closed') return
    if (binary) {
      if (!Buffer.isBuffer(raw) || !raw.length || raw.length % 2 || raw.length > audioLimit || state === 'waiting') {
        return fail('Expected 16 kHz PCM audio after start', 1008)
      }
      const now = Date.now()
      availableAudio = Math.min(startupLimit, availableAudio + (now - audioBudgetAt) * 64)
      audioBudgetAt = now
      if (raw.length > availableAudio) return fail('Realtime audio rate limit exceeded', 1013)
      availableAudio -= raw.length
      touch()
      if (state === 'ready') {
        idle()
        return sendAudio(raw)
      }
      audioBytes += raw.length
      if (audioBytes > startupLimit) return fail('Realtime startup audio buffer is full', 1013)
      startupAudio.push(raw)
      return
    }

    const msg = event(raw)
    if (!msg || (msg.type !== 'image' && Buffer.byteLength(raw.toString()) > controlLimit)) {
      return fail('Invalid realtime control frame', 1008)
    }
    if (msg.type === 'stop') {
      down({ type: 'stopped' })
      cleanup()
      client.close(1000)
      return
    }
    if (msg.type === 'ping') return down({ type: 'pong' })
    if (msg.type === 'start' && state === 'waiting') {
      const options = sessionUpdate(msg, settings)
      if (!options) return fail('Invalid realtime session settings', 1008)
      tools = options.toolNames
      state = 'opening'
      schedule(setupTimeout, 'Realtime provider did not finish setup')
      try { upstream = connect(settings, options.model) } catch { return fail('Could not connect to realtime provider') }
      upstream.once('open', () => up({ type: 'session.update', session: options.session }))
      upstream.on('message', receive)
      upstream.on('error', () => fail('Realtime provider connection failed'))
      upstream.once('close', () => {
        if (state !== 'closed') fail('Realtime provider disconnected')
      })
      return
    }
    if (state !== 'ready') return fail('Realtime session has not finished setup', 1008)
    touch()
    idle()
    switch (msg.type) {
      case 'cancel':
        pendingText = undefined
        pendingTools.clear()
        answeredTools.clear()
        if (responseId && !cancelled) up({ type: 'response.cancel' })
        cancelled = Boolean(responseId || waitingForResponse)
        return
      case 'commit':
        if (!audioBytes || waitingForResponse || responseId) return
        audioBytes = 0
        up({ type: 'input_audio_buffer.commit' })
        ask()
        return
      case 'text':
        if (typeof msg.text !== 'string' || !msg.text.trim() || Buffer.byteLength(msg.text) > 24 * 1024) {
          return fail('Invalid realtime text', 1008)
        }
        if (pendingText !== undefined) return fail('A realtime text request is already queued', 1008)
        pendingText = msg.text
        advance()
        return
      case 'image': {
        if (!audioSent || Date.now() - lastImage < 750) return
        if (typeof msg.image !== 'string') return fail('Invalid realtime image', 1008)
        const image = msg.image.replace(/^data:image\/jpeg;base64,/, '')
        if (!encoded(image, imageLimit) || !image.startsWith('/9j/')) return fail('Invalid realtime JPEG image', 1008)
        lastImage = Date.now()
        up({ type: 'input_image_buffer.append', image })
        return
      }
      case 'tool_result': {
        const { call_id: id, output } = msg
        if (!named(id, idPattern) || !seenCalls.has(id) || typeof output !== 'string' || Buffer.byteLength(output) > 32 * 1024) {
          return fail('Invalid realtime tool result', 1008)
        }
        if (!pendingTools.delete(id)) return
        answeredTools.add(id)
        up({ type: 'conversation.item.create', item: { type: 'function_call_output', call_id: id, output } })
        advance()
        return
      }
      default:
        fail('Unsupported realtime control frame', 1008)
    }
  })
}
