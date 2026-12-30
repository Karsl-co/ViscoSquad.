import { invoke } from '@tauri-apps/api/core'
import {
  mergeSettings,
  type BackgroundMode,
  type FontFamilyId,
  type LauncherSettings,
  type LayoutMode,
  type ThemePresetId,
} from './state'

export const FONT_SCALE_MIN = 0.85
export const FONT_SCALE_MAX = 1.3
export const FONT_SCALE_STEP = 0.05

export function clampFontScale(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 1
  return Math.min(FONT_SCALE_MAX, Math.max(FONT_SCALE_MIN, Math.round(value * 100) / 100))
}

const ACCENT_GRADIENT_END: Record<string, string> = {
  '#0EA5E9': '#0284C7',
  '#EF4444': '#F97316',
  '#B45309': '#EA580C',
  '#F59E0B': '#F97316',
  '#22C55E': '#14B8A6',
  '#10B981': '#06B6D4',
  '#14B8A6': '#0EA5E9',
  '#3B82F6': '#2563EB',
  '#A855F7': '#EC4899',
  '#EC4899': '#F43F5E',
  '#7CBD56': '#3F8F2F',
  '#F43F5E': '#BE123C',
  '#C084FC': '#7C3AED',
}

export interface ThemePresetMeta {
  id: ThemePresetId
  labelEs: string
  labelEn: string
  descEs: string
  descEn: string
  accent: string
  defaultFont: FontFamilyId
  swatches: [string, string, string, string]
  tagEs?: string
  tagEn?: string
}

export const THEME_PRESETS: ThemePresetMeta[] = [
  {
    id: 'default',
    labelEs: 'ViscoSquad',
    labelEn: 'ViscoSquad',
    descEs: 'Verde menta editorial con superficies oscuras limpias',
    descEn: 'Editorial mint green with clean dark surfaces',
    accent: '#0EA5E9',
    defaultFont: 'outfit',
    swatches: ['#0B100E', '#151E18', '#B8F675', '#EDF3EB'],
    tagEs: 'Predeterminado',
    tagEn: 'Default',
  },
  {
    id: 'rojo',
    labelEs: 'Rojo Carmesí',
    labelEn: 'Crimson Red',
    descEs: 'Negros profundos con brasas rojas y bordes ardientes',
    descEn: 'Deep blacks with red embers and fiery edges',
    accent: '#EF4444',
    defaultFont: 'montserrat',
    swatches: ['#120607', '#261012', '#EF4444', '#FFE4E6'],
    tagEs: 'Intenso',
    tagEn: 'Bold',
  },
  {
    id: 'minecraft',
    labelEs: 'Minecraft',
    labelEn: 'Minecraft',
    descEs: 'Piedra, tierra y hierba pixelada con fuentes de bloque',
    descEn: 'Pixel stone, dirt and grass with blocky fonts',
    accent: '#7CBD56',
    defaultFont: 'pixel',
    swatches: ['#1E1B16', '#3A352C', '#7CBD56', '#F4F1E8'],
    tagEs: 'Bloques',
    tagEn: 'Blocky',
  },
  {
    id: 'violeta',
    labelEs: 'Neón Violeta',
    labelEn: 'Neon Violet',
    descEs: 'Medianoche morada con destellos eléctricos violeta',
    descEn: 'Purple midnight with electric violet glow',
    accent: '#A855F7',
    defaultFont: 'rubik',
    swatches: ['#0D0818', '#1B1230', '#C084FC', '#F5F0FF'],
    tagEs: 'Gaming',
    tagEn: 'Gaming',
  },
]

export interface FontOptionMeta {
  id: FontFamilyId
  labelEs: string
  labelEn: string
  sample: string
  sans: string
  display: string
  mono: string
  pixel?: boolean
}

const DEFAULT_MONO =
  "'JetBrains Mono Variable', 'JetBrains Mono', ui-monospace, SFMono-Regular, Consolas, monospace"

export const FONT_OPTIONS: FontOptionMeta[] = [
  {
    id: 'outfit',
    labelEs: 'Outfit + Space Grotesk',
    labelEn: 'Outfit + Space Grotesk',
    sample: 'Launcher moderno',
    sans: "'Outfit Variable', 'Outfit', -apple-system, BlinkMacSystemFont, 'Segoe UI', system-ui, sans-serif",
    display: "'Space Grotesk Variable', 'Outfit Variable', system-ui, sans-serif",
    mono: DEFAULT_MONO,
  },
  {
    id: 'inter',
    labelEs: 'Inter',
    labelEn: 'Inter',
    sample: 'Interfaz nítida',
    sans: "'Inter Variable', 'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', system-ui, sans-serif",
    display: "'Inter Variable', 'Inter', system-ui, sans-serif",
    mono: DEFAULT_MONO,
  },
  {
    id: 'montserrat',
    labelEs: 'Montserrat',
    labelEn: 'Montserrat',
    sample: 'Títulos geométricos',
    sans: "'Montserrat Variable', 'Montserrat', system-ui, sans-serif",
    display: "'Montserrat Variable', 'Montserrat', system-ui, sans-serif",
    mono: DEFAULT_MONO,
  },
  {
    id: 'rubik',
    labelEs: 'Rubik',
    labelEn: 'Rubik',
    sample: 'Redondeada y firme',
    sans: "'Rubik Variable', 'Rubik', system-ui, sans-serif",
    display: "'Rubik Variable', 'Rubik', system-ui, sans-serif",
    mono: DEFAULT_MONO,
  },
  {
    id: 'pixel',
    labelEs: 'Pixelify Sans',
    labelEn: 'Pixelify Sans',
    sample: 'Estilo Minecraft',
    sans: "'Pixelify Sans Variable', 'Pixelify Sans', 'Courier New', monospace",
    display: "'Pixelify Sans Variable', 'Pixelify Sans', 'Courier New', monospace",
    mono: DEFAULT_MONO,
    pixel: true,
  },
  {
    id: 'mono',
    labelEs: 'JetBrains Mono',
    labelEn: 'JetBrains Mono',
    sample: 'Consola técnica',
    sans: DEFAULT_MONO,
    display: DEFAULT_MONO,
    mono: DEFAULT_MONO,
  },
  {
    id: 'system',
    labelEs: 'Fuente del sistema',
    labelEn: 'System font',
    sample: 'Segoe UI nativa',
    sans: "-apple-system, BlinkMacSystemFont, 'Segoe UI', system-ui, sans-serif",
    display: "-apple-system, BlinkMacSystemFont, 'Segoe UI', system-ui, sans-serif",
    mono: DEFAULT_MONO,
  },
]

export const ACCENT_PRESETS = [
  '#0EA5E9',
  '#EF4444',
  '#B45309',
  '#F59E0B',
  '#22C55E',
  '#10B981',
  '#7CBD56',
  '#14B8A6',
  '#3B82F6',
  '#A855F7',
  '#EC4899',
  '#C084FC',
]

export function getPreset(id: ThemePresetId): ThemePresetMeta {
  return THEME_PRESETS.find((preset) => preset.id === id) ?? THEME_PRESETS[0]
}

export function getFontOption(id: FontFamilyId): FontOptionMeta {
  return FONT_OPTIONS.find((font) => font.id === id) ?? FONT_OPTIONS[0]
}

function parseHex(hex: string): [number, number, number] {
  const clean = hex.trim().replace(/^#/, '')
  if (/^[0-9a-fA-F]{6}$/.test(clean)) {
    return [
      parseInt(clean.slice(0, 2), 16),
      parseInt(clean.slice(2, 4), 16),
      parseInt(clean.slice(4, 6), 16),
    ]
  }
  return [14, 165, 233]
}

function toHex(r: number, g: number, b: number): string {
  const clamp = (n: number) => Math.max(0, Math.min(255, Math.round(n)))
  return (
    '#' +
    [clamp(r), clamp(g), clamp(b)]
      .map((n) => n.toString(16).padStart(2, '0'))
      .join('')
  )
}

function lightenHex(hex: string, ratio = 0.42): string {
  const [r, g, b] = parseHex(hex)
  return toHex(r + (255 - r) * ratio, g + (255 - g) * ratio, b + (255 - b) * ratio)
}

function darkenHex(hex: string, ratio = 0.22): string {
  const [r, g, b] = parseHex(hex)
  return toHex(r * (1 - ratio), g * (1 - ratio), b * (1 - ratio))
}

export function resolveTheme(theme: LauncherSettings['theme']): 'dark' | 'oled' | 'light' {
  if (theme === 'system') {
    if (typeof window !== 'undefined' && window.matchMedia) {
      return window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark'
    }
    return 'dark'
  }
  return theme
}

export function applyAppearance(settings: LauncherSettings): void {
  if (typeof document === 'undefined') return
  const root = document.documentElement
  const safeAccent = /^#[0-9a-fA-F]{6}$/.test(settings.accent || '') ? settings.accent : '#0EA5E9'
  const [r, g, b] = parseHex(safeAccent)
  const accent = toHex(r, g, b).toUpperCase()
  const resolvedTheme = resolveTheme(settings.theme)
  const accentEnd = ACCENT_GRADIENT_END[accent] ?? darkenHex(accent, 0.24)
  const accentText = resolvedTheme === 'light' ? darkenHex(accent, 0.18) : lightenHex(accent, 0.42)
  const font = getFontOption(settings.fontFamily)
  const fontScale = clampFontScale(settings.fontScale)

  root.style.setProperty('--orbit-accent', accent)
  root.style.setProperty('--orbit-accent-rgb', `${r}, ${g}, ${b}`)
  root.style.setProperty('--orbit-accent-end', accentEnd)
  root.style.setProperty('--orbit-accent-text', accentText)
  root.style.setProperty('--orbit-accent-soft', `rgba(${r}, ${g}, ${b}, 0.14)`)
  root.style.setProperty('--orbit-font-sans', font.sans)
  root.style.setProperty('--orbit-font-display', font.display)
  root.style.setProperty('--orbit-font-mono', font.mono)

  root.dataset.theme = resolvedTheme
  root.dataset.layout = settings.layoutMode === 'compact' ? 'compact' : 'classic'
  root.dataset.compact = settings.compact ? 'true' : 'false'
  root.dataset.preset = settings.themePreset || 'default'
  root.dataset.font = settings.fontFamily || 'outfit'
  root.style.setProperty('--orbit-topbar-h', settings.layoutMode === 'compact' ? '2rem' : '3rem')
  root.style.setProperty('--orbit-font-scale', String(fontScale))
  root.style.colorScheme = resolvedTheme === 'light' ? 'light' : 'dark'

  if (typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window) {
    void invoke('set_webview_zoom', { scale: fontScale }).catch(() => {})
  }
}

/* ------------------------------------------------------------------ */
/* Sincronización remota de apariencia (catálogo de GitHub)            */
/* ------------------------------------------------------------------ */

export const APPEARANCE_SYNC_STORAGE_KEY = 'orbyn.appearance.remote.v1'

export interface RemoteAppearancePayload {
  version: number
  updatedAt?: string | null
  updatedBy?: string | null
  settings: Record<string, unknown>
}

export interface AppearanceSyncMeta {
  appliedVersion: number
  updatedAt: string | null
  updatedBy: string | null
  syncedAt: number
}

/** Campos visuales que se comparten entre todos los usuarios del launcher. */
export function buildAppearanceSnapshot(settings: LauncherSettings): Record<string, unknown> {
  return {
    theme: settings.theme,
    themePreset: settings.themePreset,
    accent: settings.accent,
    fontFamily: settings.fontFamily,
    fontScale: clampFontScale(settings.fontScale),
    backgroundMode: settings.backgroundMode,
    compact: settings.compact,
    motion: settings.motion,
    layoutMode: settings.layoutMode,
  }
}

const VALID_THEMES = new Set(['system', 'light', 'dark', 'oled'])
const VALID_BACKGROUND_MODES = new Set<BackgroundMode>(['fluid', 'static', 'auto'])
const VALID_LAYOUTS = new Set<LayoutMode>(['compact', 'classic'])

export function applyRemoteSettings(
  base: LauncherSettings,
  raw: Record<string, unknown> | null | undefined,
): LauncherSettings {
  if (!raw || typeof raw !== 'object') return base
  const candidate: Record<string, unknown> = { ...base }
  if (typeof raw.theme === 'string' && VALID_THEMES.has(raw.theme)) candidate.theme = raw.theme
  if (typeof raw.themePreset === 'string') candidate.themePreset = raw.themePreset
  if (typeof raw.fontFamily === 'string') candidate.fontFamily = raw.fontFamily
  if (typeof raw.fontScale === 'number' && Number.isFinite(raw.fontScale)) {
    candidate.fontScale = clampFontScale(raw.fontScale)
  }
  if (typeof raw.accent === 'string' && /^#[0-9a-fA-F]{6}$/.test(raw.accent)) {
    candidate.accent = raw.accent.toUpperCase()
  }
  if (typeof raw.backgroundMode === 'string' && VALID_BACKGROUND_MODES.has(raw.backgroundMode as BackgroundMode)) {
    candidate.backgroundMode = raw.backgroundMode
  }
  if (typeof raw.layoutMode === 'string' && VALID_LAYOUTS.has(raw.layoutMode as LayoutMode)) {
    candidate.layoutMode = raw.layoutMode
  }
  if (typeof raw.compact === 'boolean') candidate.compact = raw.compact
  if (typeof raw.motion === 'boolean') candidate.motion = raw.motion
  return mergeSettings(candidate)
}

export function readAppearanceSyncMeta(): AppearanceSyncMeta | null {
  try {
    const raw = localStorage.getItem(APPEARANCE_SYNC_STORAGE_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<AppearanceSyncMeta>
    if (typeof parsed.appliedVersion !== 'number' || !Number.isFinite(parsed.appliedVersion)) {
      return null
    }
    return {
      appliedVersion: parsed.appliedVersion,
      updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : null,
      updatedBy: typeof parsed.updatedBy === 'string' ? parsed.updatedBy : null,
      syncedAt: typeof parsed.syncedAt === 'number' ? parsed.syncedAt : 0,
    }
  } catch {
    return null
  }
}

export function writeAppearanceSyncMeta(meta: AppearanceSyncMeta): void {
  try {
    localStorage.setItem(APPEARANCE_SYNC_STORAGE_KEY, JSON.stringify(meta))
  } catch {
    // Ignorar errores de cuota
  }
}
