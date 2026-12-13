import { useEffect, useSyncExternalStore } from 'react'
import { isTauriRuntime, tauriApi, type AccountLocalSkin } from './tauri'

type Snapshot = { binding: AccountLocalSkin | null; error: string | null; loading: boolean }
const empty: Snapshot = { binding: null, error: null, loading: false }
const entries = new Map<string, Snapshot>()
const revisions = new Map<string, number>()
const pending = new Map<string, Promise<void>>()
const listeners = new Set<() => void>()
const emit = () => listeners.forEach((listener) => listener())
const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export function publishAccountSkin(id: string, binding: AccountLocalSkin) {
  revisions.set(id, (revisions.get(id) ?? 0) + 1)
  entries.set(id, { binding, error: null, loading: false })
  emit()
}

export function refreshAccountSkin(id: string): Promise<void> {
  const existing = pending.get(id)
  if (existing) return existing
  const revision = revisions.get(id) ?? 0
  entries.set(id, { ...(entries.get(id) ?? empty), loading: true })
  emit()
  const job = (async () => {
    let binding = entries.get(id)?.binding ?? null
    let error: string | null = null
    try {
      binding = await tauriApi.skins.getCurrentSkin(id)
    } catch (err) {
      error = `No se pudo actualizar la skin: ${String(err)}`
      if (!binding) {
        try { binding = await tauriApi.skins.getLocalSkin(id) } catch { /* original error */ }
      }
    }
    if ((revisions.get(id) ?? 0) === revision) {
      entries.set(id, { binding, error, loading: false })
      emit()
    }
  })().finally(() => { pending.delete(id) })
  pending.set(id, job)
  return job
}

export function useAccountSkin(id?: string) {
  const snapshot = useSyncExternalStore(subscribe, () => id ? entries.get(id) ?? empty : empty)
  useEffect(() => {
    if (id && isTauriRuntime() && !entries.has(id)) void refreshAccountSkin(id)
  }, [id])
  return snapshot
}
