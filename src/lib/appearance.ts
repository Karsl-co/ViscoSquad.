import type { LauncherSettings } from './state'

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
  const [r, g, b] = parseHex(settings.accent || '#0EA5E9')
  const accent = toHex(r, g, b).toUpperCase()
  const resolvedTheme = resolveTheme(settings.theme)
  const accentEnd = ACCENT_GRADIENT_END[accent] ?? darkenHex(accent, 0.24)
  const accentText = resolvedTheme === 'light' ? darkenHex(accent, 0.18) : lightenHex(accent, 0.42)

  root.style.setProperty('--orbit-accent', accent)
  root.style.setProperty('--orbit-accent-rgb', `${r}, ${g}, ${b}`)
  root.style.setProperty('--orbit-accent-end', accentEnd)
  root.style.setProperty('--orbit-accent-text', accentText)

  root.dataset.theme = resolvedTheme
  root.dataset.layout = settings.layoutMode === 'compact' ? 'compact' : 'classic'
  root.dataset.compact = settings.compact ? 'true' : 'false'
  root.style.setProperty('--orbit-topbar-h', settings.layoutMode === 'compact' ? '2rem' : '3rem')
  root.style.colorScheme = resolvedTheme === 'light' ? 'light' : 'dark'
}
