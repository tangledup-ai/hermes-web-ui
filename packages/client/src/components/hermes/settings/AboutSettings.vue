<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { NButton, NTag, useMessage } from 'naive-ui'
import { useAppStore } from '@/stores/hermes/app'
import { deploymentUrl } from '@/utils/deployment-url'
import { changelog } from '@/data/changelog'

const { t } = useI18n()
const message = useMessage()
const appStore = useAppStore()

const currentVersion = computed(() => appStore.serverVersion || '—')
const latestVersion = computed(() => appStore.latestVersion || '—')
const canUpgrade = computed(() => appStore.updateAvailable && appStore.updateEnabled && !appStore.isDocker)
const statusType = computed(() => {
  if (!appStore.updateEnabled) return 'default'
  if (appStore.updateAvailable) return 'success'
  return 'default'
})
const statusText = computed(() => {
  if (!appStore.updateEnabled) return t('about.updateDisabled')
  if (appStore.updateAvailable) return t('about.updateAvailable')
  return t('about.upToDate')
})

async function handleCheck() {
  const ok = await appStore.checkForUpdates()
  if (!ok) message.error(t('sidebar.updateFailed'))
}

async function handleUpgrade() {
  const ok = await appStore.doUpdate()
  if (ok) message.success(t('sidebar.updateSuccess'), { duration: 5000 })
  else message.error(t('sidebar.updateFailed'))
}
</script>

<template>
  <div class="about-settings">
    <section class="about-hero">
      <img class="about-logo" :src="deploymentUrl('/quanta.png')" :alt="t('about.product')" width="72" height="72" />
      <div>
        <h2 class="about-title">{{ t('about.product') }}</h2>
        <p class="about-subtitle">{{ t('about.tagline') }}</p>
      </div>
    </section>

    <section class="about-versions" data-theme-surface="card">
      <div class="about-version-item">
        <span class="about-version-label">{{ t('about.currentVersion') }}</span>
        <strong class="about-version-value">v{{ currentVersion }}</strong>
      </div>
      <div class="about-version-item">
        <span class="about-version-label">{{ t('about.latestVersion') }}</span>
        <strong class="about-version-value">v{{ latestVersion }}</strong>
      </div>
      <NTag :type="statusType" size="small" round>{{ statusText }}</NTag>
    </section>

    <section class="about-actions">
      <NButton size="small" :loading="appStore.checkingUpdate" @click="handleCheck">
        {{ appStore.checkingUpdate ? t('about.checking') : t('about.checkUpdate') }}
      </NButton>
      <NButton
        v-if="canUpgrade"
        type="primary"
        size="small"
        :loading="appStore.updating"
        @click="handleUpgrade"
      >
        {{ t('about.upgrade', { version: appStore.latestVersion }) }}
      </NButton>
    </section>

    <p v-if="appStore.isDocker" class="about-hint">{{ t('about.dockerHint') }}</p>
    <p v-else-if="!appStore.updateEnabled" class="about-hint">{{ t('about.updateDisabledHint') }}</p>

    <section v-if="appStore.updateEnabled" class="about-meta">
      <span v-if="appStore.updateSourceLabel">{{ t('about.updateSource', { source: appStore.updateSourceLabel }) }}</span>
      <span v-if="appStore.updateChannel">{{ t('about.channel', { channel: appStore.updateChannel }) }}</span>
      <span v-if="appStore.updateStrategy">{{ t('about.strategy', { strategy: appStore.updateStrategy }) }}</span>
    </section>

    <section class="about-manual" data-theme-surface="card">
      <h3>{{ t('about.manualTitle') }}</h3>
      <p>{{ t('about.manualHint') }}</p>
      <code>hermes-web-ui update</code>
    </section>

    <section class="about-changelog" data-theme-surface="card">
      <h3>{{ t('sidebar.changelog') }}</h3>
      <ul>
        <li v-for="entry in changelog.slice(0, 3)" :key="entry.version">
          <strong>v{{ entry.version }}</strong>
          <span>{{ entry.date }}</span>
          <p v-for="(change, index) in entry.changes" :key="index">{{ t(change) }}</p>
        </li>
      </ul>
    </section>
  </div>
</template>

<style scoped lang="scss">
@use "@/styles/variables" as *;

.about-settings {
  display: flex;
  flex-direction: column;
  gap: calc(20px * var(--spacing-scale, 1));
  max-width: 820px;
}

.about-hero {
  display: flex;
  align-items: center;
  gap: calc(16px * var(--spacing-scale, 1));
}

.about-logo {
  border-radius: calc(14px * var(--spacing-scale, 1));
}

.about-title {
  margin: 0;
  font-size: calc(22px * var(--spacing-scale, 1));
  font-weight: 600;
}

.about-subtitle {
  margin: calc(4px * var(--spacing-scale, 1)) 0 0;
  color: $text-muted;
  font-size: calc(13px * var(--spacing-scale, 1));
}

.about-versions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: calc(18px * var(--spacing-scale, 1));
  padding: calc(16px * var(--spacing-scale, 1));
  border: 1px solid var(--border-color);
  border-radius: var(--radius-md, 8px);
  background: var(--theme-card-bg, $bg-card);
}

.about-version-item {
  display: flex;
  flex-direction: column;
  gap: calc(4px * var(--spacing-scale, 1));
}

.about-version-label {
  color: $text-muted;
  font-size: calc(12px * var(--spacing-scale, 1));
}

.about-version-value {
  font-size: calc(18px * var(--spacing-scale, 1));
}

.about-actions {
  display: flex;
  flex-wrap: wrap;
  gap: calc(10px * var(--spacing-scale, 1));
}

.about-hint {
  margin: 0;
  color: $text-secondary;
  font-size: calc(13px * var(--spacing-scale, 1));
}

.about-meta {
  display: flex;
  flex-wrap: wrap;
  gap: calc(16px * var(--spacing-scale, 1));
  color: $text-muted;
  font-size: calc(12px * var(--spacing-scale, 1));
}

.about-manual,
.about-changelog {
  padding: calc(16px * var(--spacing-scale, 1));
  border: 1px solid var(--border-color);
  border-radius: var(--radius-md, 8px);

  h3 {
    margin: 0 0 calc(8px * var(--spacing-scale, 1));
    font-size: calc(15px * var(--spacing-scale, 1));
    font-weight: 600;
  }

  p {
    margin: 0 0 calc(8px * var(--spacing-scale, 1));
    color: $text-secondary;
    font-size: calc(13px * var(--spacing-scale, 1));
  }

  code {
    display: inline-block;
    padding: calc(4px * var(--spacing-scale, 1)) calc(8px * var(--spacing-scale, 1));
    border-radius: var(--radius-sm, 4px);
    background: rgba(var(--accent-primary-rgb), 0.08);
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  }
}

.about-changelog ul {
  margin: 0;
  padding-left: calc(18px * var(--spacing-scale, 1));
  list-style: disc;

  li {
    margin-bottom: calc(10px * var(--spacing-scale, 1));
    font-size: calc(13px * var(--spacing-scale, 1));
  }

  span {
    margin-left: calc(8px * var(--spacing-scale, 1));
    color: $text-muted;
  }

  p {
    margin: calc(4px * var(--spacing-scale, 1)) 0 0;
  }
}
</style>
