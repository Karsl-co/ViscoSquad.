import { useEffect, useState } from 'react'
import { open } from '@tauri-apps/plugin-dialog'
import { openUrl } from '@tauri-apps/plugin-opener'
import {
  Settings,
  Palette,
  Users,
  Coffee,
  HardDrive,
  SlidersHorizontal,
  Shield,
  Bell,
  Info,
  FolderOpen,
  Check,
  X,
  Download,
  RefreshCw,
  Loader2,
  CheckCircle2,
  AlertTriangle,
  ExternalLink,
  Rocket,
  Sparkles,
  ImagePlus,
  Film,
  Trash2,
} from 'lucide-react'
import { LayoutGroup, motion } from 'framer-motion'
import { MacSwitch, useMotionPreference } from './Motion'
import OrbynLogo from './OrbynLogo'
import { appleSpring, modalVariants, reducedVariants } from '../utils/animations'
import {
  formatError,
  isTauriRuntime,
  tauriApi,
  toAssetUrl,
  type HomeBackgroundItem,
  type JavaInstallProgressEvent,
  type JavaStatusReport,
  type LauncherUpdateInfo,
  type UpdaterProgressEvent,
} from '../lib/tauri'
import StorageSettingsPanel from './StorageSettingsPanel'
import { useI18n } from '../lib/i18n'
import type { LauncherSettings } from '../lib/state'

const TABS = [
  { id: 'general', es: 'General', en: 'General', icon: Settings },
  { id: 'appearance', es: 'Apariencia', en: 'Appearance', icon: Palette },
  { id: 'friends', es: 'Amigos', en: 'Friends', icon: Users },
  { id: 'java', es: 'Java', en: 'Java', icon: Coffee },
  { id: 'storage', es: 'Almacenamiento', en: 'Storage', icon: HardDrive },
  {
    id: 'defaults',
    es: 'Opciones predeterminadas',
    en: 'Defaults',
    icon: SlidersHorizontal,
  },
  { id: 'privacy', es: 'Privacidad', en: 'Privacy', icon: Shield },
  { id: 'notifications', es: 'Notificaciones', en: 'Notifications', icon: Bell },
  { id: 'about', es: 'Acerca de', en: 'About', icon: Info },
] as const

const ACCENTS = [
  '#0EA5E9',
  '#EF4444',
  '#B45309',
  '#F59E0B',
  '#22C55E',
  '#10B981',
  '#14B8A6',
  '#3B82F6',
  '#A855F7',
  '#EC4899',
]

interface SettingsModalProps {
  settings: LauncherSettings
  appVersion: string
  initialTab?: (typeof TABS)[number]['id']
  friendsCount?: number
  javaProgress?: JavaInstallProgressEvent | null
  availableUpdate?: LauncherUpdateInfo | null
  updatingLauncher?: boolean
  updaterProgress?: UpdaterProgressEvent | null
  updateError?: string | null
  homeBackgrounds?: HomeBackgroundItem[]
  onHomeBackgroundsChange?(items: HomeBackgroundItem[]): void
  onInstallUpdate?(): void
  onOpenPerformance?(): void
  onOpenFriends?(): void
  onUpdateFound?(info: LauncherUpdateInfo): void
  onPreviewChange?(value: LauncherSettings): void
  onSave(value: LauncherSettings): void
  onClose(): void
}

function formatBgSize(bytes: number): string {
  const mb = bytes / (1024 * 1024)
  return mb >= 1 ? `${mb.toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`
}

function ToggleRow({
  title,
  description,
  checked,
  onChange,
}: {
  title: string
  description: string
  checked: boolean
  onChange(value: boolean): void
}) {
  return (
    <div className="flex items-center justify-between gap-4 border-b border-white/[0.06] px-4 py-3.5 last:border-b-0">
      <div className="min-w-0">
        <p className="text-xs font-semibold text-zinc-100">{title}</p>
        <p className="mt-0.5 text-[11px] text-zinc-500">{description}</p>
      </div>
      <MacSwitch label={title} checked={checked} onChange={onChange} />
    </div>
  )
}

export default function SettingsModal({
  settings,
  appVersion,
  initialTab = 'general',
  friendsCount = 0,
  javaProgress,
  availableUpdate = null,
  updatingLauncher = false,
  updaterProgress = null,
  updateError = null,
  homeBackgrounds = [],
  onHomeBackgroundsChange,
  onInstallUpdate,
  onOpenPerformance,
  onOpenFriends,
  onUpdateFound,
  onPreviewChange,
  onSave,
  onClose,
}: SettingsModalProps) {
  const [tab, setTab] = useState<(typeof TABS)[number]['id']>(initialTab)
  const [draft, setDraft] = useState<LauncherSettings>(settings)
  const [bgList, setBgList] = useState<HomeBackgroundItem[]>(homeBackgrounds)
  const [bgBusy, setBgBusy] = useState(false)
  const [bgError, setBgError] = useState('')
  const [maxRamGb, setMaxRamGb] = useState(12)
  const [totalSystemGb, setTotalSystemGb] = useState(16)
  const [checkingUpdate, setCheckingUpdate] = useState(false)
  const [updateCheckMsg, setUpdateCheckMsg] = useState('')
  const [updateCheckError, setUpdateCheckError] = useState('')
  const [cfKeyConfigured, setCfKeyConfigured] = useState(false)
  const [cfKeyInput, setCfKeyInput] = useState('')
  const [cfStatus, setCfStatus] = useState('')
  const [javaReport, setJavaReport] = useState<JavaStatusReport | null>(null)
  const [scanningJava, setScanningJava] = useState(false)
  const [installingJavaMajor, setInstallingJavaMajor] = useState<number | null>(null)
  const [javaActionMsg, setJavaActionMsg] = useState('')
  const reduced = useMotionPreference()
  const { isEn, t } = useI18n()

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  useEffect(() => {
    if (!isTauriRuntime()) return
    tauriApi.performance
      .overview(null)
      .then((ov) => {
        const safeGb = Math.max(2, Math.floor(ov.hardware.maxSafeMb / 1024))
        setTotalSystemGb(Math.round(ov.hardware.totalGb))
        setMaxRamGb(Math.min(32, safeGb))
      })
      .catch(() => {
        tauriApi
          .systemMemoryGb()
          .then((gb) => {
            setTotalSystemGb(gb)
            setMaxRamGb(Math.max(2, Math.min(32, Math.floor(gb * 0.75))))
          })
          .catch(() => {})
      })
    tauriApi.curseforge
      .hasApiKey()
      .then(setCfKeyConfigured)
      .catch(() => {})
    void scanJava()
  }, [])

  const handleCheckUpdateManual = async () => {
    if (!isTauriRuntime() || checkingUpdate) return
    setCheckingUpdate(true)
    setUpdateCheckMsg('')
    setUpdateCheckError('')
    try {
      const info = await tauriApi.updater.check(true)
      if (info.available && info.version) {
        setUpdateCheckMsg(
          t(
            `Nueva versión v${info.version} disponible lista para actualizar aquí mismo.`,
            `New version v${info.version} available — ready to update right here.`,
          ),
        )
        onUpdateFound?.(info)
      } else if (info.error) {
        setUpdateCheckError(info.error)
      } else {
        setUpdateCheckMsg(
          t(
            `ViscoSquad v${info.currentVersion} está actualizado.`,
            `ViscoSquad v${info.currentVersion} is up to date.`,
          ),
        )
      }
    } catch (err) {
      setUpdateCheckError(formatError(err))
    } finally {
      setCheckingUpdate(false)
    }
  }

  const scanJava = async () => {
    if (!isTauriRuntime()) return
    setScanningJava(true)
    try {
      const report = await tauriApi.java.detect()
      setJavaReport(report)
    } catch {
      // ignorar
    } finally {
      setScanningJava(false)
    }
  }

  const installJavaFromSettings = async (major: 8 | 17 | 21 | 25) => {
    if (!isTauriRuntime() || installingJavaMajor !== null) return
    setInstallingJavaMajor(major)
    setJavaActionMsg('')
    try {
      const installed = await tauriApi.java.install(major)
      setJavaActionMsg(
        t(
          `Java ${installed.majorVersion} instalado y listo automáticamente.`,
          `Java ${installed.majorVersion} installed and ready automatically.`,
        ),
      )
      await scanJava()
    } catch (err) {
      setJavaActionMsg(formatError(err))
    } finally {
      setInstallingJavaMajor(null)
    }
  }

  const update = <K extends keyof LauncherSettings>(key: K, value: LauncherSettings[K]) => {
    const next = { ...draft, [key]: value }
    setDraft(next)
    onPreviewChange?.(next)
  }

  const browseJava = async () => {
    if (!isTauriRuntime()) return
    try {
      const selected = await open({
        multiple: false,
        title: t('Seleccionar ejecutable Java', 'Select Java executable'),
        filters: [{ name: t('Ejecutable Java', 'Java executable'), extensions: ['exe', 'bin', '*'] }],
      })
      if (typeof selected === 'string') {
        update('javaPath', selected)
      }
    } catch (err) {
      setJavaActionMsg(formatError(err))
    }
  }

  const handleAddHomeBackground = async () => {
    if (!isTauriRuntime() || bgBusy) return
    let selected: string | string[] | null = null
    try {
      selected = await open({
        multiple: false,
        title: t(
          'Subir fondo de inicio (.mp4, .webm, .gif, .png, .jpg, .webp)',
          'Upload Home background (.mp4, .webm, .gif, .png, .jpg, .webp)',
        ),
        filters: [
          {
            name: t('Video o Imagen', 'Video or Image'),
            extensions: ['mp4', 'webm', 'gif', 'webp', 'png', 'jpg', 'jpeg'],
          },
        ],
      })
    } catch (err) {
      setBgError(formatError(err))
      return
    }
    if (typeof selected !== 'string') return

    setBgBusy(true)
    setBgError('')
    try {
      const added = await tauriApi.backgrounds.add(selected)
      const nextList = [added, ...bgList.filter((b) => b.fileName !== added.fileName)]
      setBgList(nextList)
      onHomeBackgroundsChange?.(nextList)
      update('activeHomeBackground', added.fileName)
    } catch (err) {
      setBgError(formatError(err))
    } finally {
      setBgBusy(false)
    }
  }

  const handleDeleteHomeBackground = async (fileName: string) => {
    if (!isTauriRuntime() || bgBusy) return
    setBgBusy(true)
    setBgError('')
    try {
      const updated = await tauriApi.backgrounds.delete(fileName)
      setBgList(updated)
      onHomeBackgroundsChange?.(updated)
      if (draft.activeHomeBackground === fileName) {
        update('activeHomeBackground', null)
      }
    } catch (err) {
      setBgError(formatError(err))
    } finally {
      setBgBusy(false)
    }
  }

  const sliderPercent =
    ((Math.min(draft.memoryGb, maxRamGb) - 2) / Math.max(1, maxRamGb - 2)) * 100

  const currentTabMeta = TABS.find((item) => item.id === tab)

  const updaterStageLabel = (() => {
    switch (updaterProgress?.stage) {
      case 'checking':
        return t('Comprobando actualización...', 'Checking update...')
      case 'downloading':
        return t('Descargando paquete...', 'Downloading update...')
      case 'verifying':
        return t('Verificando firma SHA-256...', 'Verifying SHA-256...')
      case 'installing':
        return t('Aplicando actualización...', 'Installing update...')
      case 'restarting':
        return t('Reiniciando ViscoSquad...', 'Restarting ViscoSquad...')
      default:
        return t('Preparando actualización...', 'Preparing update...')
    }
  })()

  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: reduced ? 0 : 0.2, ease: [0.16, 1, 0.3, 1] }}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4 backdrop-blur-md select-none"
      role="dialog"
      aria-modal="true"
      aria-label={t('Ajustes', 'Settings')}
    >
      <motion.form
        variants={reduced ? reducedVariants : modalVariants}
        initial="hidden"
        animate="visible"
        exit="exit"
        onSubmit={(e) => {
          e.preventDefault()
          onSave(draft)
        }}
        className="flex h-[590px] max-h-[88vh] w-full max-w-4xl overflow-hidden rounded-2xl border border-white/[0.12] bg-[#0F131B]/95 text-zinc-100 shadow-[0_32px_90px_-18px_rgba(0,0,0,0.92)] backdrop-blur-2xl"
      >
        {/* Menú izquierdo */}
        <aside className="flex w-56 shrink-0 flex-col justify-between border-r border-white/[0.08] bg-[#0F1218] p-4">
          <div className="overflow-y-auto">
            <h2 className="mb-3 px-2 text-base font-bold text-white">{t('Ajustes', 'Settings')}</h2>
            <LayoutGroup id="settings-nav">
              <nav className="space-y-0.5">
                {TABS.map(({ id, es, en, icon: Icon }) => {
                  const active = tab === id
                  return (
                    <button
                      key={id}
                      type="button"
                      onClick={() => setTab(id)}
                      className={`relative flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-xs font-medium transition ${
                        active ? 'orbit-accent-text' : 'text-zinc-400 hover:bg-[#181C25] hover:text-zinc-200'
                      }`}
                    >
                      {active && (
                        <motion.span
                          layoutId="settingsActivePill"
                          transition={reduced ? { duration: 0 } : appleSpring}
                          className="orbit-accent-soft absolute inset-0 rounded-xl"
                        />
                      )}
                      <Icon size={14} className="relative z-10 shrink-0" />
                      <span className="relative z-10 truncate">{t(es, en)}</span>
                    </button>
                  )
                })}
              </nav>
            </LayoutGroup>
          </div>

          <div className="border-t border-white/[0.08] px-2 pt-3 text-[11px] text-zinc-500">
            <div className="flex items-center gap-2">
              <OrbynLogo size={16} className="shrink-0 opacity-90" />
              <p className="font-medium text-zinc-300">ViscoSquad {appVersion}</p>
            </div>
            <p className="mt-0.5 text-[10px] text-zinc-500">orblrch.lat · Rust / Tauri v2</p>
          </div>
        </aside>

        {/* Panel derecho */}
        <div className="flex min-w-0 flex-1 flex-col">
          <div className="flex items-start justify-between px-6 pt-5">
            <div>
              <h3 className="text-base font-bold text-white">
                {currentTabMeta ? t(currentTabMeta.es, currentTabMeta.en) : ''}
              </h3>
              <p className="mt-0.5 text-xs text-zinc-400">
                {tab === 'general' &&
                  t(
                    'Ajustes y preferencias generales de la aplicación',
                    'General application settings and preferences',
                  )}
                {tab === 'appearance' &&
                  t('Personaliza el aspecto de tu aplicación', 'Customize the look of your launcher')}
                {tab === 'friends' &&
                  t('Opciones del panel de amigos', 'Friends panel options')}
                {tab === 'java' &&
                  t(
                    'Ejecutable Java y memoria RAM para Minecraft',
                    'Java runtime and RAM memory for Minecraft',
                  )}
                {tab === 'storage' &&
                  t(
                    'Ve dónde se usa el espacio en disco y elimina instancias o archivos compartidos',
                    'See where disk space is used and remove instances or shared files',
                  )}
                {tab === 'defaults' &&
                  t(
                    'Valores predeterminados y configuración OAuth',
                    'Default options and OAuth / CurseForge configuration',
                  )}
                {tab === 'privacy' &&
                  t('Seguridad de tokens y control de datos', 'Token security and data control')}
                {tab === 'notifications' &&
                  t(
                    'Alertas de descargas, instalaciones y crashes',
                    'Alerts for downloads, installations, and crashes',
                  )}
                {tab === 'about' && t('Información de ViscoSquad', 'About ViscoSquad')}
              </p>
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label={t('Cerrar ajustes', 'Close settings')}
              className="flex h-8 w-8 items-center justify-center rounded-xl border border-white/[0.08] bg-[#181C25] text-zinc-400 transition hover:border-[#0EA5E9] hover:text-white"
            >
              <X size={15} />
            </button>
          </div>

          <div className="flex-1 space-y-5 overflow-y-auto px-6 py-5">
            {tab === 'general' && (
              <>
                <div>
                  <p className="mb-2 text-xs font-bold text-zinc-200">{t('Idioma', 'Language')}</p>
                  <div className="flex items-center justify-between gap-4 rounded-xl border border-white/[0.08] bg-[#181C25] px-4 py-3">
                    <div>
                      <p className="text-xs font-semibold text-white">{t('Idioma', 'Language')}</p>
                      <p className="text-[11px] text-zinc-500">
                        {t(
                          'Elige tu idioma preferido (se aplica al instante)',
                          'Choose your preferred language (applies live)',
                        )}
                      </p>
                    </div>
                    <select
                      value={draft.language}
                      onChange={(e) => update('language', e.target.value as 'es' | 'en')}
                      aria-label={t('Idioma', 'Language')}
                      className="sk-input w-44 py-2 text-xs"
                    >
                      <option value="es">Español</option>
                      <option value="en">English</option>
                    </select>
                  </div>
                </div>

                <div>
                  <p className="mb-2 text-xs font-bold text-zinc-200">
                    {t('Actualizaciones', 'Updates')}
                  </p>
                  <div className="space-y-3 rounded-xl border border-white/[0.08] bg-[#12161F] p-4">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div>
                        <div className="flex items-center gap-2">
                          <p className="text-xs font-semibold text-white">
                            {t('Actualizador automático de ViscoSquad', 'ViscoSquad Auto-Updater')}
                          </p>
                          <span className="rounded-md border border-white/[0.08] bg-[#0B0D11] px-1.5 py-0.5 font-mono text-[10px] text-zinc-300">
                            v{appVersion}
                          </span>
                        </div>
                        <p className="mt-0.5 text-[11px] text-zinc-500">
                          {t(
                            'Desactivado en esta edición local. El catálogo comunitario se sincroniza por separado.',
                            'Disabled in this local edition. The community catalog syncs separately.',
                          )}
                        </p>
                      </div>
                      <button
                        type="button"
                        disabled={checkingUpdate || updatingLauncher}
                        onClick={() => void handleCheckUpdateManual()}
                        className="inline-flex items-center gap-1.5 rounded-xl bg-white px-3.5 py-2 text-xs font-semibold text-[#090B0E] transition hover:bg-zinc-200 disabled:opacity-50"
                      >
                        {checkingUpdate ? (
                          <Loader2 size={13} className="animate-spin" />
                        ) : (
                          <RefreshCw size={13} />
                        )}
                        <span>
                          {checkingUpdate
                            ? t('Comprobando...', 'Checking...')
                            : t('Buscar actualizaciones', 'Check for updates')}
                        </span>
                      </button>
                    </div>

                    {/* Bloque interactivo de actualización directa cuando hay nueva versión */}
                    {availableUpdate?.available && availableUpdate.version && (
                      <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/[0.08] p-3.5">
                        <div className="flex flex-wrap items-center justify-between gap-3">
                          <div className="min-w-0">
                            <p className="flex items-center gap-1.5 text-xs font-bold text-white">
                              <Sparkles size={13} className="text-emerald-400" />
                              <span>
                                {t(
                                  `ViscoSquad v${availableUpdate.version} disponible`,
                                  `ViscoSquad v${availableUpdate.version} available`,
                                )}
                              </span>
                            </p>
                            <p className="mt-0.5 text-[11px] text-emerald-200/80">
                              {availableUpdate.canAutoInstall
                                ? t(
                                    'Instalación automática directa con verificación SHA-256 · sin salir del launcher',
                                    'Direct automatic install with SHA-256 verification · no browser redirect',
                                  )
                                : t(
                                    'Paquete oficial disponible para tu sistema operativo',
                                    'Official release package available for your OS',
                                  )}
                            </p>
                          </div>

                          {onInstallUpdate && (
                            <button
                              type="button"
                              disabled={updatingLauncher}
                              onClick={onInstallUpdate}
                              className="inline-flex shrink-0 items-center gap-1.5 rounded-xl bg-white px-3.5 py-2 text-xs font-bold text-[#090B0E] transition hover:bg-zinc-200 disabled:opacity-60"
                            >
                              {updatingLauncher ? (
                                <Loader2 size={13} className="animate-spin" />
                              ) : (
                                <Download size={13} />
                              )}
                              <span>
                                {updatingLauncher
                                  ? t('Actualizando...', 'Updating...')
                                  : availableUpdate.canAutoInstall
                                    ? t('Actualizar ahora', 'Update now')
                                    : t('Descargar actualización', 'Download update')}
                              </span>
                            </button>
                          )}
                        </div>

                        {updatingLauncher && (
                          <div className="mt-3 space-y-1.5">
                            <div className="flex items-center justify-between text-[11px]">
                              <span className="text-zinc-200">{updaterStageLabel}</span>
                              <span className="font-mono font-bold text-emerald-400 tabular-nums">
                                {Math.round(updaterProgress?.percent ?? 0)}%
                              </span>
                            </div>
                            <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/[0.1]">
                              <div
                                className="h-full rounded-full bg-emerald-400 transition-all duration-200"
                                style={{
                                  width: `${Math.min(100, Math.max(6, updaterProgress?.percent ?? 6))}%`,
                                }}
                              />
                            </div>
                          </div>
                        )}

                        {updateError && (
                          <p className="mt-2 text-[11px] text-rose-300">{updateError}</p>
                        )}
                      </div>
                    )}

                    {updateCheckMsg && !availableUpdate?.available && (
                      <p className="flex items-center gap-1.5 text-[11px] text-[#10B981]">
                        <CheckCircle2 size={12} />
                        <span>{updateCheckMsg}</span>
                      </p>
                    )}
                    {updateCheckError && (
                      <p className="text-[11px] text-rose-300">{updateCheckError}</p>
                    )}
                  </div>
                </div>

                <div>
                  <p className="mb-2 text-xs font-bold text-zinc-200">
                    {t('Aplicación', 'Application')}
                  </p>
                  <div className="overflow-hidden rounded-xl border border-white/[0.08] bg-[#181C25]">
                    <ToggleRow
                      title={t('Abrir al iniciar el sistema', 'Launch on system startup')}
                      description={t(
                        'Abrir ViscoSquad automáticamente al encender tu ordenador',
                        'Open ViscoSquad automatically when you turn on your computer',
                      )}
                      checked={draft.launchOnStartup}
                      onChange={(v) => update('launchOnStartup', v)}
                    />
                    <ToggleRow
                      title={t('Iniciar minimizado', 'Start minimized')}
                      description={t(
                        'Abrir el launcher en segundo plano sin interrumpir',
                        'Launch in the background without interrupting',
                      )}
                      checked={draft.startMinimized}
                      onChange={(v) => update('startMinimized', v)}
                    />
                    <ToggleRow
                      title={t('Minimizar a la bandeja', 'Minimize to tray')}
                      description={t(
                        'Mantener la aplicación en la bandeja al cerrar la ventana',
                        'Keep the application in the system tray when closing the window',
                      )}
                      checked={draft.minimizeToTray}
                      onChange={(v) => update('minimizeToTray', v)}
                    />
                    <ToggleRow
                      title={t('Minimizar al iniciar', 'Minimize on game launch')}
                      description={t(
                        'Ocultar el launcher cuando se inicie una instancia de Minecraft',
                        'Hide the launcher when a Minecraft instance starts',
                      )}
                      checked={draft.minimizeOnLaunch}
                      onChange={(v) => update('minimizeOnLaunch', v)}
                    />
                  </div>
                </div>
              </>
            )}

            {tab === 'appearance' && (
              <>
                {/* Fondos de Inicio (Home) — biblioteca local de videos MP4/WebM, GIFs e imágenes */}
                <div className="space-y-3 rounded-2xl border border-white/[0.08] bg-[#141821]/90 p-4">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <p className="text-xs font-bold text-white">
                        {t('Fondos de Inicio (Home)', 'Home Backgrounds')}
                      </p>
                      <p className="mt-0.5 text-[11px] text-zinc-400">
                        {t(
                          'Sube videos (.mp4 / .webm), GIFs o imágenes locales como respaldo global para la vista Hero.',
                          'Upload local videos (.mp4 / .webm), GIFs, or images as a global Hero fallback.',
                        )}
                      </p>
                    </div>
                    <button
                      type="button"
                      disabled={bgBusy}
                      onClick={() => void handleAddHomeBackground()}
                      className="inline-flex items-center gap-1.5 rounded-xl border border-white/15 bg-white px-3.5 py-2 text-[11.5px] font-bold text-[#090B0E] transition active:scale-95 hover:bg-zinc-200 disabled:opacity-50"
                    >
                      {bgBusy ? (
                        <Loader2 size={13} className="animate-spin" />
                      ) : (
                        <ImagePlus size={13} />
                      )}
                      <span>{t('+ Subir fondos (.mp4 / img)', '+ Upload media (.mp4 / img)')}</span>
                    </button>
                  </div>

                  {bgError && (
                    <p className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-[11px] text-rose-300">
                      {bgError}
                    </p>
                  )}

                  <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
                    {/* Tarjeta automática por instancia */}
                    <button
                      type="button"
                      onClick={() => update('activeHomeBackground', null)}
                      className={`group relative flex h-24 flex-col justify-between overflow-hidden rounded-xl border p-2.5 text-left transition active:scale-[0.98] ${
                        !draft.activeHomeBackground
                          ? 'border-white/70 bg-gradient-to-br from-sky-500/20 via-[#111521] to-emerald-500/20 shadow-[0_0_24px_-10px_rgba(255,255,255,0.5)]'
                          : 'border-white/[0.08] bg-[#0C0F16] hover:border-white/25'
                      }`}
                    >
                      <span className="self-end rounded-md border border-white/15 bg-black/55 px-1.5 py-0.5 font-mono text-[9px] font-bold uppercase text-zinc-200">
                        AUTO
                      </span>
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate text-[11px] font-semibold text-white">
                          {t('Portada por instancia', 'Per-instance cover')}
                        </span>
                        {!draft.activeHomeBackground && (
                          <span className="shrink-0 rounded-full bg-emerald-500/25 px-1.5 py-0.5 text-[9.5px] font-bold text-emerald-300">
                            {t('Activo', 'Active')}
                          </span>
                        )}
                      </div>
                    </button>

                    {bgList.map((bg) => {
                      const active = draft.activeHomeBackground === bg.fileName
                      const assetUrl = toAssetUrl(bg.filePath)
                      return (
                        <div
                          key={bg.id}
                          className={`group relative h-24 overflow-hidden rounded-xl border transition ${
                            active
                              ? 'border-white/75 shadow-[0_0_26px_-10px_rgba(255,255,255,0.55)]'
                              : 'border-white/[0.08] hover:border-white/25'
                          }`}
                        >
                          <button
                            type="button"
                            onClick={() =>
                              update('activeHomeBackground', active ? null : bg.fileName)
                            }
                            className="relative h-full w-full text-left"
                          >
                            {assetUrl ? (
                              bg.mediaType === 'video' ? (
                                <video
                                  src={assetUrl}
                                  muted
                                  playsInline
                                  preload="metadata"
                                  className="h-full w-full object-cover opacity-80 transition duration-300 group-hover:scale-105 group-hover:opacity-100"
                                />
                              ) : (
                                <img
                                  src={assetUrl}
                                  alt={bg.name}
                                  className="h-full w-full object-cover opacity-80 transition duration-300 group-hover:scale-105 group-hover:opacity-100"
                                />
                              )
                            ) : (
                              <div className="flex h-full w-full items-center justify-center bg-[#0C0F16] text-zinc-600">
                                <Film size={18} />
                              </div>
                            )}
                            <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/85 via-black/20 to-transparent" />
                            <span className="absolute right-2 top-2 rounded-md border border-white/15 bg-black/70 px-1.5 py-0.5 font-mono text-[9px] font-bold uppercase text-white backdrop-blur-md">
                              {bg.mediaType === 'video'
                                ? 'MP4'
                                : bg.mediaType === 'gif'
                                  ? 'GIF'
                                  : 'IMG'}
                            </span>
                            <div className="absolute inset-x-2 bottom-2 flex items-center justify-between gap-1.5">
                              <span className="truncate text-[11px] font-semibold text-white">
                                {bg.name}
                              </span>
                              <span
                                className={`shrink-0 font-mono text-[9.5px] font-semibold ${
                                  active ? 'text-emerald-300' : 'text-zinc-400'
                                }`}
                              >
                                {active ? t('Activo', 'Active') : formatBgSize(bg.sizeBytes)}
                              </span>
                            </div>
                          </button>

                          <button
                            type="button"
                            disabled={bgBusy}
                            onClick={() => void handleDeleteHomeBackground(bg.fileName)}
                            title={t('Eliminar fondo', 'Delete background')}
                            className="absolute left-2 top-2 flex h-6 w-6 items-center justify-center rounded-lg border border-white/15 bg-black/75 text-zinc-300 opacity-0 backdrop-blur-md transition hover:bg-rose-600 hover:text-white group-hover:opacity-100"
                          >
                            <Trash2 size={11} />
                          </button>
                        </div>
                      )
                    })}
                  </div>
                </div>

                {/* Tema */}
                <div className="rounded-xl border border-white/[0.08] bg-[#181C25] p-4">
                  <div className="flex flex-wrap items-center justify-between gap-4">
                    <div>
                      <p className="text-xs font-semibold text-white">{t('Tema', 'Theme')}</p>
                      <p className="text-[11px] text-zinc-500">
                        {t('Elige la superficie preferida', 'Choose your preferred surface')}
                      </p>
                    </div>
                    <div className="flex gap-2">
                      {(
                        [
                          ['system', 'Sistema', 'System', 'bg-gradient-to-br from-zinc-200 to-[#0F1218]'],
                          ['light', 'Claro', 'Light', 'bg-zinc-200'],
                          ['dark', 'Oscuro', 'Dark', 'bg-[#0F1218]'],
                          ['oled', 'OLED', 'OLED', 'bg-black'],
                        ] as const
                      ).map(([id, labelEs, labelEn, swatch]) => (
                        <button
                          key={id}
                          type="button"
                          onClick={() => update('theme', id)}
                          className="flex flex-col items-center gap-1"
                        >
                          <span
                            className={`h-11 w-16 rounded-lg border-2 transition ${swatch} ${
                              draft.theme === id ? 'orbit-accent-border' : 'border-white/[0.08]'
                            }`}
                          />
                          <span
                            className={`text-[10px] ${
                              draft.theme === id ? 'font-semibold text-white' : 'text-zinc-500'
                            }`}
                          >
                            {t(labelEs, labelEn)}
                          </span>
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Acento */}
                  <div className="mt-4 flex flex-wrap items-center justify-between gap-4 border-t border-white/[0.08] pt-4">
                    <div>
                      <p className="text-xs font-semibold text-white">
                        {t('Color de acento', 'Accent color')}
                      </p>
                      <p className="text-[11px] text-zinc-500">
                        {t(
                          'Afecta botones, navegación y resaltados',
                          'Affects buttons, navigation, and highlights',
                        )}
                      </p>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      {ACCENTS.map((hex) => (
                        <button
                          key={hex}
                          type="button"
                          onClick={() => update('accent', hex)}
                          style={{ backgroundColor: hex }}
                          aria-label={`${t('Color', 'Color')} ${hex}`}
                          className={`h-6 w-6 rounded-full transition ${
                            draft.accent === hex
                              ? 'scale-110 ring-2 ring-white ring-offset-2 ring-offset-[#181C25]'
                              : 'opacity-80 hover:opacity-100'
                          }`}
                        />
                      ))}
                    </div>
                  </div>
                </div>

                {/* Densidad y animaciones */}
                <label className="block rounded-xl border border-white/[0.08] bg-[#181C25] p-4 text-xs">
                  {t('Modo de fondo', 'Background mode')}
                  <select
                    className="mt-2 w-full rounded-lg bg-[#0B0D11] p-2 text-white"
                    value={draft.backgroundMode}
                    onChange={(event) => update('backgroundMode', event.target.value as LauncherSettings['backgroundMode'])}
                  >
                    <option value="fluid">{t('Fluido (auto-pausa al jugar)', 'Fluid (auto-pause while playing)')}</option>
                    <option value="static">{t('Estático HD (sin animación continua)', 'Static HD (no continuous animation)')}</option>
                    <option value="auto">{t('Automático (estático con batería)', 'Automatic (static on battery)')}</option>
                  </select>
                </label>
                <div className="overflow-hidden rounded-xl border border-white/[0.08] bg-[#181C25]">
                  <ToggleRow
                    title={t('Interfaz compacta', 'Compact density')}
                    description={t(
                      'Reduce el espaciado interno en todas las vistas',
                      'Reduces inner padding across all views',
                    )}
                    checked={draft.compact}
                    onChange={(v) => update('compact', v)}
                  />
                  <ToggleRow
                    title={t('Animaciones fluidas y portadas en movimiento', 'Smooth motion & animated covers')}
                    description={t(
                      'Física de resortes estilo Apple, efecto Ken Burns y pausa automática al jugar o minimizar',
                      'Apple-style spring physics, Ken Burns effect, and auto-pause while playing or minimized',
                    )}
                    checked={draft.motion}
                    onChange={(v) => update('motion', v)}
                  />
                </div>
              </>
            )}

            {tab === 'java' && (
              <div className="space-y-4">
                {/* Detección e instalación automática de Java */}
                <div className="space-y-3 rounded-xl border border-white/[0.08] bg-[#181C25] p-5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <p className="text-xs font-semibold text-white">
                        {t('Runtimes de Java detectados', 'Detected Java Runtimes')}
                      </p>
                      <p className="text-[11px] text-zinc-500">
                        {t(
                          'ViscoSquad selecciona automáticamente la versión correcta de Java para cada Minecraft',
                          'ViscoSquad automatically selects the right Java version for each Minecraft version',
                        )}
                      </p>
                    </div>
                    <button
                      type="button"
                      disabled={scanningJava}
                      onClick={() => void scanJava()}
                      className="sk-btn-secondary py-1.5"
                    >
                      <RefreshCw size={12} className={scanningJava ? 'animate-spin' : ''} />
                      <span>{t('Detectar', 'Detect')}</span>
                    </button>
                  </div>

                  {javaReport ? (
                    javaReport.installations.length > 0 ? (
                      <div className="space-y-1.5">
                        {javaReport.installations.map((j) => (
                          <div
                            key={j.path}
                            className="flex items-center justify-between gap-2 rounded-lg border border-white/[0.08] bg-[#0F1218] px-3 py-2 text-xs"
                          >
                            <span className="flex items-center gap-2 font-semibold text-zinc-100">
                              <CheckCircle2 size={13} className="text-emerald-400" />
                              {j.label}
                            </span>
                            <span className="max-w-[260px] truncate font-mono text-[10px] text-zinc-500">
                              {j.path}
                            </span>
                          </div>
                        ))}
                      </div>
                    ) : (
                      <div className="flex items-center gap-2.5 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2.5 text-xs text-amber-200">
                        <AlertTriangle size={14} className="shrink-0 text-amber-400" />
                        <span>
                          {t(
                            'No se encontró Java instalado. Instálalo en 1 clic abajo.',
                            'No Java installation found. Install it in 1 click below.',
                          )}
                        </span>
                      </div>
                    )
                  ) : null}

                  {installingJavaMajor !== null && javaProgress && (
                    <div className="space-y-1.5 rounded-lg border border-[#0EA5E9]/40 bg-[#0F1218] p-3">
                      <div className="flex items-center justify-between text-[11px]">
                        <span className="text-zinc-300">{javaProgress.phase}</span>
                        <span className="orbit-accent-text font-bold tabular-nums">
                          {javaProgress.percent}%
                        </span>
                      </div>
                      <div className="h-1.5 w-full overflow-hidden rounded-full bg-[#1E2330]">
                        <div
                          className="orbit-accent-bg h-full rounded-full transition-all"
                          style={{ width: `${javaProgress.percent}%` }}
                        />
                      </div>
                    </div>
                  )}

                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    {[
                      {
                        major: 25 as const,
                        label: 'Java 25 (MC 26.1+)',
                        installed: !!javaReport?.hasJava25,
                      },
                      {
                        major: 21 as const,
                        label: 'Java 21 (MC 1.20.5–1.21)',
                        installed: !!javaReport?.hasJava21,
                      },
                      {
                        major: 17 as const,
                        label: 'Java 17 (MC 1.17–1.20.4)',
                        installed: !!javaReport?.hasJava17,
                      },
                      {
                        major: 8 as const,
                        label: t('Java 8 (MC 1.16.5 o inferior)', 'Java 8 (MC 1.16.5 or lower)'),
                        installed: !!javaReport?.hasJava8,
                      },
                    ].map((item) => (
                      <button
                        key={item.major}
                        type="button"
                        disabled={installingJavaMajor !== null}
                        onClick={() => void installJavaFromSettings(item.major)}
                        className={`${item.installed ? 'sk-btn-secondary' : 'sk-btn-primary'} justify-between py-2`}
                      >
                        <span className="flex items-center gap-2">
                          {installingJavaMajor === item.major ? (
                            <Loader2 size={13} className="animate-spin" />
                          ) : item.installed ? (
                            <CheckCircle2 size={13} className="text-emerald-400" />
                          ) : (
                            <Download size={13} />
                          )}
                          <span>{item.label}</span>
                        </span>
                        <span className="text-[10px] opacity-75">
                          {item.installed ? t('Reinstalar', 'Reinstall') : t('Instalar', 'Install')}
                        </span>
                      </button>
                    ))}
                  </div>

                  {javaActionMsg && <p className="text-[11px] text-sky-300">{javaActionMsg}</p>}
                </div>

                <div className="space-y-4 rounded-xl border border-white/[0.08] bg-[#181C25] p-5">
                  <div>
                    <label className="mb-1.5 block text-xs font-semibold text-zinc-200">
                      {t(
                        'Ruta manual del ejecutable Java (opcional)',
                        'Manual Java executable path (optional)',
                      )}
                    </label>
                    <div className="flex gap-2">
                      <input
                        value={draft.javaPath}
                        onChange={(e) => update('javaPath', e.target.value)}
                        placeholder={t(
                          'Automático (ViscoSquad detecta el mejor Java)',
                          'Automatic (ViscoSquad picks the best Java)',
                        )}
                        className="sk-input flex-1"
                      />
                      <button
                        type="button"
                        onClick={() => void browseJava()}
                        className="sk-btn-secondary shrink-0"
                      >
                        <FolderOpen size={14} />
                        <span>{t('Buscar', 'Browse')}</span>
                      </button>
                    </div>
                    <p className="mt-1.5 text-[11px] text-zinc-500">
                      {t(
                        'Déjalo vacío para que ViscoSquad elija automáticamente entre Java 25, Java 21, Java 17 y tus instalaciones locales.',
                        'Leave blank so ViscoSquad automatically chooses between Java 25, Java 21, Java 17, and your local installations.',
                      )}
                    </p>
                  </div>

                  <div className="border-t border-white/[0.08] pt-4">
                    <div className="mb-2 flex items-end justify-between">
                      <label htmlFor="sk-ram-slider" className="text-xs font-semibold text-zinc-200">
                        {t('Memoria RAM máxima global (-Xmx)', 'Global max RAM memory (-Xmx)')}
                      </label>
                      <span className="orbit-accent-text text-sm font-bold">
                        {draft.memoryGb} GB ({draft.memoryGb * 1024} MB)
                      </span>
                    </div>
                    <input
                      id="sk-ram-slider"
                      type="range"
                      min={2}
                      max={maxRamGb}
                      step={1}
                      value={Math.min(draft.memoryGb, maxRamGb)}
                      onChange={(e) => update('memoryGb', Number(e.target.value))}
                      className="ram-slider"
                      style={{ ['--fill' as string]: `${sliderPercent}%` }}
                    />
                    <div className="mt-1.5 flex justify-between text-[11px] text-zinc-500">
                      <span>2 GB</span>
                      <span>
                        {t('Equipo:', 'System:')} {totalSystemGb} GB ·{' '}
                        {t('Límite seguro 75 %:', 'Safe 75% cap:')} {maxRamGb} GB
                      </span>
                    </div>
                  </div>
                </div>

                {/* Acceso directo al módulo externo de Rendimiento / Cohete */}
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-emerald-500/25 bg-[#12161F] p-4">
                  <div className="flex min-w-0 items-center gap-3">
                    <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-emerald-400/30 bg-emerald-500/15 text-emerald-400">
                      <Rocket size={18} />
                    </span>
                    <div className="min-w-0">
                      <p className="text-xs font-bold text-white">
                        {t('Perfiles de Rendimiento y Boost FPS', 'Performance Profiles & FPS Boost')}
                      </p>
                      <p className="mt-0.5 text-[11px] text-zinc-400">
                        {t(
                          'Ahora tienen su propia pestaña dedicada con icono de cohete en la barra lateral.',
                          'Now available in its own dedicated rocket button on the sidebar.',
                        )}
                      </p>
                    </div>
                  </div>
                  {onOpenPerformance && (
                    <button
                      type="button"
                      onClick={onOpenPerformance}
                      className="inline-flex shrink-0 items-center gap-1.5 rounded-xl bg-white px-3.5 py-2 text-xs font-bold text-[#090B0E] transition hover:bg-zinc-200"
                    >
                      <Rocket size={13} />
                      <span>{t('Abrir Boost', 'Open Boost')}</span>
                    </button>
                  )}
                </div>
              </div>
            )}

            {tab === 'storage' && <StorageSettingsPanel />}

            {tab === 'defaults' && (
              <div className="space-y-4">
                <div className="space-y-3 rounded-xl border border-white/[0.08] bg-[#181C25] p-5">
                  <div className="flex items-center justify-between">
                    <label className="text-xs font-semibold text-zinc-200">
                      {t(
                        'CurseForge API Key (incluida por defecto · opcional personalizar)',
                        'CurseForge API Key (built-in by default · optional override)',
                      )}
                    </label>
                    <span
                      className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                        cfKeyConfigured
                          ? 'bg-emerald-500/15 text-emerald-400'
                          : 'bg-zinc-800 text-zinc-400'
                      }`}
                    >
                      {cfKeyConfigured
                        ? t('Activa', 'Active')
                        : t('No configurada', 'Not configured')}
                    </span>
                  </div>
                  <div className="flex gap-2">
                    <input
                      type="password"
                      value={cfKeyInput}
                      onChange={(e) => setCfKeyInput(e.target.value)}
                      placeholder={t(
                        'Activa por defecto (pega otra clave solo si deseas reemplazarla)',
                        'Active by default (paste another key only if you want to override it)',
                      )}
                      className="sk-input flex-1 font-mono text-xs"
                    />
                    <button
                      type="button"
                      disabled={cfKeyInput.trim().length < 16}
                      onClick={() => {
                        void tauriApi.curseforge
                          .saveApiKey(cfKeyInput.trim())
                          .then(() => {
                            setCfKeyInput('')
                            setCfKeyConfigured(true)
                            setCfStatus(
                              t(
                                'API Key personalizada guardada en el llavero del sistema.',
                                'Custom API key saved to system keychain.',
                              ),
                            )
                          })
                          .catch((err) => setCfStatus(String(err)))
                      }}
                      className="sk-btn-primary shrink-0"
                    >
                      {t('Guardar clave', 'Save key')}
                    </button>
                    {cfKeyConfigured && (
                      <button
                        type="button"
                        onClick={() => {
                          void tauriApi.curseforge
                            .deleteApiKey()
                            .then(() => tauriApi.curseforge.hasApiKey())
                            .then((stillHas) => {
                              setCfKeyConfigured(stillHas)
                              setCfStatus(
                                stillHas
                                  ? t(
                                      'Clave personalizada eliminada. Usando la clave integrada.',
                                      'Custom key removed. Using the built-in key.',
                                    )
                                  : t(
                                      'API Key eliminada del llavero.',
                                      'API key removed from keychain.',
                                    ),
                              )
                            })
                            .catch((err) => setCfStatus(String(err)))
                        }}
                        className="sk-btn-secondary shrink-0 text-rose-300"
                      >
                        {t('Restablecer', 'Reset')}
                      </button>
                    )}
                  </div>
                  {cfStatus && <p className="text-[11px] text-sky-300">{cfStatus}</p>}
                  <p className="text-[11px] text-zinc-500">
                    {t(
                      'CurseForge funciona automáticamente para todos los usuarios sin configuración adicional.',
                      'CurseForge works automatically for all users with zero extra setup.',
                    )}
                  </p>
                </div>

                <div className="space-y-2 rounded-xl border border-white/[0.08] bg-[#181C25] p-5 text-xs text-zinc-400">
                  <p className="font-semibold text-white">
                    {t('Cuenta Premium de Microsoft', 'Microsoft Premium Account')}
                  </p>
                  <p className="text-[11px] leading-5 text-zinc-400">
                    {t(
                      'El inicio de sesión oficial de Minecraft se abre directamente en una ventana integrada de Microsoft, sin códigos manuales ni configuración adicional.',
                      'Official Minecraft sign-in opens directly in an integrated Microsoft window, with no manual codes or extra setup.',
                    )}
                  </p>
                </div>
              </div>
            )}

            {tab === 'friends' && (
              <div className="space-y-4">
                <div className="rounded-xl border border-white/[0.08] bg-[#141821] p-5">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <p className="text-xs font-bold text-white">
                        {isEn
                          ? `Friends Panel (${friendsCount} ${friendsCount === 1 ? 'contact' : 'contacts'})`
                          : `Panel de Amigos (${friendsCount} ${friendsCount === 1 ? 'contacto' : 'contactos'})`}
                      </p>
                      <p className="mt-1 text-[11px] leading-5 text-zinc-400">
                        {t(
                          'Verifica perfiles reales en Mojang, muestra cabezas 3D con 2ª capa, consulta en vivo el servidor donde juegan y permite unirte en 1 clic o importar su skin.',
                          'Verifies real Mojang profiles, displays 3D heads with hat layer, live-pings their server, and lets you join in 1 click or import their skin.',
                        )}
                      </p>
                    </div>
                    {onOpenFriends && (
                      <button
                        type="button"
                        onClick={() => {
                          onClose()
                          onOpenFriends()
                        }}
                        className="sk-btn-primary shrink-0"
                      >
                        <Users size={13} />
                        <span>{t('Abrir panel de Amigos', 'Open Friends Panel')}</span>
                      </button>
                    )}
                  </div>
                </div>

                <div className="rounded-xl border border-white/[0.08] bg-[#141821] p-5 text-xs leading-6 text-zinc-400">
                  <p className="font-semibold text-white">
                    {t('Códigos rápidos de invitación', 'Quick invite codes')}
                  </p>
                  <p className="mt-1 text-[11px] leading-5">
                    {isEn ? (
                      <>
                        Use the share button inside the Friends panel to copy your{' '}
                        <code className="rounded bg-[#0B0D11] px-1.5 py-0.5 text-zinc-200">
                          orbyn:YourNick@your-server.net
                        </code>{' '}
                        code and send it on Discord. Your friends can add you along with your server
                        by pasting that code directly.
                      </>
                    ) : (
                      <>
                        Usa el botón de compartir dentro del panel de Amigos para copiar tu código{' '}
                        <code className="rounded bg-[#0B0D11] px-1.5 py-0.5 text-zinc-200">
                          orbyn:TuNick@tu-servidor.net
                        </code>{' '}
                        y enviarlo por Discord. Tus amigos podrán añadirte junto a tu servidor
                        pegando ese código directamente.
                      </>
                    )}
                  </p>
                </div>
              </div>
            )}

            {tab === 'privacy' && (
              <div className="overflow-hidden rounded-xl border border-white/[0.08] bg-[#181C25]">
                <ToggleRow
                  title={t('Desactivar telemetría', 'Disable telemetry')}
                  description={t(
                    'ViscoSquad no envía analíticas ni rastrea tu actividad',
                    'ViscoSquad sends zero analytics and never tracks your activity',
                  )}
                  checked={draft.telemetryDisabled}
                  onChange={(v) => update('telemetryDisabled', v)}
                />
                <div className="px-4 py-3.5 text-xs leading-5 text-zinc-400">
                  {isEn ? (
                    <>
                      Official Microsoft tokens are encrypted exclusively in your OS native keychain
                      (<strong className="text-zinc-200">Windows Credential Manager</strong> /{' '}
                      <strong className="text-zinc-200">Linux Secret Service</strong>) from Rust and
                      are never exposed to the WebView.
                    </>
                  ) : (
                    <>
                      Los tokens oficiales de Microsoft se cifran exclusivamente en el llavero
                      nativo del sistema (
                      <strong className="text-zinc-200">Windows Credential Manager</strong> /{' '}
                      <strong className="text-zinc-200">Linux Secret Service</strong>) desde Rust y
                      jamás pasan al WebView.
                    </>
                  )}
                </div>
              </div>
            )}

            {tab === 'notifications' && (
              <div className="overflow-hidden rounded-xl border border-white/[0.08] bg-[#181C25]">
                <ToggleRow
                  title={t('Notificaciones del launcher', 'Launcher notifications')}
                  description={t(
                    'Mostrar avisos al completar descargas, instalar modpacks o detectar crashes',
                    'Show notifications when downloads finish, modpacks install, or crashes occur',
                  )}
                  checked={draft.notificationsEnabled}
                  onChange={(v) => update('notificationsEnabled', v)}
                />
              </div>
            )}

            {tab === 'about' && (
              <div className="space-y-3 rounded-xl border border-white/[0.08] bg-[#12161F] p-5 text-xs leading-6 text-zinc-400">
                <div className="flex items-center justify-between gap-3">
                  <div className="flex items-center gap-3">
                    <div className="flex h-10 w-10 items-center justify-center rounded-xl border border-white/[0.08] bg-[#0B0D11]">
                      <OrbynLogo size={22} />
                    </div>
                    <div>
                      <p className="text-sm font-bold text-white">ViscoSquad v{appVersion}</p>
                      <p className="font-mono text-[11px] text-zinc-500">Comunidad ViscoSquad · Windows</p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      if (isTauriRuntime()) {
                        void openUrl('https://github.com/Posho07208/RustCraft-Catalog').catch(() => {})
                      } else {
                        window.open('https://github.com/Posho07208/RustCraft-Catalog', '_blank', 'noopener,noreferrer')
                      }
                    }}
                    className="sk-btn-secondary py-1.5"
                  >
                    <ExternalLink size={12} />
                    <span>Catálogo</span>
                  </button>
                </div>
                <p>
                  {isEn ? (
                    <>
                      Native engine built with <strong className="text-zinc-200">Rust + Tauri v2</strong>{' '}
                      featuring SHA-1/SHA-512 verified parallel downloads, support for Vanilla,
                      Fabric, Forge, NeoForge &amp; Quilt, and direct Modrinth &amp; CurseForge
                      integration.
                    </>
                  ) : (
                    <>
                      Motor nativo escrito en <strong className="text-zinc-200">Rust + Tauri v2</strong>{' '}
                      con descarga paralela verificada SHA-1/SHA-512, soporte para Vanilla, Fabric,
                      Forge, NeoForge y Quilt, e integración directa con Modrinth y CurseForge.
                    </>
                  )}
                </p>
                <p className="text-[11px] text-zinc-500">
                  {t(
                    'ViscoSquad, basado en Orbyn. No afiliado ni respaldado por Mojang AB ni Microsoft.',
                    'ViscoSquad, based on Orbyn. Not affiliated with or endorsed by Mojang AB or Microsoft.',
                  )}
                </p>
              </div>
            )}
          </div>

          <footer className="flex items-center justify-end gap-2.5 border-t border-white/[0.08] bg-[#0F1218]/60 px-6 py-3.5">
            <button type="button" onClick={onClose} className="sk-btn-secondary">
              {t('Cancelar', 'Cancel')}
            </button>
            <button type="submit" className="sk-btn-primary px-5 py-2.5">
              <Check size={14} />
              <span>{t('Guardar cambios', 'Save changes')}</span>
            </button>
          </footer>
        </div>
      </motion.form>
    </motion.div>
  )
}
