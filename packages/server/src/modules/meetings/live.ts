import type { Server, Socket } from 'socket.io'
import { accessibleProfiles, currentProfile } from '../studio/middleware/account-auth'
import { acceptsRealtimeOrigin } from '../studio/middleware/client-origin'
import { authenticateLoginToken, currentLoginIdentity, trackRealtimeSession } from '../studio/services/login-sessions'

export interface MeetingOwner {
  userId: number
  profile: string
}

export interface MeetingSentence {
  text: string
  timestamp: number
  startTime?: number
  endTime?: number
}

interface LiveMeeting {
  id: string
  source: 'h618'
  startedAt: number
  status: 'connecting' | 'transcribing' | 'disconnected' | 'syncing' | 'saved'
  partial: string
  sentences: MeetingSentence[]
}

type LiveEvent =
  | { type: 'upsert'; session: LiveMeeting }
  | { type: 'partial'; id: string; text: string }
  | { type: 'final'; id: string; sentence: MeetingSentence }
  | { type: 'remove'; id: string }

export interface Capture {
  started(): void
  result(text: string, final: boolean, begin?: number, end?: number): void
  close(complete: boolean): void
}

interface Entry {
  meeting: LiveMeeting
  owner: MeetingOwner
  connected: boolean
  updated: number
}

const room = (owner: MeetingOwner) => JSON.stringify([owner.userId, owner.profile])
const keyFor = (owner: MeetingOwner, id: string) => JSON.stringify([owner.userId, owner.profile, id])
const maxSessions = 64
const sentenceLimit = 120
const maxCaptionLength = 2_048
const retainMs = 30 * 60_000

export class MeetingLive {
  private readonly entries = new Map<string, Entry>()
  private readonly listeners = new Set<(owner: MeetingOwner, event: LiveEvent) => void>()

  snapshot(owner: MeetingOwner): LiveMeeting[] {
    this.expire()
    const scope = room(owner)
    return [...this.entries.values()].filter(entry => room(entry.owner) === scope)
      .map(entry => entry.meeting).sort((a, b) => b.startedAt - a.startedAt)
  }

  subscribe(send: (owner: MeetingOwner, event: LiveEvent) => void): () => void {
    this.listeners.add(send)
    return () => { this.listeners.delete(send) }
  }

  private emit(owner: MeetingOwner, event: LiveEvent): void {
    for (const send of this.listeners) send(owner, event)
  }

  private expire(): void {
    const now = Date.now()
    for (const [key, entry] of this.entries) {
      if (!entry.connected && now - entry.updated >= retainMs) {
        this.entries.delete(key)
        this.emit(entry.owner, { type: 'remove', id: entry.meeting.id })
      }
    }
  }

  open(owner: MeetingOwner, id: string, startedAt: number): Capture | undefined {
    this.expire()
    const key = keyFor(owner, id)
    const previous = this.entries.get(key)
    if (previous?.connected || previous?.meeting.status === 'saved' || (!previous && this.entries.size >= maxSessions)) return
    const entry: Entry = {
      owner, connected: true, updated: Date.now(),
      meeting: { id, source: 'h618', startedAt: previous?.meeting.startedAt ?? startedAt,
        status: 'connecting', partial: '', sentences: previous?.meeting.sentences ?? [] },
    }
    this.entries.set(key, entry)
    const update = () => this.emit(owner, { type: 'upsert', session: entry.meeting })
    update()

    return {
      started: () => {
        if (!entry.connected) return
        entry.meeting.status = 'transcribing'
        update()
      },
      result: (text, final, begin, end) => {
        if (!entry.connected) return
        const caption = text.slice(0, maxCaptionLength)
        if (!final) {
          entry.meeting.partial = caption
          this.emit(owner, { type: 'partial', id, text: caption })
          return
        }
        const sentence = { text: caption, timestamp: Date.now(), startTime: begin, endTime: end }
        const sentences = entry.meeting.sentences
        sentences.push(sentence)
        if (sentences.length > sentenceLimit) sentences.shift()
        entry.meeting.partial = ''
        this.emit(owner, { type: 'final', id, sentence })
      },
      close: complete => {
        if (!entry.connected) return
        entry.connected = false
        entry.updated = Date.now()
        entry.meeting.partial = ''
        entry.meeting.status = complete ? 'syncing' : 'disconnected'
        update()
      },
    }
  }

  saved(owner: MeetingOwner, id: string, startedAt: number, sentences: MeetingSentence[]): void {
    this.expire()
    const key = keyFor(owner, id)
    const previous = this.entries.get(key)
    if (!previous && this.entries.size >= maxSessions) return
    if (previous) previous.connected = false
    const meeting: LiveMeeting = { id, source: 'h618', startedAt, status: 'saved', partial: '',
      sentences: sentences.slice(-sentenceLimit).map(sentence => ({ ...sentence, text: sentence.text.slice(0, maxCaptionLength) })) }
    this.entries.set(key, { meeting, owner, connected: false, updated: Date.now() })
    this.emit(owner, { type: 'upsert', session: meeting })
  }

  remove(owner: MeetingOwner, id: string): void {
    const entry = this.entries.get(keyFor(owner, id))
    if (!entry) return
    entry.connected = false
    this.entries.delete(keyFor(owner, id))
    this.emit(owner, { type: 'remove', id })
  }
}

interface Subscriber {
  owner: MeetingOwner
  permitted: () => boolean
}

export function registerMeetingLiveSocket(io: Server, live: MeetingLive): void {
  const namespace = io.of('/meeting-live')
  const subscribers = new Map<Socket, Subscriber>()
  live.subscribe((owner, event) => {
    for (const [socket, subscriber] of subscribers) {
      if (room(subscriber.owner) !== room(owner)) continue
      if (subscriber.permitted()) socket.emit('session', event)
      else socket.disconnect()
    }
  })
  namespace.use(async (socket, next) => {
    try {
      const { token, profile: requested } = socket.handshake.auth
      if (!acceptsRealtimeOrigin(socket.request) || typeof token !== 'string') return next(new Error('Unauthorized'))
      const identity = await authenticateLoginToken(token)
      if (!identity) return next(new Error('Unauthorized'))
      const profile = requested ?? currentProfile(identity.user)
      if (typeof profile !== 'string' || !accessibleProfiles(identity.user).includes(profile)) return next(new Error('Forbidden'))
      const permitted = () => {
        try {
          const current = currentLoginIdentity(identity)
          return current !== null && accessibleProfiles(current.user).includes(profile)
        } catch {
          return false
        }
      }
      socket.data.meetingViewer = {
        owner: { userId: identity.user.id, profile }, permitted,
        track: () => trackRealtimeSession(identity, () => socket.disconnect(), permitted),
      }
      next()
    } catch {
      next(new Error('Meeting subscriptions unavailable'))
    }
  })
  namespace.on('connection', socket => {
    const { owner, permitted, track } = socket.data.meetingViewer
    if (!permitted()) return socket.disconnect()
    const untrack = track()
    subscribers.set(socket, { owner, permitted })
    socket.once('disconnect', () => {
      untrack()
      subscribers.delete(socket)
    })
    socket.emit('sessions', live.snapshot(owner))
  })
}
