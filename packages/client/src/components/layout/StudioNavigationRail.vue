<script setup lang="ts">
import { computed, onMounted } from 'vue'
import { deploymentUrl } from '@/utils/deployment-url'
import { useRoute } from 'vue-router'
import { useI18n } from 'vue-i18n'
import { NTooltip } from 'naive-ui'
import RouteLinkItem from '@/components/common/RouteLinkItem.vue'
import PageSidebarFooter from './PageSidebarFooter.vue'
import NavigationEntryIcon from './NavigationEntryIcon.vue'
import { useMobileNavigation } from '@/composables/usePageSidebar'
import { pluginPages, pluginNavigation, usePluginCatalog } from '@/composables/usePluginCatalog'
import { navigationCatalog, selectedNavigationEntries, type NavigationEntry } from '@/utils/navigation-entries'
import { useNavigationStore } from '@/stores/navigation'

defineProps<{ horizontal?: boolean }>()
const route = useRoute(), { t } = useI18n()
const { snapshot } = usePluginCatalog()
const navigation = useNavigationStore()
onMounted(() => { void navigation.load() })
const catalog = computed(() => navigationCatalog(snapshot.value.plugins))
const entries = computed(() => selectedNavigationEntries(catalog.value, navigation.items))
const title = (entry: NavigationEntry) => entry.label ? t(entry.label) : entry.title || entry.id
const activeKey = computed(() => {
  const name = String(route.name || '')
  if (route.meta.hermesConfig || route.meta.ekkoConfig || route.meta.codingAgentConfig || route.name === 'studio.pluginAgentSettings') return 'agents'
  if (['hermes.chat', 'hermes.session', 'hermes.globalAgent', 'hermes.globalAgentSession'].includes(name)) return 'chat'
  if (name.startsWith('hermes.groupChat')) return 'group'
  if (name.startsWith('hermes.history')) return 'history'
  return catalog.value.find(entry => !entry.plugin && typeof entry.to === 'object' && 'name' in entry.to && entry.to.name === name)?.id || 'settings'
})
function active(entry: NavigationEntry) {
  if (!entry.plugin) return activeKey.value === entry.id
  if (route.params.pluginId !== entry.plugin.manifest.id) return false
  const current = pluginPages(entry.plugin).find(view => view.id === (route.params.viewId || pluginNavigation(entry.plugin!)[0]?.id))
  const selectedView = pluginPages(entry.plugin).find(view => view.id === entry.viewId)
  const workspaceEntries = pluginNavigation(entry.plugin).filter(view => view.slot === 'workspace')
  return current?.slot === 'workspace' && workspaceEntries.length === 1 ? selectedView?.slot === 'workspace' : current?.id === entry.viewId
}
const mobileNavigation = useMobileNavigation()
function handleNavigate(entry: NavigationEntry) {
  if (mobileNavigation && (entry.plugin || ['studioPlugins', 'connections', 'agents', 'models', 'usage', 'meeting', 'usb', 'plugin-scanner.scanner', 'plugin-knowledge.vaults', 'plugin-paper-grading.grading-batch'].includes(entry.id))) mobileNavigation.open.value = false
}
</script>

<template>
  <aside class="studio-navigation-rail" :class="{ 'studio-navigation-rail--horizontal': horizontal }">
    <div class="studio-brand" dir="ltr">
      <img :src="deploymentUrl('/quanta.png')" width="38" height="38" alt="Quant Studio" />
      <strong v-if="horizontal" aria-hidden="true">Quant <span>Studio</span></strong>
    </div>
    <nav class="studio-navigation-rail__nav">
      <NTooltip v-for="entry in entries" :key="entry.id" :placement="horizontal ? 'bottom' : 'right'" trigger="hover">
        <template #trigger>
          <RouteLinkItem class="studio-navigation-rail__item" :class="{ 'studio-navigation-rail__plugin': entry.plugin }" :data-navigation-id="entry.id" :to="entry.to" :active="active(entry)" :aria-label="title(entry)" @click="handleNavigate(entry)">
            <NavigationEntryIcon :entry="entry" />
            <span v-if="horizontal && ['person','chat','group','workflow'].includes(entry.id)" class="nav-label">{{ title(entry) }}</span>
          </RouteLinkItem>
        </template>
        {{ title(entry) }}
      </NTooltip>
    </nav>
    <div class="studio-navigation-rail__bottom">
      <NTooltip :placement="horizontal ? 'bottom' : 'right'" trigger="hover">
        <template #trigger>
          <RouteLinkItem class="studio-navigation-rail__item" :to="{ name: 'hermes.settings' }" :active="activeKey === 'settings'" :aria-label="t('sidebar.settings')">
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" aria-hidden="true"><path d="M4 6h16M4 12h16M4 18h16" /></svg>
          </RouteLinkItem>
        </template>
        {{ t('sidebar.settings') }}
      </NTooltip>
    </div>
    <PageSidebarFooter rail collapsed :horizontal="horizontal" />
  </aside>
</template>

<style scoped lang="scss">
@use '@/styles/variables' as *;

.studio-navigation-rail {
  position: relative;
  z-index: 2;
  display: flex;
  flex: 0 0 $navigation-rail-width;
  flex-direction: column;
  align-items: center;
  width: $navigation-rail-width;
  min-height: 0;
  padding: calc(12px * var(--spacing-scale, 1)) calc(8px * var(--spacing-scale, 1));
  background: transparent;

  :deep(.page-sidebar-bottom) { width: 44px; padding: 0 0 calc(16px * var(--spacing-scale, 1)); }
  :deep(.page-sidebar-account-btn) { height: 44px; padding: calc(4px * var(--spacing-scale, 1)); }
}
.studio-navigation-rail__nav {
  display: flex;
  flex: 1;
  min-height: 0;
  width: 100%;
  flex-direction: column;
  align-items: center;
  gap: calc(8px * var(--spacing-scale, 1));
  overflow-y: auto;
  scrollbar-width: none;
}
.studio-navigation-rail__bottom { display: flex; flex-direction: column; gap: calc(8px * var(--spacing-scale, 1)); padding-top: 12px; }
.studio-navigation-rail__item {
  display: grid;
  place-items: center;
  flex: 0 0 44px;
  width: 44px;
  height: 44px;
  color: $text-muted;
  border-radius: $radius-sm;
  text-decoration: none;
  transition: background-color $transition-fast, color $transition-fast;
  -webkit-app-region: no-drag;

  &:hover { color: $text-primary; background: rgba(var(--accent-primary-rgb), 0.06); }
  &.active { color: $accent-primary; background: rgba(var(--accent-primary-rgb), 0.12); }
  &:focus-visible { outline: 2px solid $accent-primary; outline-offset: -2px; }
}

.studio-brand {
  flex: none;
  display: flex;
  align-items: center;
  gap: 10px;
  margin-block-end: 14px;
  font-size: 19px;
  letter-spacing: -.04em;
  color: $text-primary;
  white-space: nowrap;
  span { color: $accent-primary; font-weight: 500; }
}
.studio-navigation-rail--horizontal {
  flex: 0 0 var(--studio-nav-height, 62px);
  flex-direction: row;
  width: 100%;
  gap: 12px;
  padding: 8px 18px;
  border-bottom: 1px solid $border-color;
  .studio-brand { margin: 0; margin-inline-end: 12px; }
  .studio-navigation-rail__nav {
    flex-direction: row;
    overflow: auto hidden;
    scrollbar-width: thin;
    min-width: 0;
    gap: 5px;
  }
  .studio-navigation-rail__plugins {
    flex-direction: row;
    padding: 0;
    margin: 0;
    border: 0;
  }
  .studio-navigation-rail__bottom { padding: 0; }
  .studio-navigation-rail__item {
    display: flex;
    justify-content: center;
    align-items: center;
    flex: none;
    gap: 6px;
    color: $text-secondary;
    width: auto;
    min-width: 40px;
    height: 40px;
    padding-inline: 9px;
    white-space: nowrap;
    font-size: 13px;
    &.active { color: $accent-primary; box-shadow: inset 0 -2px currentColor; }
  }
  :deep(.page-sidebar-bottom) { padding: 0; flex: none; }
  @media (max-width: 1140px) {
    .nav-label { display: none; }
    .studio-navigation-rail__item { width: 40px; padding: 0; }
  }
  @media (max-width: 940px) { .studio-brand strong { display: none; } }
}
</style>
