import { randomUUID } from 'node:crypto'
import type { Recording } from '../speech/audio'
import { SpeechError } from '../speech/errors'
import { accessibleProfiles } from '../studio/middleware/account-auth'
import { currentLoginIdentity, trackRealtimeSession, type LoginIdentity } from '../studio/services/login-sessions'
import { configuredFileProvider, type FileOptions, type FileProvider, type FileResult, type TranscribeFile } from './file-provider'
import type { MeetingOwner } from './live'

interface Status {
  job_id: string
  status: 'pending' | 'running' | 'done' | 'error'
  progress: number
  message: string
  engine: FileOptions['engine']
  diarize: boolean
  error: string | null
  result: FileResult | null
}

interface Job {
  owner: MeetingOwner
  status: Status
  cancel: AbortController
  expires: number
}

const lifetime = 15 * 60_000
const retain = 60 * 60_000
const maxJobs = 32
const maxRunning = 2

export class MeetingFileJobs {
  private readonly jobs = new Map<string, Job>()
  private running = 0

  constructor(readonly provider: FileProvider = configuredFileProvider) {}

  private expire() {
    for (const [id, job] of this.jobs) {
      if (job.expires <= Date.now()) this.jobs.delete(id)
    }
  }

  get(owner: MeetingOwner, id: string): Status | undefined {
    this.expire()
    const job = this.jobs.get(id)
    return job?.owner.userId === owner.userId && job.owner.profile === owner.profile ? job.status : undefined
  }

  start(owner: MeetingOwner, identity: LoginIdentity, options: FileOptions, recording: Recording, transcribe: TranscribeFile) {
    this.expire()
    if (this.running >= maxRunning || [...this.jobs.values()].some(job => job.owner.userId === owner.userId && job.expires === Infinity)) {
      throw new SpeechError(429, 'A file transcription job is already active')
    }
    if (this.jobs.size >= maxJobs) {
      // At most two jobs can be running, so a full cache always has a completed entry.
      const [oldest] = [...this.jobs].find(([, job]) => job.expires !== Infinity)!
      this.jobs.delete(oldest)
    }
    const permitted = () => {
      try {
        const current = currentLoginIdentity(identity)
        return Boolean(current && accessibleProfiles(current.user).includes(owner.profile))
      } catch {
        return false
      }
    }
    if (identity.user.id !== owner.userId || !permitted()) throw new SpeechError(403, 'File transcription session is unavailable')
    const id = randomUUID()
    const status: Status = { job_id: id, status: 'pending', progress: 0, message: 'pending', engine: options.engine,
      diarize: options.diarize, error: null, result: null }
    const cancel = new AbortController()
    const job = { owner, status, cancel, expires: Infinity }
    this.jobs.set(id, job)
    this.running++
    const timeout = AbortSignal.timeout(lifetime)
    const signal = AbortSignal.any([cancel.signal, timeout])
    const untrack = trackRealtimeSession(identity, () => cancel.abort(), permitted)
    void Promise.resolve().then(async () => {
      Object.assign(status, { status: 'running', progress: 0.15, message: 'transcribing' })
      try {
        signal.throwIfAborted()
        const result = await transcribe(recording, signal)
        signal.throwIfAborted()
        if (!permitted()) throw new SpeechError(403, 'File transcription session is unavailable')
        Object.assign(status, { status: 'done', progress: 1, message: 'done', result })
      } catch (err) {
        const error = cancel.signal.aborted ? 'File transcription was cancelled'
          : timeout.aborted ? 'File transcription timed out'
            : err instanceof SpeechError ? err.message : 'File transcription provider is unavailable'
        Object.assign(status, { status: 'error', message: 'error', error })
      } finally {
        this.running--
        job.expires = Date.now() + retain
        untrack()
      }
    })
    return { job_id: id, status: 'pending' }
  }

  close(): void {
    for (const job of this.jobs.values()) job.cancel.abort()
  }
}
