import { randomUUID } from 'node:crypto'
import WebSocket, { type RawData } from 'ws'
import type { AsrSettings } from './asr-settings'
import type { Capture } from './live'

export const asrFrameLimit = 32 * 1024
const bufferLimit = 128 * 1024
const startTimeout = 8_000
const stopTimeout = 4_000
const idleTimeout = 60_000
const durationLimit = 60 * 60_000

export function openDashscope(settings: AsrSettings): WebSocket {
  return new WebSocket(settings.url, {
    headers: { Authorization: `Bearer ${settings.apiKey}` },
    handshakeTimeout: startTimeout,
    maxPayload: 256 * 1024,
    perMessageDeflate: false,
  })
}

type OpenUpstream = typeof openDashscope

function jsonMessage(buffer: RawData): Record<string, unknown> | undefined {
  try {
    const data: unknown = JSON.parse(buffer.toString())
    if (typeof data === 'object' && data !== null && !Array.isArray(data)) return data as Record<string, unknown>
  } catch {
    return undefined
  }
}

interface ResultEvent {
  header?: { event?: string; task_id?: string }
  payload?: { output?: { sentence?: {
    sentence_end?: boolean
    heartbeat?: boolean
    text?: string
    begin_time?: number
    end_time?: number | null
  } } }
}

function audioTimestamp(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= 24 * 60 * 60_000
}

export function runAsrSession(
  client: WebSocket, settings: AsrSettings, touch: () => void, release: () => void, openUpstream: OpenUpstream, capture?: Capture,
): void {
  const taskId = randomUUID()
  let state: 'idle' | 'opening' | 'streaming' | 'stopping' | 'closed' = 'idle'
  let upstream: WebSocket | undefined
  let queued: Buffer[] = []
  let queuedBytes = 0
  let finishPending = false
  let audioReceived = false
  let captureOffset: number | undefined
  let timeout: ReturnType<typeof setTimeout>

  const cleanup = (complete = false) => {
    if (state === 'closed') return
    state = 'closed'
    clearTimeout(timeout)
    clearTimeout(lifetime)
    queued = []
    upstream?.terminate()
    capture?.close(complete)
    release()
  }
  const fail = (message: string, code = 1011) => {
    if (state === 'closed') return
    cleanup()
    if (client.readyState === WebSocket.OPEN) {
      client.send(JSON.stringify({ type: 'error', message }))
      client.close(code)
    }
  }
  const send = (event: object) => {
    if (client.readyState !== WebSocket.OPEN) return
    if (client.bufferedAmount > bufferLimit) return fail('Client is too slow', 1013)
    client.send(JSON.stringify(event))
  }
  const schedule = (ms: number, message: string) => {
    clearTimeout(timeout)
    timeout = setTimeout(() => fail(message), ms).unref()
  }
  const lifetime = setTimeout(() => fail('Meeting transcription duration limit reached', 1008), durationLimit).unref()
  const sendCommand = (action: 'run-task' | 'finish-task', payload: object) => {
    upstream?.send(JSON.stringify({ header: { action, task_id: taskId, streaming: 'duplex' }, payload }))
  }
  const complete = () => {
    send({ type: 'stopped' })
    cleanup(true)
    client.close(1000)
  }
  const stopUpstream = () => {
    state = 'stopping'
    schedule(stopTimeout, 'Transcription provider did not finish in time')
    sendCommand('finish-task', { input: {} })
  }
  const sendAudio = (audio: Buffer) => {
    if (upstream?.readyState !== WebSocket.OPEN) return fail('Transcription provider disconnected')
    if (upstream.bufferedAmount + audio.length > bufferLimit) return fail('Transcription provider is too slow', 1013)
    upstream.send(audio)
  }
  const receiveUpstream = (data: RawData, binary: boolean) => {
    if (state === 'closed') return
    const message = !binary && jsonMessage(data) as ResultEvent | undefined
    if (!message || message.header?.task_id !== taskId) return fail('Invalid transcription provider response')
    switch (message.header.event) {
      case 'task-started':
        if (state !== 'opening') return fail('Unexpected transcription provider response')
        state = 'streaming'
        schedule(idleTimeout, 'Meeting audio timed out')
        send({ type: 'started' })
        capture?.started()
        for (const audio of queued) sendAudio(audio)
        queued = []
        queuedBytes = 0
        if (finishPending && client.readyState === WebSocket.OPEN) stopUpstream()
        return
      case 'result-generated': {
        if (state !== 'streaming' && state !== 'stopping') return fail('Unexpected transcription provider response')
        const sentence = message.payload?.output?.sentence
        if (!sentence || sentence.heartbeat || typeof sentence.text !== 'string' || !sentence.text) return
        const final = sentence.sentence_end === true
        send({ type: final ? 'final' : 'partial', text: sentence.text, begin_time: sentence.begin_time, end_time: sentence.end_time })
        if (capture && client.readyState === WebSocket.OPEN) {
          const offset = captureOffset ?? 0
          capture.result(sentence.text, final,
            audioTimestamp(sentence.begin_time) ? offset + sentence.begin_time : undefined,
            audioTimestamp(sentence.end_time) ? offset + sentence.end_time : undefined)
        }
        return
      }
      case 'task-finished':
        return state === 'stopping' ? complete() : fail('Transcription provider stopped unexpectedly')
      case 'task-failed':
        return fail('Transcription provider rejected the task')
    }
  }

  client.on('error', () => cleanup())
  client.once('close', () => cleanup())
  schedule(startTimeout, 'No transcription start request received')
  send({ type: 'ready', session_id: taskId, provider: 'dashscope' })
  client.on('message', (data, binary) => {
    if (state === 'closed' || client.readyState !== WebSocket.OPEN) return
    if (binary) {
      if (state === 'stopping' || finishPending) return
      if (!Buffer.isBuffer(data) || !data.length || data.length % 2 !== 0 || state === 'idle') {
        return fail('Expected 16 kHz mono PCM after start', 1008)
      }
      audioReceived = true
      touch()
      if (state === 'opening') {
        queuedBytes += data.length
        if (queuedBytes > bufferLimit) return fail('Transcription startup buffer is full', 1013)
        queued.push(data)
      } else {
        schedule(idleTimeout, 'Meeting audio timed out')
        sendAudio(data)
      }
      return
    }
    const command = jsonMessage(data)
    if (command?.type === 'capture_offset' && capture) {
      if (captureOffset !== undefined || audioReceived || (state !== 'opening' && state !== 'streaming') ||
          !audioTimestamp(command.offsetMs)) return fail('Invalid capture offset', 1008)
      captureOffset = command.offsetMs
      return
    }
    if (command?.type === 'stop') {
      if (state === 'idle') return complete()
      if (state === 'streaming') return stopUpstream()
      if (state === 'opening') finishPending = true
      return
    }
    if (command?.type !== 'start' || state !== 'idle') return fail('Expected a single start control message', 1008)
    if (command.sample_rate !== undefined && command.sample_rate !== 16_000) return fail('Expected 16 kHz mono PCM', 1008)
    touch()
    state = 'opening'
    schedule(startTimeout, 'Transcription provider did not start in time')
    try {
      upstream = openUpstream(settings)
    } catch {
      return fail('Could not connect to the transcription provider')
    }
    upstream.once('open', () => sendCommand('run-task', {
      task_group: 'audio', task: 'asr', function: 'recognition', model: settings.model,
      parameters: {
        sample_rate: 16_000, format: 'pcm',
        ...(settings.model === 'paraformer-realtime-v2' && settings.languageHints?.length
          ? { language_hints: settings.languageHints } : {}),
      },
      input: {},
    }))
    upstream.on('message', receiveUpstream)
    upstream.on('error', () => fail('Transcription provider connection failed'))
    upstream.once('close', () => fail('Transcription provider disconnected'))
  })
}
