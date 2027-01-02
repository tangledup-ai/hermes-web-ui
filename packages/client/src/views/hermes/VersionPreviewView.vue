<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { NAlert, NButton, NSelect } from 'naive-ui'
import { request } from '@/api/client'
import PageHeader from '@/components/layout/PageHeader.vue'

interface Status {
  current_tag: string
  preview_dir: string
  webui_home: string
  running: boolean
  has_package: boolean
  installed: boolean
  frontend_url: string
  active_action?: string
  last_action_message?: string
  last_action_success?: boolean
  action_log?: string
  dev_log?: string
}
const { t } = useI18n()
const base = '/api/studio/update/preview'
const status = ref<Status>()
const tag = ref('')
const tags = ref<{ label: string; value: string }[]>([])
const busy = ref(false)
const error = ref('')
const choices = ['prepare', 'install', 'start', 'stop'] as const
type Action = typeof choices[number]
let timer: ReturnType<typeof setTimeout> | undefined
let disposed = false

async function refresh(action?: Action, loadTags = false) {
  if (busy.value) return
  clearTimeout(timer)
  busy.value = true
  error.value = ''
  try {
    const current = action
      ? await request<Status>(base + '/' + action, {
        method: 'POST',
        body: JSON.stringify(action === 'prepare' || action === 'start' ? { tag: tag.value } : {}),
      })
      : await request<Status>(base)
    status.value = current
    if (!tag.value) tag.value = current.current_tag || ''
    if (loadTags) {
      const result = await request<{ tags: { name: string }[] }>(base + '/tags')
      tags.value = (result.tags || []).map(({ name }) => ({ label: name, value: name }))
    }
  } catch (e) {
    error.value = e instanceof Error ? e.message : t('githubPreview.actionFailed')
  } finally {
    busy.value = false
    if (!disposed && status.value?.active_action) timer = setTimeout(() => refresh(), 1800)
  }
}

function disabled(action: Action) {
  const state = status.value
  if (!state || busy.value || state.active_action) return true
  if (action === 'stop') return !state.running
  if (state.running) return true
  if (action === 'prepare') return !tag.value
  return !state.has_package || (action === 'start' && !state.installed)
}
onMounted(() => refresh())
onBeforeUnmount(() => { disposed = true; clearTimeout(timer) })
</script>

<template>
  <section class="quant-preview">
    <PageHeader><h2>{{ t('githubPreview.title') }}</h2></PageHeader>
    <div class="preview-body">
      <div class="preview-actions">
        <NButton :loading="busy" @click="refresh(undefined, true)">{{ t('githubPreview.refresh') }}</NButton>
        <NSelect v-model:value="tag" filterable :options="tags" :placeholder="t('githubPreview.selectTag')"
          :disabled="busy || !!status?.active_action || status?.running"
          @update:show="(open: boolean) => open && !tags.length && refresh(undefined, true)" />
        <NButton v-for="action in choices" :key="action" :type="action === 'start' ? 'primary' : 'default'"
          :disabled="disabled(action)" :loading="status?.active_action === action" @click="refresh(action)">
          {{ t('githubPreview.' + action) }}
        </NButton>
      </div>
      <NAlert v-if="error" type="error">{{ error }}</NAlert>
      <NAlert v-else-if="status?.last_action_message" :type="status.last_action_success ? 'success' : 'warning'">
        {{ status.last_action_message }}
      </NAlert>
      <template v-if="status">
        <dl>
          <dt>{{ t('githubPreview.currentTag') }}</dt><dd>{{ status.current_tag || '—' }}</dd>
          <dt>{{ t('githubPreview.running') }}</dt>
          <dd><a v-if="status.running" target="_blank" rel="noopener" :href="status.frontend_url">{{ t('githubPreview.open') }}</a>
            <span v-else>{{ t('githubPreview.notRunning') }}</span></dd>
          <dt>{{ t('githubPreview.dependencies') }}</dt><dd>{{ t(status.installed ? 'githubPreview.yes' : 'githubPreview.no') }}</dd>
          <dt>{{ t('githubPreview.path') }}</dt><dd>{{ status.preview_dir }}</dd>
          <dt>{{ t('githubPreview.webuiHome') }}</dt><dd>{{ status.webui_home }}</dd>
        </dl>
        <details v-for="key in (['action_log', 'dev_log'] as const)" :key="key">
          <summary>{{ t(key === 'action_log' ? 'githubPreview.actionLog' : 'githubPreview.devLog') }}</summary>
          <pre>{{ status[key] || '—' }}</pre>
        </details>
      </template>
    </div>
  </section>
</template>

<style scoped lang="scss">
@use '@/styles/variables' as *;
.quant-preview { height: 100%; min-width: 0; overflow: auto; }
h2 { font-size: 16px; margin: 0; }
.preview-body { margin: auto; max-width: 960px; padding: 20px; }
.preview-actions { display: flex; flex-wrap: wrap; gap: 10px; margin-bottom: 18px; }
.preview-actions > * { flex: none; max-width: 100%; }
.preview-actions .n-select { flex: 1 0 min(200px, 100%); }
dl { display: grid; grid-template-columns: minmax(0, 30%) 1fr; gap: 14px; overflow-wrap: anywhere; }
dt { color: $text-secondary; }
dd { margin: 0; min-width: 0; }
details { padding-block: 14px; border-top: 1px solid $border-color; }
summary { cursor: pointer; }
pre { white-space: pre-wrap; overflow-wrap: anywhere; }
</style>
