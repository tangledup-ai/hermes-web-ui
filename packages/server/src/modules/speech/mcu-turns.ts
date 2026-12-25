import { randomUUID } from 'node:crypto'
import { pcmLimit, pcmWave } from './audio'
import type { Recording } from './audio'
import { SpeechError } from './errors'
import { decodeHadp, readMcuFrame } from './mcu-audio'
import { promptUrl } from './mcu-prompts'

export type McuEvent = Record<string, unknown>
export const mcuInboundEvents = [
  'mcu.ready', 'mcu.status', 'mcu.interrupt', 'mcu.session.clear',
  'voice.stream.start', 'voice.stream.chunk', 'voice.stream.end', 'voice.stream.abort',
  'audio.done', 'audio.interrupted', 'audio.dropped',
] as const
export type TurnMessage = { role: 'user' | 'assistant'; content: string }
export interface McuBackend {
  recognize(profile: string, recording: Recording, signal: AbortSignal): Promise<string>
  reply(profile: string, text: string, history: TurnMessage[], signal: AbortSignal): Promise<string>
  speak(text: string, signal: AbortSignal): Promise<Buffer>
}

export interface McuPeer {
  userId: number
  session: string
  profile: string
  device: string
  instance: string
  remote?: boolean
  emit(event: string, payload: McuEvent, signal?: AbortSignal): void
}

interface Connection {
  peer: McuPeer
  deviceConnected: boolean
  history: TurnMessage[]
  accepted: Set<string>
  turn?: Turn
}

interface Turn {
  id: string
  speak: boolean
  phase: 'capture' | 'processing' | 'playback'
  controller: AbortController
  timer: NodeJS.Timeout
  parts: Buffer[]
  encodedBytes: number
  pcmBytes: number
  reply?: string
  playback?: string
}

const interactionName = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/

export class McuTurns {
  private readonly connections = new Map<McuPeer, Connection>()
  private readonly audio = new Map<string, Buffer>()
  private working = 0

  constructor(private readonly backend: McuBackend) {}

  register(peer: McuPeer): void {
    if (this.connections.size >= 16) throw new SpeechError(429, 'Too many MCU connections')
    this.connections.set(peer, { peer, deviceConnected: false, history: [], accepted: new Set() })
  }

  disconnect(peer: McuPeer): void {
    const connection = this.connections.get(peer)
    if (connection?.turn) this.release(connection, connection.turn)
    this.connections.delete(peer)
  }

  getAudio(filename: string): Buffer | undefined {
    return this.audio.get(filename)
  }

  failPlayback(peer: McuPeer, interactionId: unknown, segmentId: unknown): void {
    const connection = this.connections.get(peer)
    const turn = connection?.turn
    if (!connection || !turn || turn.id !== interactionId || turn.phase !== 'playback' || turn.playback !== segmentId) return
    this.status(connection, turn, 'failed')
    this.release(connection, turn)
  }

  onlineDeviceCodes(userId: number): Set<string> {
    const online = new Set<string>()
    for (const { peer, deviceConnected } of this.connections.values()) {
      if (peer.userId === userId && deviceConnected && !peer.remote) online.add(peer.device)
    }
    return online
  }

  acceptHttp(session: string, profile: string, device: string, recording: Recording, id: string, speak: boolean): string {
    const peers = [...this.connections.values()].filter(({ peer }) =>
      !peer.remote && peer.session === session && peer.profile === profile && (!device || peer.device === device || peer.instance === device))
    if (peers.length !== 1) throw new SpeechError(409, 'MCU voice destination is unavailable or ambiguous')
    if (this.working >= 4) throw new SpeechError(429, 'Too many active MCU voice requests')
    const turn = this.start(peers[0], id || `mcu-voice-${randomUUID()}`, speak)
    this.dispatch(peers[0], turn, recording)
    return turn.id
  }

  handle(peer: McuPeer, name: string, payload: McuEvent): void {
    const connection = this.connections.get(peer)
    if (!connection) throw new SpeechError(401, 'MCU connection is unavailable')
    if (name === 'mcu.ready' || name === 'mcu.status') {
      if (typeof payload.deviceConnected === 'boolean') {
        connection.deviceConnected = payload.deviceConnected
      } else if (name === 'mcu.ready' && payload.deviceConnected === undefined) {
        connection.deviceConnected = true
      }
      if (payload.deviceConnected === false) this.interrupt(connection)
      return
    }
    if (name === 'mcu.session.clear') {
      this.interrupt(connection)
      connection.history = []
      peer.emit('mcu.session.cleared', { ok: true, profile: peer.profile })
      return
    }
    if (name === 'voice.stream.start') {
      if (payload.mimeType !== 'audio/x-ima-adpcm' || payload.frameFormat !== 'hadp-chunk-v1' ||
          payload.sampleRate !== 16_000 || payload.channels !== 1 || payload.bitsPerSample !== 16) {
        throw new SpeechError(415, 'Unsupported MCU stream format')
      }
      const turn = this.start(connection, payload.interactionId, payload.speechEnabled !== false)
      peer.emit('voice.stream.start.ack', { interactionId: turn.id, ok: true })
      return
    }
    if (name === 'mcu.interrupt') {
      if (payload.interactionId === undefined || connection.turn?.id === payload.interactionId) {
        this.interrupt(connection)
      }
      peer.emit('mcu.interrupt.ack', { interactionId: payload.interactionId, ok: true })
      return
    }
    const turn = connection.turn
    if (!turn || turn.id !== payload.interactionId) throw new SpeechError(404, 'MCU turn not found')
    if (name === 'voice.stream.abort') {
      this.interrupt(connection)
      return
    }
    if (name.startsWith('audio.')) {
      if (turn.phase !== 'playback' || turn.playback !== payload.segmentId) {
        throw new SpeechError(409, 'MCU playback acknowledgement does not match')
      }
      if (name === 'audio.done') this.complete(connection, turn)
      else this.status(connection, turn, name === 'audio.interrupted' ? 'aborted' : 'failed')
      this.release(connection, turn)
      return
    }
    if (turn.phase !== 'capture') throw new SpeechError(409, 'MCU capture has ended')
    if (name === 'voice.stream.chunk') {
      this.addFrame(connection, turn, payload)
    } else if (name === 'voice.stream.end') {
      if (!turn.pcmBytes || turn.encodedBytes !== payload.bytes) {
        this.expire(connection, turn)
        throw new SpeechError(400, 'MCU capture byte count does not match')
      }
      this.dispatch(connection, turn, pcmWave(Buffer.concat(turn.parts, turn.pcmBytes)))
    } else {
      throw new SpeechError(400, 'Unknown MCU event')
    }
  }

  private addFrame(connection: Connection, turn: Turn, payload: McuEvent): void {
    if (payload.seq !== turn.parts.length || payload.offset !== turn.encodedBytes) {
      throw new SpeechError(409, 'Unexpected MCU audio frame sequence or offset')
    }
    const encoded = readMcuFrame(payload.data, payload.bytes, payload.crc32)
    const pcm = decodeHadp(encoded)
    if (turn.pcmBytes + pcm.length > pcmLimit || turn.parts.length >= 3000) {
      throw new SpeechError(413, 'MCU recording is too large')
    }
    turn.parts.push(pcm)
    turn.encodedBytes += encoded.length
    turn.pcmBytes += pcm.length
    connection.peer.emit('voice.stream.chunk.ack', { interactionId: turn.id, seq: payload.seq, ok: true })
  }

  private start(connection: Connection, id: unknown, speak: boolean): Turn {
    if (typeof id !== 'string' || !interactionName.test(id)) throw new SpeechError(400, 'Invalid MCU interaction ID')
    if (connection.accepted.has(id)) throw new SpeechError(409, 'MCU turn already exists')
    connection.accepted.add(id)
    if (connection.accepted.size > 64) connection.accepted.delete(connection.accepted.keys().next().value!)
    this.interrupt(connection)
    const turn: Turn = {
      id, speak, phase: 'capture', controller: new AbortController(),
      timer: setTimeout(() => this.expire(connection, turn), 120_000).unref(),
      parts: [], encodedBytes: 0, pcmBytes: 0,
    }
    connection.turn = turn
    return turn
  }

  private expire(connection: Connection, turn: Turn): void {
    this.status(connection, turn, 'failed')
    this.release(connection, turn)
  }

  private interrupt(connection: Connection): void {
    if (connection.turn) {
      this.status(connection, connection.turn, 'aborted')
      this.release(connection, connection.turn)
    }
  }

  private release(connection: Connection, turn: Turn): void {
    turn.controller.abort()
    clearTimeout(turn.timer)
    if (turn.playback) this.audio.delete(turn.playback + '.wav')
    if (connection.turn === turn) connection.turn = undefined
  }

  private status(connection: Connection, turn: Turn, status: string, text?: string): void {
    connection.peer.emit('interaction.status', { interactionId: turn.id, status, text })
  }

  private complete(connection: Connection, turn: Turn): void {
    this.status(connection, turn, 'completed', turn.reply)
  }

  private dispatch(connection: Connection, turn: Turn, recording: Recording): void {
    if (this.working >= 4) {
      this.expire(connection, turn)
      connection.accepted.delete(turn.id)
      throw new SpeechError(429, 'Too many active MCU voice requests')
    }
    this.working += 1
    turn.phase = 'processing'
    turn.parts = []
    clearTimeout(turn.timer)
    turn.timer = setTimeout(() => this.expire(connection, turn), 120_000).unref()
    void this.run(connection, turn, recording).finally(() => { this.working -= 1 })
  }

  private async run(connection: Connection, turn: Turn, recording: Recording): Promise<void> {
    const { peer } = connection
    const signal = turn.controller.signal
    let failurePrompt: 'stt-failed' | 'tts-failed' | undefined = 'stt-failed'
    try {
      this.status(connection, turn, 'transcribing')
      const transcript = (await this.backend.recognize(peer.profile, recording, signal)).trim()
      signal.throwIfAborted()
      if (!transcript) {
        this.complete(connection, turn)
        this.release(connection, turn)
        return
      }
      failurePrompt = undefined
      this.status(connection, turn, 'thinking', transcript)
      const reply = (await this.backend.reply(peer.profile, transcript, connection.history, signal)).trim()
      signal.throwIfAborted()
      if (!reply) throw new Error('Empty MCU answer')
      turn.reply = reply
      connection.history.push({ role: 'user', content: transcript }, { role: 'assistant', content: reply })
      connection.history = connection.history.slice(-12)
      this.status(connection, turn, 'speaking', reply)
      if (!turn.speak) {
        this.complete(connection, turn)
        this.release(connection, turn)
        return
      }
      failurePrompt = 'tts-failed'
      const buffer = await this.backend.speak(reply, signal)
      signal.throwIfAborted()
      if (!buffer.length) throw new Error('Empty MCU playback')
      turn.phase = 'playback'
      turn.playback = randomUUID()
      this.audio.set(turn.playback + '.wav', buffer)
      peer.emit('audio.enqueue', {
        interactionId: turn.id, segmentId: turn.playback, text: reply, mimeType: 'audio/wav',
        url: `/api/studio/mcu/audio/${turn.playback}.wav`, completionManagedByServer: true,
      }, signal)
    } catch {
      if (signal.aborted) return
      this.status(connection, turn, 'failed')
      if (turn.speak && failurePrompt) peer.emit('audio.enqueue', {
        interactionId: turn.id, segmentId: `${turn.id}-prompt`, url: promptUrl(failurePrompt),
        mimeType: 'audio/x-pcm', sampleRate: 24_000, channels: 1,
      })
      this.release(connection, turn)
    }
  }
}
