import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { AnimatePresence, motion } from 'framer-motion'
import type { UnlistenFn } from '@tauri-apps/api/event'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { ask } from '@tauri-apps/plugin-dialog'
import { MotionProvider } from './components/Motion'
import TitleBar from './components/TitleBar'
import Sidebar from './components/CommunitySidebar'
import HeroHomeView from './components/CommunityHome'
import { isViscolandInstall } from './components/CommunityCatalog'
import Library from './components/Library'
import ContentHub from './components/ContentHub'
import SkinsPage from './components/SkinsPage'
import AppearancePage from './components/AppearancePage'
import InstanceDetailPage from './components/InstanceDetailPage'
import { useAccountSkin } from './lib/skins'
import { usePowerSaveController } from './lib/powerSave'
import ScreenshotsPage from './components/ScreenshotsPage'
import ServersPage from './components/ServersPage'
import PerformancePage from './components/PerformancePage'
import SplashScreen, { type StartupUpdateCheckState } from './components/SplashScreen'
import NewInstanceModal from './components/NewInstanceModal'
import InstanceSettingsModal, { type InstanceModalTab } from './components/InstanceSettingsModal'
import AccountModal from './components/AccountModal'
import SettingsModal from './components/SettingsModal'
import JavaRequiredModal from './components/JavaRequiredModal'
import FriendsDrawer from './components/FriendsDrawer'
import ConsoleDrawer from './components/ConsoleDrawer'
import UpdateToast from './components/UpdateToast'
import Modal from './components/Modal'
import { I18nProvider } from './lib/i18n'
import { reducedVariants, viewVariants, windowEntranceVariants } from './utils/animations'
import {
  defaultSettings,
  isFriendsList,
  isSavedServers,
  isSettings,
  mergeSettings,
  usePersistentState,
  type FriendItem,
  type LauncherSettings,
  type SavedServer,
  type TabId,
} from './lib/state'
import {
  applyAppearance,
  applyRemoteSettings,
  buildAppearanceSnapshot,
  readAppearanceSyncMeta,
  writeAppearanceSyncMeta,
  type AppearanceSyncMeta,
} from './lib/appearance'
import {
  formatError,
  isTauriRuntime,
  tauriApi,
  type Account,
  type AccountsStore,
  type CrashDiagnostic,
  type GameLogEvent,
  type HomeBackgroundItem,
  type InstallProgressEvent,
  type Instance,
  type JavaInstallProgressEvent,
  type JavaStatusReport,
  type LauncherUpdateInfo,
  type ModpackInstallResult,
  type RemoteAppearance,
  type UpdaterProgressEvent,
} from './lib/tauri'

type JavaMajor = 8 | 17 | 21 | 25

function parseJavaRequiredError(msg: string): { major: JavaMajor; clean: string } | null {
  const m = msg.match(/\[JAVA_REQUIRED:(\d+)\]\s*(.*)/)
  if (!m) return null
  const num = Number(m[1])
  const major: JavaMajor = num <= 8 ? 8 : num <= 17 ? 17 : num <= 21 ? 21 : 25
  return { major, clean: m[2] || msg }
}

export default function App() {
  const [showSplash, setShowSplash] = useState(true)
  const [activeTab, setActiveTab] = useState<TabId>('dashboard')
  const [focusBackgrounds, setFocusBackgrounds] = useState(false)
  const [appVersion, setAppVersion] = useState('1.0.0')
  const [accountsStore, setAccountsStore] = useState<AccountsStore>({
    activeAccountId: null,
    accounts: [],
  })
  const [instances, setInstances] = useState<Instance[]>([])
  const [installs, setInstalls] = useState<Record<string, InstallProgressEvent>>({})
  const [runningIds, setRunningIds] = useState<string[]>([])
  const [launchingIds, setLaunchingIds] = useState<string[]>([])
  const [homeBackgrounds, setHomeBackgrounds] = useState<HomeBackgroundItem[]>([])
  const [windowMaximized, setWindowMaximized] = useState(false)
  const [windowHidden, setWindowHidden] = useState(false)
  const [heroSettingsModal, setHeroSettingsModal] = useState<{
    instance: Instance
    tab: InstanceModalTab
  } | null>(null)
  const [logs, setLogs] = useState<GameLogEvent[]>([])
  const [crash, setCrash] = useState<CrashDiagnostic | null>(null)
  const [hasConsoleError, setHasConsoleError] = useState(false)
  const [importingMrpack, setImportingMrpack] = useState(false)

  const [modal, setModal] = useState<'new' | 'account' | 'settings' | null>(null)
  const [detailInstanceId, setDetailInstanceId] = useState<string | null>(null)
  const [settingsInitialTab, setSettingsInitialTab] = useState<'general' | 'friends' | 'storage'>('general')
  const [friendsOpen, setFriendsOpen] = useState(false)
  const [consoleOpen, setConsoleOpen] = useState(false)
  const [deletingInstance, setDeletingInstance] = useState<Instance | null>(null)
  const [deleteFilesToo, setDeleteFilesToo] = useState(false)
  const [pendingServerJoin, setPendingServerJoin] = useState<{
    instance: Instance
    address: string
    name: string
  } | null>(null)
  const [restartingForJoin, setRestartingForJoin] = useState(false)
  const [javaReport, setJavaReport] = useState<JavaStatusReport | null>(null)
  const [javaProgress, setJavaProgress] = useState<JavaInstallProgressEvent | null>(null)
  const [javaPrompt, setJavaPrompt] = useState<{
    major: JavaMajor
    reason?: string
    retryLaunch?: { instanceId: string; instanceName?: string }
  } | null>(null)
  const [toast, setToast] = useState<string | null>(null)
  const toastTimerRef = useRef<number | null>(null)
  const [availableUpdate, setAvailableUpdate] = useState<LauncherUpdateInfo | null>(null)
  const [startupUpdateState, setStartupUpdateState] = useState<StartupUpdateCheckState>(() =>
    isTauriRuntime() ? 'checking' : 'done',
  )
  const [updateDismissed, setUpdateDismissed] = useState(false)
  const [updaterProgress, setUpdaterProgress] = useState<UpdaterProgressEvent | null>(null)
  const [updatingLauncher, setUpdatingLauncher] = useState(false)
  const [updateError, setUpdateError] = useState<string | null>(null)

  const [settings, setSettings] = usePersistentState(
    'orbyn.settings.v2',
    defaultSettings,
    isSettings,
    mergeSettings,
    'orbit.settings.v2',
  )
  const [previewSettings, setPreviewSettings] = useState<LauncherSettings | null>(null)
  const effectiveSettings = previewSettings ?? settings

  // Rich Presence de Discord: reflejar el ajuste guardado en el motor nativo
  useEffect(() => {
    if (!isTauriRuntime()) return
    void tauriApi.discord.setEnabled(settings.discordPresenceEnabled).catch(() => {})
  }, [settings.discordPresenceEnabled])

  // Sincronización remota de apariencia (tema, fuente, color) desde el catálogo en GitHub
  const [appearanceSync, setAppearanceSync] = useState<{
    meta: AppearanceSyncMeta | null
    checking: boolean
    error: string | null
    lastCheckedAt: number | null
  }>(() => ({
    meta: readAppearanceSyncMeta(),
    checking: false,
    error: null,
    lastCheckedAt: null,
  }))
  const syncInFlightRef = useRef(false)

  const isEn = effectiveSettings.language === 'en'
  const langRef = useRef<'es' | 'en'>(effectiveSettings.language)
  langRef.current = effectiveSettings.language

  const t = useCallback((es: string, en: string) => (isEn ? en : es), [isEn])
  const tRef = useCallback((es: string, en: string) => (langRef.current === 'en' ? en : es), [])

  useEffect(() => {
    applyAppearance(effectiveSettings)
    if (effectiveSettings.theme !== 'system' || typeof window === 'undefined' || !window.matchMedia) {
      return
    }
    const mq = window.matchMedia('(prefers-color-scheme: light)')
    const onChange = () => applyAppearance(effectiveSettings)
    mq.addEventListener('change', onChange)
    return () => mq.removeEventListener('change', onChange)
  }, [effectiveSettings])

  const [servers, setServers] = usePersistentState<SavedServer[]>(
    'orbyn.servers.v2',
    [],
    isSavedServers,
    undefined,
    'orbit.servers.v2',
  )
  const [friends, setFriends] = usePersistentState<FriendItem[]>(
    'orbyn.friends.v2',
    [],
    isFriendsList,
    undefined,
    'orbit.friends.v2',
  )
  const [, setPlaySeconds] = usePersistentState<number>(
    'orbyn.playtime.v2',
    0,
    (v): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0,
    undefined,
    'orbit.playtime.v2',
  )
  const [selectedInstanceId, setSelectedInstanceId] = usePersistentState<string | null>(
    'orbyn.selectedInstance.v1',
    null,
    (v): v is string | null => v === null || typeof v === 'string',
    undefined,
    'orbit.selectedInstance.v1',
  )

  const activeAccount: Account | null =
    accountsStore.accounts.find((a) => a.id === accountsStore.activeAccountId) ??
    accountsStore.accounts[0] ??
    null

  const activeAccountRef = useRef<Account | null>(activeAccount)
  activeAccountRef.current = activeAccount
  const settingsRef = useRef(settings)
  settingsRef.current = settings
  const installsRef = useRef(installs)
  installsRef.current = installs
  const pendingAutoLaunchRef = useRef<Set<string>>(new Set())
  const didBootstrapRef = useRef(false)

  const notify = useCallback((message: string) => {
    if (!settingsRef.current.notificationsEnabled) return
    setToast(message)
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current)
    }
    toastTimerRef.current = window.setTimeout(() => {
      toastTimerRef.current = null
      setToast(null)
    }, 4500)
  }, [])

  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current)
        toastTimerRef.current = null
      }
    }
  }, [])

  const handleRemotePublished = useCallback((remote: RemoteAppearance) => {
    const meta: AppearanceSyncMeta = {
      appliedVersion: remote.version,
      updatedAt: remote.updatedAt ?? null,
      updatedBy: remote.updatedBy ?? null,
      syncedAt: Date.now(),
    }
    writeAppearanceSyncMeta(meta)
    setAppearanceSync((prev) => ({ ...prev, meta, error: null }))
  }, [])

  const syncRemoteAppearance = useCallback(async () => {
    if (!isTauriRuntime() || syncInFlightRef.current) return
    syncInFlightRef.current = true
    setAppearanceSync((prev) => ({ ...prev, checking: true }))
    try {
      const remote = await tauriApi.appearance.fetchRemote()
      const now = Date.now()
      if (!remote || typeof remote.version !== 'number' || remote.version < 1) {
        setAppearanceSync((prev) => ({
          ...prev,
          meta: readAppearanceSyncMeta(),
          checking: false,
          error: null,
          lastCheckedAt: now,
        }))
        return
      }
      const currentMeta = readAppearanceSyncMeta()
      if (!currentMeta || remote.version > currentMeta.appliedVersion) {
        const before = JSON.stringify(buildAppearanceSnapshot(settingsRef.current))
        const nextSettings = applyRemoteSettings(settingsRef.current, remote.settings)
        const after = JSON.stringify(buildAppearanceSnapshot(nextSettings))
        setPreviewSettings(null)
        setSettings((prev) => applyRemoteSettings(prev, remote.settings))
        const meta: AppearanceSyncMeta = {
          appliedVersion: remote.version,
          updatedAt: remote.updatedAt ?? null,
          updatedBy: remote.updatedBy ?? null,
          syncedAt: now,
        }
        writeAppearanceSyncMeta(meta)
        setAppearanceSync({
          meta,
          checking: false,
          error: null,
          lastCheckedAt: now,
        })
        if (before !== after || !currentMeta) {
          const who = remote.updatedBy ?? tRef('el administrador', 'the administrator')
          notify(
            tRef(
              `Apariencia actualizada por ${who} (v${remote.version}).`,
              `Appearance updated by ${who} (v${remote.version}).`,
            ),
          )
        }
      } else {
        setAppearanceSync({
          meta: currentMeta,
          checking: false,
          error: null,
          lastCheckedAt: now,
        })
      }
    } catch (err) {
      setAppearanceSync((prev) => ({
        ...prev,
        checking: false,
        error: formatError(err),
        lastCheckedAt: Date.now(),
      }))
    } finally {
      syncInFlightRef.current = false
    }
  }, [notify, setSettings, tRef])

  // Descargar la apariencia publicada al iniciar, al enfocar la ventana y cada 90 s
  useEffect(() => {
    if (!isTauriRuntime()) return
    // Pequeño retardo inicial para no competir con el arranque de la interfaz
    const initialTimer = window.setTimeout(() => void syncRemoteAppearance(), 1800)
    const interval = window.setInterval(() => void syncRemoteAppearance(), 90_000)
    const onFocus = () => void syncRemoteAppearance()
    window.addEventListener('focus', onFocus)
    return () => {
      window.clearTimeout(initialTimer)
      window.clearInterval(interval)
      window.removeEventListener('focus', onFocus)
    }
  }, [syncRemoteAppearance])

  const refreshInstances = useCallback(async () => {
    if (!isTauriRuntime()) return
    try {
      const list = await tauriApi.instances.list()
      setInstances(list)
    } catch (err) {
      notify(
        `${tRef('No se pudieron cargar las instancias:', 'Could not load instances:')} ${formatError(err)}`,
      )
    }
  }, [notify, tRef])

  const accountSkin = useAccountSkin(activeAccount?.id)
  const activeSkinUrl = accountSkin.binding?.skin.dataUrl ?? null
  useEffect(() => {
    if (accountSkin.error) notify(accountSkin.error)
  }, [accountSkin.error, notify])

  const coverHydrationKey = instances.map((instance) => instance.id).sort().join(',')
  useEffect(() => {
    if (!isTauriRuntime() || !coverHydrationKey) return
    let live = true
    void tauriApi.content.hydrateCovers().then((updated) => {
      if (live) setInstances(updated)
    }).catch(() => { /* bundled HD wallpapers remain available offline */ })
    return () => { live = false }
  }, [coverHydrationKey])

  const launchInstanceById = useCallback(
    async (
      instanceId: string,
      instanceName?: string,
      joinServer?: { address: string; name: string },
    ) => {
      const account = activeAccountRef.current
      if (!account) {
        setModal('account')
        notify(
          tRef(
            'Crea o selecciona una cuenta antes de jugar.',
            'Create or select an account before playing.',
          ),
        )
        return
      }
      setCrash(null)
      setHasConsoleError(false)
      setLaunchingIds((prev) => (prev.includes(instanceId) ? prev : [...prev, instanceId]))
      setRunningIds((prev) => (prev.includes(instanceId) ? prev : [...prev, instanceId]))
      notify(
        joinServer
          ? tRef(
              `Iniciando ${instanceName ?? 'Minecraft'} y entrando directo a ${joinServer.address}...`,
              `Launching ${instanceName ?? 'Minecraft'} and joining ${joinServer.address}...`,
            )
          : tRef(
              `Iniciando ${instanceName ?? 'Minecraft'}...`,
              `Launching ${instanceName ?? 'Minecraft'}...`,
            ),
      )
      try {
        await tauriApi.minecraft.launch({
          instanceId,
          accountId: account.id,
          ramMb: settingsRef.current.memoryGb * 1024,
          javaPath: settingsRef.current.javaPath || null,
          serverAddress: joinServer?.address ?? null,
          serverName: joinServer?.name ?? null,
        })
      } catch (err) {
        setRunningIds((prev) => prev.filter((id) => id !== instanceId))
        const msg = formatError(err)
        const javaNeed = parseJavaRequiredError(msg)
        if (javaNeed) {
          void tauriApi.java
            .detect()
            .then(setJavaReport)
            .catch(() => {})
          setJavaPrompt({
            major: javaNeed.major,
            reason: javaNeed.clean,
            retryLaunch: { instanceId, instanceName },
          })
          return
        }
        setHasConsoleError(true)
        notify(msg)
      } finally {
        setLaunchingIds((prev) => prev.filter((id) => id !== instanceId))
      }
    },
    [notify, tRef],
  )

  // Ahorro de recursos y control de ventana frameless (maximizada / minimizada)
  useEffect(() => {
    const syncVisibility = () => {
      setWindowHidden(document.visibilityState === 'hidden')
    }
    syncVisibility()
    document.addEventListener('visibilitychange', syncVisibility)

    if (!isTauriRuntime()) {
      return () => document.removeEventListener('visibilitychange', syncVisibility)
    }

    const appWindow = getCurrentWindow()
    let live = true
    const syncWindowState = () => {
      void appWindow
        .isMaximized()
        .then((val) => {
          if (live) setWindowMaximized(val)
        })
        .catch(() => {})
    }
    syncWindowState()
    const unlistenResize = appWindow.onResized(syncWindowState)

    return () => {
      live = false
      document.removeEventListener('visibilitychange', syncVisibility)
      unlistenResize.then((fn) => fn()).catch(() => {})
    }
  }, [])

  // Inicialización única al arrancar (nunca se re-ejecuta en re-renders)
  useEffect(() => {
    if (!isTauriRuntime() || didBootstrapRef.current) return
    didBootstrapRef.current = true

    void tauriApi.appVersion().then(setAppVersion).catch(() => {})
    void tauriApi.auth.listAccounts().then(setAccountsStore).catch(() => {})
    void refreshInstances()
    void tauriApi.backgrounds.list().then(setHomeBackgrounds).catch(() => {})
    void tauriApi.minecraft.runningInstances().then(setRunningIds).catch(() => {})
    void tauriApi.java
      .detect()
      .then((report) => {
        setJavaReport(report)
      })
      .catch(() => {})
    setStartupUpdateState('checking')
    void tauriApi.updater
      .check(false)
      .then((info) => {
        if (info.available) {
          setAvailableUpdate(info)
          setUpdateDismissed(false)
          setStartupUpdateState('available')
        } else {
          setStartupUpdateState('up-to-date')
        }
      })
      .catch(() => {
        setStartupUpdateState('done')
      })
  }, [refreshInstances])

  // Detección automática periódica de actualizaciones en segundo plano (cada 30 min)
  useEffect(() => {
    if (!isTauriRuntime()) return
    const intervalId = window.setInterval(() => {
      void tauriApi.updater
        .check(false)
        .then((info) => {
          if (info.available) {
            setAvailableUpdate((prev) => {
              if (prev?.version !== info.version) {
                setUpdateDismissed(false)
              }
              return info
            })
          }
        })
        .catch(() => {})
    }, 30 * 60 * 1000)
    return () => window.clearInterval(intervalId)
  }, [])

  const launchRef = useRef(launchInstanceById)
  launchRef.current = launchInstanceById
  const notifyRef = useRef(notify)
  notifyRef.current = notify
  const packContext = useRef({ instances, runningIds, launchingIds })
  packContext.current = { instances, runningIds, launchingIds }
  useEffect(() => {
    if (!isTauriRuntime()) return
    let stopped = false
    let timer: number
    const errors = new Map<string,string>()
    const tick = async () => {
      for (const { id, name } of packContext.current.instances) {
        if (stopped) return
        const { runningIds, launchingIds } = packContext.current
        if (runningIds.includes(id) || launchingIds.includes(id) ||
          ['queued','installing'].includes(installsRef.current[id]?.status)) continue
        try {
          const changed = await tauriApi.content.packAction(id, isViscolandInstall(id) ? 'viscoland' : 'tick')
          errors.delete(id)
          if (changed) notifyRef.current(`${name}: ${tRef('modpack sincronizado', 'modpack synced')}`)
        } catch (err) {
          const message = formatError(err)
          if (message !== 'Instancia ocupada' && errors.get(id) !== message)
            notifyRef.current(`${name}: ${message}`)
          errors.set(id, message)
        }
      }
      if (!stopped) timer = window.setTimeout(tick, 120000)
    }
    timer = window.setTimeout(tick, 8000)
    return () => { stopped = true; window.clearTimeout(timer) }
  }, [tRef])
  const refreshRef = useRef(refreshInstances)
  refreshRef.current = refreshInstances
  const setPlaySecondsRef = useRef(setPlaySeconds)
  setPlaySecondsRef.current = setPlaySeconds

  // Suscripción a eventos en tiempo real desde Rust (una sola vez, segura en StrictMode)
  useEffect(() => {
    if (!isTauriRuntime()) return
    let active = true
    const unlisteners: UnlistenFn[] = []

    const register = (promise: Promise<UnlistenFn>) => {
      promise
        .then((fn) => {
          if (!active) {
            fn()
          } else {
            unlisteners.push(fn)
          }
        })
        .catch(() => {})
    }

    register(
      tauriApi.events.onInstancesChanged(() => {
        if (active) void refreshRef.current()
      }),
    )
    register(
      tauriApi.events.onUpdaterProgress((ev) => {
        if (!active) return
        setUpdaterProgress(ev)
        if (ev.stage === 'error') {
          setUpdatingLauncher(false)
          if (ev.error) setUpdateError(ev.error)
        }
      }),
    )
    register(
      tauriApi.events.onJavaInstallProgress((ev) => {
        if (!active) return
        setJavaProgress(ev)
        if (ev.status === 'installed') {
          void tauriApi.java
            .detect()
            .then((report) => {
              if (active) setJavaReport(report)
            })
            .catch(() => {})
        }
      }),
    )
    register(
      tauriApi.events.onInstallProgress((event) => {
        if (!active) return
        setInstalls((prev) => ({ ...prev, [event.instanceId]: event }))
        if (event.status === 'installed') {
          void refreshRef.current()
          if (pendingAutoLaunchRef.current.has(event.instanceId)) {
            pendingAutoLaunchRef.current.delete(event.instanceId)
            void launchRef.current(event.instanceId)
          }
        } else if (event.status === 'error' && event.error) {
          pendingAutoLaunchRef.current.delete(event.instanceId)
          const javaNeed = parseJavaRequiredError(event.error)
          if (javaNeed) {
            setJavaPrompt({
              major: javaNeed.major,
              reason: javaNeed.clean,
            })
          } else {
            notifyRef.current(
              `${langRef.current === 'en' ? 'Installation error:' : 'Error de instalación:'} ${event.error}`,
            )
          }
        }
      }),
    )
    register(
      tauriApi.events.onGameLog((event) => {
        if (!active) return
        if (event.level === 'ERROR') setHasConsoleError(true)
        setLogs((prev) => [...prev.slice(-499), event])
      }),
    )
    register(
      tauriApi.events.onGameCrash((diag) => {
        if (!active) return
        setCrash(diag)
        setHasConsoleError(true)
        setConsoleOpen(true)
        notifyRef.current(
          `${langRef.current === 'en' ? 'Crash detected:' : 'Crash detectado:'} ${diag.title}`,
        )
      }),
    )
    register(
      tauriApi.events.onGameExit((ev) => {
        if (!active) return
        setRunningIds((prev) => prev.filter((id) => id !== ev.instanceId))
        if (ev.durationSeconds > 0) {
          setPlaySecondsRef.current((prev) => prev + ev.durationSeconds)
        }
        void refreshRef.current()
      }),
    )

    return () => {
      active = false
      while (unlisteners.length > 0) {
        unlisteners.pop()?.()
      }
    }
  }, [])

  const handleSelectAccount = async (accountId: string) => {
    try {
      const updated = await tauriApi.auth.setActiveAccount(accountId)
      setAccountsStore(updated)
    } catch (err) {
      notify(formatError(err))
    }
  }

  const handleRemoveAccount = async (accountId: string) => {
    try {
      const updated = await tauriApi.auth.removeAccount(accountId)
      setAccountsStore(updated)
      notify(tRef('Cuenta eliminada.', 'Account removed.'))
    } catch (err) {
      notify(formatError(err))
    }
  }

  const handleInstallInstance = useCallback(
    (inst: Instance) => {
      setInstalls((prev) => ({
        ...prev,
        [inst.id]: {
          instanceId: inst.id,
          status: 'queued',
          phase: tRef('Iniciando instalación...', 'Starting installation...'),
          percent: 0,
          currentFile: '',
          error: null,
        },
      }))
      void tauriApi.minecraft
        .install({
          instanceId: inst.id,
          mcVersion: inst.version,
          loader: inst.loader,
          loaderVersion: inst.loaderVersion,
          javaPath: settingsRef.current.javaPath || null,
        })
        .catch((err) => {
          pendingAutoLaunchRef.current.delete(inst.id)
          const msg = formatError(err)
          const current = installsRef.current[inst.id]
          if (current?.status === 'error' && current.error) {
            return
          }
          setInstalls((prev) => ({
            ...prev,
            [inst.id]: {
              instanceId: inst.id,
              status: 'error',
              phase: tRef('Error en la instalación', 'Installation error'),
              percent: 0,
              currentFile: '',
              error: msg,
            },
          }))
          const javaNeed = parseJavaRequiredError(msg)
          if (javaNeed) {
            setJavaPrompt({ major: javaNeed.major, reason: javaNeed.clean })
          } else {
            notify(`${tRef('Error de instalación:', 'Installation error:')} ${msg}`)
          }
        })
    },
    [notify, tRef],
  )

  const finishModpackImport = async (
    res: ModpackInstallResult,
    updateQuestion: { es: string; en: string },
  ) => {
    const created = res.instance
    if (created?.id) {
      setInstances((prev) =>
        prev.some((item) => item.id === created.id)
          ? prev.map((item) => (item.id === created.id ? created : item))
          : [...prev, created],
      )
      setSelectedInstanceId(created.id)
      setDetailInstanceId(created.id)
      try {
        const enabled = await ask(tRef(updateQuestion.es, updateQuestion.en), {
          title: tRef('Seguimiento del modpack', 'Modpack tracking'),
          kind: 'warning',
        })
        if (enabled) await tauriApi.content.packAction(created.id, 'toggle')
      } catch (err) { notify(formatError(err)) }
    }
    void refreshInstances()
    notify(res.message)
  }

  const handleImportMrpack = async (filePath: string) => {
    setImportingMrpack(true)
    notify(
      tRef(
        'Importando archivo .mrpack y creando instancia...',
        'Importing .mrpack file and creating instance...',
      ),
    )
    try {
      const res = await tauriApi.content.importLocalMrpack(filePath, settings.javaPath || null)
      await finishModpackImport(res, {
        es: '¿Actualizar automáticamente desde este .mrpack? Quien pueda modificar el archivo podrá cambiar los mods que ejecutas. Actívalo solo si confías en el dueño y en quienes tienen acceso de escritura.',
        en: 'Automatically update from this .mrpack? Anyone able to edit the file can change the mods you run. Enable only if you trust everyone with write access.',
      })
    } catch (err) {
      notify(
        `${tRef('No se pudo importar el modpack:', 'Could not import modpack:')} ${formatError(err)}`,
      )
    } finally {
      setImportingMrpack(false)
    }
  }

  const handleImportEmsp = async (link: string) => {
    setImportingMrpack(true)
    notify(
      tRef(
        'Importando modpack EMSP y creando instancia...',
        'Importing EMSP modpack and creating instance...',
      ),
    )
    try {
      const res = await tauriApi.content.importEmspModpack(link, settings.javaPath || null)
      await finishModpackImport(res, {
        es: '¿Actualizar automáticamente desde este enlace EMSP? Quien controle el manifiesto publicado podrá cambiar los mods que ejecutas. Actívalo solo si confías en su autor.',
        en: 'Automatically update from this EMSP link? Whoever controls the published manifest can change the mods you run. Enable it only if you trust its author.',
      })
    } catch (err) {
      notify(
        `${tRef('No se pudo importar el modpack EMSP:', 'Could not import the EMSP modpack:')} ${formatError(err)}`,
      )
    } finally {
      setImportingMrpack(false)
    }
  }

  const handleStopInstance = async (instanceId: string) => {
    try {
      await tauriApi.minecraft.stop(instanceId)
      notify(tRef('Señal de detención enviada a Minecraft.', 'Stop signal sent to Minecraft.'))
    } catch (err) {
      notify(formatError(err))
    }
  }

  const handleInstallLauncherUpdate = useCallback(async () => {
    if (!isTauriRuntime() || updatingLauncher) return
    if (!availableUpdate?.version) return
    if (runningIds.length || launchingIds.length || importingMrpack ||
        Object.values(installs).some(i => ['queued','installing'].includes(i.status))) {
      notify(tRef('Cierra Minecraft y espera a que terminen las instalaciones.', 'Close Minecraft and wait for installations to finish.'))
      return
    }
    setUpdatingLauncher(true)
    setUpdateError(null)
    setUpdaterProgress({
      stage: 'checking',
      downloadedBytes: 0,
      totalBytes: null,
      percent: 0,
      version: availableUpdate?.version ?? null,
      error: null,
    })
    try {
      await tauriApi.updater.downloadAndInstall(availableUpdate.version)
    } catch (err) {
      const msg = formatError(err)
      setUpdateError(msg)
      setUpdatingLauncher(false)
      notify(
        `${tRef('No se pudo completar la actualización:', 'Could not complete update:')} ${msg}`,
      )
    }
  }, [availableUpdate, notify, tRef, updatingLauncher, runningIds, launchingIds, importingMrpack, installs])

  const handleOpenFolder = async (instanceId: string) => {
    try {
      await tauriApi.instances.openFolder(instanceId)
    } catch (err) {
      notify(formatError(err))
    }
  }

  const confirmDeleteInstance = async () => {
    if (!deletingInstance) return
    const removedId = deletingInstance.id
    try {
      const updated = await tauriApi.instances.delete(removedId, deleteFilesToo)
      setInstances(updated)
      setSelectedInstanceId((prev) => (prev === removedId ? updated[0]?.id ?? null : prev))
      setDetailInstanceId((prev) => (prev === removedId ? null : prev))
      setDeletingInstance(null)
      setDeleteFilesToo(false)
      notify(tRef('Instancia eliminada.', 'Instance deleted.'))
    } catch (err) {
      notify(formatError(err))
    }
  }

  const quickInstance = useMemo(() => {
    if (instances.length === 0) return null
    const runningInst = instances.find((i) => runningIds.includes(i.id))
    if (runningInst) return runningInst
    const selectedInst = instances.find((i) => i.id === selectedInstanceId)
    if (selectedInst) return selectedInst
    return [...instances].sort(
      (a, b) => (b.lastPlayed ?? b.createdAt) - (a.lastPlayed ?? a.createdAt),
    )[0]
  }, [instances, runningIds, selectedInstanceId])

  const handleJoinServer = useCallback(
    (addr: string, srvName: string, preferredInstId?: string) => {
      const readyInst =
        instances.find((i) => i.id === preferredInstId && i.installed) ??
        (quickInstance?.installed ? quickInstance : instances.find((i) => i.installed))
      if (!readyInst) {
        notify(
          tRef(
            `IP copiada (${addr}). Crea e instala una instancia en Biblioteca para unirte directo.`,
            `IP copied (${addr}). Create and install an instance in Library to join directly.`,
          ),
        )
        return
      }
      if (!runningIds.includes(readyInst.id)) {
        void launchInstanceById(readyInst.id, readyInst.name, {
          address: addr,
          name: srvName,
        })
      } else {
        if (isTauriRuntime()) {
          void tauriApi.servers
            .addToInstance(readyInst.id, srvName, addr)
            .catch(() => {})
        }
        setPendingServerJoin({
          instance: readyInst,
          address: addr,
          name: srvName,
        })
      }
    },
    [instances, launchInstanceById, notify, quickInstance, runningIds, tRef],
  )

  const power = usePowerSaveController(runningIds.length > 0, effectiveSettings.backgroundMode, effectiveSettings.motion)
  const animationsPaused = power.paused || windowHidden
  const activeHomeBackground = useMemo(
    () =>
      effectiveSettings.activeHomeBackground
        ? (homeBackgrounds.find((b) => b.fileName === effectiveSettings.activeHomeBackground) ??
          null)
        : null,
    [effectiveSettings.activeHomeBackground, homeBackgrounds],
  )

  const detailInstance = useMemo(
    () =>
      detailInstanceId ? (instances.find((item) => item.id === detailInstanceId) ?? null) : null,
    [detailInstanceId, instances],
  )

  useEffect(() => {
    if (
      detailInstanceId &&
      instances.length > 0 &&
      !instances.some((item) => item.id === detailInstanceId)
    ) {
      setDetailInstanceId(null)
    }
  }, [detailInstanceId, instances])

  const handleNavigate = useCallback((tab: TabId) => {
    setFocusBackgrounds(false)
    setDetailInstanceId(null)
    setActiveTab(tab)
  }, [])
  const showHome = activeTab === 'dashboard' && !detailInstance

  return (
    <I18nProvider language={effectiveSettings.language}>
      <MotionProvider enabled={effectiveSettings.motion && !power.paused}>
        <div className="h-screen w-screen overflow-hidden bg-transparent">
          <motion.div
            variants={effectiveSettings.motion ? windowEntranceVariants : reducedVariants}
            initial="hidden"
            animate="visible"
            className={`orbit-surface relative flex h-full w-full flex-col overflow-hidden ${
              windowMaximized ? 'orbyn-window-maximized' : 'orbyn-window-frame'
            } ${effectiveSettings.compact ? 'compact' : ''}`}
          >
            {/* Pantalla animada de apertura al iniciar el launcher */}
            <AnimatePresence>
              {showSplash && (
                <SplashScreen
                  key="orbyn-splash"
                  version={appVersion}
                  updateCheckState={startupUpdateState}
                  availableVersion={availableUpdate?.available ? availableUpdate.version : null}
                  onFinished={() => setShowSplash(false)}
                />
              )}
            </AnimatePresence>

            {/* Barra superior invisible arrastrable + Píldora de Perfil y Controles flotantes */}
            <TitleBar
              home={showHome}
              maximized={windowMaximized}
              accounts={accountsStore.accounts}
              account={activeAccount}
              activeSkinUrl={activeSkinUrl}
              availableUpdateVersion={availableUpdate?.available ? availableUpdate.version : null}
              updatingLauncher={updatingLauncher}
              onInstallUpdate={() => void handleInstallLauncherUpdate()}
              onSelectAccount={(id) => void handleSelectAccount(id)}
              onRemoveAccount={(id) => void handleRemoveAccount(id)}
              onOpenAccountModal={() => setModal('account')}
            />

            {/* Dock Lateral Flotante Izquierdo estilo cristal esmerilado macOS */}
            <Sidebar
              home={showHome}
              activeTab={activeTab}
              settingsOpen={modal === 'settings'}
              hasConsoleError={hasConsoleError}
              isRunning={runningIds.length > 0}
              instances={instances}
              selectedInstanceId={selectedInstanceId ?? quickInstance?.id ?? null}
              runningIds={runningIds}
              installs={installs}
              setActiveTab={handleNavigate}
              onSelectInstance={setSelectedInstanceId}
              onOpenInstance={(id) => {
                setSelectedInstanceId(id)
                setDetailInstanceId(id)
              }}
              onOpenNewInstance={() => setModal('new')}
              onOpenSettings={() => {
                setSettingsInitialTab('general')
                setModal('settings')
              }}
              onOpenFriends={() => setFriendsOpen(true)}
              onOpenConsole={() => setConsoleOpen((prev) => !prev)}
            />

            {/* Lienzo principal full-bleed (Inicio Hero ocupa 100%, vistas secundarias con margen limpio) */}
            <main className="relative min-h-0 min-w-0 flex-1 overflow-hidden">
              <AnimatePresence mode="wait" initial={false}>
                <motion.div
                  key={detailInstance ? `instance-detail-${detailInstance.id}` : activeTab}
                  variants={effectiveSettings.motion ? viewVariants : reducedVariants}
                  initial="hidden"
                  animate="visible"
                  exit="exit"
                  className={
                    detailInstance || activeTab !== 'dashboard'
                      ? 'orbit-canvas h-full w-full pl-[224px] pt-[64px]'
                      : 'h-full w-full'
                  }
                >
                  {detailInstance ? (
                    <InstanceDetailPage
                      key={detailInstance.id}
                      instance={detailInstance}
                      installs={installs}
                      runningIds={runningIds}
                      launchingIds={launchingIds}
                      logs={logs}
                      crash={crash}
                      globalMemoryGb={settings.memoryGb}
                      javaPath={settings.javaPath}
                      animationsPaused={animationsPaused}
                      onBack={() => setDetailInstanceId(null)}
                      onPlay={(inst) => void launchInstanceById(inst.id, inst.name)}
                      onStop={(id) => void handleStopInstance(id)}
                      onInstallInstance={handleInstallInstance}
                      onOpenFolder={(id) => void handleOpenFolder(id)}
                      onOpenSettings={(inst, tab) =>
                        setHeroSettingsModal({ instance: inst, tab: tab ?? 'general' })
                      }
                      onOpenServers={(inst) => {
                        setSelectedInstanceId(inst.id)
                        setDetailInstanceId(null)
                        setActiveTab('servers')
                      }}
                      onInstanceChanged={() => void refreshInstances()}
                      onModpackCreated={(created) => {
                        setInstances((prev) =>
                          prev.some((item) => item.id === created.id)
                            ? prev.map((item) => (item.id === created.id ? created : item))
                            : [...prev, created],
                        )
                        setSelectedInstanceId(created.id)
                        setDetailInstanceId(created.id)
                        void refreshInstances()
                      }}
                      onClearLogs={(id) => {
                        setLogs((prev) => prev.filter((entry) => entry.instanceId !== id))
                        setCrash((prev) => (prev && prev.instanceId === id ? null : prev))
                      }}
                      onNotify={notify}
                    />
                  ) : (
                    <>
                  {activeTab === 'dashboard' && (
                    <HeroHomeView
                      onRefreshInstances={refreshInstances}
                      instances={instances}
                      selectedInstanceId={selectedInstanceId ?? quickInstance?.id ?? null}
                      installs={installs}
                      runningIds={runningIds}
                      launchingIds={launchingIds}
                      globalMemoryGb={settings.memoryGb}
                      javaReport={javaReport}
                      activeHomeBackground={activeHomeBackground}
                      onChangeBackground={() => {
                        setFocusBackgrounds(true)
                        setActiveTab('appearance')
                      }}
                      animationsPaused={animationsPaused}
                      onPlay={(inst) => void launchInstanceById(inst.id, inst.name)}
                      onStop={(id) => void handleStopInstance(id)}
                      onInstall={handleInstallInstance}
                      onOpenNewInstance={() => setModal('new')}
                      onOpenFolder={(id) => void handleOpenFolder(id)}
                      onOpenInstanceSettings={(inst, tab) =>
                        setHeroSettingsModal({ instance: inst, tab })
                      }
                      onInstanceUpdated={(updated) =>
                        setInstances((prev) =>
                          prev.map((item) => (item.id === updated.id ? updated : item)),
                        )
                      }
                      onOpenJavaPrompt={(major) =>
                        setJavaPrompt({
                          major,
                          reason: t(
                            `Gestiona o instala Eclipse Temurin Java ${major} directamente desde ViscoSquad.`,
                            `Manage or install Eclipse Temurin Java ${major} directly from ViscoSquad.`,
                          ),
                        })
                      }
                      onNavigate={handleNavigate}
                      onOpenInstance={(inst) => {
                        setSelectedInstanceId(inst.id)
                        setDetailInstanceId(inst.id)
                      }}
                      onNotify={notify}
                    />
                  )}
                  {activeTab === 'library' && (
                    <Library
                      instances={instances}
                      installs={installs}
                      runningIds={runningIds}
                      globalMemoryGb={settings.memoryGb}
                      importingMrpack={importingMrpack}
                      onImportMrpack={(fp) => void handleImportMrpack(fp)}
                      onImportEmsp={(link) => void handleImportEmsp(link)}
                      onInstanceUpdated={(updated) =>
                        setInstances((prev) =>
                          prev.map((item) => (item.id === updated.id ? updated : item)),
                        )
                      }
                      onNotify={notify}
                      onOpenNewInstance={() => setModal('new')}
                      onOpenInstance={(inst) => {
                        setSelectedInstanceId(inst.id)
                        setDetailInstanceId(inst.id)
                      }}
                      onPlayInstance={(inst) => void launchInstanceById(inst.id, inst.name)}
                      onStopInstance={(id) => void handleStopInstance(id)}
                      onInstallInstance={handleInstallInstance}
                      onOpenFolder={(id) => void handleOpenFolder(id)}
                      onDeleteInstance={(inst) => {
                        setDeleteFilesToo(false)
                        setDeletingInstance(inst)
                      }}
                    />
                  )}
                  {activeTab === 'content' && (
                    <ContentHub
                      instances={instances}
                      installs={installs}
                      javaPath={settings.javaPath}
                      animationsPaused={animationsPaused}
                      onInstanceCreatedOrUpdated={(goToLibrary) => {
                        void refreshInstances()
                        if (goToLibrary) setActiveTab('library')
                      }}
                      onNotify={notify}
                    />
                  )}
                  {activeTab === 'skins' && (
                    <SkinsPage
                      key={activeAccount?.id ?? 'no-account'}
                      account={activeAccount}
                      onNotify={notify}
                    />
                  )}
                  {activeTab === 'screenshots' && (
                    <ScreenshotsPage instances={instances} onNotify={notify} />
                  )}
                  {activeTab === 'servers' && (
                    <ServersPage
                      servers={servers}
                      instances={instances}
                      selectedInstanceId={selectedInstanceId}
                      runningIds={runningIds}
                      onSelectInstance={setSelectedInstanceId}
                      onChange={setServers}
                      onJoinServer={handleJoinServer}
                      onNotify={notify}
                    />
                  )}
                  {activeTab === 'performance' && (
                    <PerformancePage
                      instances={instances}
                      selectedInstanceId={selectedInstanceId}
                      runningIds={runningIds}
                      onSelectInstance={setSelectedInstanceId}
                      onInstanceUpdated={(updated) =>
                        setInstances((prev) =>
                          prev.map((item) => (item.id === updated.id ? updated : item)),
                        )
                      }
                      onOpenNewInstance={() => setModal('new')}
                      onNotify={notify}
                    />
                  )}
                  {activeTab === 'appearance' && (
                    <AppearancePage
                      focusBackgrounds={focusBackgrounds}
                      onSelectBackground={fileName => setSettings(prev => ({ ...prev, activeHomeBackground: fileName }))}
                      settings={settings}
                      appVersion={appVersion}
                      homeBackgrounds={homeBackgrounds}
                      syncMeta={appearanceSync.meta}
                      syncChecking={appearanceSync.checking}
                      syncError={appearanceSync.error}
                      lastCheckedAt={appearanceSync.lastCheckedAt}
                      onHomeBackgroundsChange={setHomeBackgrounds}
                      onPreviewChange={setPreviewSettings}
                      onSave={(next) => {
                        setPreviewSettings(null)
                        setSettings(next)
                      }}
                      onCheckRemoteSync={() => void syncRemoteAppearance()}
                      onRemotePublished={handleRemotePublished}
                      onNotify={notify}
                    />
                  )}
                    </>
                  )}
                </motion.div>
              </AnimatePresence>
            </main>

            {/* Modales y hojas deslizantes */}
            <AnimatePresence>
              {heroSettingsModal && (
                <InstanceSettingsModal
                  key={`hero-inst-${heroSettingsModal.instance.id}`}
                  instance={
                    instances.find((i) => i.id === heroSettingsModal.instance.id) ??
                    heroSettingsModal.instance
                  }
                  globalMemoryGb={settings.memoryGb}
                  initialTab={heroSettingsModal.tab}
                  isRunning={runningIds.includes(heroSettingsModal.instance.id)}
                  onSaved={(updated) =>
                    setInstances((prev) =>
                      prev.map((item) => (item.id === updated.id ? updated : item)),
                    )
                  }
                  onNotify={notify}
                  onClose={() => setHeroSettingsModal(null)}
                />
              )}

              {modal === 'new' && (
                <NewInstanceModal
                  key="new-instance"
                  onClose={() => setModal(null)}
                  onCreated={(created, autoLaunch) => {
                    if (autoLaunch) pendingAutoLaunchRef.current.add(created.id)
                    setInstances((prev) => [...prev, created])
                    setSelectedInstanceId(created.id)
                    setDetailInstanceId(created.id)
                    notify(
                      tRef(
                        `Instancia «${created.name}» creada en disco. Descargando archivos...`,
                        `Instance "${created.name}" created on disk. Downloading files...`,
                      ),
                    )
                    handleInstallInstance(created)
                  }}
                />
              )}

              {modal === 'account' && (
                <AccountModal
                  key="account-modal"
                  onClose={() => setModal(null)}
                  onAccountsUpdated={(store, message) => {
                    setAccountsStore(store)
                    notify(message)
                  }}
                />
              )}

              {modal === 'settings' && (
                <SettingsModal
                  key="settings-modal"
                  settings={settings}
                  appVersion={appVersion}
                  initialTab={settingsInitialTab}
                  friendsCount={friends.length}
                  javaProgress={javaProgress}
                  availableUpdate={availableUpdate}
                  updatingLauncher={updatingLauncher}
                  updaterProgress={updaterProgress}
                  updateError={updateError}
                  onInstallUpdate={() => void handleInstallLauncherUpdate()}
                  onOpenPerformance={() => {
                    setPreviewSettings(null)
                    setSettingsInitialTab('general')
                    setModal(null)
                    setActiveTab('performance')
                  }}
                  onOpenFriends={() => setFriendsOpen(true)}
                  onUpdateFound={(info) => {
                    setAvailableUpdate(info)
                    setUpdateDismissed(false)
                    setUpdateError(null)
                  }}
                  onPreviewChange={setPreviewSettings}
                  onClose={() => {
                    setPreviewSettings(null)
                    setSettingsInitialTab('general')
                    setModal(null)
                  }}
                  onSave={(next) => {
                    setPreviewSettings(null)
                    setSettings(next)
                    setSettingsInitialTab('general')
                    setModal(null)
                    notify(next.language === 'en' ? 'Settings saved.' : 'Ajustes guardados.')
                  }}
                />
              )}

            {javaPrompt && (
              <JavaRequiredModal
                key="java-required-modal"
                requiredMajor={javaPrompt.major}
                reason={javaPrompt.reason}
                report={javaReport}
                progress={javaProgress}
                canRetryLaunch={!!javaPrompt.retryLaunch}
                onInstalled={(installed) => {
                  notify(
                    tRef(
                      `Java ${installed.majorVersion} instalado correctamente en ViscoSquad.`,
                      `Java ${installed.majorVersion} installed successfully in ViscoSquad.`,
                    ),
                  )
                  void tauriApi.java
                    .detect()
                    .then(setJavaReport)
                    .catch(() => {})
                }}
                onRetryLaunch={() => {
                  if (javaPrompt.retryLaunch) {
                    void launchInstanceById(
                      javaPrompt.retryLaunch.instanceId,
                      javaPrompt.retryLaunch.instanceName,
                    )
                  }
                }}
                onClose={() => setJavaPrompt(null)}
              />
            )}

            {friendsOpen && (
              <FriendsDrawer
                key="friends-drawer"
                friends={friends}
                activeAccount={activeAccount}
                savedServers={servers}
                onChangeFriends={setFriends}
                onJoinServer={(addr, srvName) => handleJoinServer(addr, srvName)}
                onNotify={notify}
                onOpenSettings={() => {
                  setSettingsInitialTab('friends')
                  setModal('settings')
                }}
                onClose={() => setFriendsOpen(false)}
              />
            )}

            {consoleOpen && (
              <ConsoleDrawer
                key="console-drawer"
                logs={logs}
                crash={crash}
                instances={instances}
                runningIds={runningIds}
                onStopInstance={(id) => void handleStopInstance(id)}
                onClear={() => {
                  setLogs([])
                  setCrash(null)
                  setHasConsoleError(false)
                }}
                onClose={() => setConsoleOpen(false)}
                onNotify={notify}
              />
            )}

            {deletingInstance && (
              <Modal
                key="delete-instance"
                title={t('Eliminar instancia', 'Delete instance')}
                subtitle={deletingInstance.name}
                onClose={() => setDeletingInstance(null)}
              >
                <div className="space-y-4 p-5">
                  <p className="text-xs leading-5 text-slate-300">
                    {isEn ? (
                      <>
                        Are you sure you want to remove &ldquo;
                        <strong>{deletingInstance.name}</strong>&rdquo; from your library?
                      </>
                    ) : (
                      <>
                        ¿Seguro que quieres quitar «<strong>{deletingInstance.name}</strong>» de tu
                        biblioteca?
                      </>
                    )}
                  </p>
                  <label className="flex cursor-pointer items-start gap-2.5 rounded-xl border border-white/[0.08] bg-[#0F1218] p-3 text-xs text-slate-400">
                    <input
                      type="checkbox"
                      checked={deleteFilesToo}
                      onChange={(e) => setDeleteFilesToo(e.target.checked)}
                      className="mt-0.5 accent-[#0EA5E9]"
                    />
                    <span>
                      {t(
                        'Eliminar también la carpeta completa en disco (mundos, mods y configuraciones). Si lo dejas desmarcado, tus archivos se conservan.',
                        'Also delete the entire folder on disk (worlds, mods, and configs). Leave unchecked to keep your files.',
                      )}
                    </span>
                  </label>
                  <div className="flex justify-end gap-2 pt-2">
                    <button
                      type="button"
                      onClick={() => setDeletingInstance(null)}
                      className="sk-btn-secondary"
                    >
                      {t('Cancelar', 'Cancel')}
                    </button>
                    <button
                      type="button"
                      onClick={() => void confirmDeleteInstance()}
                      className="inline-flex items-center justify-center rounded-xl bg-rose-600 px-4 py-2 text-xs font-semibold text-white transition hover:bg-rose-500"
                    >
                      {t('Eliminar', 'Delete')}
                    </button>
                  </div>
                </div>
              </Modal>
            )}

            {pendingServerJoin && (
              <Modal
                key="pending-server-join"
                title={t('Entrar directo al servidor', 'Join server directly')}
                subtitle={`${pendingServerJoin.name} · ${pendingServerJoin.address}`}
                onClose={() => {
                  if (!restartingForJoin) setPendingServerJoin(null)
                }}
              >
                <div className="space-y-4 p-5">
                  <p className="text-xs leading-5 text-zinc-300">
                    {isEn ? (
                      <>
                        Instance <strong className="text-white">{pendingServerJoin.instance.name}</strong>{' '}
                        is already running. We added{' '}
                        <code className="rounded bg-[#0B0D11] px-1.5 py-0.5 font-mono text-[11px] text-emerald-400">
                          {pendingServerJoin.address}
                        </code>{' '}
                        to your Multiplayer list (click <strong>Refresh</strong> in Minecraft) and
                        copied the IP to your clipboard.
                      </>
                    ) : (
                      <>
                        La instancia{' '}
                        <strong className="text-white">{pendingServerJoin.instance.name}</strong> ya
                        está abierta. Añadimos{' '}
                        <code className="rounded bg-[#0B0D11] px-1.5 py-0.5 font-mono text-[11px] text-emerald-400">
                          {pendingServerJoin.address}
                        </code>{' '}
                        a tu lista de Multijugador (pulsa <strong>Actualizar</strong> dentro de
                        Minecraft) y copiamos la IP al portapapeles.
                      </>
                    )}
                  </p>
                  <p className="text-[11px] text-zinc-400">
                    {t(
                      '¿Prefieres que ViscoSquad reinicie la instancia ahora para conectarte automáticamente al servidor?',
                      'Would you like ViscoSquad to restart this instance now and connect automatically?',
                    )}
                  </p>
                  <div className="flex items-center justify-end gap-2 pt-2">
                    <button
                      type="button"
                      disabled={restartingForJoin}
                      onClick={() => setPendingServerJoin(null)}
                      className="sk-btn-secondary"
                    >
                      {t('Mantener abierto', 'Keep running')}
                    </button>
                    <button
                      type="button"
                      disabled={restartingForJoin}
                      onClick={() => {
                        const target = pendingServerJoin
                        setRestartingForJoin(true)
                        void (async () => {
                          try {
                            await tauriApi.minecraft.stop(target.instance.id)
                            for (let i = 0; i < 30; i += 1) {
                              await new Promise((r) => window.setTimeout(r, 200))
                              const activeIds = await tauriApi.minecraft
                                .runningInstances()
                                .catch(() => [] as string[])
                              if (!activeIds.includes(target.instance.id)) break
                            }
                            setPendingServerJoin(null)
                            await launchInstanceById(target.instance.id, target.instance.name, {
                              address: target.address,
                              name: target.name,
                            })
                          } catch (err) {
                            notify(formatError(err))
                          } finally {
                            setRestartingForJoin(false)
                          }
                        })()
                      }}
                      className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-white px-4 py-2 text-xs font-semibold text-[#090B0E] transition hover:bg-zinc-200 disabled:opacity-50"
                    >
                      <span>
                        {restartingForJoin
                          ? t('Reiniciando...', 'Restarting...')
                          : t('Reiniciar y entrar directo', 'Restart & direct join')}
                      </span>
                    </button>
                  </div>
                </div>
              </Modal>
            )}
          </AnimatePresence>

          {/* Progreso flotante de descarga automática de Java (8 / 17 / 21 / 25) */}
          <AnimatePresence>
            {javaProgress?.status === 'installing' && !javaPrompt && modal !== 'settings' && (
              <motion.div
                key="java-auto-progress"
                initial={{ opacity: 0, y: 14, scale: 0.96 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, y: 10, scale: 0.96 }}
                className="fixed bottom-4 left-[88px] z-50 w-80 rounded-2xl border border-white/[0.12] bg-[#0B0E15]/92 p-3.5 text-xs text-zinc-100 shadow-2xl backdrop-blur-2xl"
                role="status"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate font-semibold text-white">
                    Java {javaProgress.majorVersion} · {javaProgress.phase}
                  </span>
                  <span className="shrink-0 font-mono text-[11px] font-bold text-emerald-400 tabular-nums">
                    {Math.round(javaProgress.percent)}%
                  </span>
                </div>
                <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-white/[0.08]">
                  <div
                    className="h-full rounded-full bg-white transition-all duration-200"
                    style={{ width: `${Math.min(100, Math.max(4, javaProgress.percent))}%` }}
                  />
                </div>
              </motion.div>
            )}
          </AnimatePresence>

          {/* Notificación flotante de actualización del launcher (esquina inferior izquierda) */}
          <AnimatePresence>
            {availableUpdate?.available && (!updateDismissed || updatingLauncher) && (
              <UpdateToast
                key="launcher-update-toast"
                update={availableUpdate}
                progress={updaterProgress}
                installing={updatingLauncher}
                error={updateError}
                shiftUp={javaProgress?.status === 'installing' && !javaPrompt && modal !== 'settings'}
                onInstall={() => void handleInstallLauncherUpdate()}
                onDismiss={() => setUpdateDismissed(true)}
              />
            )}
          </AnimatePresence>

          {/* Notificación flotante (Toast) */}
          <AnimatePresence>
            {toast && (
              <motion.div
                key="toast"
                initial={{ opacity: 0, y: 14, scale: 0.96 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, y: 10, scale: 0.96 }}
                className={`fixed right-5 z-50 flex max-w-md items-center gap-3 rounded-2xl border border-white/[0.12] bg-[#0B0E15]/92 px-4 py-3 text-xs text-zinc-100 shadow-2xl backdrop-blur-2xl ${
                  activeTab === 'dashboard' ? 'bottom-24' : 'bottom-4'
                }`}
                role="status"
              >
                <span className="orbit-status-dot h-2 w-2 shrink-0 rounded-full" />
                <span className="leading-5">{toast}</span>
                <button
                  type="button"
                  onClick={() => setToast(null)}
                  className="ml-2 text-zinc-400 hover:text-white"
                >
                  ✕
                </button>
              </motion.div>
            )}
          </AnimatePresence>
          </motion.div>
        </div>
      </MotionProvider>
    </I18nProvider>
  )
}
