<script setup lang="ts">
import { computed, ref } from 'vue'
import { NButton, NInput, NInputNumber, NSelect, NSlider, NSpace, NTag, useMessage } from 'naive-ui'
import { useI18n } from 'vue-i18n'
import { useTheme, type BrightnessMode, type ThemeStyle } from '@/composables/useTheme'
import {
  MAX_THEME_FONT_SIZE,
  MAX_WALLPAPER_BYTES,
  MIN_THEME_FONT_SIZE,
  THEME_PRESETS,
  resolveThemeTokens,
  type ThemeFontKey,
} from '@/styles/theme-customization'

const SUPPORTED_WALLPAPER_TYPES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
])

const { t } = useI18n()
const message = useMessage()
const fileInput = ref<HTMLInputElement | null>(null)
const {
  brightness,
  style,
  customization,
  isDark,
  isComic,
  setBrightness,
  setStyle,
  updateCustomization,
  applyPreset,
  resetCustomization,
} = useTheme()

const tokens = computed(() => resolveThemeTokens(customization.value, isDark.value, isComic.value))

const brightnessOptions = computed(() => [
  { label: t('theme.modeSystem'), value: 'system' },
  { label: t('theme.modeLight'), value: 'light' },
  { label: t('theme.modeDark'), value: 'dark' },
])

const styleOptions = computed(() => [
  { label: t('theme.styleInk'), value: 'ink' },
  { label: t('theme.styleComic'), value: 'comic' },
])

const fontOptions = computed(() => [
  { label: t('theme.fontSystem'), value: 'system' },
  { label: t('theme.fontSerif'), value: 'serif' },
  { label: t('theme.fontMono'), value: 'mono' },
])

function handleReset() {
  resetCustomization()
  message.success(t('theme.resetDone'))
}

function triggerWallpaperUpload() {
  fileInput.value?.click()
}

function handleWallpaperSelected(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file) return
  if (!SUPPORTED_WALLPAPER_TYPES.has(file.type)) {
    message.error(t('theme.wallpaperTypeError'))
    return
  }
  if (file.size > MAX_WALLPAPER_BYTES) {
    message.error(t('theme.wallpaperSizeError'))
    return
  }
  const reader = new FileReader()
  reader.onload = () => {
    if (typeof reader.result === 'string') {
      updateCustomization({
        backgroundImage: reader.result,
        surfaceOpacity: customization.value.surfaceOpacity ?? 0.78,
        surfaceBlur: customization.value.surfaceBlur ?? 12,
        overlayOpacity: customization.value.overlayOpacity ?? 0.25,
      })
      message.success(t('theme.wallpaperApplied'))
    }
  }
  reader.readAsDataURL(file)
}

function clearWallpaper() {
  updateCustomization({ backgroundImage: undefined })
}
</script>

<template>
  <div class="theme-view">
    <header class="page-header">
      <div class="header-main">
        <h2 class="header-title">{{ t('theme.title') }}</h2>
        <p class="header-subtitle">{{ t('theme.subtitle') }}</p>
      </div>
      <NButton size="small" @click="handleReset">{{ t('theme.reset') }}</NButton>
    </header>

    <div class="theme-content">
      <section class="theme-section preview-card" :style="{
        backgroundColor: tokens.background,
        backgroundImage: tokens.hasWallpaper ? `url(${customization.backgroundImage})` : undefined,
        backgroundSize: 'cover',
        backgroundPosition: 'center',
        color: tokens.text,
        borderColor: tokens.border,
        borderRadius: `${tokens.radius}px`,
        fontFamily: tokens.fontFamily,
        fontSize: `${tokens.fontSize}px`,
      }">
        <div class="preview-inner" :style="{
          backgroundColor: `rgba(var(--bg-card-rgb), ${tokens.surfaceOpacity})`,
          backdropFilter: tokens.surfaceBlur > 0 ? `blur(${tokens.surfaceBlur}px)` : undefined,
          borderColor: tokens.border,
          borderRadius: `${tokens.radius}px`,
        }">
          <div class="preview-head">
            <div>
              <strong>{{ t('theme.previewTitle') }}</strong>
              <p :style="{ color: tokens.textMuted }">{{ t('theme.previewDesc') }}</p>
            </div>
            <NSpace :size="8" align="center">
              <NTag size="small" :bordered="false" type="success">{{ t('theme.previewTag') }}</NTag>
              <NButton size="small" type="primary">{{ t('theme.previewAction') }}</NButton>
            </NSpace>
          </div>
        </div>
      </section>

      <section class="theme-section">
        <h3 class="section-title">{{ t('theme.presetsTitle') }}</h3>
        <div class="preset-grid">
          <button
            v-for="preset in THEME_PRESETS"
            :key="preset.id"
            class="preset-card"
            :class="{ active: customization.presetId === preset.id }"
            @click="applyPreset(preset)"
          >
            <div class="preset-swatches">
              <span v-for="(color, idx) in preset.swatches" :key="idx" class="swatch" :style="{ backgroundColor: color }" />
            </div>
            <span class="preset-label">{{ t(preset.labelKey) }}</span>
          </button>
        </div>
      </section>

      <section class="theme-section">
        <h3 class="section-title">{{ t('theme.typographyTitle') }}</h3>
        <div class="control-grid">
          <div class="control-item">
            <label>{{ t('theme.brightness') }}</label>
            <NSelect :value="brightness" :options="brightnessOptions" @update:value="(v: BrightnessMode) => setBrightness(v)" />
          </div>
          <div class="control-item">
            <label>{{ t('theme.style') }}</label>
            <NSelect :value="style" :options="styleOptions" @update:value="(v: ThemeStyle) => setStyle(v)" />
          </div>
          <div class="control-item">
            <label>{{ t('theme.fontFamily') }}</label>
            <NSelect
              :value="customization.fontFamily || 'system'"
              :options="fontOptions"
              @update:value="(v: ThemeFontKey) => updateCustomization({ fontFamily: v })"
            />
          </div>
          <div class="control-item">
            <label>{{ t('theme.fontSize') }}</label>
            <NInputNumber
              :value="tokens.fontSize"
              :min="MIN_THEME_FONT_SIZE"
              :max="MAX_THEME_FONT_SIZE"
              @update:value="(v: number | null) => v && updateCustomization({ fontSize: v })"
            />
          </div>
          <div class="control-item">
            <label>{{ t('theme.radius') }} ({{ tokens.radius }}px)</label>
            <NSlider
              :value="tokens.radius"
              :min="0"
              :max="20"
              @update:value="(v: number) => updateCustomization({ radius: v })"
            />
          </div>
        </div>
      </section>

      <section class="theme-section">
        <h3 class="section-title">{{ t('theme.glassTitle') }}</h3>
        <div class="wallpaper-actions">
          <input ref="fileInput" type="file" accept="image/png,image/jpeg,image/webp,image/gif" style="display: none" @change="handleWallpaperSelected" />
          <NButton size="small" type="primary" @click="triggerWallpaperUpload">{{ t('theme.uploadWallpaper') }}</NButton>
          <NButton v-if="tokens.hasWallpaper" size="small" @click="clearWallpaper">{{ t('theme.clearWallpaper') }}</NButton>
        </div>
        <div class="control-grid">
          <div class="control-item">
            <label>{{ t('theme.surfaceOpacity') }} ({{ Math.round(tokens.surfaceOpacity * 100) }}%)</label>
            <NSlider
              :value="Math.round(tokens.surfaceOpacity * 100)"
              :min="40"
              :max="100"
              @update:value="(v: number) => updateCustomization({ surfaceOpacity: v / 100 })"
            />
          </div>
          <div class="control-item">
            <label>{{ t('theme.surfaceBlur') }} ({{ tokens.surfaceBlur }}px)</label>
            <NSlider
              :value="tokens.surfaceBlur"
              :min="0"
              :max="24"
              @update:value="(v: number) => updateCustomization({ surfaceBlur: v })"
            />
          </div>
          <div class="control-item">
            <label>{{ t('theme.overlayOpacity') }} ({{ Math.round(tokens.overlayOpacity * 100) }}%)</label>
            <NSlider
              :value="Math.round(tokens.overlayOpacity * 100)"
              :min="0"
              :max="65"
              @update:value="(v: number) => updateCustomization({ overlayOpacity: v / 100 })"
            />
          </div>
        </div>
      </section>

      <section class="theme-section">
        <h3 class="section-title">{{ t('theme.paletteTitle') }}</h3>
        <div class="control-grid">
          <div class="control-item">
            <label>{{ t('theme.accentColor') }}</label>
            <div class="color-row">
              <input type="color" :value="tokens.accent" @input="e => updateCustomization({ accentColor: (e.target as HTMLInputElement).value })" />
              <NInput :value="customization.accentColor || tokens.accent" size="small" @update:value="v => updateCustomization({ accentColor: v })" />
            </div>
          </div>
          <div class="control-item">
            <label>{{ t('theme.textColor') }}</label>
            <div class="color-row">
              <input type="color" :value="tokens.text" @input="e => updateCustomization({ textColor: (e.target as HTMLInputElement).value })" />
              <NInput :value="customization.textColor || tokens.text" size="small" @update:value="v => updateCustomization({ textColor: v })" />
            </div>
          </div>
          <div class="control-item">
            <label>{{ t('theme.backgroundColor') }}</label>
            <div class="color-row">
              <input type="color" :value="tokens.background" @input="e => updateCustomization({ backgroundColor: (e.target as HTMLInputElement).value })" />
              <NInput :value="customization.backgroundColor || tokens.background" size="small" @update:value="v => updateCustomization({ backgroundColor: v })" />
            </div>
          </div>
          <div class="control-item">
            <label>{{ t('theme.cardColor') }}</label>
            <div class="color-row">
              <input type="color" :value="tokens.card" @input="e => updateCustomization({ cardColor: (e.target as HTMLInputElement).value })" />
              <NInput :value="customization.cardColor || tokens.card" size="small" @update:value="v => updateCustomization({ cardColor: v })" />
            </div>
          </div>
          <div class="control-item">
            <label>{{ t('theme.borderColor') }}</label>
            <div class="color-row">
              <input type="color" :value="tokens.border" @input="e => updateCustomization({ borderColor: (e.target as HTMLInputElement).value })" />
              <NInput :value="customization.borderColor || tokens.border" size="small" @update:value="v => updateCustomization({ borderColor: v })" />
            </div>
          </div>
        </div>
      </section>
    </div>
  </div>
</template>

<style scoped lang="scss">
@use '@/styles/variables' as *;

.theme-view {
  height: calc(100 * var(--vh));
  display: flex;
  flex-direction: column;
}

.page-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding: 14px 20px;
  border-bottom: 1px solid $border-color;
  background-color: $bg-card;
}

.header-title {
  margin: 0;
  font-size: 16px;
  font-weight: 600;
}

.header-subtitle {
  margin: 2px 0 0;
  font-size: 12px;
  color: $text-muted;
}

.theme-content {
  flex: 1;
  overflow-y: auto;
  padding: 20px;
  display: flex;
  flex-direction: column;
  gap: 20px;
}

.theme-section {
  background-color: $bg-card;
  border: 1px solid $border-color;
  border-radius: $radius-md;
  padding: 18px 20px;
}

.preview-card {
  padding: 16px;
}

.preview-inner {
  border: 1px solid;
  padding: 16px;
}

.preview-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  flex-wrap: wrap;

  p {
    margin: 4px 0 0;
    font-size: 12px;
  }
}

.section-title {
  margin: 0 0 14px;
  font-size: 14px;
  font-weight: 600;
}

.preset-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(150px, 1fr));
  gap: 12px;
}

.preset-card {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 10px;
  padding: 12px;
  border: 1px solid $border-color;
  border-radius: $radius-md;
  background: transparent;
  color: $text-primary;
  cursor: pointer;
  transition: border-color 0.15s ease, transform 0.15s ease;

  &:hover {
    border-color: $accent-primary;
    transform: translateY(-1px);
  }

  &.active {
    border-color: $accent-primary;
    box-shadow: 0 0 0 2px rgba(var(--accent-primary-rgb), 0.18);
  }
}

.preset-swatches {
  display: flex;
  gap: 6px;
}

.swatch {
  width: 20px;
  height: 20px;
  border-radius: 50%;
  border: 1px solid rgba(127, 127, 127, 0.3);
}

.preset-label {
  font-size: 13px;
  font-weight: 500;
}

.wallpaper-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 14px;
}

.control-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(220px, 1fr));
  gap: 16px;
}

.control-item {
  display: flex;
  flex-direction: column;
  gap: 6px;

  label {
    font-size: 12px;
    color: $text-muted;
  }
}

.color-row {
  display: flex;
  align-items: center;
  gap: 8px;

  input[type='color'] {
    width: 32px;
    height: 28px;
    padding: 0;
    border: 1px solid $border-color;
    border-radius: 6px;
    background: transparent;
    cursor: pointer;
  }
}
</style>
