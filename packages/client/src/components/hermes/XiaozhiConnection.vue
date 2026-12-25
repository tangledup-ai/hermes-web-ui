<script setup lang="ts">
import { onMounted, onUnmounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { NButton, NTag } from 'naive-ui'
import { request } from '@/api/client'
import { copyToClipboard } from '@/utils/clipboard'

const { t } = useI18n()
const state = ref<{ configured: boolean; gatewayOnline: boolean; sessions: number; deviceId?: string; otaUrl?: string }>()
const stt = ref<{ configured: boolean; activeProvider: string | null }>()
const tts = ref('')
const error = ref(false)
const loading = ref(false)
const copied = ref(false)
const capturing = ref(false)
const photoUrl = ref('')
const photoError = ref('')
let timer: ReturnType<typeof setInterval> | undefined

async function capturePhoto() {
  if (capturing.value) return
  capturing.value = true
  photoError.value = ''
  try {
    const photo = await request<{ id: string; url: string }>('/api/studio/xiaozhi/camera/capture', { method: 'POST' })
    const image = await request<{ base64: string }>(`${photo.url}?format=json`)
    const bytes = Uint8Array.from(atob(image.base64), character => character.charCodeAt(0))
    if (photoUrl.value) URL.revokeObjectURL(photoUrl.value)
    photoUrl.value = URL.createObjectURL(new Blob([bytes], { type: 'image/jpeg' }))
  } catch {
    photoError.value = t('xiaozhiConnection.photoError')
  } finally {
    capturing.value = false
  }
}

async function refresh() {
  if (loading.value) return
  loading.value = true
  try {
    const [device, speech, voice] = await Promise.all([
      request<NonNullable<typeof state.value>>('/api/studio/xiaozhi/status'),
      request<NonNullable<typeof stt.value>>('/api/studio/stt/profile-status').catch(() => undefined),
      request<{ activeProvider: string }>('/api/studio/tts/settings').catch(() => undefined),
    ])
    state.value = device
    stt.value = speech
    tts.value = voice?.activeProvider || ''
    error.value = false
  } catch {
    error.value = true
    state.value = undefined
  } finally {
    loading.value = false
  }
}

async function copy() {
  if (state.value?.otaUrl) copied.value = await copyToClipboard(state.value.otaUrl)
}

onMounted(() => {
  void refresh()
  timer = setInterval(refresh, 10000)
})

onUnmounted(() => {
  clearInterval(timer)
  if (photoUrl.value) URL.revokeObjectURL(photoUrl.value)
})
</script>

<template>
  <section class="xiaozhi-connection">
    <header class="xz-header">
      <h2>{{ t('xiaozhiConnection.title') }}</h2>
      <NButton size="small" :loading="loading" @click="refresh">{{ t('xiaozhiConnection.refresh') }}</NButton>
    </header>
    <p v-if="error" role="alert" class="xz-alert">{{ t('xiaozhiConnection.error') }}</p>
    <template v-else-if="state">
      <div class="xz-status-row">
        <NTag size="small" :type="state.sessions > 0 ? 'success' : 'warning'" :bordered="false">
          {{ t(state.sessions > 0 ? 'xiaozhiConnection.connected' : 'xiaozhiConnection.offline') }}
        </NTag>
        <span v-if="state.deviceId" class="xz-device-id">{{ state.deviceId }}</span>
      </div>
      <dl class="xz-meta">
        <div>
          <dt>{{ t('xiaozhiConnection.gateway') }}</dt>
          <dd>{{ t(state.gatewayOnline ? 'xiaozhiConnection.online' : 'xiaozhiConnection.offline') }}</dd>
        </div>
        <div>
          <dt>STT / ASR</dt>
          <dd>{{ stt?.configured ? stt.activeProvider : t('xiaozhiConnection.unconfigured') }}</dd>
        </div>
        <div>
          <dt>TTS</dt>
          <dd>{{ tts || t('xiaozhiConnection.unconfigured') }}</dd>
        </div>
      </dl>
      <template v-if="state.otaUrl">
        <p class="xz-hint">{{ t('xiaozhiConnection.setup') }}</p>
        <code class="xz-code">{{ state.otaUrl }}</code>
        <NButton size="small" @click="copy">{{ t(copied ? 'xiaozhiConnection.copied' : 'xiaozhiConnection.copy') }}</NButton>
      </template>
      <div class="xz-camera">
        <NButton size="small" :loading="capturing" :disabled="!state.gatewayOnline || state.sessions < 1" @click="capturePhoto">
          {{ t('xiaozhiConnection.takePhoto') }}
        </NButton>
        <p class="xz-hint">{{ t('xiaozhiConnection.photoHint') }}</p>
        <p v-if="photoError" role="alert" class="xz-alert">{{ photoError }}</p>
        <img v-if="photoUrl" :src="photoUrl" :alt="t('xiaozhiConnection.photoAlt')" class="xz-photo" />
        <a v-if="photoUrl" :href="photoUrl" download="xiaozhi-photo.jpg" class="xz-link">{{ t('xiaozhiConnection.downloadPhoto') }}</a>
      </div>
      <RouterLink :to="{ name: 'hermes.settings' }" class="xz-link">{{ t('xiaozhiConnection.voiceSettings') }}</RouterLink>
    </template>
  </section>
</template>

<style scoped lang="scss">
@use '@/styles/variables' as *;

.xiaozhi-connection {
  padding: 20px;
  border: 1px solid $border-color;
  border-radius: $radius-md;
  margin-bottom: 20px;
  background-color: $bg-card;
}

.xz-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  margin-bottom: 12px;

  h2 {
    margin: 0;
    font-size: 16px;
    font-weight: 600;
  }
}

.xz-status-row {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-bottom: 12px;
}

.xz-device-id {
  font-size: 12px;
  color: $text-muted;
}

.xz-meta {
  display: flex;
  gap: 32px;
  flex-wrap: wrap;
  margin: 0 0 12px;

  dt {
    font-size: 12px;
    color: $text-muted;
  }

  dd {
    margin: 4px 0 0;
    font-size: 13px;
  }
}

.xz-hint {
  margin: 8px 0;
  font-size: 12px;
  color: $text-muted;
}

.xz-alert {
  color: #e05d5d;
  font-size: 13px;
}

.xz-code {
  display: block;
  overflow-wrap: anywhere;
  padding: 10px 12px;
  margin-bottom: 8px;
  border-radius: 8px;
  background: rgba(127, 127, 127, 0.12);
  font-size: 12px;
}

.xz-camera {
  margin-top: 16px;
}

.xz-photo {
  display: block;
  width: 100%;
  max-width: 480px;
  margin-top: 10px;
  border-radius: 10px;
}

.xz-link {
  display: inline-block;
  margin-top: 12px;
  font-size: 13px;
}
</style>
