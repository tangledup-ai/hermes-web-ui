import { resolveAppearance, THEME_FONTS } from './theme-appearance'
import type { GlobalThemeOverrides } from 'naive-ui'
import {
  mixHex,
  resolveThemeCustomization,
  toRgbComponents,
  type ThemeCustomization,
} from './theme-customization'

export const lightThemeOverrides: GlobalThemeOverrides = {
  common: {
    primaryColor: '#2456db',
    primaryColorHover: '#1842b6',
    primaryColorPressed: '#1842b6',
    primaryColorSuppl: '#2456db',
    bodyColor: '#f4f7fe',
    cardColor: '#ffffff',
    modalColor: '#ffffff',
    popoverColor: '#ffffff',
    tableColor: '#ffffff',
    inputColor: '#ffffff',
    actionColor: '#e8effd',
    textColorBase: '#101b34',
    textColor1: '#101b34',
    textColor2: '#425574',
    textColor3: '#647491',
    dividerColor: '#d6e1f4',
    borderColor: '#d6e1f4',
    hoverColor: 'rgba(0, 0, 0, 0.04)',
    borderRadius: '10px',
    borderRadiusSmall: '8px',
    fontSize: '14px',
    fontSizeMedium: '14px',
    heightMedium: '36px',
    fontFamily: 'Inter, system-ui, -apple-system, sans-serif',
    fontFamilyMono: 'JetBrains Mono, Fira Code, Consolas, monospace',
  },
  Layout: {
    color: '#f4f7fe',
    siderColor: '#edf3ff',
    headerColor: '#f4f7fe',
  },
  Menu: {
    itemTextColorActive: '#2456db',
    itemTextColorActiveHover: '#1842b6',
    itemTextColorChildActive: '#2456db',
    itemIconColorActive: '#2456db',
    itemIconColorActiveHover: '#1842b6',
    itemColorActive: 'rgba(0, 0, 0, 0.06)',
    itemColorActiveHover: 'rgba(0, 0, 0, 0.1)',
    arrowColorActive: '#2456db',
  },
  Button: {
    textColorPrimary: '#ffffff',
    colorPrimary: '#2456db',
    colorHoverPrimary: '#1842b6',
    colorPressedPrimary: '#1842b6',
  },
  Input: {
    color: '#ffffff',
    colorFocus: '#ffffff',
    border: '1px solid #d6e1f4',
    borderHover: '1px solid #647491',
    borderFocus: '1px solid #2456db',
    borderDisabled: '1px solid #e3eaf8',
    groupLabelBorder: '1px solid #d6e1f4',
    placeholderColor: '#647491',
    caretColor: '#2456db',
  },
  InternalSelection: {
    border: '1px solid #d6e1f4',
    borderHover: '1px solid #647491',
    borderActive: '1px solid #2456db',
    borderFocus: '1px solid #2456db',
  },
  Card: {
    color: '#ffffff',
    borderColor: '#d6e1f4',
  },
  Modal: {
    color: '#ffffff',
  },
  Drawer: {
    color: 'var(--bg-main-surface)',
    borderRadius: '0px',
    closeBorderRadius: '5px',
    closeColorHover: 'transparent',
    closeColorPressed: 'transparent',
  },
  Tag: {
    borderRadius: '6px',
  },
}

export const darkThemeOverrides: GlobalThemeOverrides = {
  common: {
    primaryColor: '#81cbff',
    primaryColorHover: '#abe6ff',
    primaryColorPressed: '#abe6ff',
    primaryColorSuppl: '#81cbff',
    bodyColor: '#0d1528',
    cardColor: '#192743',
    modalColor: '#192743',
    popoverColor: '#192743',
    tableColor: '#192743',
    inputColor: '#192743',
    actionColor: '#1e2d4b',
    textColorBase: '#eaf2ff',
    textColor1: '#eaf2ff',
    textColor2: '#bacbe6',
    textColor3: '#93a8c9',
    dividerColor: '#314566',
    borderColor: '#314566',
    hoverColor: 'rgba(255, 255, 255, 0.06)',
    borderRadius: '10px',
    borderRadiusSmall: '8px',
    fontSize: '14px',
    fontSizeMedium: '14px',
    heightMedium: '36px',
    fontFamily: 'Inter, system-ui, -apple-system, sans-serif',
    fontFamilyMono: 'JetBrains Mono, Fira Code, Consolas, monospace',
  },
  Layout: {
    color: '#0d1528',
    siderColor: '#101c34',
    headerColor: '#0d1528',
  },
  Menu: {
    itemTextColorActive: '#81cbff',
    itemTextColorActiveHover: '#abe6ff',
    itemTextColorChildActive: '#81cbff',
    itemIconColorActive: '#81cbff',
    itemIconColorActiveHover: '#abe6ff',
    itemColorActive: 'rgba(255, 255, 255, 0.08)',
    itemColorActiveHover: 'rgba(255, 255, 255, 0.12)',
    arrowColorActive: '#81cbff',
  },
  Button: {
    textColorPrimary: '#0d1528',
    colorPrimary: '#81cbff',
    colorHoverPrimary: '#abe6ff',
    colorPressedPrimary: '#abe6ff',
  },
  Input: {
    color: '#192743',
    colorFocus: '#192743',
    border: '1px solid #314566',
    borderHover: '1px solid #93a8c9',
    borderFocus: '1px solid #81cbff',
    borderDisabled: '1px solid #314566',
    groupLabelBorder: '1px solid #314566',
    placeholderColor: '#93a8c9',
    caretColor: '#81cbff',
  },
  InternalSelection: {
    border: '1px solid #314566',
    borderHover: '1px solid #93a8c9',
    borderActive: '1px solid #81cbff',
    borderFocus: '1px solid #81cbff',
  },
  Card: {
    color: '#192743',
    borderColor: '#314566',
  },
  Modal: {
    color: '#192743',
  },
  Drawer: {
    color: 'var(--bg-main-surface)',
    borderRadius: '0px',
    closeBorderRadius: '5px',
    closeColorHover: 'transparent',
    closeColorPressed: 'transparent',
  },
  Tag: {
    borderRadius: '6px',
  },
  Switch: {
    railColor: '#314566',
    railColorActive: '#81cbff',
    loadingColor: '#81cbff',
    opacityDisabled: 0.4,
  },
}

export function getThemeOverrides(
  isDark: boolean,
  isComic?: boolean,
  customization?: ThemeCustomization,
  hasCustomBackground = false,
): GlobalThemeOverrides {
  const base = isDark ? darkThemeOverrides : lightThemeOverrides
  if (!isComic && !customization && !hasCustomBackground) return base
  const comicFont = "'Comic Neue', 'ZCOOL KuaiLe', 'Zen Maru Gothic', 'Gaegu', cursive, sans-serif"
  const custom = customization ? resolveThemeCustomization(customization, isDark) : null
  const common = {
    ...base.common!,
    ...(isComic ? { fontFamily: comicFont } : {}),
    ...(custom ? {
      fontSize: `${custom.fontSize}px`,
      fontSizeMedium: `${custom.fontSize}px`,
    } : {}),
    ...(custom?.textPrimary ? {
      textColorBase: custom.textPrimary,
      textColor1: custom.textPrimary,
      textColor2: custom.textSecondary,
      textColor3: custom.textMuted,
    } : {}),
    ...(custom?.accentPrimary ? {
      primaryColor: custom.accentPrimary,
      primaryColorHover: custom.accentHover,
      primaryColorPressed: custom.accentHover,
      primaryColorSuppl: custom.accentPrimary,
    } : {}),
  }
  const input = custom?.textPrimary || custom?.accentPrimary
    ? {
        ...base.Input,
        ...(custom?.textPrimary ? {
          textColor: custom.textPrimary,
          placeholderColor: custom.textMuted,
          caretColor: custom.textPrimary,
        } : {}),
        ...(custom?.accentPrimary && custom.accentPrimaryRgb ? {
          border: `1px solid rgba(${custom.accentPrimaryRgb}, 0.18)`,
          borderHover: `1px solid rgba(${custom.accentPrimaryRgb}, 0.32)`,
          borderFocus: `1px solid ${custom.accentPrimary}`,
          groupLabelBorder: `1px solid rgba(${custom.accentPrimaryRgb}, 0.18)`,
        } : {}),
      }
    : null
  const internalSelection = custom?.textPrimary || custom?.accentPrimary
    ? {
        ...base.InternalSelection,
        ...(custom?.textPrimary ? {
          textColor: custom.textPrimary,
          placeholderColor: custom.textMuted,
          placeholderColorDisabled: custom.textMuted,
          caretColor: custom.textPrimary,
        } : {}),
        ...(custom?.accentPrimary && custom.accentPrimaryRgb ? {
          border: `1px solid rgba(${custom.accentPrimaryRgb}, 0.18)`,
          borderHover: `1px solid rgba(${custom.accentPrimaryRgb}, 0.32)`,
          borderActive: `1px solid ${custom.accentPrimary}`,
          borderFocus: `1px solid ${custom.accentPrimary}`,
          boxShadowActive: `0 0 0 2px rgba(${custom.accentPrimaryRgb}, 0.2)`,
          boxShadowFocus: `0 0 0 2px rgba(${custom.accentPrimaryRgb}, 0.2)`,
          loadingColor: custom.accentPrimary,
        } : {}),
      }
    : null

  const result: GlobalThemeOverrides = {
    ...base,
    common,
    ...(input ? { Input: input } : {}),
    ...(internalSelection ? { InternalSelection: internalSelection } : {}),
    ...(custom?.accentPrimary ? {
      Button: {
        ...base.Button,
        textColorPrimary: custom.textOnAccent,
        colorPrimary: custom.accentPrimary,
        colorHoverPrimary: custom.accentHover,
        colorPressedPrimary: custom.accentHover,
      },
      Switch: {
        ...base.Switch,
        railColorActive: custom.accentPrimary,
        loadingColor: custom.accentPrimary,
        boxShadowFocus: custom.accentPrimaryRgb
          ? `0 0 0 2px rgba(${custom.accentPrimaryRgb}, 0.3)`
          : base.Switch?.boxShadowFocus,
      },
    } : {}),
  }
  const resolved = resolveAppearance(customization || { fontSize: 14, textColor: null, accentColor: null }, isDark, isComic)
  const global = resolved.appearance.global
  if (custom?.textPrimary || custom?.accentPrimary) {
    result.Menu = {
      ...result.Menu,
      itemTextColorActive: resolved.accent,
      itemTextColorActiveHover: resolved.accent,
      itemTextColorChildActive: resolved.accent,
      itemIconColorActive: resolved.accent,
      itemIconColorActiveHover: resolved.accent,
      arrowColorActive: resolved.accent,
    }
  }
  result.common = {
    ...result.common,
    ...(custom ? {
      fontSizeMini: `${custom.fontSize * 12 / 14}px`,
      fontSizeTiny: `${custom.fontSize * 12 / 14}px`,
      fontSizeSmall: `${custom.fontSize * 14 / 14}px`,
      fontSizeLarge: `${custom.fontSize * 15 / 14}px`,
      fontSizeHuge: `${custom.fontSize * 16 / 14}px`,
    } : {}),
    ...(global.backgroundColor ? {
      bodyColor: resolved.background, cardColor: resolved.card, modalColor: resolved.card,
      popoverColor: resolved.card, inputColor: resolved.card, tableColor: resolved.card,
      actionColor: resolved.variables['--bg-secondary'],
    } : {}),
    ...(global.secondaryTextColor ? { textColor2: global.secondaryTextColor } : {}),
    ...(global.mutedTextColor ? { textColor3: global.mutedTextColor, placeholderColor: global.mutedTextColor } : {}),
    ...(global.borderColor || global.opacity !== undefined ? {
      borderColor: resolved.variables['--theme-global-border'], dividerColor: resolved.variables['--theme-global-border'],
    } : {}),
    ...(global.radius !== undefined ? { borderRadius: `${global.radius}px`, borderRadiusSmall: `${global.radius * 0.75}px` } : {}),
    ...(global.fontFamily ? { fontFamily: THEME_FONTS[global.fontFamily] } : {}),
    ...(global.controlHeight !== undefined ? {
      heightMedium: `${global.controlHeight}px`, heightSmall: `${global.controlHeight - 4}px`,
      heightLarge: `${global.controlHeight + 4}px`, heightTiny: `${global.controlHeight - 8}px`,
    } : {}),
    ...(global.lineHeight !== undefined ? { lineHeight: String(global.lineHeight) } : {}),
  }
  const surface = (region: 'card' | 'input' | 'overlay') => {
    const prefix = `--theme-${region}`
    return {
      ...(resolved.variables[`${prefix}-bg`] ? { color: resolved.variables[`${prefix}-bg`] } : {}),
      ...(resolved.variables[`${prefix}-radius`] ? { borderRadius: resolved.variables[`${prefix}-radius`] } : {}),
      ...(resolved.variables[`${prefix}-border`] ? { borderColor: resolved.variables[`${prefix}-border`] } : {}),
      ...(resolved.variables[`${prefix}-shadow`] ? { boxShadow: resolved.variables[`${prefix}-shadow`] } : {}),
    }
  }
  result.Card = { ...result.Card, ...surface('card') }
  const cardSurface = surface('card')
  const cardBackground = cardSurface.color || (hasCustomBackground ? 'rgba(var(--bg-card-rgb), 0.72)' : undefined)
  result.Tag = {
    ...result.Tag,
    // Default tags have separate fills for bordered and borderless variants.
    // Leave semantic and checkable-state colors to Naive UI.
    ...(cardBackground ? { color: cardBackground, colorBordered: cardBackground } : {}),
    ...(cardSurface.borderColor || global.borderWidth !== undefined ? {
      border: `${global.borderWidth ?? 1}px solid ${cardSurface.borderColor || resolved.border}`,
    } : {}),
  }
  result.Descriptions = {
    ...result.Descriptions,
    ...(cardBackground ? {
      tdColor: cardBackground, tdColorModal: cardBackground, tdColorPopover: cardBackground,
      // The wrapper owns the surface; headers add only a translucent tint.
      thColor: 'rgba(var(--text-primary-rgb), 0.04)',
      thColorModal: 'rgba(var(--text-primary-rgb), 0.04)',
      thColorPopover: 'rgba(var(--text-primary-rgb), 0.04)',
    } : {}),
    ...(cardSurface.borderRadius ? { borderRadius: cardSurface.borderRadius } : {}),
    ...(cardSurface.borderColor ? {
      borderColor: cardSurface.borderColor,
      borderColorModal: cardSurface.borderColor,
      borderColorPopover: cardSurface.borderColor,
    } : {}),
  }
  // Naive composites table states into opaque colors. Paint the surface once on
  // the wrapper and let cells add only a state tint, including in modal/popover tables.
  const tableSurface = {
    ...(cardBackground ? {
      tdColor: 'transparent', tdColorModal: 'transparent', tdColorPopover: 'transparent',
      thColor: 'rgba(var(--text-primary-rgb), 0.04)',
      thColorModal: 'rgba(var(--text-primary-rgb), 0.04)',
      thColorPopover: 'rgba(var(--text-primary-rgb), 0.04)',
      tdColorStriped: 'rgba(var(--text-primary-rgb), 0.025)',
      tdColorStripedModal: 'rgba(var(--text-primary-rgb), 0.025)',
      tdColorStripedPopover: 'rgba(var(--text-primary-rgb), 0.025)',
    } : {}),
    ...(cardSurface.borderRadius ? { borderRadius: cardSurface.borderRadius } : {}),
    ...(cardSurface.borderColor ? {
      borderColor: cardSurface.borderColor, borderColorModal: cardSurface.borderColor,
      borderColorPopover: cardSurface.borderColor,
    } : {}),
  }
  result.Table = { ...result.Table, ...tableSurface }
  result.DataTable = { ...result.DataTable, ...tableSurface,
    ...(cardBackground ? {
      tdColorHover: 'rgba(var(--text-primary-rgb), 0.08)',
      tdColorHoverModal: 'rgba(var(--text-primary-rgb), 0.08)',
      tdColorHoverPopover: 'rgba(var(--text-primary-rgb), 0.08)',
      tdColorSorting: 'rgba(var(--text-primary-rgb), 0.04)',
      tdColorSortingModal: 'rgba(var(--text-primary-rgb), 0.04)',
      tdColorSortingPopover: 'rgba(var(--text-primary-rgb), 0.04)',
      thColorHover: 'rgba(var(--text-primary-rgb), 0.08)',
      thColorHoverModal: 'rgba(var(--text-primary-rgb), 0.08)',
      thColorHoverPopover: 'rgba(var(--text-primary-rgb), 0.08)',
      thColorSorting: 'rgba(var(--text-primary-rgb), 0.08)',
      thColorSortingModal: 'rgba(var(--text-primary-rgb), 0.08)',
      thColorSortingPopover: 'rgba(var(--text-primary-rgb), 0.08)',
    } : {}),
    ...(cardSurface.borderColor ? { actionDividerColor: cardSurface.borderColor } : {}),
  }
  result.Modal = { ...result.Modal, ...surface('overlay') }
  result.Drawer = { ...result.Drawer, ...surface('overlay'), borderRadius: '0px' }
  // Popover is also Tooltip's peer. Scope its surface to non-tooltip DOM nodes
  // in _theme-surfaces.scss so inverted tooltip colors remain readable.
  result.Dropdown = { ...result.Dropdown, ...surface('overlay') }
  result.Dialog = { ...result.Dialog, ...surface('overlay') }
  result.Notification = { ...result.Notification, ...surface('overlay') }
  const overlayBorder = resolved.variables['--theme-overlay-border']
  if (overlayBorder) {
    const border = `${global.borderWidth ?? 1}px solid ${overlayBorder}`
    result.Drawer = { ...result.Drawer, headerBorderBottom: border, footerBorderTop: border }
    result.Popover = { ...result.Popover, dividerColor: overlayBorder }
    result.Dropdown = { ...result.Dropdown, dividerColor: overlayBorder }
    result.Dialog = { ...result.Dialog, border }
  }
  result.Input = { ...result.Input, ...surface('input'),
    ...(resolved.variables['--theme-input-bg'] ? { colorFocus: resolved.variables['--theme-input-bg'] } : {}),
    ...(global.mutedTextColor ? { placeholderColor: global.mutedTextColor } : {}),
  }
  result.InternalSelection = { ...result.InternalSelection, ...surface('input'),
    ...(resolved.variables['--theme-input-bg'] ? {
      colorActive: resolved.variables['--theme-input-bg'],
      colorFocus: resolved.variables['--theme-input-bg'],
    } : {}),
  }
  if (hasCustomBackground || resolved.variables['--theme-input-bg']) {
    const opacity = resolved.regions.input.opacity ?? (resolved.variables['--theme-input-bg'] ? 1 : 0.72)
    // Tint the inactive track so its white thumb remains visible on light fills.
    const neutral = mixHex(resolved.text, resolved.regions.input.backgroundColor, 0.12)
    result.Switch = {
      ...result.Switch,
      railColor: `rgba(${toRgbComponents(neutral)}, ${opacity})`,
      railColorActive: `rgba(${toRgbComponents(resolved.accent)}, ${opacity})`,
    }
  }
  if (global.borderWidth !== undefined || resolved.variables['--theme-input-border']) {
    const width = global.borderWidth ?? 1
    const border = `${width}px solid ${resolved.variables['--theme-input-border'] || resolved.regions.input.borderColor}`
    const activeBorder = `${width}px solid ${resolved.accent}`
    result.Input = { ...result.Input, border, borderHover: border, borderDisabled: border, borderFocus: activeBorder, groupLabelBorder: border }
    result.InternalSelection = { ...result.InternalSelection, border, borderHover: border, borderActive: activeBorder, borderFocus: activeBorder }
  }
  if (global.radius !== undefined) result.Tag = { ...result.Tag, borderRadius: `${global.radius * 0.75}px` }
  if (global.backgroundColor) result.Layout = { ...result.Layout, color: resolved.background, siderColor: resolved.background, headerColor: resolved.background }
  return result
}
