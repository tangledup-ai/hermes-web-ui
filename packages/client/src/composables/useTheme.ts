import { ref, watch, computed } from 'vue'
import {
  applyThemeCssVariables,
  type ThemeCustomization,
  type ThemePreset,
} from '@/styles/theme-customization'

export type BrightnessMode = 'light' | 'dark' | 'system'
export type ThemeStyle = 'ink' | 'comic'

const BRIGHTNESS_KEY = 'hermes_brightness'
const STYLE_KEY = 'hermes_style'
const CUSTOMIZATION_KEY = 'hermes_theme_customization'

function loadCustomization(): ThemeCustomization {
  try {
    const raw = localStorage.getItem(CUSTOMIZATION_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw) as unknown
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? parsed as ThemeCustomization
      : {}
  } catch {
    return {}
  }
}

const brightness = ref<BrightnessMode>(
  (localStorage.getItem(BRIGHTNESS_KEY) as BrightnessMode) || 'system',
)

const style = ref<ThemeStyle>(
  (localStorage.getItem(STYLE_KEY) as ThemeStyle) || 'ink',
)

const customization = ref<ThemeCustomization>(loadCustomization())
const isDark = ref(false)
const isComic = ref(false)

function resolveDark(b: BrightnessMode): boolean {
  if (b === 'system') {
    return window.matchMedia('(prefers-color-scheme: dark)').matches
  }
  return b === 'dark'
}

function applyClasses() {
  const dark = resolveDark(brightness.value)
  isDark.value = dark
  isComic.value = style.value === 'comic'
  document.documentElement.classList.toggle('dark', dark)
  document.documentElement.classList.toggle('comic', isComic.value)
  applyThemeCssVariables(customization.value, dark, isComic.value)
}

// Initial
applyClasses()

// Listen for system preference changes
window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
  if (brightness.value === 'system') {
    applyClasses()
  }
})

// Persist & apply on change
watch(brightness, (b) => {
  localStorage.setItem(BRIGHTNESS_KEY, b)
  applyClasses()
})

watch(style, (s) => {
  localStorage.setItem(STYLE_KEY, s)
  applyClasses()
})

watch(customization, (value) => {
  localStorage.setItem(CUSTOMIZATION_KEY, JSON.stringify(value))
  applyThemeCssVariables(value, isDark.value, isComic.value)
}, { deep: true })

export function useTheme() {
  const themeName = computed(() => {
    const b = isDark.value ? 'dark' : 'light'
    return isComic.value ? `comic-${b}` : b
  })

  function setBrightness(b: BrightnessMode) {
    brightness.value = b
  }

  function setStyle(s: ThemeStyle) {
    style.value = s
  }

  function toggleBrightness() {
    brightness.value = isDark.value ? 'light' : 'dark'
  }

  function toggleStyle() {
    style.value = isComic.value ? 'ink' : 'comic'
  }

  function updateCustomization(patch: Partial<ThemeCustomization>) {
    customization.value = { ...customization.value, ...patch }
  }

  function applyPreset(preset: ThemePreset) {
    brightness.value = preset.dark ? 'dark' : 'light'
    customization.value = { ...preset.customization }
  }

  function resetCustomization() {
    customization.value = {}
  }

  return {
    brightness,
    style,
    customization,
    isDark,
    isComic,
    themeName,
    setBrightness,
    setStyle,
    toggleBrightness,
    toggleStyle,
    updateCustomization,
    applyPreset,
    resetCustomization,
  }
}
