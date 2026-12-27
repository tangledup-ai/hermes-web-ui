import { describe, expect, it } from 'vitest'
import {
  THEME_PRESETS,
  mixHex,
  resolveThemeTokens,
  toRgbComponents,
} from '../../packages/client/src/styles/theme-customization'
import { getThemeOverrides } from '../../packages/client/src/styles/theme'

describe('theme customization tokens and Naive UI overrides', () => {
  it('preserves base Naive UI overrides when no customization is active', () => {
    const base = getThemeOverrides(false, false, {})
    expect(base.common?.primaryColor).toBe('#333333')
    expect(base.common?.bodyColor).toBe('#fafafa')
    expect(base.common?.cardColor).toBe('#ffffff')

    const darkBase = getThemeOverrides(true, false, {})
    expect(darkBase.common?.primaryColor).toBe('#e0e0e0')
    expect(darkBase.common?.bodyColor).toBe('#1a1a1a')
  })

  it('resolves default ink tokens and applies comic font when comic mode is active', () => {
    const ink = resolveThemeTokens({}, false, false)
    expect(ink.background).toBe('#fafafa')
    expect(ink.card).toBe('#ffffff')
    expect(ink.accent).toBe('#333333')
    expect(ink.radius).toBe(8)

    const comic = resolveThemeTokens({}, false, true)
    expect(comic.fontFamily).toContain('Comic Neue')
  })

  it('applies preset palettes to both tokens and Naive UI overrides', () => {
    const preset = THEME_PRESETS.find(item => item.id === 'slate-blue')!
    const tokens = resolveThemeTokens(preset.customization, preset.dark, false)
    expect(tokens.accent).toBe('#2563eb')
    expect(tokens.background).toBe('#f3f6fa')

    const overrides = getThemeOverrides(preset.dark, false, preset.customization)
    expect(overrides.common?.primaryColor).toBe('#2563eb')
    expect(overrides.common?.bodyColor).toBe('#f3f6fa')
    expect(overrides.common?.borderRadius).toBe('10px')
  })

  it('clamps font size/radius and converts hex colors safely', () => {
    const tokens = resolveThemeTokens({ fontSize: 99, radius: -5, accentColor: 'invalid' }, true, false)
    expect(tokens.fontSize).toBe(18)
    expect(tokens.radius).toBe(0)
    expect(tokens.accent).toBe('#e0e0e0')
    expect(toRgbComponents('#2563eb')).toBe('37, 99, 235')
    expect(mixHex('#ffffff', '#000000', 0.5)).toBe('#808080')
  })

  it('resolves glassmorphism opacity and blur defaults when a wallpaper is present', () => {
    const tokens = resolveThemeTokens({ backgroundImage: 'data:image/png;base64,AAAA', surfaceBlur: 32, surfaceOpacity: 0.1 }, true, false)
    expect(tokens.hasWallpaper).toBe(true)
    expect(tokens.surfaceBlur).toBe(24)
    expect(tokens.surfaceOpacity).toBe(0.4)
  })
})
