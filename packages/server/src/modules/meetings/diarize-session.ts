import { randomUUID } from 'node:crypto'
import WebSocket from 'ws'
import type { Diarize } from './diarize-provider'
import type { Capture } from './live'

const bytesPerSecond = 32_000
const pendingChunks = 2
const startMs = 8_000
const idleMs = 60_000
const lifetimeMs = 60 * 60_000
const outgoingLimit = 256 * 1024

interface Chunk {
  pcm: Buffer
  index: number
  offsetSec: number
}

export function runChunkedMeetingSession(
  client: WebSocket, transcribe: Diarize, touch: () => void, release: () => void, provider: 'dashscope' | 'minimax', capture?: Capture,
): void {
  const diarize = provider === 'dashscope'
  const chunkBytes = (diarize ? 60 : 10) * bytesPerSecond
  const stopMs = diarize ? 140_000 : 70_000
  const taskMs = diarize ? 110_000 : 45_000
  const label = diarize ? 'Diarization' : 'MiniMax transcription'
  let captureOffset: number | undefined
  let audioReceived = false
  const queued: Chunk[] = []
  const cancel = new AbortController()
  let state: 'waiting' | 'recording' | 'draining' | 'closed' = 'waiting'
  let pending: Buffer | undefined
  let length = 0
  let totalBytes = 0
  let index = 0
  let processing = false
  let count: number | undefined
  let deadline: ReturnType<typeof setTimeout>

  const cleanup = (complete = false) => {
    if (state === 'closed') return
    state = 'closed'
    cancel.abort()
    clearTimeout(deadline)
    clearTimeout(lifetime)
    queued.length = 0
    pending = undefined
    capture?.close(complete)
    release()
  }
  const fail = (message: string, code: number) => {
    cleanup()
    if (client.readyState !== WebSocket.OPEN) return
    client.send(JSON.stringify({ type: 'error', message }))
    client.close(code)
  }
  const send = (message: object) => {
    if (client.readyState !== WebSocket.OPEN) return false
    const frame = JSON.stringify(message)
    if (client.bufferedAmount + Buffer.byteLength(frame) > outgoingLimit) {
      fail(`${label} client is too slow`, 1013)
      return false
    }
    client.send(frame)
    return true
  }
  const schedule = (ms: number, message: string) => {
    clearTimeout(deadline)
    deadline = setTimeout(() => fail(message, 1008), ms).unref()
  }
  const finish = () => {
    if (!send({ type: 'stopped' })) return
    cleanup(true)
    client.close(1000)
  }
  const lifetime = setTimeout(() => fail(`${label} duration limit reached`, 1008), lifetimeMs).unref()

  async function processChunks() {
    if (processing || cancel.signal.aborted) return
    processing = true
    try {
      while (queued.length && !cancel.signal.aborted) {
        const chunk = queued.shift()!
        if (diarize && !send({ type: 'chunk_submitted', chunk_index: chunk.index })) return
        const signal = AbortSignal.any([cancel.signal, AbortSignal.timeout(taskMs)])
        const rows = await transcribe(chunk.pcm, count, signal)
        signal.throwIfAborted()
        if (diarize) {
          const sentences = rows.map(row => ({ ...row, speaker_id: chunk.index * 100 + row.speaker_id + 1 }))
          if (!send({ type: 'transcript', chunk_index: chunk.index, offset_sec: chunk.offsetSec, sentences })) return
        } else {
          const offset = Math.round(chunk.offsetSec * 1000)
          const duration = Math.floor(chunk.pcm.length / 32)
          const meetingOffset = captureOffset ?? 0
          for (const row of rows) {
            const begin = offset + Math.min(row.begin_ms, duration)
            const end = offset + Math.min(row.end_ms, duration)
            if (!send({ type: 'final', text: row.text, begin_time: begin, end_time: end })) return
            capture?.result(row.text, true, meetingOffset + begin, meetingOffset + end)
          }
        }
      }
      if (state === 'draining') finish()
    } catch {
      if (!cancel.signal.aborted) fail(`${label} provider could not complete the audio chunk`, 1011)
    } finally {
      processing = false
    }
  }

  function enqueue(pcm: Buffer): boolean {
    if (queued.length >= pendingChunks) {
      fail(`${label} audio queue is full`, 1013)
      return false
    }
    const chunk = { pcm, index, offsetSec: totalBytes / bytesPerSecond }
    index++
    totalBytes += pcm.length
    queued.push(chunk)
    if (diarize && !send({ type: 'chunk_queued', chunk_index: chunk.index })) return false
    void processChunks()
    return true
  }

  client.on('error', () => cleanup())
  client.once('close', () => cleanup())
  schedule(startMs, `No ${label.toLowerCase()} start request received`)
  send({ type: 'ready', session_id: randomUUID(), provider })
  client.on('message', (data, binary) => {
    if (state === 'closed' || client.readyState !== WebSocket.OPEN) return
    if (binary) {
      if (state === 'draining') return
      if (state !== 'recording' || !Buffer.isBuffer(data) || !data.length || data.length % 2) {
        return fail('Expected 16 kHz mono PCM after start', 1008)
      }
      audioReceived = true
      touch()
      schedule(idleMs, 'Meeting audio timed out')
      for (let cursor = 0; cursor < data.length;) {
        const buffer = pending ??= Buffer.allocUnsafe(chunkBytes)
        const written = data.copy(buffer, length, cursor, cursor + chunkBytes - length)
        length += written
        cursor += written
        if (length === chunkBytes) {
          pending = undefined
          length = 0
          if (!enqueue(buffer)) return
        }
      }
      return
    }

    let command: { type?: unknown; sample_rate?: unknown; speaker_count?: unknown; offsetMs?: unknown } | null
    try { command = JSON.parse(data.toString()) } catch { return fail(`Invalid ${label.toLowerCase()} control frame`, 1008) }
    if (command?.type === 'capture_offset' && capture) {
      const offset = command.offsetMs
      if (captureOffset !== undefined || audioReceived || state !== 'recording' ||
          typeof offset !== 'number' || !Number.isSafeInteger(offset) || offset < 0 || offset > lifetimeMs * 24) {
        return fail('Invalid capture offset', 1008)
      }
      captureOffset = offset
      return
    }
    if (command?.type === 'stop') {
      if (state === 'draining') return
      state = 'draining'
      schedule(stopMs, `${label} did not finish in time`)
      const final = pending?.subarray(0, length)
      pending = undefined
      if (final?.length) enqueue(final)
      else void processChunks()
      return
    }
    if (command?.type !== 'start' || state !== 'waiting' || (command.sample_rate !== 16_000 && (diarize || command.sample_rate !== undefined))) {
      return fail(`Expected a single 16 kHz ${label.toLowerCase()} start message`, 1008)
    }
    const speakers = command.speaker_count
    if (diarize && speakers !== undefined && speakers !== 'auto') {
      if (typeof speakers !== 'number' || !Number.isInteger(speakers) || speakers < 0 || speakers > 100) {
        return fail('Invalid diarization speaker count', 1008)
      }
      // The vendor uses auto for one speaker and accepts a count hint from two onward.
      if (speakers > 1) count = speakers
    }
    touch()
    state = 'recording'
    schedule(idleMs, 'Meeting audio timed out')
    if (send({ type: 'started' })) capture?.started()
  })
}
