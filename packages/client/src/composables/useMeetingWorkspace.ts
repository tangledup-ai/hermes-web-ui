import { computed, onMounted, onScopeDispose, ref, shallowRef, watch } from 'vue'
import { io } from 'socket.io-client'
import { getApiKey, getBaseUrlValue } from '@/api/client'
import { meetingApi, meetingAudioLimit, type LiveMeeting, type LiveMeetingEvent, type MeetingArchive, type MeetingReport, type MeetingSummary } from '@/api/hermes/meetings'
import { useProfilesStore } from '@/stores/hermes/profiles'

export function useMeetingWorkspace() {
  const profiles = useProfilesStore()
  const profile = computed(() => profiles.activeProfileName || 'default')
  const hasStudioSession = computed(() => (credentialRevision.value >= 0) && getApiKey().split('.').length === 3)
  const credentialRevision = ref(0)
  const scope = shallowRef(new AbortController())
  const archives = ref<MeetingSummary[]>([])
  const live = shallowRef(new Map<string, LiveMeeting>())
  const connection = ref<'connecting' | 'connected' | 'reconnecting'>('connecting')
  const visibleLive = computed(() => [...live.value.values()].filter(current => current.status !== 'saved')
    .sort((left, right) => right.startedAt - left.startedAt))
  const selectedId = ref<string | null>(null)
  const liveMeeting = computed(() => visibleLive.value.find(item => item.id === selectedId.value))
  const archiveId = computed(() => archives.value.find(item => item.id === selectedId.value)?.id)
  const listLoading = ref(false)
  const listError = ref(false)
  const detailLoading = ref(false)
  const detailError = ref(false)
  const archive = shallowRef<MeetingArchive | null>(null)
  const audioUrl = ref<string | null>(null)
  const audioLoading = ref(false)
  const audioError = ref(false)
  const report = shallowRef<MeetingReport | null>(null)
  const reportLoading = ref(false)
  const reportError = ref(false)
  const generating = ref(false)
  const consent = shallowRef<Awaited<ReturnType<ReturnType<typeof meetingApi>['consent']>> | null>(null)
  const deviceProvider = ref<'dashscope' | 'minimax' | null>(null)
  const effectiveConsent = computed(() => consent.value?.granted === true && consent.value.provider === deviceProvider.value)
  const consentLoading = ref(false)
  const consentReady = ref(false)
  const consentError = ref(false)
  let refreshSequence = 0
  let detailScope: AbortController | undefined

  function chooseDefault() {
    if (!selectedId.value) selectedId.value = visibleLive.value[0]?.id ?? archives.value[0]?.id ?? null
  }

  async function refreshArchives() {
    const signal = scope.value.signal
    const seq = ++refreshSequence
    const current = () => !signal.aborted && seq === refreshSequence
    listLoading.value = true
    listError.value = false
    try {
      const result = await meetingApi(profile.value).list(signal)
      if (!current()) return
      // Older deployments return the original list of IDs.
      archives.value = result.details ?? result.meetings.map(id => ({ id, title: null, source: 'browser', createdAt: 0 }))
      if (selectedId.value && !archiveId.value && !live.value.has(selectedId.value)) selectedId.value = null
      chooseDefault()
    } catch {
      if (current()) listError.value = true
    } finally {
      if (current()) listLoading.value = false
    }
  }

  function setLiveEvent(event: LiveMeetingEvent) {
    const sessions = new Map(live.value)
    if (event.type === 'upsert') {
      sessions.set(event.session.id, event.session)
      if (event.session.status === 'saved') void refreshArchives()
    } else if (event.type === 'remove') {
      sessions.delete(event.id)
      if (event.id === selectedId.value && !archiveId.value) selectedId.value = null
      if (archives.value.some(item => item.id === event.id)) void refreshArchives()
    } else {
      const current = sessions.get(event.id)
      if (!current) return
      sessions.set(event.id, event.type === 'partial' ? { ...current, partial: event.text } :
        { ...current, partial: '', sentences: [...current.sentences, event.sentence].slice(-120) })
    }
    live.value = sessions
    chooseDefault()
  }

  function clearDetail() {
    detailScope?.abort()
    if (audioUrl.value) URL.revokeObjectURL(audioUrl.value)
    audioUrl.value = null
    archive.value = null
    report.value = null
    detailLoading.value = audioLoading.value = reportLoading.value = generating.value = false
    detailError.value = audioError.value = reportError.value = false
  }

  function loadDetail() {
    clearDetail()
    const id = archiveId.value
    if (!id) return
    detailScope = new AbortController()
    const { signal } = detailScope
    const api = meetingApi(profile.value)
    detailLoading.value = audioLoading.value = reportLoading.value = true
    void api.archive(id, signal).then(value => { if (!signal.aborted) archive.value = value })
      .catch(() => { if (!signal.aborted) detailError.value = true })
      .finally(() => { if (!signal.aborted) detailLoading.value = false })
    void api.audio(id, signal).then(value => {
      if (signal.aborted || !value) return
      if (value.size > meetingAudioLimit) throw new Error('Meeting audio is too large')
      audioUrl.value = URL.createObjectURL(value)
    }).catch(() => { if (!signal.aborted) audioError.value = true })
      .finally(() => { if (!signal.aborted) audioLoading.value = false })
    void api.report(id, signal).then(value => { if (!signal.aborted) report.value = value })
      .catch(() => { if (!signal.aborted) reportError.value = true })
      .finally(() => { if (!signal.aborted) reportLoading.value = false })
  }

  async function generateReport() {
    const current = archive.value
    const signal = detailScope?.signal
    if (!current || !signal || generating.value || reportLoading.value) return
    const api = meetingApi(profile.value)
    reportError.value = false
    generating.value = true
    try {
      const next = await api.createReport(current.id, signal)
      const currentArchive = await api.archive(current.id, signal)
      if (!signal.aborted) {
        archive.value = currentArchive
        report.value = next
      }
    } catch {
      if (!signal.aborted) reportError.value = true
    } finally {
      if (!signal.aborted) generating.value = false
    }
  }

  async function loadConsent(granted?: boolean) {
    if (consentLoading.value) return
    const { signal } = scope.value
    const api = meetingApi(profile.value)
    consentLoading.value = true
    consentError.value = false
    try {
      const { setting } = await api.provider(signal)
      const value = granted === undefined
        ? await api.consent(signal)
        : await api.setConsent(granted, setting.asrProvider, signal)
      if (!signal.aborted) {
        consent.value = value
        deviceProvider.value = setting.asrProvider
        consentReady.value = true
      }
    } catch {
      if (!signal.aborted) consentError.value = true
    } finally {
      if (!signal.aborted) consentLoading.value = false
    }
  }

  watch([profile, credentialRevision], (_, __, cleanup) => {
    const controller = new AbortController()
    scope.value = controller
    const { signal } = controller
    clearDetail()
    archives.value = []
    live.value = new Map()
    selectedId.value = null
    listLoading.value = listError.value = false
    consent.value = deviceProvider.value = null
    consentReady.value = consentLoading.value = consentError.value = false
    connection.value = 'connecting'
    const token = getApiKey()
    if (token.split('.').length !== 3) {
      connection.value = 'reconnecting'
      return
    }
    const base = new URL(getBaseUrlValue() || window.location.origin, window.location.origin)
    const socket = io(`${base.origin}/meeting-live`, {
      path: `${base.pathname.replace(/\/$/, '')}/socket.io`, forceNew: true,
      auth: { token, profile: profile.value }, transports: ['websocket', 'polling'],
      reconnectionDelay: 500, reconnectionDelayMax: 5000,
    })
    socket.on('sessions', (sessions: LiveMeeting[]) => {
      if (signal.aborted) return
      live.value = new Map(sessions.map(item => [item.id, item]))
      connection.value = 'connected'
      chooseDefault()
      void refreshArchives()
    })
    socket.on('session', (event: LiveMeetingEvent) => { if (!signal.aborted) setLiveEvent(event) })
    socket.on('disconnect', reason => {
      if (signal.aborted) return
      connection.value = 'reconnecting'
      if (reason === 'io server disconnect') {
        live.value = new Map()
        void refreshArchives()
      }
    })
    socket.on('connect_error', () => { if (!signal.aborted) connection.value = 'reconnecting' })
    void refreshArchives()
    cleanup(() => {
      controller.abort()
      socket.removeAllListeners()
      socket.disconnect()
    })
  }, { immediate: true, flush: 'sync' })

  watch(archiveId, loadDetail, { flush: 'sync' })

  function storageChanged(event: StorageEvent) {
    if (event.key === null || event.key === 'hermes_api_key' || event.key === 'hermes_server_url') credentialRevision.value++
  }
  onMounted(() => window.addEventListener('storage', storageChanged))
  onScopeDispose(() => {
    clearDetail()
    window.removeEventListener('storage', storageChanged)
  })

  return { profile, hasStudioSession, scope, archives, visibleLive, connection, selectedId, liveMeeting, archive, audioUrl,
    report, listLoading, listError, detailLoading, detailError, audioLoading, audioError, reportLoading,
    reportError, generating, consentReady, deviceProvider, effectiveConsent, consentLoading, consentError,
    refreshArchives, loadDetail, generateReport, loadConsent }
}
