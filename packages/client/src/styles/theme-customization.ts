export type ThemeFontKey = 'system' | 'serif' | 'mono'

export interface ThemeCustomization {
  presetId?: string
  fontFamily?: ThemeFontKey
  fontSize?: number
  radius?: number
  accentColor?: string
  backgroundColor?: string
  cardColor?: string
  textColor?: string
  borderColor?: string
  backgroundImage?: string
  surfaceOpacity?: number
  surfaceBlur?: number
  overlayOpacity?: number
}

export interface ThemePreset {
  id: string
  labelKey: string
  dark: boolean
  swatches: [string, string, string]
  customization: ThemeCustomization
}

export const MIN_THEME_FONT_SIZE = 12
export const MAX_THEME_FONT_SIZE = 18
export const MAX_WALLPAPER_BYTES = 2 * 1024 * 1024

export const THEME_FONTS: Record<ThemeFontKey, string> = {
  system: 'Inter, system-ui, -apple-system, sans-serif',
  serif: 'Georgia, "Noto Serif SC", "Noto Serif", serif',
  mono: '"JetBrains Mono", "Fira Code", Consolas, monospace',
}

export const THEME_PRESETS: ThemePreset[] = [
  {
    id: 'default-ink',
    labelKey: 'theme.presetDefault',
    dark: false,
    swatches: ['#fafafa', '#ffffff', '#333333'],
    customization: {},
  },
  {
    id: 'warm-paper',
    labelKey: 'theme.presetWarmPaper',
    dark: false,
    swatches: ['#f6f1e7', '#fffcf6', '#8b5e34'],
    customization: {
      presetId: 'warm-paper',
      backgroundColor: '#f6f1e7',
      cardColor: '#fffcf6',
      textColor: '#2c2218',
      accentColor: '#8b5e34',
      borderColor: '#e2d7c5',
      radius: 10,
      fontFamily: 'serif',
      surfaceOpacity: 0.96,
      surfaceBlur: 6,
    },
  },
  {
    id: 'slate-blue',
    labelKey: 'theme.presetSlateBlue',
    dark: false,
    swatches: ['#f3f6fa', '#ffffff', '#2563eb'],
    customization: {
      presetId: 'slate-blue',
      backgroundColor: '#f3f6fa',
      cardColor: '#ffffff',
      textColor: '#0f172a',
      accentColor: '#2563eb',
      borderColor: '#dbe3ee',
      radius: 10,
      fontFamily: 'system',
      surfaceOpacity: 0.92,
      surfaceBlur: 10,
    },
  },
  {
    id: 'forest-ink',
    labelKey: 'theme.presetForestInk',
    dark: false,
    swatches: ['#f3f7f4', '#ffffff', '#1f6f54'],
    customization: {
      presetId: 'forest-ink',
      backgroundColor: '#f3f7f4',
      cardColor: '#ffffff',
      textColor: '#16251f',
      accentColor: '#1f6f54',
      borderColor: '#d5e2d9',
      radius: 8,
      fontFamily: 'system',
      surfaceOpacity: 0.94,
      surfaceBlur: 8,
    },
  },
  {
    id: 'midnight-violet',
    labelKey: 'theme.presetMidnightViolet',
    dark: true,
    swatches: ['#141622', '#1d2030', '#8b5cf6'],
    customization: {
      presetId: 'midnight-violet',
      backgroundColor: '#141622',
      cardColor: '#1d2030',
      textColor: '#e5e7eb',
      accentColor: '#8b5cf6',
      borderColor: '#2e334d',
      radius: 10,
      fontFamily: 'system',
      surfaceOpacity: 0.86,
      surfaceBlur: 12,
    },
  },
  {
    id: 'aurora-glass',
    labelKey: 'theme.presetAuroraGlass',
    dark: true,
    swatches: ['#0f172a', '#1e293b', '#38bdf8'],
    customization: {
      presetId: 'aurora-glass',
      backgroundColor: '#0f172a',
      cardColor: '#1e293b',
      textColor: '#f1f5f9',
      accentColor: '#38bdf8',
      borderColor: '#334155',
      radius: 12,
      fontFamily: 'system',
      surfaceOpacity: 0.72,
      surfaceBlur: 16,
      overlayOpacity: 0.25,
    },
  },
]

const managedCssVariables = [
  '--bg-primary', '--bg-primary-rgb', '--bg-card', '--bg-card-rgb',
  '--bg-sidebar', '--bg-input', '--theme-content-bg', '--theme-surface-bg',
  '--theme-sidebar-bg', '--theme-overlay-bg', '--theme-surface-filter',
  '--app-background-overlay', '--text-primary', '--text-secondary', '--text-muted',
  '--accent-primary', '--accent-primary-rgb', '--border-color',
  '--radius-md', '--radius-sm', '--font-size-base', '--font-ui',
]

function parseHex(hex: string): [number, number, number] | null {
  const clean = hex.trim().replace(/^#/, '')
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) return null
  return [
    parseInt(clean.slice(0, 2), 16),
    parseInt(clean.slice(2, 4), 16),
    parseInt(clean.slice(4, 6), 16),
  ]
}

export function isValidHexColor(value: unknown): value is string {
  return typeof value === 'string' && parseHex(value) !== null
}

export function toRgbComponents(hex: string): string {
  const rgb = parseHex(hex)
  return rgb ? `${rgb[0]}, ${rgb[1]}, ${rgb[2]}` : '51, 51, 51'
}

export function mixHex(hexA: string, hexB: string, weightA: number): string {
  const a = parseHex(hexA)
  const b = parseHex(hexB)
  if (!a || !b) return hexA
  const w = Math.max(0, Math.min(1, weightA))
  const channel = (i: number) => Math.round(a[i] * w + b[i] * (1 - w)).toString(16).padStart(2, '0')
  return `#${channel(0)}${channel(1)}${channel(2)}`
}

export function hasActiveCustomization(customization: ThemeCustomization): boolean {
  return Boolean(
    isValidHexColor(customization.backgroundColor) ||
    isValidHexColor(customization.cardColor) ||
    isValidHexColor(customization.textColor) ||
    isValidHexColor(customization.accentColor) ||
    isValidHexColor(customization.borderColor) ||
    customization.fontFamily !== undefined ||
    customization.fontSize !== undefined ||
    customization.radius !== undefined ||
    (typeof customization.backgroundImage === 'string' && customization.backgroundImage.startsWith('data:image/')) ||
    customization.surfaceOpacity !== undefined ||
    customization.surfaceBlur !== undefined ||
    customization.overlayOpacity !== undefined,
  )
}

export interface ResolvedThemeTokens {
  background: string
  card: string
  text: string
  textSecondary: string
  textMuted: string
  accent: string
  border: string
  radius: number
  fontSize: number
  fontFamily: string
  surfaceOpacity: number
  surfaceBlur: number
  overlayOpacity: number
  hasWallpaper: boolean
}

function clamp(value: unknown, min: number, max: number, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.max(min, Math.min(max, value))
    : fallback
}

export function resolveThemeTokens(
  customization: ThemeCustomization,
  dark: boolean,
  comic = false,
): ResolvedThemeTokens {
  const background = isValidHexColor(customization.backgroundColor)
    ? customization.backgroundColor
    : dark ? '#1a1a1a' : '#fafafa'
  const card = isValidHexColor(customization.cardColor)
    ? customization.cardColor
    : dark ? '#333333' : '#ffffff'
  const text = isValidHexColor(customization.textColor)
    ? customization.textColor
    : dark ? '#f0f0f0' : '#1a1a1a'
  const accent = isValidHexColor(customization.accentColor)
    ? customization.accentColor
    : dark ? '#e0e0e0' : '#333333'
  const border = isValidHexColor(customization.borderColor)
    ? customization.borderColor
    : comic ? (dark ? '#666666' : '#1a1a1a') : (dark ? '#3a3a3a' : '#e0e0e0')
  const radius = Math.round(clamp(customization.radius, 0, 20, 8))
  const fontSize = Math.round(clamp(customization.fontSize, MIN_THEME_FONT_SIZE, MAX_THEME_FONT_SIZE, 14))
  const hasWallpaper = typeof customization.backgroundImage === 'string' && customization.backgroundImage.startsWith('data:image/')
  const surfaceOpacity = clamp(customization.surfaceOpacity, 0.4, 1, hasWallpaper ? 0.78 : 1)
  const surfaceBlur = Math.round(clamp(customization.surfaceBlur, 0, 24, hasWallpaper ? 12 : 0))
  const overlayOpacity = clamp(customization.overlayOpacity, 0, 0.65, hasWallpaper ? 0.25 : 0)
  const fontFamily = comic
    ? "'Comic Neue', 'Comic Sans MS', cursive, sans-serif"
    : THEME_FONTS[customization.fontFamily || 'system'] || THEME_FONTS.system

  return {
    background,
    card,
    text,
    textSecondary: mixHex(text, background, 0.72),
    textMuted: mixHex(text, background, 0.48),
    accent,
    border,
    radius,
    fontSize,
    fontFamily,
    surfaceOpacity,
    surfaceBlur,
    overlayOpacity,
    hasWallpaper,
  }
}

export function applyThemeCssVariables(
  customization: ThemeCustomization,
  dark: boolean,
  comic = false,
): void {
  if (typeof document === 'undefined') return
  const rootEl = document.documentElement
  const root = rootEl.style

  // Preserve original variables.scss defaults when no customization is active.
  if (!hasActiveCustomization(customization)) {
    rootEl.classList.remove('theme-has-custom-background', 'theme-glass')
    for (const name of managedCssVariables) root.removeProperty(name)
    return
  }

  const tokens = resolveThemeTokens(customization, dark, comic)
  const cardRgb = toRgbComponents(tokens.card)
  const bgRgb = toRgbComponents(tokens.background)
  const isGlass = tokens.hasWallpaper || tokens.surfaceOpacity < 1 || tokens.surfaceBlur > 0
  const translucentCard = `rgba(${cardRgb}, ${tokens.surfaceOpacity})`
  const translucentBg = `rgba(${bgRgb}, ${Math.min(0.92, tokens.surfaceOpacity)})`
  const blurFilter = tokens.surfaceBlur > 0 ? `blur(${tokens.surfaceBlur}px) saturate(1.15)` : 'none'

  rootEl.classList.toggle('theme-has-custom-background', tokens.hasWallpaper)
  rootEl.classList.toggle('theme-glass', isGlass)

  for (const name of managedCssVariables) root.removeProperty(name)

  if (isValidHexColor(customization.backgroundColor)) {
    root.setProperty('--bg-primary', tokens.background)
    root.setProperty('--bg-primary-rgb', bgRgb)
    root.setProperty('--theme-content-bg', tokens.hasWallpaper ? 'transparent' : tokens.background)
  } else if (tokens.hasWallpaper) {
    root.setProperty('--theme-content-bg', 'transparent')
  }
  if (isValidHexColor(customization.cardColor)) {
    root.setProperty('--bg-card', tokens.card)
    root.setProperty('--bg-card-rgb', cardRgb)
    root.setProperty('--bg-sidebar', tokens.card)
    root.setProperty('--bg-input', tokens.card)
  } else if (isGlass) {
    root.setProperty('--bg-card-rgb', cardRgb)
    root.setProperty('--bg-primary-rgb', bgRgb)
  }
  if (isGlass) {
    root.setProperty('--theme-surface-bg', translucentCard)
    root.setProperty('--theme-sidebar-bg', translucentCard)
    root.setProperty('--theme-overlay-bg', translucentBg)
    root.setProperty('--theme-surface-filter', blurFilter)
  }
  if (tokens.hasWallpaper || customization.overlayOpacity !== undefined) {
    root.setProperty('--app-background-overlay', `rgba(0, 0, 0, ${tokens.overlayOpacity})`)
  }
  if (isValidHexColor(customization.textColor)) {
    root.setProperty('--text-primary', tokens.text)
    root.setProperty('--text-secondary', tokens.textSecondary)
    root.setProperty('--text-muted', tokens.textMuted)
  }
  if (isValidHexColor(customization.accentColor)) {
    root.setProperty('--accent-primary', tokens.accent)
    root.setProperty('--accent-primary-rgb', toRgbComponents(tokens.accent))
  }
  if (isValidHexColor(customization.borderColor)) {
    root.setProperty('--border-color', tokens.border)
  }
  if (customization.radius !== undefined) {
    root.setProperty('--radius-md', `${tokens.radius}px`)
    root.setProperty('--radius-sm', `${Math.max(2, Math.round(tokens.radius * 0.75))}px`)
  }
  if (customization.fontSize !== undefined) {
    root.setProperty('--font-size-base', `${tokens.fontSize}px`)
  }
  if (customization.fontFamily !== undefined && !comic) {
    root.setProperty('--font-ui', tokens.fontFamily)
  }
}
