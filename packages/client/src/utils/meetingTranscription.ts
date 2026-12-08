import { getApiKey, getBaseUrlValue } from '@/api/client'
import type { MeetingSentence } from '@/api/hermes/meetings'
import type { MeetingPcmFrame } from '@/utils/meetingMicrophone'

export type MeetingRecordingMode = 'asr' | 'diarize' | 'local'
export type MeetingTranscriptionState = 'connecting' | 'transcribing' | 'reconnecting' | 'unavailable'

interface TranscriptionEvents {
  state(value: MeetingTranscriptionState): void
  partial(text: string): void
  final(sentence: MeetingSentence): void
  gap(): void
}

const queueLimit = 32_000
const sendLimit = 128 * 1024
const authProtocol = 'quant-meeting-asr'

export function meetingTranscription(profile: string, mode: 'asr' | 'diarize', events: TranscriptionEvents, signal: AbortSignal) {
  const base = getBaseUrlValue()
  const token = getApiKey()
  const url = new URL(base || window.location.origin, window.location.origin)
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
  url.pathname = `${url.pathname.replace(/\/$/, '')}/ws/${mode}`
  url.search = new URLSearchParams({ profile }).toString()
  url.hash = ''
  let socket: WebSocket | undefined
  let timer: number | undefined
  let retries = 0
  let streaming = false
  let stopRequested = false
  let closed = false
  let provider = ''
  let clockBase: number | undefined
  let sentUntil = 0
  let pendingBytes = 0
  const queue: MeetingPcmFrame[] = []
  let finishRun: (() => void) | undefined
  let maxSpeaker = 0
  let speakerBase = 0

  function closeSocket() {
    const current = socket
    socket = undefined
    streaming = false
    if (current) current.close()
  }

  function close() {
    if (closed) return
    closed = true
    clearTimeout(timer)
    closeSocket()
    queue.length = 0
    signal.removeEventListener('abort', close)
    finishRun?.()
  }

  function reconnect() {
    clearTimeout(timer)
    closeSocket()
    events.partial('')
    if (clockBase !== undefined || stopRequested) events.gap()
    if (stopRequested) return close()
    if (retries >= 3 || getApiKey() !== token || getBaseUrlValue() !== base) {
      events.state('unavailable')
      events.gap()
      return close()
    }
    events.state('reconnecting')
    timer = window.setTimeout(connect, 500 * 2 ** retries++)
  }

  function send(frame: MeetingPcmFrame) {
    if (!socket || socket.readyState !== WebSocket.OPEN ||
        socket.bufferedAmount + frame.pcm.byteLength > sendLimit ||
        (clockBase !== undefined && Math.abs(frame.offsetMs - sentUntil) > 70)) {
      queue.push(frame)
      pendingBytes += frame.pcm.byteLength
      reconnect()
      return
    }
    if (clockBase === undefined && frame.offsetMs > 300) events.gap()
    clockBase ??= frame.offsetMs
    sentUntil = frame.offsetMs + frame.pcm.byteLength / 32
    if (sentUntil - clockBase >= 30_000) retries = 0
    socket.send(frame.pcm)
  }

  function caption(text: unknown, begin: unknown, end: unknown, offset: number, speaker?: string) {
    if (typeof text !== 'string' || !text.trim() || clockBase === undefined) return
    const time = (value: unknown) => typeof value === 'number' && Number.isFinite(value) && value >= 0
      ? Math.round(clockBase! + offset + value) : undefined
    events.final({ text: text.slice(0, 16_384), timestamp: Date.now(), startTime: time(begin), endTime: time(end), speaker })
  }

  function connect() {
    if (closed || signal.aborted) return
    clockBase = undefined
    sentUntil = 0
    speakerBase = maxSpeaker
    let current: WebSocket
    try {
      current = new WebSocket(url, [authProtocol, `quant.jwt.${token}`])
    } catch {
      reconnect()
      return
    }
    socket = current
    timer = window.setTimeout(reconnect, 12_000)
    current.onclose = () => { if (socket === current) reconnect() }
    current.onmessage = ({ data }) => {
      if (socket !== current || typeof data !== 'string') return
      let message
      try { message = JSON.parse(data) } catch { return reconnect() }
      if (!message || typeof message !== 'object') return reconnect()
      switch (message.type) {
        case 'ready':
          provider = message.provider
          current.send(JSON.stringify({ type: 'start', sample_rate: 16_000 }))
          break
        case 'started': {
          clearTimeout(timer)
          streaming = true
          events.state('transcribing')
          const pending = queue.splice(0)
          pendingBytes = 0
          for (const chunk of pending) {
            if (!streaming) break
            send(chunk)
          }
          break
        }
        case 'partial':
          if (typeof message.text === 'string') events.partial(message.text.slice(0, 2048))
          break
        case 'final':
          events.partial('')
          caption(message.text, message.begin_time, message.end_time, 0)
          break
        case 'transcript':
          if (!Array.isArray(message.sentences) || typeof message.offset_sec !== 'number' || !Number.isFinite(message.offset_sec)) break
          for (const row of message.sentences) {
            if (!row || !Number.isSafeInteger(row.speaker_id) || row.speaker_id < 1) continue
            const number = speakerBase + row.speaker_id
            maxSpeaker = Math.max(number, maxSpeaker)
            caption(row.text, row.begin_ms, row.end_ms, message.offset_sec * 1000, String(number))
          }
          break
        case 'stopped': close(); break
        case 'error': reconnect(); break
      }
    }
  }

  signal.addEventListener('abort', close, { once: true })
  events.state('connecting')
  connect()
  return { close, push(frame: MeetingPcmFrame) {
    if (closed || stopRequested) return
    if (streaming) return send(frame)
    queue.push(frame)
    pendingBytes += frame.pcm.byteLength
    while (pendingBytes > queueLimit) {
      pendingBytes -= queue.shift()!.pcm.byteLength
      events.gap()
    }
  }, finish() {
    if (closed) return Promise.resolve()
    stopRequested = true
    clearTimeout(timer)
    if (!streaming || !socket || clockBase === undefined) {
      events.gap()
      close()
      return Promise.resolve()
    }
    return new Promise<void>(resolve => {
      finishRun = resolve
      timer = window.setTimeout(() => { events.gap(); close() }, mode === 'diarize' ? 145_000 : provider === 'minimax' ? 75_000 : 6_000)
      socket!.send(JSON.stringify({ type: 'stop' }))
    })
  } }
}
