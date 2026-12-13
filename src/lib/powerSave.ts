import { useEffect, useState, useSyncExternalStore } from 'react'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { invoke } from '@tauri-apps/api/core'
import { isTauriRuntime } from './tauri'
import type { BackgroundMode } from './state'

type PowerState = { paused: boolean; staticBackground: boolean; running: boolean }
let state: PowerState = { paused: false, staticBackground: false, running: false }
const listeners = new Set<() => void>()
const subscribe = (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn) } }
export function usePowerSaveMode() {
  return useSyncExternalStore(subscribe, () => state)
}

interface Battery extends EventTarget { charging: boolean }
export function usePowerSaveController(running: boolean, mode: BackgroundMode, motion: boolean) {
  const [focused, setFocused] = useState(() => document.hasFocus())
  const [hidden, setHidden] = useState(() => document.hidden)
  const [minimized, setMinimized] = useState(false)
  const [onBattery, setOnBattery] = useState(false)
  useEffect(() => {
    let live = true
    const focus = () => setFocused(true)
    const blur = () => setFocused(false)
    const visibility = () => setHidden(document.hidden)
    window.addEventListener('focus', focus)
    window.addEventListener('blur', blur)
    document.addEventListener('visibilitychange', visibility)
    const cleanups: Array<() => void> = []
    if (isTauriRuntime()) {
      const win = getCurrentWindow()
      void win.isFocused().then((v) => { if (live) setFocused(v) }).catch(() => {})
      const resize = () => {
        void win.isMinimized().then((v) => { if (live) setMinimized(v) }).catch(() => {})
      }
      resize()
      for (const subscription of [
        win.onFocusChanged(({ payload }) => { if (live) setFocused(payload) }),
        win.onResized(resize),
      ]) {
        void subscription.then((off) => { if (live) cleanups.push(off); else off() }).catch(() => {})
      }
    }
    const nav = navigator as Navigator & { getBattery?: () => Promise<Battery> }
    void nav.getBattery?.().then((battery) => {
      if (!live) return
      const update = () => setOnBattery(!battery.charging)
      update()
      battery.addEventListener('chargingchange', update)
      cleanups.push(() => battery.removeEventListener('chargingchange', update))
    }).catch(() => {})
    return () => {
      live = false
      cleanups.forEach((off) => off())
      window.removeEventListener('focus', focus)
      window.removeEventListener('blur', blur)
      document.removeEventListener('visibilitychange', visibility)
    }
  }, [])
  const paused = running || hidden || minimized || !focused || !motion
  const staticBackground = mode === 'static' || (mode === 'auto' && onBattery) || !motion
  useEffect(() => {
    state = { paused, staticBackground, running }
    document.documentElement.classList.toggle('orbyn-paused', paused)
    listeners.forEach((fn) => fn())
    // Framer's accelerated animations use the Web Animations API.
    const animations = paused ? document.getAnimations().filter((a) => a.playState === 'running') : []
    animations.forEach((animation) => animation.pause())
    return () => { animations.forEach((animation) => animation.play()) }
  }, [paused, staticBackground, running])
  useEffect(() => {
    if (!running) return
    window.dispatchEvent(new Event('orbyn-release-graphics'))
    // Run after React has disposed media/WebGL resources.
    const timer = window.setTimeout(() => {
      if (isTauriRuntime()) void invoke('trim_webview_memory').catch(() => {})
    }, 500)
    return () => window.clearTimeout(timer)
  }, [running])
  return { paused, staticBackground, running }
}
