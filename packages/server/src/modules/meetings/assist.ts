import { randomUUID } from 'node:crypto'
import { trackRealtimeSession, type LoginIdentity } from '../studio/services/login-sessions'
import { SpeechError } from '../speech/errors'
import type { MeetingOwner } from './live'
import { analyzeMeetingAssist, localAssistSummary, normalizeAssistResult, type AssistAnalyzer } from './assist-model'
import type { AssistCaption, AssistOptions } from './assist-input'

const roomLimit = 32
const roomsPerAccount = 4
const runningLimit = 4
const captureBytes = 24 * 1024
const idleMs = 10 * 60_000

export const assistKey = ({ userId, profile }: MeetingOwner, id: string) => JSON.stringify([userId, profile, id])

type AssistEvent = ['analysis', Record<string, unknown>] | ['analyzing', boolean] | ['error', string]
interface Room {
  key: string
  owner: MeetingOwner
  options: AssistOptions
  permitted: () => boolean
  untrack: () => void
  pending: AssistCaption[]
  last: AssistCaption[]
  bytes: number
  controller?: AbortController
  batch?: NodeJS.Timeout
  idle?: NodeJS.Timeout
  flush: boolean
}

export class MeetingAssist {
  private rooms = new Map<string, Room>()
  private listeners = new Set<(key: string, event: AssistEvent) => void>()
  private running = 0

  constructor(private readonly analyze: AssistAnalyzer = analyzeMeetingAssist, private readonly batchMs = 4000) {}

  subscribe(listener: (key: string, event: AssistEvent) => void): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  isAnalyzing(key: string): boolean {
    return Boolean(this.rooms.get(key)?.controller)
  }

  start(owner: MeetingOwner, id: string, options: AssistOptions, identity: LoginIdentity, permitted: () => boolean): AssistOptions {
    if (!permitted()) throw new SpeechError(403, 'Meeting assistant authorization is unavailable')
    const key = assistKey(owner, id)
    const previous = this.rooms.get(key)
    if (previous?.permitted()) {
      this.touch(previous)
      return previous.options
    }
    if (previous) this.remove(previous)
    if (this.rooms.size >= roomLimit || Array.from(this.rooms.values()).filter(room => room.owner.userId === owner.userId).length >= roomsPerAccount) {
      throw new SpeechError(429, 'Too many active meeting assistant rooms')
    }
    const untrack = trackRealtimeSession(identity, () => this.stop(owner, id), permitted)
    const room: Room = { key, owner, permitted, options, pending: [], last: [], bytes: 0, flush: false, untrack }
    this.rooms.set(key, room)
    this.touch(room)
    return room.options
  }

  stop(owner: MeetingOwner, id: string): void {
    const room = this.rooms.get(assistKey(owner, id))
    if (room) this.remove(room)
  }

  close(): void {
    for (const room of this.rooms.values()) this.remove(room)
    this.listeners.clear()
  }

  sentence(owner: MeetingOwner, id: string, caption: AssistCaption): void {
    const room = this.find(owner, id)
    const bytes = Buffer.byteLength(caption.text)
    if (room.bytes + bytes > captureBytes || room.pending.length >= 64) {
      throw new SpeechError(429, 'Meeting assistant caption queue is full')
    }
    room.pending.push(caption)
    room.bytes += bytes
    if (!room.controller && !room.batch) this.schedule(room, this.batchMs)
  }

  context(owner: MeetingOwner, id: string, context: string): void {
    this.find(owner, id).options.speechContext = context
  }

  requestAnalysis(owner: MeetingOwner, id: string, context?: string): void {
    const room = this.find(owner, id)
    if (context !== undefined) room.options.speechContext = context
    room.flush = Boolean(room.pending.length || (!room.controller && room.last.length))
    if (room.flush && !room.controller) this.schedule(room, 0)
  }

  private find(owner: MeetingOwner, id: string): Room {
    const room = this.rooms.get(assistKey(owner, id))
    if (!room) throw new SpeechError(404, 'Meeting assistant room is not active')
    if (!room.permitted()) {
      this.remove(room)
      throw new SpeechError(403, 'Meeting assistant authorization was revoked')
    }
    this.touch(room)
    return room
  }

  private touch(room: Room): void {
    clearTimeout(room.idle)
    room.idle = setTimeout(() => this.remove(room), idleMs).unref()
  }

  private schedule(room: Room, delay: number): void {
    clearTimeout(room.batch)
    room.batch = setTimeout(() => {
      room.batch = undefined
      void this.run(room)
    }, delay).unref()
  }

  private emit(room: Room, event: AssistEvent): void {
    for (const send of this.listeners) send(room.key, event)
  }

  private remove(room: Room): void {
    if (this.rooms.get(room.key) !== room) return
    this.rooms.delete(room.key)
    room.untrack()
    clearTimeout(room.idle)
    clearTimeout(room.batch)
    if (room.controller) {
      room.controller.abort()
      this.emit(room, ['analyzing', false])
    }
  }

  private async run(room: Room): Promise<void> {
    if (!room.permitted()) return this.remove(room)
    if (this.running >= runningLimit) return this.schedule(room, 250)
    const captions = room.pending.length ? room.pending : room.last
    room.pending = []
    room.bytes = 0
    room.flush = false
    room.last = captions
    const input = { ...room.options, captions }
    const controller = new AbortController()
    room.controller = controller
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(20_000)])
    const permitted = () => !controller.signal.aborted && room.permitted()
    this.running++
    this.emit(room, ['analyzing', true])
    try {
      let summary: Record<string, unknown>
      try {
        summary = await this.analyze(input, signal)
        signal.throwIfAborted()
      } catch {
        if (!permitted()) return
        this.emit(room, ['error', 'Meeting assistant model failed. Showing a caption excerpt.'])
        summary = localAssistSummary(input)
      }
      if (permitted()) {
        const result = normalizeAssistResult(input, summary)
        this.emit(room, ['analysis', {
          ...result, id: randomUUID(), timestamp: Date.now(), context: captions.map(caption => caption.text).join('\n').slice(-1500),
        }])
      }
    } finally {
      this.running--
      room.controller = undefined
      if (this.rooms.get(room.key) === room) {
        this.emit(room, ['analyzing', false])
        if (room.pending.length) this.schedule(room, room.flush ? 0 : this.batchMs)
      }
    }
  }
}
