import { createHash, randomUUID } from 'node:crypto'
import type { Context } from 'koa'
import { loginIdentity, accessibleProfiles } from '../studio/middleware/account-auth'
import { currentLoginIdentity, isRealtimeSessionActive, trackRealtimeSession } from '../studio/services/login-sessions'
import { pcmLimit, hasSignal } from './audio'
import { SpeechError } from './errors'
import { localModelId, modelDirectory } from './local-model'
import { localWorker } from './providers/local-worker'

interface Result {
  sessionId: string
  text: string
  model: string
  durationMs: number
}

interface Session {
  id: string
  owner: string
  profile: string
  busy: boolean
  bytes: number
  hasSignal: boolean
  nextSequence: number
  frames: Map<number, { hash: string; result: Result }>
  sequenceMode?: 'implicit' | 'explicit'
  expires: NodeJS.Timeout
  abort: AbortController
  untrack: () => void
}

export const maxChunkBytes = 3 * 16_000 * 2
const active = new Map<string, Session>()
const ended = new Map<string, { owner: string; profile: string; result?: Result; timer: NodeJS.Timeout }>()

function ownerOf(ctx: Context): string {
  return loginIdentity(ctx)?.sessionId ?? 'bootstrap'
}

function end(session: Session, result?: Result): void {
  if (!active.delete(session.id)) return
  clearTimeout(session.expires)
  session.abort.abort()
  session.untrack()
  localWorker.cancel(session.id)
  ended.set(session.id, {
    owner: session.owner, profile: session.profile, result,
    timer: setTimeout(() => forgetEnded(session.id), 60_000).unref(),
  })
  if (ended.size > 128) forgetEnded(ended.keys().next().value!)
}

function forgetEnded(id: string): void {
  clearTimeout(ended.get(id)?.timer)
  ended.delete(id)
}

function renew(session: Session): void {
  clearTimeout(session.expires)
  session.expires = setTimeout(() => end(session), 60_000).unref()
}

export async function openLocalSession(ctx: Context, profile: string, signal: AbortSignal) {
  const owner = ownerOf(ctx)
  if (active.size >= 8 || [...active.values()].filter(session => session.owner === owner).length >= 2) {
    throw new SpeechError(429, 'Too many open transcription sessions')
  }
  const identity = loginIdentity(ctx)
  const id = randomUUID()
  const session: Session = {
    id, owner, profile, busy: true, bytes: 0, hasSignal: false, nextSequence: 0, frames: new Map(),
    expires: setTimeout(() => end(session), 60_000).unref(), abort: new AbortController(),
    untrack: () => {},
  }
  session.untrack = trackRealtimeSession(identity ?? 'bootstrap', () => end(session), () => {
    if (!identity) return isRealtimeSessionActive('bootstrap')
    const current = currentLoginIdentity(identity)
    return Boolean(current && accessibleProfiles(current.user).includes(profile))
  })
  active.set(id, session)
  try {
    const directory = await modelDirectory()
    const operation = AbortSignal.any([signal, session.abort.signal])
    await localWorker.call({ operation: 'open', sessionId: id, directory }, operation)
    operation.throwIfAborted()
    session.busy = false
    return { sessionId: id }
  } catch (err) {
    end(session)
    throw err
  }
}

function getSession(ctx: Context, profile: string, id: string) {
  const session = active.get(id)
  const former = ended.get(id)
  const entry = session ?? former
  if (!entry || entry.owner !== ownerOf(ctx) || entry.profile !== profile) {
    throw new SpeechError(404, 'Transcription session not found')
  }
  return { session, former }
}

export async function feedLocalSession(
  ctx: Context, profile: string, id: string, pcm: Buffer, sequenceHeader: string, signal: AbortSignal,
): Promise<Result> {
  const { session } = getSession(ctx, profile, id)
  if (!session) throw new SpeechError(409, 'Transcription session has ended')
  if (session.busy) throw new SpeechError(409, 'Transcription session is processing a request')
  const scheme = sequenceHeader ? 'explicit' : 'implicit'
  if (session.sequenceMode && session.sequenceMode !== scheme) throw new SpeechError(400, 'Audio sequence mode changed')
  const seq = sequenceHeader ? Number(sequenceHeader) : session.nextSequence
  if ((sequenceHeader && !/^\d{1,4}$/.test(sequenceHeader)) || seq >= 300) throw new SpeechError(400, 'Invalid audio sequence number')
  if (!pcm.length) throw new SpeechError(400, 'Audio chunk is empty')
  if (pcm.length > maxChunkBytes) throw new SpeechError(413, 'Audio chunk exceeds three seconds')
  const hash = scheme === 'explicit' ? createHash('sha256').update(pcm).digest('hex') : ''
  const duplicate = session.frames.get(seq)
  if (duplicate?.hash === hash) {
    renew(session)
    return duplicate.result
  }
  if (seq !== session.nextSequence) throw new SpeechError(409, 'Unexpected audio sequence number')
  if (session.bytes + pcm.length > pcmLimit) throw new SpeechError(413, 'Recording exceeds 120 seconds')
  session.busy = true
  const started = performance.now()
  try {
    const operation = AbortSignal.any([signal, session.abort.signal])
    const text = await localWorker.call({ operation: 'feed', sessionId: id, pcm }, operation)
    operation.throwIfAborted()
    session.hasSignal ||= hasSignal(pcm)
    session.bytes += pcm.length
    session.sequenceMode = scheme
    session.nextSequence += 1
    const result = { sessionId: id, text: session.hasSignal ? text : '', model: localModelId, durationMs: Math.round(performance.now() - started) }
    // Store only a bounded retry window for explicit frame numbering.
    if (scheme === 'explicit') {
      session.frames.set(seq, { hash, result })
      if (session.frames.size > 8) session.frames.delete(session.frames.keys().next().value!)
    }
    renew(session)
    return result
  } catch (err) {
    const cancelled = session.abort.signal.aborted
    end(session)
    if (cancelled) throw new SpeechError(409, 'Transcription session has ended')
    throw err
  } finally {
    session.busy = false
  }
}

export async function finishLocalSession(ctx: Context, profile: string, id: string, signal: AbortSignal) {
  const { session, former } = getSession(ctx, profile, id)
  if (!session) {
    if (former?.result) return former.result
    throw new SpeechError(409, 'Transcription session has ended')
  }
  if (session.busy) throw new SpeechError(409, 'Transcription session is processing a request')
  session.busy = true
  const started = performance.now()
  try {
    const operation = AbortSignal.any([signal, session.abort.signal])
    const text = await localWorker.call({ operation: 'finish', sessionId: id }, operation)
    operation.throwIfAborted()
    const result = { sessionId: id, text: session.hasSignal ? text : '', model: localModelId, durationMs: Math.round(performance.now() - started) }
    end(session, result)
    return result
  } catch (err) {
    const cancelled = session.abort.signal.aborted
    end(session)
    if (cancelled) throw new SpeechError(409, 'Transcription session has ended')
    throw err
  }
}

export function cancelLocalSession(ctx: Context, profile: string, id: string) {
  const { session } = getSession(ctx, profile, id)
  if (session) end(session)
  return { success: true }
}

export function closeLocalSessions(): void {
  for (const session of active.values()) end(session)
  for (const id of ended.keys()) forgetEnded(id)
}
