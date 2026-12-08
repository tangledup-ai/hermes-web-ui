import { onScopeDispose, ref, watch, type Ref } from 'vue'
import { ApiError } from '@/api/client'
import { createMeetingId, meetingApi, meetingAudioLimit, type FileEngine, type MeetingArchive } from '@/api/hermes/meetings'

function waitForNextPoll(signal: AbortSignal): Promise<void> {
  signal.throwIfAborted()
  return new Promise((resolve, reject) => {
    const timer = window.setTimeout(() => {
      signal.removeEventListener('abort', stop)
      resolve()
    }, 1500)
    const stop = () => {
      window.clearTimeout(timer)
      reject(signal.reason)
    }
    signal.addEventListener('abort', stop, { once: true })
  })
}

export function useMeetingFileImport(profile: Readonly<Ref<string>>, scope: Readonly<Ref<AbortController>>,
  onSaved: (id: string) => Promise<void>) {
  const phase = ref<'idle' | 'waiting' | 'saving' | 'pending'>('idle')
  const progress = ref(0)
  const error = ref<'fileTooLarge' | 'emptyFile' | 'providerUnavailable' | 'importFailed' | 'audioSaveFailed' | null>(null)
  let operation: AbortController | undefined
  let draft: { api: ReturnType<typeof meetingApi>; archive: MeetingArchive; file: File } | undefined

  function discard() {
    operation?.abort()
    draft = undefined
    phase.value = 'idle'
    error.value = null
  }

  async function save() {
    const pending = draft
    if (!pending || phase.value === 'saving') return
    const current = scope.value.signal
    phase.value = 'saving'
    error.value = null
    try {
      await pending.api.publish(pending.archive, pending.file, AbortSignal.any([current, AbortSignal.timeout(55_000)]))
    } catch {
      if (!current.aborted && pending === draft) {
        phase.value = 'pending'
        error.value = 'audioSaveFailed'
      }
      return
    }
    if (current.aborted || pending !== draft) return
    discard()
    await onSaved(pending.archive.id)
  }

  async function start(file: File, engine: FileEngine, diarize: boolean) {
    if (phase.value !== 'idle') return
    error.value = null
    if (!file.size || file.size > meetingAudioLimit) {
      error.value = file.size ? 'fileTooLarge' : 'emptyFile'
      return
    }
    const currentScope = scope.value.signal
    const controller = new AbortController()
    operation = controller
    const signal = AbortSignal.any([controller.signal, currentScope, AbortSignal.timeout(16 * 60_000)])
    const api = meetingApi(profile.value)
    progress.value = 0
    phase.value = 'waiting'
    try {
      let job = await api.submitFile(file, engine, diarize, signal)
      while (job.status === 'pending' || job.status === 'running') {
        progress.value = job.progress
        await waitForNextPoll(signal)
        job = await api.fileJob(job.job_id, signal)
      }
      if (job.status !== 'done' || !job.result?.sentences.length) throw new Error('No transcript was returned')
      const id = createMeetingId()
      const createdAt = Date.now()
      const sentences = job.result.sentences.map(row => ({ text: row.text, timestamp: createdAt,
        startTime: row.begin_ms, endTime: row.end_ms, speaker: row.speaker_id === undefined ? undefined : String(row.speaker_id + 1) }))
      const title = file.name.replace(/\.[^./]+$/, '').trim().slice(0, 200) || file.name.slice(0, 200)
      signal.throwIfAborted()
      draft = { api, file, archive: { id, title, source: 'browser', createdAt, audioDuration: job.result.duration_sec, sentences } }
    } catch (failure) {
      if (currentScope.aborted || controller.signal.aborted) return
      error.value = failure instanceof ApiError && failure.status === 503 ? 'providerUnavailable' : 'importFailed'
    } finally {
      if (operation === controller) {
        phase.value = draft ? 'pending' : 'idle'
        operation = undefined
      }
    }
    if (draft) await save()
  }

  watch(scope, discard, { flush: 'sync' })
  onScopeDispose(discard)
  return { phase, progress, error, start, save, discard, stopWaiting: () => { if (phase.value === 'waiting') operation?.abort() } }
}
