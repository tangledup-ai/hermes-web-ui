import { onScopeDispose, ref, shallowRef, watch, type Ref } from 'vue'
import { createMeetingId, meetingApi, meetingAudioLimit, type MeetingArchive, type MeetingSentence } from '@/api/hermes/meetings'
import { meetingMicrophone } from '@/utils/meetingMicrophone'
import { meetingTranscription, type MeetingRecordingMode, type MeetingTranscriptionState } from '@/utils/meetingTranscription'
import { withMeetingWebmDuration } from '@/utils/meetingWebmDuration'

const maximumDuration = 60 * 60_000
const mimeTypes = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/ogg;codecs=opus', 'audio/webm']

interface Recording {
  api: ReturnType<typeof meetingApi>
  id: string
  title: string
  createdAt: number
  started: number
  recorder: MediaRecorder
  stream: MediaStream
  stopped: Promise<void>
  chunks: Blob[]
  bytes: number
  durationTimer: number
  signal: AbortSignal
  incomplete: boolean
  failed: boolean
  microphone?: Awaited<ReturnType<typeof meetingMicrophone>>
  transcriber?: ReturnType<typeof meetingTranscription>
}

interface PendingArchive {
  api: ReturnType<typeof meetingApi>
  metadata: MeetingArchive
  audio: Blob
}

function waitForAudioStop(record: Recording): Promise<boolean> {
  const signal = AbortSignal.any([record.signal, AbortSignal.timeout(5_000)])
  if (signal.aborted) return Promise.resolve(false)
  return new Promise(resolve => {
    const abort = () => resolve(false)
    signal.addEventListener('abort', abort, { once: true })
    void record.stopped.then(() => {
      signal.removeEventListener('abort', abort)
      resolve(true)
    })
  })
}

export function useMeetingRecording(profile: Readonly<Ref<string>>, scope: Readonly<Ref<AbortController>>,
  onSaved: (id: string) => Promise<void>) {
  const phase = ref<'idle' | 'permission' | 'recording' | 'finalizing' | 'saving' | 'pending'>('idle')
  const transcription = ref<MeetingTranscriptionState | 'local'>('local')
  const captionWindow = shallowRef<MeetingSentence[]>([])
  const partial = ref('')
  const duration = ref(0)
  const error = ref<'insecureMicrophone' | 'recordingUnavailable' | 'microphoneDenied' | 'recordingFailed' | 'recordingSaveFailed' | 'fileTooLarge' | null>(null)
  let recording: Recording | undefined
  let attempt: AbortController | undefined
  let pending: PendingArchive | undefined
  let durationInterval: number | undefined
  let sentences: MeetingSentence[] = []

  function release(record: Recording) {
    clearTimeout(record.durationTimer)
    record.microphone?.close()
    record.transcriber?.close()
    if (record.recorder.state !== 'inactive') record.recorder.stop()
    for (const track of record.stream.getTracks()) track.stop()
  }

  function discard() {
    const active = recording
    recording = undefined
    attempt?.abort()
    attempt = undefined
    if (active) release(active)
    clearInterval(durationInterval)
    pending = undefined
    sentences = []
    captionWindow.value = []
    partial.value = ''
    transcription.value = 'local'
    duration.value = 0
    error.value = null
    phase.value = 'idle'
  }

  async function save() {
    const draft = pending
    if (!draft || phase.value === 'saving') return
    if (draft.audio.size > meetingAudioLimit) {
      error.value = 'fileTooLarge'
      return
    }
    const original = scope.value.signal
    const signal = AbortSignal.any([original, AbortSignal.timeout(55_000)])
    phase.value = 'saving'
    error.value = null
    try {
      await draft.api.publish(draft.metadata, draft.audio, signal)
    } catch {
      if (!original.aborted && pending === draft) {
        error.value = 'recordingSaveFailed'
        phase.value = 'pending'
      }
      return
    }
    if (original.aborted || pending !== draft) return
    discard()
    await onSaved(draft.metadata.id)
  }

  async function stop() {
    const active = recording
    if (!active || phase.value !== 'recording') return
    phase.value = 'finalizing'
    clearInterval(durationInterval)
    clearTimeout(active.durationTimer)
    duration.value = Math.min(maximumDuration, performance.now() - active.started)
    if (active.recorder.state !== 'inactive') active.recorder.stop()
    try {
      if (active.microphone) await active.microphone.finish()
    } catch {
      active.incomplete = true
    } finally {
      for (const track of active.stream.getTracks()) track.stop()
    }
    const [audioStopped] = await Promise.all([waitForAudioStop(active), active.transcriber?.finish()])
    if (recording !== active || active.signal.aborted) return
    const original = new Blob(active.chunks, { type: active.recorder.mimeType || active.chunks[0]?.type })
    if (original.size === 0) {
      discard()
      error.value = 'recordingFailed'
      return
    }
    const timedAudio = await withMeetingWebmDuration(original, duration.value).catch(() => original)
    const audio = original.size <= meetingAudioLimit && timedAudio.size > meetingAudioLimit ? original : timedAudio
    if (recording !== active || active.signal.aborted) return
    pending = { api: active.api, audio, metadata: { id: active.id, title: active.title, source: 'browser',
      createdAt: active.createdAt, audioDuration: duration.value / 1000, sentences,
      transcriptIncomplete: active.incomplete || active.failed || !audioStopped } }
    release(active)
    recording = undefined
    phase.value = 'pending'
    await save()
  }

  async function start(title: string, mode: MeetingRecordingMode) {
    if (phase.value !== 'idle') return
    error.value = null
    if (!window.isSecureContext) { error.value = 'insecureMicrophone'; return }
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      error.value = 'recordingUnavailable'
      return
    }
    const client = meetingApi(profile.value)
    const controller = new AbortController()
    attempt = controller
    const signal = AbortSignal.any([controller.signal, scope.value.signal])
    let stream: MediaStream | undefined
    phase.value = 'permission'
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true } })
      signal.throwIfAborted()
      const mimeType = mimeTypes.find(type => MediaRecorder.isTypeSupported(type))
      const recorder = new MediaRecorder(stream, { ...(mimeType ? { mimeType } : {}), audioBitsPerSecond: 32_000 })
      const stopped = new Promise<void>(resolve => recorder.addEventListener('stop', () => resolve(), { once: true }))
      const started = performance.now()
      const active: Recording = {
        api: client, id: createMeetingId(), title, stream, recorder, stopped, started, createdAt: Date.now(), chunks: [], bytes: 0, signal,
        durationTimer: window.setTimeout(() => { void stop() }, maximumDuration), incomplete: false, failed: false,
      }
      recorder.ondataavailable = event => {
        if (signal.aborted || !event.data.size) return
        active.chunks.push(event.data)
        active.bytes += event.data.size
        if (active.bytes >= meetingAudioLimit) void stop()
      }
      recorder.addEventListener('stop', () => { void stop() })
      recorder.onerror = () => { active.failed = true; void stop() }
      recording = active
      recorder.start(1000)
      durationInterval = window.setInterval(() => { duration.value = performance.now() - started }, 250)
      phase.value = 'recording'
      for (const track of stream.getAudioTracks()) track.addEventListener('ended', () => { void stop() }, { once: true })
      if (mode === 'local') return
      active.transcriber = meetingTranscription(profile.value, mode, {
        state: value => { transcription.value = value },
        partial: text => { partial.value = text },
        final: sentence => { sentences.push(sentence); captionWindow.value = sentences.slice(-30) },
        gap: () => { active.incomplete = true },
      }, signal)
      try {
        const microphone = await meetingMicrophone(stream, started, signal, active.transcriber.push)
        if (recording === active && phase.value === 'recording') active.microphone = microphone
        else microphone.close()
      } catch {
        if (recording === active && phase.value === 'recording') {
          active.transcriber.close()
          active.incomplete = true
          transcription.value = 'unavailable'
        }
      }
    } catch (failure) {
      for (const track of stream?.getTracks() ?? []) track.stop()
      if (signal.aborted) return
      discard()
      error.value = failure instanceof DOMException && failure.name === 'NotAllowedError' ? 'microphoneDenied' : 'recordingFailed'
    }
  }

  function download() {
    if (!pending) return
    const url = URL.createObjectURL(pending.audio)
    const anchor = document.createElement('a')
    const suffix = pending.audio.type.includes('mp4') ? 'm4a' : pending.audio.type.includes('ogg') ? 'ogg' : 'webm'
    anchor.href = url
    anchor.download = `${pending.metadata.title || 'meeting'}.${suffix}`
    anchor.click()
    window.setTimeout(() => URL.revokeObjectURL(url), 30_000)
  }

  watch(scope, discard, { flush: 'sync' })
  onScopeDispose(discard)
  return { phase, transcription, captionWindow, partial, duration, error, start, stop, save, discard, download,
    skipTranscription: () => { if (recording) { recording.incomplete = true; recording.transcriber?.close() } } }
}
