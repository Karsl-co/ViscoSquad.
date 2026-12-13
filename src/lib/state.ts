import { useCallback, useState, type Dispatch, type SetStateAction } from 'react'

export type TabId =
  | 'dashboard'
  | 'content'
  | 'performance'
  | 'servers'
  | 'skins'
  | 'screenshots'
  | 'library'

export interface SavedServer {
  id: string
  name: string
  address: string
  mode?: string
  version?: string
}

export interface FriendItem {
  id: string
  username: string
  addedAt: number
  uuid?: string | null
  official?: boolean
  avatarDataUrl?: string | null
  serverAddress?: string
  note?: string
}

export type LayoutMode = 'compact' | 'classic'
export type BackgroundMode = 'fluid' | 'static' | 'auto'

export interface LauncherSettings {
  language: 'es' | 'en'
  theme: 'system' | 'light' | 'dark' | 'oled'
  accent: string
  layoutMode: LayoutMode
  activeHomeBackground: string | null
  backgroundMode: BackgroundMode
  compact: boolean
  motion: boolean
  launchOnStartup: boolean
  startMinimized: boolean
  minimizeToTray: boolean
  minimizeOnLaunch: boolean
  notificationsEnabled: boolean
  telemetryDisabled: boolean
  javaPath: string
  memoryGb: number
  msaClientId: string
}

export const defaultSettings: LauncherSettings = {
  language: 'es',
  theme: 'dark',
  accent: '#0EA5E9',
  layoutMode: 'classic',
  activeHomeBackground: null,
  backgroundMode: 'auto',
  compact: false,
  motion: true,
  launchOnStartup: false,
  startMinimized: false,
  minimizeToTray: true,
  minimizeOnLaunch: false,
  notificationsEnabled: true,
  telemetryDisabled: true,
  javaPath: '',
  memoryGb: 4,
  msaClientId: '',
}

export function isSettings(value: unknown): value is LauncherSettings {
  if (!value || typeof value !== 'object') return false
  const v = value as Partial<LauncherSettings>
  return (
    (v.language === 'es' || v.language === 'en') &&
    typeof v.compact === 'boolean' &&
    typeof v.motion === 'boolean' &&
    typeof v.javaPath === 'string' &&
    typeof v.memoryGb === 'number' &&
    v.memoryGb >= 2 &&
    v.memoryGb <= 64
  )
}

export function mergeSettings(value: unknown): LauncherSettings {
  if (!value || typeof value !== 'object') return defaultSettings
  const raw = value as Partial<LauncherSettings> & { layoutMode?: string }
  const normalizedLayout: LayoutMode = raw.layoutMode === 'compact' ? 'compact' : 'classic'
  const backgroundMode = raw.backgroundMode === 'fluid' || raw.backgroundMode === 'static'
    ? raw.backgroundMode : 'auto'
  return { ...defaultSettings, ...raw, layoutMode: normalizedLayout, backgroundMode }
}

export function isSavedServers(value: unknown): value is SavedServer[] {
  return (
    Array.isArray(value) &&
    value.every(
      (s) =>
        s &&
        typeof s === 'object' &&
        typeof s.id === 'string' &&
        typeof s.name === 'string' &&
        typeof s.address === 'string',
    )
  )
}

export function isFriendsList(value: unknown): value is FriendItem[] {
  return (
    Array.isArray(value) &&
    value.every(
      (f) =>
        f &&
        typeof f === 'object' &&
        typeof f.id === 'string' &&
        typeof f.username === 'string',
    )
  )
}

export function usePersistentState<T>(
  key: string,
  initial: T,
  validate: (value: unknown) => value is T,
  normalize?: (value: T) => T,
  legacyKey?: string,
): [T, Dispatch<SetStateAction<T>>] {
  const [state, setState] = useState<T>(() => {
    try {
      let raw = localStorage.getItem(key)
      if (!raw && legacyKey) {
        raw = localStorage.getItem(legacyKey)
        if (raw) {
          try {
            localStorage.setItem(key, raw)
          } catch {
            // Ignorar errores de cuota al migrar clave
          }
        }
      }
      if (!raw) return initial
      const parsed: unknown = JSON.parse(raw)
      if (!validate(parsed)) return initial
      return normalize ? normalize(parsed) : parsed
    } catch {
      return initial
    }
  })

  const setPersistentState: Dispatch<SetStateAction<T>> = useCallback(
    (update) => {
      setState((previous) => {
        const next =
          typeof update === 'function' ? (update as (value: T) => T)(previous) : update
        try {
          localStorage.setItem(key, JSON.stringify(next))
        } catch {
          // Ignorar errores de cuota
        }
        return next
      })
    },
    [key],
  )

  return [state, setPersistentState]
}
