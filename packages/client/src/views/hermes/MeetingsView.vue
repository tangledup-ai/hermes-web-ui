<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { onBeforeRouteLeave } from 'vue-router'
import { useI18n } from 'vue-i18n'
import { NAlert, NButton, NSkeleton } from 'naive-ui'
import MarkdownRenderer from '@/components/hermes/chat/MarkdownRenderer.vue'
import { useMeetingWorkspace } from '@/composables/useMeetingWorkspace'
import { useMeetingFileImport } from '@/composables/useMeetingFileImport'
import { useMeetingRecording } from '@/composables/useMeetingRecording'
import type { FileEngine, MeetingReference, MeetingSummary } from '@/api/hermes/meetings'
import type { MeetingRecordingMode } from '@/utils/meetingTranscription'

const { t, locale } = useI18n()
const workspace = useMeetingWorkspace()
const { profile, hasStudioSession, archives, visibleLive, selectedId, liveMeeting, archive, audioUrl, connection,
  report, listLoading, listError, detailLoading, detailError, audioLoading, audioError, reportLoading,
  generating, reportError, deviceProvider, effectiveConsent, consentLoading, consentError, consentReady } = workspace

const showImport = ref(false)
const showConsent = ref(false)
const showRecorder = ref(false)
const recordingMode = ref<MeetingRecordingMode>('asr')
const recordingTitle = ref('')
const preventedLeave = ref(false)
const file = ref<File | null>(null)
const engine = ref<FileEngine>('qwen')
const diarize = ref(true)
const player = ref<HTMLAudioElement | null>(null)
const detail = ref<HTMLElement | null>(null)
const selectedCitation = ref<number | null>(null)
const pendingSeek = ref<number | null>(null)
const playbackError = ref(false)
const captions = computed(() => {
  const sentences = archive.value?.sentences ?? liveMeeting.value?.sentences
  return Array.isArray(sentences) ? sentences.map((sentence, index) => ({ sentence, position: index + 1 }))
    .filter(({ sentence }) => typeof sentence?.text === 'string' && sentence.text.trim()) : []
})
const markers = computed(() => Array.isArray(archive.value?.markers) ? archive.value.markers.filter(marker =>
  Number.isFinite(marker?.offsetMs) && marker.offsetMs >= 0) : [])
const selection = computed(() => archives.value.find(item => item.id === selectedId.value))
const selectionDate = computed(() => archive.value?.createdAt || selection.value?.createdAt || liveMeeting.value?.startedAt)
const validTitle = (title: unknown) => typeof title === 'string' ? title.trim() : ''
const selectionTitle = computed(() => validTitle(archive.value?.title) || validTitle(selection.value?.title) ||
  (liveMeeting.value ? t('meetings.liveTitle') : t('meetings.untitled')))
const reportBody = computed(() => report.value?.markdown.replace(/^# [^\n]+\n+/, '') ?? '')

const fileImport = useMeetingFileImport(profile, workspace.scope, async id => {
  const signal = workspace.scope.value.signal
  await workspace.refreshArchives()
  if (signal.aborted) return
  selectMeeting(id)
  if (!fileImport.error.value) showImport.value = false
  file.value = null
})
const { phase: importPhase, progress: importProgress, error: importError } = fileImport
const recorder = useMeetingRecording(profile, workspace.scope, async id => {
  const signal = workspace.scope.value.signal
  await workspace.refreshArchives()
  if (!signal.aborted) {
    selectMeeting(id)
    showRecorder.value = false
    recordingTitle.value = ''
  }
})
const { phase: recordingPhase, transcription, captionWindow, partial: recordingPartial, duration: recordingDuration,
  error: recordingError } = recorder

function onBeforeUnload(event: BeforeUnloadEvent) {
  if (recordingPhase.value === 'idle') return
  event.preventDefault()
  event.returnValue = ''
}
onMounted(() => window.addEventListener('beforeunload', onBeforeUnload))
onUnmounted(() => window.removeEventListener('beforeunload', onBeforeUnload))
onBeforeRouteLeave(to => {
  if (recordingPhase.value === 'idle' || to.name === 'login') return true
  preventedLeave.value = true
  return false
})

watch(workspace.scope, () => {
  file.value = null
  showImport.value = showConsent.value = showRecorder.value = false
  recordingTitle.value = ''
})
watch(recordingPhase, value => { if (value === 'idle') preventedLeave.value = false })
watch([selectedId, workspace.scope], () => {
  pendingSeek.value = selectedCitation.value = null
  playbackError.value = false
}, { flush: 'sync' })
watch(audioUrl, () => { playbackError.value = false })

function timestamp(ms?: number | null, precise = false): string {
  if (ms == null || !Number.isFinite(ms) || ms < 0) return '—'
  const seconds = Math.floor(ms / 1000)
  const fields = [Math.floor(seconds / 60) % 60, seconds % 60]
  const hours = Math.floor(seconds / 3600)
  const label = (hours ? [hours, ...fields] : fields).map(value => String(value).padStart(2, '0')).join(':')
  const fraction = Math.floor(ms % 1000)
  return precise && fraction ? `${label}.${String(fraction).padStart(3, '0')}` : label
}

function dateLabel(value?: number): string {
  if (!value || !Number.isFinite(value) || Math.abs(value) > 8.64e15) return ''
  return new Intl.DateTimeFormat(locale.value, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }).format(value)
}

function archiveTitle(summary: MeetingSummary) {
  return validTitle(summary.title) || t('meetings.untitled')
}

function selectMeeting(id: string) {
  selectedId.value = id
  if (window.matchMedia('(max-width: 760px)').matches) {
    void nextTick(() => {
      detail.value?.scrollIntoView({ block: 'start' })
      detail.value?.focus({ preventScroll: true })
    })
  }
}

function toggleConsent() {
  showConsent.value = !showConsent.value
  if (showConsent.value) void workspace.loadConsent()
}

function applySeek() {
  const audio = player.value
  if (!audio || audio.readyState < HTMLMediaElement.HAVE_METADATA || pendingSeek.value == null) return
  const seconds = pendingSeek.value / 1000
  audio.currentTime = Number.isFinite(audio.duration) ? Math.min(seconds, audio.duration) : seconds
  pendingSeek.value = null
}

function seek(ms: number | null | undefined) {
  if (ms == null || !Number.isFinite(ms) || ms < 0) return
  pendingSeek.value = ms
  applySeek()
}

function openReference(reference: MeetingReference) {
  const caption = captions.value.find(item => item.position === reference.index)?.sentence
  if (!caption || (reference.startMs !== null && Math.floor(caption.startTime ?? -1) !== reference.startMs)) {
    workspace.loadDetail()
    return
  }
  selectedCitation.value = reference.index
  seek(reference.startMs)
  void nextTick(() => {
    const row = detail.value?.querySelector<HTMLElement>(`[data-caption-index="${reference.index}"]`)
    row?.focus({ preventScroll: true })
    row?.scrollIntoView({ block: 'nearest' })
  })
}

function onReportLink(event: MouseEvent) {
  const anchor = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>('a[href]') : null
  const match = /^#meeting-source-(\d+)$/.exec(anchor?.getAttribute('href') ?? '')
  if (!match) return
  event.preventDefault()
  event.stopPropagation()
  const reference = report.value?.references.find(item => item.index === Number(match[1]))
  if (reference) openReference(reference)
}

function pickFile(event: Event) {
  file.value = (event.target as HTMLInputElement).files?.[0] ?? null
  importError.value = null
}

function toggleRecorder() {
  if (recordingPhase.value !== 'idle') return
  showRecorder.value = !showRecorder.value
  if (showRecorder.value) {
    showConsent.value = false
    showImport.value = false
  }
}

function startRecording() {
  const title = recordingTitle.value.trim() || t('meetings.recordingTitle', { time: dateLabel(Date.now()) })
  return recorder.start(title, recordingMode.value)
}
</script>

<template>
  <div class="meeting-workspace">
    <header class="meeting-topbar">
      <h1>{{ t('meetings.title') }}</h1>
      <div class="toolbar-actions">
        <NButton size="small" secondary :aria-expanded="showConsent" :disabled="!hasStudioSession" @click="toggleConsent">{{ t('meetings.deviceAccess') }}</NButton>
        <NButton size="small" secondary :aria-expanded="showImport" :disabled="!hasStudioSession" @click="showImport = !showImport">{{ t('meetings.import') }}</NButton>
        <NButton size="small" type="primary" :aria-expanded="showRecorder" :disabled="!hasStudioSession || recordingPhase !== 'idle'" @click="toggleRecorder">{{ t('meetings.record') }}</NButton>
      </div>
    </header>
    <div class="meeting-scroll">
      <NAlert v-if="!hasStudioSession" type="info" :bordered="false" style="margin-bottom: 16px">
        {{ t('meetings.accountRequired') }}
      </NAlert>
      <section v-if="showRecorder" class="meeting-tool recorder-tool" :aria-label="t('meetings.record')">
        <form v-if="recordingPhase === 'idle'" class="recorder-form" @submit.prevent="startRecording">
          <div class="import-controls">
            <label>{{ t('meetings.recordingName') }}
              <input v-model="recordingTitle" type="text" maxlength="200" :placeholder="t('meetings.recordingNamePlaceholder')">
            </label>
            <label>{{ t('meetings.recordingMode') }}
              <select v-model="recordingMode">
                <option value="asr">{{ t('meetings.recordingModes.asr') }}</option>
                <option value="diarize">{{ t('meetings.recordingModes.diarize') }}</option>
                <option value="local">{{ t('meetings.recordingModes.local') }}</option>
              </select>
            </label>
          </div>
          <NButton size="small" type="primary" attr-type="submit">{{ t('meetings.startRecording') }}</NButton>
          <p v-if="recordingMode !== 'local'" class="recorder-help">{{ t('meetings.recordingProviderNote') }}</p>
        </form>
        <template v-else>
          <div class="recording-status">
            <strong v-if="recordingPhase !== 'permission'" class="recording-clock">{{ timestamp(recordingDuration) }}</strong>
            <p role="status">{{ t(`meetings.recordingPhase.${recordingPhase}`) }}</p>
            <p v-if="recordingPhase === 'recording'">{{ t(`meetings.recordingConnection.${transcription}`) }}</p>
          </div>
          <div class="toolbar-actions">
            <NButton v-if="recordingPhase === 'recording'" size="small" type="error" @click="recorder.stop">{{ t('meetings.stopRecording') }}</NButton>
            <NButton v-if="recordingPhase === 'permission'" size="small" @click="recorder.discard">{{ t('meetings.cancelRecording') }}</NButton>
            <NButton v-if="recordingPhase === 'finalizing'" size="small" @click="recorder.skipTranscription">{{ t('meetings.saveAudioNow') }}</NButton>
            <template v-if="recordingPhase === 'pending'">
              <NButton size="small" @click="recorder.download">{{ t('meetings.downloadRecording') }}</NButton>
              <NButton size="small" type="primary" :disabled="recordingError === 'fileTooLarge'" @click="recorder.save">{{ t('meetings.retryRecordingSave') }}</NButton>
              <NButton size="small" quaternary @click="recorder.discard">{{ t('meetings.discardRecording') }}</NButton>
            </template>
          </div>
          <ol v-if="recordingPhase === 'recording' && captionWindow.length" class="capture-captions caption-list" :aria-label="t('meetings.live')">
            <li v-for="(sentence, index) in captionWindow.slice(-4)" :key="index">
              <span class="caption-time">{{ timestamp(sentence.startTime) }}</span>
              <p><strong v-if="sentence.speaker">{{ sentence.speaker }} </strong>{{ sentence.text }}</p>
            </li>
          </ol>
          <p v-if="recordingPartial && recordingPhase === 'recording'" class="recorder-help live-partial">{{ recordingPartial }}</p>
        </template>
        <p v-if="recordingError" class="recorder-help error-text" role="alert">{{ t(`meetings.${recordingError}`) }}</p>
        <p v-if="preventedLeave" class="recorder-help error-text" role="alert">{{ t('meetings.leaveRecording') }}</p>
      </section>
      <section v-if="showConsent" class="meeting-tool" :aria-label="t('meetings.deviceAccess')">
        <div>
          <h2>{{ t('meetings.deviceAccess') }}</h2>
          <p>{{ t('meetings.deviceExplanation') }}</p>
          <p v-if="consentError" class="error-text" role="alert">{{ t('meetings.deviceError') }}</p>
          <p v-else-if="consentReady" role="status">
            {{ deviceProvider === 'minimax' ? 'MiniMax' : 'DashScope' }} · {{ effectiveConsent ? t('meetings.allowed') : t('meetings.denied') }}
          </p>
        </div>
        <NButton v-if="consentReady" size="small" :loading="consentLoading" @click="workspace.loadConsent(!effectiveConsent)">
          {{ effectiveConsent ? t('meetings.revoke') : t('meetings.allow') }}
        </NButton>
        <NButton v-else size="small" :loading="consentLoading" @click="workspace.loadConsent()">{{ t('meetings.reload') }}</NButton>
      </section>
      <form v-if="showImport" class="meeting-tool import-form" @submit.prevent="file && fileImport.start(file, engine, diarize)">
        <div class="import-controls">
          <label>{{ t('meetings.audioFile') }}
            <input type="file" accept="audio/*,.wav,.webm,.mp3,.m4a,.ogg,.flac" :disabled="importPhase !== 'idle'" @change="pickFile">
          </label>
          <label>{{ t('meetings.transcriptionEngine') }}
            <select v-model="engine" :disabled="importPhase !== 'idle'">
              <option value="qwen">DashScope Qwen</option>
              <option value="minimax">MiniMax</option>
            </select>
          </label>
          <label class="speaker-check"><input v-model="diarize" type="checkbox" :disabled="importPhase !== 'idle'"> {{ t('meetings.diarize') }}</label>
        </div>
        <div class="toolbar-actions">
          <NButton v-if="importPhase === 'waiting'" size="small" @click="fileImport.stopWaiting()">{{ t('meetings.stopWaiting') }}</NButton>
          <template v-if="importPhase === 'pending'">
            <NButton size="small" type="primary" @click="fileImport.save">{{ t('meetings.retryRecordingSave') }}</NButton>
            <NButton size="small" quaternary @click="fileImport.discard">{{ t('meetings.cancelRecording') }}</NButton>
          </template>
          <NButton v-else attr-type="submit" size="small" type="primary" :disabled="!file || importPhase !== 'idle'">{{ t('meetings.transcribe') }}</NButton>
        </div>
        <p v-if="importPhase === 'saving' || importPhase === 'waiting'" class="import-status" role="status">
          {{ importPhase === 'saving' ? t('meetings.saving') : t('meetings.transcribing', { progress: Math.round(importProgress * 100) }) }}
        </p>
        <p v-if="importError" class="import-status error-text" role="alert">{{ t(`meetings.${importError}`) }}</p>
      </form>

      <div class="meeting-layout">
        <aside class="meeting-library" :aria-label="t('meetings.library')">
          <div class="library-section">
            <h2>{{ t('meetings.live') }}</h2>
            <p class="stream-state" role="status"><span :class="{ online: connection === 'connected' }" />{{ t(`meetings.connection.${connection}`) }}</p>
            <ul v-if="visibleLive.length" class="meeting-list">
              <li v-for="item in visibleLive" :key="item.id">
                <button type="button" class="meeting-item" :aria-current="selectedId === item.id ? 'true' : undefined" @click="selectMeeting(item.id)">
                  <strong>{{ t('meetings.liveTitle') }}</strong>
                  <span>{{ dateLabel(item.startedAt) }} · {{ t(`meetings.status.${item.status}`) }}</span>
                </button>
              </li>
            </ul>
            <p v-else class="muted">{{ t('meetings.noLive') }}</p>
          </div>
          <div class="library-section">
            <div class="section-heading">
              <h2>{{ t('meetings.archives') }}</h2>
              <NButton size="tiny" quaternary :loading="listLoading" @click="workspace.refreshArchives">{{ t('meetings.reload') }}</NButton>
            </div>
            <ul v-if="archives.length" class="meeting-list">
              <li v-for="item in archives" :key="item.id">
                <button type="button" class="meeting-item" :aria-current="selectedId === item.id ? 'true' : undefined" @click="selectMeeting(item.id)">
                  <strong>{{ archiveTitle(item) }}</strong>
                  <span>{{ item.source === 'h618' ? 'H618' : t('meetings.browser') }}<template v-if="item.createdAt"> · {{ dateLabel(item.createdAt) }}</template></span>
                </button>
              </li>
            </ul>
            <NSkeleton v-else-if="listLoading" text :repeat="3" />
            <p v-else-if="!listError" class="muted">{{ t('meetings.noArchives') }}</p>
            <p v-if="listError" class="error-text" role="alert">{{ t('meetings.listError') }}</p>
          </div>
        </aside>

        <section ref="detail" tabindex="-1" class="meeting-detail" :aria-label="t('meetings.detail')">
          <div v-if="!selectedId" class="empty-detail">
            <h2>{{ t('meetings.emptyTitle') }}</h2>
            <p>{{ t('meetings.emptyBody') }}</p>
          </div>
          <template v-else>
            <header class="detail-header">
              <h2>{{ selectionTitle }}</h2>
              <p class="meeting-meta">
                {{ liveMeeting || selection?.source === 'h618' ? 'H618' : t('meetings.browser') }}
                <template v-if="selectionDate"> · {{ dateLabel(selectionDate) }}</template>
                <template v-if="liveMeeting"> · {{ t(`meetings.status.${liveMeeting.status}`) }}</template>
              </p>
            </header>
            <div v-if="detailError" role="alert" class="detail-alert">
              {{ t('meetings.detailError') }} <NButton size="tiny" @click="workspace.loadDetail">{{ t('meetings.reload') }}</NButton>
            </div>
            <div v-if="selection" class="recording">
              <audio v-if="audioUrl" ref="player" controls preload="metadata" :src="audioUrl" :aria-label="t('meetings.recording')"
                @loadedmetadata="applySeek" @error="playbackError = true" />
              <NSkeleton v-else-if="audioLoading" height="46px" />
              <p v-else-if="!audioError" class="muted">{{ t('meetings.noAudio') }}</p>
              <div v-if="audioError || playbackError" role="alert" class="detail-alert">
                {{ t('meetings.audioError') }} <NButton size="tiny" @click="workspace.loadDetail">{{ t('meetings.reload') }}</NButton>
              </div>
              <ul v-if="markers.length && audioUrl" class="marker-list" :aria-label="t('meetings.markers')">
                <li v-for="(marker, index) in markers" :key="index">
                  <NButton size="tiny" secondary :aria-label="t('meetings.marker', { time: timestamp(marker.offsetMs, true) })" @click="seek(marker.offsetMs)">
                    {{ timestamp(marker.offsetMs, true) }}
                  </NButton>
                </li>
              </ul>
            </div>
            <div class="meeting-columns" :class="{ 'live-only': !selection }">
              <section class="transcript-panel">
                <h3>{{ t('meetings.transcript') }}</h3>
                <p v-if="archive?.transcriptIncomplete" class="muted">{{ t('meetings.partialTranscript') }}</p>
                <NSkeleton v-if="detailLoading && !captions.length" text :repeat="4" />
                <p v-else-if="!captions.length && !liveMeeting?.partial" class="muted">{{ liveMeeting ? t('meetings.waitingCaptions') : t('meetings.noTranscript') }}</p>
                <ol v-if="captions.length" class="caption-list">
                  <li v-for="{ sentence, position } in captions" :key="position" tabindex="-1" :data-caption-index="position"
                    :class="{ 'cited-caption': selectedCitation === position }">
                    <button v-if="sentence.startTime != null && audioUrl" class="time-button" type="button"
                      :aria-label="t('meetings.seekTo', { time: timestamp(sentence.startTime) })" @click="seek(sentence.startTime)">
                      {{ timestamp(sentence.startTime) }}
                    </button>
                    <span v-else class="caption-time">{{ timestamp(sentence.startTime) }}</span>
                    <p><strong v-if="sentence.speaker">{{ sentence.speaker }} </strong>{{ sentence.text }}</p>
                  </li>
                </ol>
                <p v-if="liveMeeting?.partial" class="live-partial">{{ liveMeeting.partial }}</p>
              </section>
              <section v-if="selection" class="report-panel">
                <div class="section-heading">
                  <h3>{{ t('meetings.report') }}</h3>
                  <NButton size="small" secondary :loading="generating" :disabled="!captions.length || reportLoading || detailError"
                    @click="workspace.generateReport">
                    {{ report ? t('meetings.regenerate') : t('meetings.generate') }}
                  </NButton>
                </div>
                <NSkeleton v-if="reportLoading || (generating && !report)" text :repeat="4" />
                <p v-if="reportError" class="error-text" role="alert">{{ t('meetings.reportError') }}</p>
                <div v-if="report" class="report-body" @click.capture="onReportLink">
                  <MarkdownRenderer :content="reportBody" />
                </div>
                <p v-else-if="!reportLoading && !generating && !reportError" class="muted">{{ t('meetings.noReport') }}</p>
              </section>
            </div>
          </template>
        </section>
      </div>
    </div>
  </div>
</template>

<style scoped>
.meeting-workspace { height: 100%; display: flex; flex-direction: column; color: var(--text-primary); background: var(--bg-card); }
.meeting-topbar, .section-heading, .toolbar-actions { display: flex; align-items: center; justify-content: space-between; gap: 0.75rem; }
.meeting-topbar { min-height: 4.25rem; padding: 0.75rem 1.375rem; border-bottom: 1px solid var(--border-color); background: var(--bg-primary); }
.meeting-topbar h1 { margin: 0; font-size: 1.15rem; font-weight: 650; }
.meeting-scroll { flex: 1; min-height: 0; overflow-y: auto; }
.meeting-layout { display: grid; min-height: 100%; grid-template-columns: 14rem minmax(0, 1fr); }
.meeting-library { background: var(--bg-primary); border-right: 1px solid var(--border-color); min-width: 0; }
.library-section { padding: 1.125rem 0.75rem; }
.library-section + .library-section { border-top: 1px solid var(--border-color); }
.library-section h2, .meeting-tool h2 { font-size: 0.9rem; margin: 0 0 0.375rem; font-weight: 650; }
.library-section h2 { padding-inline: 0.375rem; }
.section-heading h2, .section-heading h3 { margin: 0; }
.muted, .meeting-meta, .stream-state, .meeting-item span, .meeting-tool p { color: var(--text-secondary); }
.library-section > p, .library-section > .n-skeleton { margin: 0.5rem 0.375rem 0; }
.stream-state { display: flex; align-items: center; gap: 0.375rem; font-size: 0.78rem; }
.stream-state span { height: 0.4rem; width: 0.4rem; border-radius: 50%; background: var(--warning); }
.stream-state .online { background: var(--success); }
.meeting-list, .marker-list, .caption-list { list-style: none; margin: 0; padding: 0; }
.meeting-list { margin-top: 0.625rem; }
.meeting-item { display: grid; gap: 0.25rem; text-align: start; width: 100%; min-height: 3.25rem; padding: 0.5rem 0.625rem;
  border: 1px solid transparent; border-radius: 6px; background: transparent; color: var(--text-primary); cursor: pointer; }
.meeting-item strong { font-size: 0.88rem; font-weight: 575; overflow-wrap: anywhere; }
.meeting-item span { font-size: 0.76rem; line-height: 1.35; }
.meeting-item[aria-current], .meeting-item:hover { background: var(--bg-secondary); }
.meeting-item[aria-current] { border-color: var(--border-color); }
.meeting-detail { container-type: inline-size; min-width: 0; padding: 1.5rem min(3.5vw, 2.5rem) 2.75rem; outline: none; }
.empty-detail { max-width: 38rem; padding-block: 2rem; }
.detail-header { margin-bottom: 1.125rem; }
.detail-header h2, .empty-detail h2 { font-size: 1.45rem; font-weight: 660; line-height: 1.35; margin: 0; overflow-wrap: anywhere; }
.meeting-meta, .empty-detail p { margin: 0.375rem 0 0; }
.recording { margin-bottom: 1.375rem; }
.recording audio { display: block; width: 100%; max-width: 48rem; }
:global(.dark) .recording audio { color-scheme: dark; }
.marker-list { display: flex; flex-wrap: wrap; gap: 0.375rem; margin-top: 0.5rem; }
.meeting-columns { display: grid; grid-template-columns: minmax(0, 1.15fr) minmax(0, 1fr); align-items: start; gap: 1.375rem; }
.meeting-columns.live-only { grid-template-columns: minmax(0, 43rem); }
.meeting-columns h3 { font-size: 1rem; margin: 0; font-weight: 650; }
.transcript-panel, .report-panel { min-width: 0; border-top: 1px solid var(--border-color); padding-top: 0.875rem; }
.report-panel { border-left: 1px solid var(--border-light); padding-left: 1.375rem; }
.caption-list { margin-top: 0.625rem; }
.caption-list li { display: grid; grid-template-columns: max-content minmax(0, 1fr); gap: 0.625rem; align-items: start;
  margin: 0; padding: 0.6rem 0.5rem; border-bottom: 1px solid var(--border-light); scroll-margin-block: 1rem; }
.caption-list p { white-space: pre-wrap; margin: 0; overflow-wrap: anywhere; line-height: 1.6; }
.caption-list strong { font-weight: 650; }
.time-button, .caption-time { line-height: 1.6; font-variant-numeric: tabular-nums; font-size: 0.82rem; color: var(--text-secondary); }
.time-button { padding: 0 0.25rem; border: 0; border-radius: 4px; background: var(--bg-secondary); cursor: pointer; text-decoration: underline; text-underline-offset: 0.15rem; }
.time-button:hover, .cited-caption { background: var(--bg-secondary); }
.report-body { margin-top: 0.75rem; overflow-wrap: anywhere; }
.report-body :deep(h2) { font-size: 1rem; margin-block: 1.125rem 0.375rem; }
.report-body :deep(a[href^='#meeting-source-']) { color: var(--text-primary); text-decoration: underline; text-underline-offset: 0.16rem; }
.live-partial { padding: 0.65rem 0.5rem; margin: 0; color: var(--text-secondary); overflow-wrap: anywhere; }
.meeting-tool { display: flex; justify-content: space-between; align-items: flex-start; gap: 0.875rem; flex-wrap: wrap;
  background: var(--bg-primary); border-bottom: 1px solid var(--border-color); padding: 1rem 1.375rem; }
.meeting-tool p { margin: 0.375rem 0 0; }
.import-controls { display: flex; flex-wrap: wrap; align-items: end; gap: 0.75rem; }
.import-controls label { display: grid; gap: 0.375rem; font-size: 0.875rem; }
.import-controls .speaker-check { display: flex; align-items: center; min-height: 2rem; }
.import-controls input, .import-controls select { max-width: 100%; color: var(--text-primary); }
.import-controls select { background: var(--bg-input); border: 1px solid var(--border-color); padding: 0.375rem; border-radius: 6px; }
.meeting-tool .import-status { flex-basis: 100%; margin: 0; }
.recorder-form { display: flex; align-items: end; justify-content: space-between; flex-wrap: wrap; gap: 0.75rem; width: 100%; }
.recorder-form input { border: 1px solid var(--border-color); padding: 0.375rem; border-radius: 6px; background: var(--bg-input); }
.recorder-help, .capture-captions { flex-basis: 100%; }
.capture-captions { max-width: 42rem; }
.recording-status { display: flex; flex-wrap: wrap; align-items: center; gap: 0.5rem; }
.recording-status p { margin: 0; }
.recording-clock { font-size: 1.15rem; font-variant-numeric: tabular-nums; }
.meeting-topbar .toolbar-actions { flex-wrap: wrap; justify-content: flex-end; }
.meeting-topbar h1 { flex-shrink: 0; }
.meeting-workspace .error-text, .detail-alert { color: var(--error); }
.meeting-workspace :is(button, a, select, input, li):focus-visible { outline: 2px solid var(--accent-primary); outline-offset: 2px; }
@container (max-width: 42rem) {
  .meeting-columns { grid-template-columns: minmax(0, 1fr); }
  .report-panel { border-left: 0; padding-left: 0; }
}
@media (max-width: 760px) {
  .meeting-topbar { min-height: 3.5rem; padding-inline: 3.45rem 0.75rem; }
  .meeting-layout { grid-template-columns: minmax(0, 1fr); grid-template-rows: max-content 1fr; }
  .meeting-library { border-right: 0; border-bottom: 1px solid var(--border-color); max-height: 17rem; overflow-y: auto; }
  .library-section { padding-block: 0.75rem; }
  .meeting-detail, .meeting-tool { padding-inline: 0.875rem; }
  .empty-detail { padding-block: 0.75rem; }
}
@media (max-width: 340px) {
  .meeting-topbar { align-items: flex-start; flex-direction: column; }
}
</style>
