import { useEffect, useMemo, useRef, useState } from 'react'
import { motion } from 'framer-motion'
import { open, save } from '@tauri-apps/plugin-dialog'
import Modal from './Modal'
import {
  AlertTriangle,
  ArrowLeft,
  Blocks,
  Boxes,
  Compass,
  Copy,
  Cpu,
  Database,
  Download,
  Eye,
  EyeOff,
  FolderOpen,
  Image as ImageIcon,
  ImagePlus,
  Loader2,
  Package,
  Play,
  Plus,
  RefreshCw,
  Server,
  Settings,
  Share2,
  Sparkles,
  Square,
  Terminal,
  Trash2,
} from 'lucide-react'
import { LoaderBadgeIcon } from './BrandIcons'
import CoverMedia from './CoverMedia'
import InstanceIcon from './InstanceIcon'
import InstanceDownloadTab from './InstanceDownloadTab'
import type { InstanceModalTab } from './InstanceSettingsModal'
import { useMotionPreference } from './Motion'
import { appleSpring } from '../utils/animations'
import { useI18n } from '../lib/i18n'
import {
  formatError,
  isTauriRuntime,
  tauriApi,
  type CrashDiagnostic,
  type GameLogEvent,
  type InstallProgressEvent,
  type Instance,
  type InstanceContentKind,
  type PackStatus,
  type PackAction,
  type InstalledContentItem,
} from '../lib/tauri'

type DetailTab = 'installed' | 'download' | 'console'
type ContentFilter = 'all' | InstanceContentKind

const KIND_META: Record<
  InstanceContentKind,
  {
    es: string
    en: string
    pluralEs: string
    pluralEn: string
    Icon: typeof Blocks
    tone: string
  }
> = {
  mod: {
    es: 'Mod',
    en: 'Mod',
    pluralEs: 'Mods',
    pluralEn: 'Mods',
    Icon: Blocks,
    tone: 'border-sky-400/20 bg-sky-500/10 text-sky-300',
  },
  resourcepack: {
    es: 'Texturas',
    en: 'Texture pack',
    pluralEs: 'Texturas',
    pluralEn: 'Texture packs',
    Icon: ImageIcon,
    tone: 'border-emerald-400/20 bg-emerald-500/10 text-emerald-300',
  },
  shader: {
    es: 'Shader',
    en: 'Shader',
    pluralEs: 'Shaders',
    pluralEn: 'Shaders',
    Icon: Sparkles,
    tone: 'border-violet-400/20 bg-violet-500/10 text-violet-300',
  },
  datapack: {
    es: 'Data pack',
    en: 'Data pack',
    pluralEs: 'Data packs',
    pluralEn: 'Data packs',
    Icon: Database,
    tone: 'border-amber-400/20 bg-amber-500/10 text-amber-300',
  },
}

const CONTENT_FILTERS: { id: ContentFilter; es: string; en: string }[] = [
  { id: 'all', es: 'Todo', en: 'All' },
  { id: 'mod', es: 'Mods', en: 'Mods' },
  { id: 'resourcepack', es: 'Texturas', en: 'Resource packs' },
  { id: 'shader', es: 'Shaders', en: 'Shaders' },
  { id: 'datapack', es: 'Data packs', en: 'Data packs' },
]

function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`
  return `${bytes} B`
}

export interface InstanceDetailPageProps {
  instance: Instance
  installs: Record<string, InstallProgressEvent>
  runningIds: string[]
  launchingIds: string[]
  logs: GameLogEvent[]
  crash: CrashDiagnostic | null
  globalMemoryGb: number
  javaPath: string
  animationsPaused?: boolean
  onBack(): void
  onPlay(instance: Instance): void
  onStop(instanceId: string): void
  onInstallInstance(instance: Instance): void
  onOpenFolder(instanceId: string): void
  onOpenSettings(instance: Instance, tab?: InstanceModalTab): void
  onOpenServers(instance: Instance): void
  onInstanceChanged(): void
  onModpackCreated(created: Instance): void
  onClearLogs(instanceId: string): void
  onNotify(message: string): void
}

export default function InstanceDetailPage({
  instance,
  installs,
  runningIds,
  launchingIds,
  logs,
  crash,
  globalMemoryGb,
  javaPath,
  animationsPaused = false,
  onBack,
  onPlay,
  onStop,
  onInstallInstance,
  onOpenFolder,
  onOpenSettings,
  onOpenServers,
  onInstanceChanged,
  onModpackCreated,
  onClearLogs,
  onNotify,
}: InstanceDetailPageProps) {
  const { t } = useI18n()
  const reduced = useMotionPreference()

  const [tab, setTab] = useState<DetailTab>('installed')
  const [downloadVisited, setDownloadVisited] = useState(false)
  const [refreshTick, setRefreshTick] = useState(0)

  const [content, setContent] = useState<InstalledContentItem[]>([])
  const contentRef = useRef<InstalledContentItem[]>([])
  contentRef.current = content
  const [contentLoading, setContentLoading] = useState(true)
  const [contentError, setContentError] = useState('')
  const [contentFilter, setContentFilter] = useState<ContentFilter>('all')
  const [busyKey, setBusyKey] = useState<string | null>(null)
  const [confirmKey, setConfirmKey] = useState<string | null>(null)

  const [changingCover, setChangingCover] = useState(false)
  const [sharing, setSharing] = useState(false)
  const [publish, setPublish] = useState(false)
  const [pack, setPack] = useState<PackStatus>()
  const [packBusy, setPackBusy] = useState(false)
  const [packError, setPackError] = useState('')
  const [confirmUnlink, setConfirmUnlink] = useState(false)
  const consoleEndRef = useRef<HTMLDivElement>(null)

  const progress = installs[instance.id]
  const isInstalling = progress?.status === 'queued' || progress?.status === 'installing'
  const hasInstallError = progress?.status === 'error'
  const isRunning = runningIds.includes(instance.id)
  const isLaunching = launchingIds.includes(instance.id)

  const ramGb = (instance.memoryMb ?? globalMemoryGb * 1024) / 1024
  const ramLabel = Number.isInteger(ramGb) ? `${ramGb} GB` : `${ramGb.toFixed(1)} GB`

  const installedTabActive = tab === 'installed'

  useEffect(() => {
    let cancelled = false
    const run = async () => {
      if (!isTauriRuntime()) {
        setContent([])
        setContentLoading(false)
        return
      }
      if (contentRef.current.length === 0) setContentLoading(true)
      setContentError('')
      try {
        const items = await tauriApi.content.listInstalled(instance.id)
        if (!cancelled) setContent(items)
      } catch (err) {
        if (!cancelled) setContentError(formatError(err))
      } finally {
        if (!cancelled) setContentLoading(false)
      }
    }
    void run()
    return () => {
      cancelled = true
    }
  }, [instance.id, refreshTick, installedTabActive, isInstalling])

  useEffect(() => {
    if (!isTauriRuntime()) return
    let alive = true
    void tauriApi.content.packStatus(instance.id).then(status => {
      if (alive) setPack(status)
    }).catch(() => {})
    return () => { alive = false }
  }, [instance, refreshTick, isInstalling])

  const packLocked = packBusy || isInstalling || isRunning || isLaunching || !!busyKey
  const managePack = async (action: PackAction) => {
    setPackBusy(true)
    setPackError('')
    setConfirmUnlink(false)
    try {
      let destination: string | undefined
      if (action === 'zip' || action === 'mrpack' || action === 'publish') {
        const ext = action === 'zip' ? 'zip' : 'mrpack'
        const path = await save({
          defaultPath: `${instance.name.replace(/[<>:"/\\|?*]/g, '_')}.${ext}`,
          filters: [{ name: `Modpack .${ext}`, extensions: [ext] }],
        })
        if (!path) return
        destination = path
      }
      const changed = await tauriApi.content.packAction(instance.id, action, destination)
      if (destination) {
        setSharing(false)
        onNotify(`${t('Modpack guardado en', 'Modpack saved to')} ${destination}`)
      } else if (action === 'viscoland') {
        onNotify(t('Seguimiento de Viscoland activado.', 'Viscoland tracking enabled.'))
      } else if (action === 'sync') {
        onNotify(changed ? t('Modpack actualizado.', 'Modpack updated.') : t('Ya estás al día.', 'Already up to date.'))
      }
      setRefreshTick(n => n + 1)
    } catch (err) {
      setPackError(formatError(err))
    } finally {
      setPackBusy(false)
    }
  }

  const counts = useMemo(
    () => ({
      all: content.length,
      mod: content.filter((item) => item.kind === 'mod').length,
      resourcepack: content.filter((item) => item.kind === 'resourcepack').length,
      shader: content.filter((item) => item.kind === 'shader').length,
      datapack: content.filter((item) => item.kind === 'datapack').length,
    }),
    [content],
  )

  const filteredContent = useMemo(
    () => (contentFilter === 'all' ? content : content.filter((item) => item.kind === contentFilter)),
    [content, contentFilter],
  )

  const instanceLogs = useMemo(
    () => logs.filter((entry) => entry.instanceId === instance.id),
    [logs, instance.id],
  )
  const instanceCrash = crash && crash.instanceId === instance.id ? crash : null

  useEffect(() => {
    if (tab === 'console') {
      consoleEndRef.current?.scrollIntoView({ block: 'end' })
    }
  }, [tab, instanceLogs.length])

  useEffect(() => {
    setConfirmKey(null)
  }, [tab, contentFilter])

  const openDownload = () => {
    setDownloadVisited(true)
    setTab('download')
  }

  const handleChangeCover = async () => {
    if (!isTauriRuntime() || changingCover) return
    try {
      const selected = await open({
        multiple: false,
        title: t(
          'Seleccionar portada para la instancia (imagen, GIF o video)',
          'Select cover for the instance (image, GIF, or video)',
        ),
        filters: [
          {
            name: t('Portada', 'Cover'),
            extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'mp4', 'webm'],
          },
        ],
      })
      if (typeof selected !== 'string') return
      setChangingCover(true)
      await tauriApi.instances.setCustomCover(instance.id, selected)
      onInstanceChanged()
      onNotify(t('Portada de la instancia actualizada.', 'Instance cover updated.'))
    } catch (err) {
      onNotify(formatError(err))
    } finally {
      setChangingCover(false)
    }
  }

  const handleShare = async () => {
    const lines = [
      `${instance.name} — ViscoSquad`,
      `Minecraft ${instance.version} · ${instance.loader}${
        instance.loader !== 'Vanilla' && instance.loaderVersion ? ` ${instance.loaderVersion}` : ''
      }`,
      `RAM: ${ramLabel}`,
      content.length > 0
        ? `${t('Contenido instalado', 'Installed content')}: ${counts.mod} ${t('mods', 'mods')}, ${counts.resourcepack} ${t('texturas', 'texture packs')}, ${counts.shader} shaders, ${counts.datapack} data packs`
        : '',
    ].filter(Boolean)
    const text = lines.join('\n')
    try {
      await navigator.clipboard.writeText(text)
      onNotify(
        t(
          'Resumen de la instancia copiado al portapapeles.',
          'Instance summary copied to clipboard.',
        ),
      )
    } catch {
      onNotify(t('No se pudo copiar al portapapeles.', 'Could not copy to clipboard.'))
    }
  }

  const handleToggle = async (item: InstalledContentItem) => {
    if (isRunning || busyKey) return
    const key = `${item.kind}:${item.fileName}`
    setBusyKey(key)
    setConfirmKey(null)
    try {
      const updated = await tauriApi.content.toggleInstalled(
        instance.id,
        item.kind,
        item.fileName,
        !item.enabled,
      )
      setContent((prev) =>
        prev.map((it) =>
          it.kind === updated.kind && it.fileName === updated.fileName ? updated : it,
        ),
      )
    } catch (err) {
      onNotify(formatError(err))
    } finally {
      setBusyKey(null)
    }
  }

  const handleDelete = async (item: InstalledContentItem) => {
    if (isRunning || busyKey) return
    const key = `${item.kind}:${item.fileName}`
    if (confirmKey !== key) {
      setConfirmKey(key)
      return
    }
    setBusyKey(key)
    try {
      await tauriApi.content.removeInstalled(instance.id, item.kind, item.fileName)
      setContent((prev) =>
        prev.filter((it) => !(it.kind === item.kind && it.fileName === item.fileName)),
      )
      setConfirmKey(null)
      onNotify(
        t(`«${item.name}» eliminado de la instancia.`, `"${item.name}" removed from the instance.`),
      )
    } catch (err) {
      onNotify(formatError(err))
    } finally {
      setBusyKey(null)
    }
  }

  const handleCopyLogs = async () => {
    try {
      const text = instanceLogs.map((l) => `[${l.level}] ${l.line}`).join('\n')
      await navigator.clipboard.writeText(text)
      onNotify(t('Consola copiada al portapapeles.', 'Console copied to clipboard.'))
    } catch {
      onNotify(t('No se pudo copiar al portapapeles.', 'Could not copy to clipboard.'))
    }
  }

  const tabs: { id: DetailTab; label: string; Icon: typeof Boxes; badge?: number; dot?: boolean }[] = [
    {
      id: 'installed',
      label: t('Contenido instalado', 'Installed content'),
      Icon: Boxes,
      badge: content.length,
    },
    { id: 'download', label: t('Descargar', 'Download'), Icon: Compass },
    {
      id: 'console',
      label: t('Consola', 'Console'),
      Icon: Terminal,
      dot: isRunning || !!instanceCrash,
    },
  ]

  return (
    <div className="sk-workspace h-full overflow-y-auto p-6 text-slate-100 select-none">
      <div className="mx-auto max-w-[1220px] space-y-4">
        {/* Volver */}
        <button
          type="button"
          onClick={onBack}
          className="inline-flex items-center gap-1.5 rounded-lg px-1.5 py-1 text-xs font-medium text-slate-400 transition hover:text-white"
        >
          <ArrowLeft size={14} />
          <span>{t('Volver', 'Back')}</span>
        </button>

        {/* Cabecera de la instancia */}
        <header className="sk-card overflow-hidden p-0">
          <div className="relative h-36 w-full sm:h-44">
            <CoverMedia instance={instance} kenBurns={false} paused={animationsPaused} />
            <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-[#0B0D11] via-[#0B0D11]/45 to-transparent" />
            <div className="absolute right-3 top-3 flex items-center gap-1.5">
              {isRunning && (
                <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-400/30 bg-black/60 px-2.5 py-1 text-[10px] font-semibold text-emerald-300 backdrop-blur-md">
                  <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-400" />
                  {t('En ejecución', 'Running')}
                </span>
              )}
              {!instance.installed && !isInstalling && !hasInstallError && (
                <span className="inline-flex items-center gap-1.5 rounded-full border border-amber-400/30 bg-black/60 px-2.5 py-1 text-[10px] font-semibold text-amber-300 backdrop-blur-md">
                  <AlertTriangle size={11} />
                  {t('Pendiente de instalar', 'Pending install')}
                </span>
              )}
            </div>
          </div>

          <div className="relative -mt-12 flex flex-col gap-4 px-5 pb-5 lg:flex-row lg:items-end lg:justify-between">
            <div className="flex min-w-0 items-end gap-4">
              <div className="flex h-20 w-20 shrink-0 items-center justify-center overflow-hidden rounded-2xl border-2 border-white/[0.14] bg-[#0F1218] p-1.5 shadow-2xl shadow-black/60">
                <InstanceIcon
                  icon={instance.icon}
                  iconDataUrl={instance.iconDataUrl}
                  name={instance.name}
                  size={instance.iconDataUrl ? 66 : 48}
                />
              </div>
              <div className="min-w-0 pb-1">
                <h1 className="truncate text-2xl font-bold tracking-tight text-white" title={instance.name}>
                  {instance.name}
                </h1>
                <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11.5px] text-slate-300">
                  <span className="font-medium">Minecraft {instance.version}</span>
                  <span className="text-slate-600">·</span>
                  <span className="inline-flex items-center gap-1.5">
                    <LoaderBadgeIcon loader={instance.loader} size={13} />
                    <span className="font-semibold text-white">
                      {instance.loader}
                      {instance.loader !== 'Vanilla' && instance.loaderVersion
                        ? ` ${instance.loaderVersion}`
                        : ''}
                    </span>
                  </span>
                  <span className="text-slate-600">·</span>
                  <span className="inline-flex items-center gap-1">
                    <Cpu size={12} className="text-slate-400" />
                    <span>{ramLabel} RAM</span>
                  </span>
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => onOpenSettings(instance, 'general')}
                title={t('Ajustes de la instancia', 'Instance settings')}
                className="inline-flex items-center gap-1.5 rounded-xl border border-white/[0.08] bg-[#13161D]/85 px-3 py-2 text-[11.5px] font-medium text-slate-300 transition hover:border-white/25 hover:text-white active:scale-95"
              >
                <Settings size={13} />
                <span>{t('Ajustes', 'Settings')}</span>
              </button>
              <button
                type="button"
                disabled={changingCover}
                onClick={() => void handleChangeCover()}
                title={t('Cambiar portada (imagen, GIF o video)', 'Change cover (image, GIF, or video)')}
                className="inline-flex items-center gap-1.5 rounded-xl border border-white/[0.08] bg-[#13161D]/85 px-3 py-2 text-[11.5px] font-medium text-slate-300 transition hover:border-white/25 hover:text-white active:scale-95 disabled:opacity-50"
              >
                {changingCover ? <Loader2 size={13} className="animate-spin" /> : <ImagePlus size={13} />}
                <span>{t('Portada', 'Cover')}</span>
              </button>
              <button
                type="button"
                onClick={() => onOpenFolder(instance.id)}
                title={t('Abrir carpeta de la instancia', 'Open instance folder')}
                className="inline-flex items-center gap-1.5 rounded-xl border border-white/[0.08] bg-[#13161D]/85 px-3 py-2 text-[11.5px] font-medium text-slate-300 transition hover:border-white/25 hover:text-white active:scale-95"
              >
                <FolderOpen size={13} />
                <span>{t('Carpeta', 'Folder')}</span>
              </button>
              <button
                type="button"
                onClick={() => onOpenServers(instance)}
                title={t('Servidores de la instancia', 'Instance servers')}
                className="inline-flex items-center gap-1.5 rounded-xl border border-white/[0.08] bg-[#13161D]/85 px-3 py-2 text-[11.5px] font-medium text-slate-300 transition hover:border-white/25 hover:text-white active:scale-95"
              >
                <Server size={13} />
                <span>{t('Servidor', 'Server')}</span>
              </button>
              <button
                type="button"
                onClick={() => { setSharing(true); setPackError(''); setPublish(false) }}
                title={t('Compartir modpack', 'Share modpack')}
                className="inline-flex items-center gap-1.5 rounded-xl border border-white/[0.08] bg-[#13161D]/85 px-3 py-2 text-[11.5px] font-medium text-slate-300 transition hover:border-white/25 hover:text-white active:scale-95"
              >
                <Share2 size={13} />
                <span>{t('Compartir', 'Share')}</span>
              </button>

              {isRunning ? (
                <button
                  type="button"
                  onClick={() => onStop(instance.id)}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-rose-600 px-5 py-2 text-xs font-semibold text-white transition hover:bg-rose-500 active:scale-95"
                >
                  <Square size={12} fill="currentColor" />
                  <span>{t('Detener', 'Stop')}</span>
                </button>
              ) : isLaunching ? (
                <button type="button" disabled className="sk-btn-primary px-5 py-2">
                  <Loader2 size={13} className="animate-spin" />
                  <span>{t('Iniciando...', 'Launching...')}</span>
                </button>
              ) : isInstalling ? (
                <button type="button" disabled className="sk-btn-primary px-5 py-2">
                  <Loader2 size={13} className="animate-spin" />
                  <span>{progress?.percent ?? 0}%</span>
                </button>
              ) : hasInstallError ? (
                <button
                  type="button"
                  onClick={() => onInstallInstance(instance)}
                  className="sk-btn-primary px-5 py-2"
                >
                  <RefreshCw size={13} />
                  <span>{t('Reintentar', 'Retry')}</span>
                </button>
              ) : !instance.installed ? (
                <button
                  type="button"
                  onClick={() => onInstallInstance(instance)}
                  className="sk-btn-primary px-5 py-2"
                >
                  <Download size={13} />
                  <span>{t('Instalar', 'Install')}</span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => onPlay(instance)}
                  className="sk-btn-primary px-6 py-2"
                >
                  <Play size={13} fill="currentColor" />
                  <span>{t('Jugar', 'Play')}</span>
                </button>
              )}
            </div>
          </div>

          {isInstalling && progress && (
            <div className="orbit-accent-soft mx-5 mb-5 space-y-1.5 rounded-xl p-3">
              <div className="flex items-center justify-between text-[11px]">
                <span className="truncate text-slate-300">{progress.phase}</span>
                <span className="orbit-accent-text font-semibold tabular-nums">
                  {progress.percent}%
                </span>
              </div>
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/[0.08]">
                <motion.div
                  className="orbit-accent-gradient h-full rounded-full"
                  initial={{ width: 0 }}
                  animate={{ width: `${progress.percent}%` }}
                  transition={{ duration: 0.2 }}
                />
              </div>
            </div>
          )}

          {hasInstallError && progress?.error && (
            <div className="mx-5 mb-5 flex items-start gap-2.5 rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-[11.5px] text-rose-300">
              <AlertTriangle size={14} className="mt-0.5 shrink-0" />
              <span className="min-w-0 break-words">{progress.error}</span>
            </div>
          )}
        </header>

        {sharing && (
          <Modal title={t('Compartir modpack', 'Share modpack')} subtitle={instance.name}
            onClose={() => { if (!packBusy) setSharing(false) }}>
            <div className="max-h-[65vh] space-y-4 overflow-y-auto p-5 text-xs leading-relaxed text-slate-300">
              <p>{t('Incluye mods, recursos, scripts y configuraciones. Revisa tus configuraciones por si contienen datos privados. Se excluyen mundos y capturas.',
                'Includes mods, resources, scripts and configuration. Check settings for private data. Worlds and screenshots are excluded.')}</p>
              {!pack?.source && <label className="flex items-start gap-2">
                <input type="checkbox" checked={publish} onChange={e => setPublish(e.target.checked)} />
                <span>{t('Publicar cambios automáticamente en el .mrpack. Guárdalo en una carpeta sincronizada y comparte acceso de solo lectura. Tus amigos deben importar ese archivo desde la carpeta.',
                  'Automatically publish changes to the .mrpack. Save it in a synced folder, share read-only access and have friends import it from there.')}</span>
              </label>}
              <div className="flex flex-wrap gap-2">
                <button className="sk-btn-primary" disabled={packLocked} onClick={() => void managePack(publish ? 'publish' : 'mrpack')}>
                  <Package size={15}/> {publish ? t('Publicar', 'Publish') : t('Exportar', 'Export')} .mrpack
                </button>
                <button className="sk-btn-secondary" disabled={packLocked || publish} onClick={() => void managePack('zip')}>{t('Exportar', 'Export')} .zip</button>
              </div>
              {packBusy && <Loader2 className="animate-spin" size={16}/>}
              {(isRunning || isLaunching || isInstalling) && <p>{t('Espera a que termine la instalación o cierra el juego.', 'Wait for installation or close the game.')}</p>}
              {packError && <p className="break-all text-rose-300">{packError}</p>}
              <button className="sk-btn-secondary" onClick={() => { void handleShare(); setSharing(false) }}>
                <Copy size={13}/> {t('Copiar resumen', 'Copy summary')}
              </button>
            </div>
          </Modal>
        )}
        {pack && !pack.source && !pack.publisher && instance.name.trim().toLowerCase() === 'viscoland' &&
          instance.version === '1.20.1' && instance.loader === 'Forge' && instance.loaderVersion === '47.4.28' && (
          <section className="sk-card flex flex-wrap items-center gap-3 p-4 text-xs">
            <p className="flex-1">{t('Recibe los cambios de Viscoland en esta instancia. Se añadirán y quitarán los mods del pack automáticamente.', 'Receive Viscoland changes in this instance. Pack mods will be added and removed automatically.')}</p>
            <button className="sk-btn-secondary" disabled={packLocked} onClick={() => void managePack('viscoland')}>
              {t('Vincular a Viscoland', 'Link to Viscoland')}
            </button>
            {packError && <p className="text-rose-300">{packError}</p>}
          </section>
        )}
        {(pack?.source || pack?.publisher) && (
          <section className="sk-card flex flex-wrap items-center gap-3 p-4 text-xs text-slate-300">
            <div className="min-w-0 flex-1 basis-60 space-y-1">
              <strong className="orbit-accent-text">{pack.owner ? t('Viscoland · Administrador', 'Viscoland · Administrator') : pack.publisher ? t('Publicación automática', 'Automatic publishing') : t('Seguimiento del modpack', 'Modpack tracking')}</strong>
              <p className="select-text break-all">{pack.publisher || pack.source}</p>
              {pack.community ? <p>{t('Revisión','Revision')} {pack.revision} · {pack.owner
                ? t('Los mods que añadas, desactives o elimines se sincronizan con todos. Essential y EnchantingPlus son personales.', 'Mods you add, disable or remove sync to everyone. Essential and EnchantingPlus stay private.')
                : t('Solo se sincronizan los mods de Viscoland. Tus mundos y ajustes se conservan.', 'Only Viscoland mods sync. Your worlds and settings are preserved.')}</p>
                : pack.source && <p>{t('Solo sigue fuentes de confianza. Se reemplazan los mods y ajustes del paquete.', 'Only follow trusted sources. Pack mods and settings will be replaced.')}</p>}
              {pack.updated && <p>{t('Actualizado', 'Updated')}: {new Date(pack.updated).toLocaleString()}</p>}
              {!sharing && packError && <p className="break-all text-rose-300">{packError}</p>}
            </div>
            {pack.source && <>
              <label className="flex items-center gap-2"><input type="checkbox" checked={pack.auto} disabled={packBusy}
                onChange={() => void managePack('toggle')}/>{pack.owner ? t('Publicar automáticamente','Auto-publish') : t('Actualizar automáticamente', 'Auto-update')}</label>
              <button className="sk-btn-secondary" disabled={packLocked} onClick={() => void managePack('sync')}>
                <RefreshCw size={13} className={packBusy ? 'animate-spin' : ''}/>{pack.owner ? t('Publicar ahora','Publish now') : t('Sincronizar ahora', 'Sync now')}
              </button>
            </>}
            {!pack.community && <button className="sk-btn-secondary" disabled={packBusy} onClick={() => confirmUnlink
              ? void managePack(pack.publisher ? 'stop' : 'unlink') : setConfirmUnlink(true)}>
              {confirmUnlink ? t('Confirmar', 'Confirm') : pack.publisher ? t('Dejar de publicar', 'Stop publishing') : t('Desvincularse', 'Unlink')}
            </button>}
            {confirmUnlink && <button onClick={() => setConfirmUnlink(false)}>{t('Cancelar', 'Cancel')}</button>}
          </section>
        )}

        {/* Pestañas */}
        <div className="flex flex-wrap items-center gap-1 border-b border-white/[0.08]">
          {tabs.map((item) => {
            const active = tab === item.id
            return (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => {
                  if (item.id === 'download') setDownloadVisited(true)
                  setTab(item.id)
                }}
                className={`relative inline-flex items-center gap-2 px-3.5 py-2.5 text-xs font-semibold transition ${
                  active ? 'text-white' : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                <item.Icon size={14} />
                <span>{item.label}</span>
                {item.id === 'installed' && (item.badge ?? 0) > 0 && (
                  <span
                    className={`rounded-full px-1.5 py-0.5 font-mono text-[10px] leading-none ${
                      active
                        ? 'orbit-accent-soft orbit-accent-text'
                        : 'bg-[#13161D] text-slate-400'
                    }`}
                  >
                    {item.badge}
                  </span>
                )}
                {item.dot && (
                  <span className="h-1.5 w-1.5 rounded-full bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.9)]" />
                )}
                {active && (
                  <motion.span
                    layoutId="instanceDetailTabUnderline"
                    transition={reduced ? { duration: 0 } : appleSpring}
                    className="orbit-accent-gradient absolute inset-x-2 bottom-0 h-0.5 rounded-full"
                  />
                )}
              </button>
            )
          })}
        </div>

        {/* Contenido instalado */}
        {tab === 'installed' && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-1.5">
                {CONTENT_FILTERS.map((flt) => {
                  const active = contentFilter === flt.id
                  const count = counts[flt.id]
                  return (
                    <button
                      key={flt.id}
                      type="button"
                      onClick={() => setContentFilter(flt.id)}
                      className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-[11.5px] font-semibold transition ${
                        active
                          ? 'orbit-accent-soft orbit-accent-text'
                          : 'border-white/[0.08] bg-[#13161D]/85 text-slate-400 hover:border-white/20 hover:text-white'
                      }`}
                    >
                      <span>{t(flt.es, flt.en)}</span>
                      <span className="font-mono text-[10px] opacity-75">{count}</span>
                    </button>
                  )
                })}
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setRefreshTick((tick) => tick + 1)}
                  title={t('Actualizar lista', 'Refresh list')}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-white/[0.08] bg-[#13161D]/85 px-3 py-2 text-[11.5px] font-medium text-slate-300 transition hover:border-white/25 hover:text-white active:scale-95"
                >
                  <RefreshCw size={13} />
                  <span>{t('Actualizar', 'Refresh')}</span>
                </button>
                <button
                  type="button"
                  onClick={openDownload}
                  className="sk-btn-primary rounded-xl px-3.5 py-2 text-[11.5px]"
                >
                  <Plus size={13} />
                  <span>{t('Añadir contenido', 'Add content')}</span>
                </button>
              </div>
            </div>

            {isRunning && (
              <div className="flex items-center gap-2.5 rounded-xl border border-amber-400/20 bg-amber-500/[0.07] px-3.5 py-2.5 text-[11.5px] text-amber-200/90">
                <AlertTriangle size={14} className="shrink-0 text-amber-300" />
                <span>
                  {t(
                    'Detén el juego para activar, desactivar o eliminar contenido de esta instancia.',
                    'Stop the game to enable, disable, or remove content from this instance.',
                  )}
                </span>
              </div>
            )}

            {contentLoading ? (
              <div className="sk-card divide-y divide-white/[0.06]">
                {Array.from({ length: 4 }, (_, idx) => (
                  <div key={idx} className="flex animate-pulse items-center gap-3.5 p-4">
                    <div className="h-10 w-10 shrink-0 rounded-xl bg-[#181C25]" />
                    <div className="flex-1 space-y-2">
                      <div className="h-3.5 w-1/4 rounded bg-[#181C25]" />
                      <div className="h-3 w-2/5 rounded bg-[#181C25]" />
                    </div>
                    <div className="h-7 w-20 rounded-lg bg-[#181C25]" />
                  </div>
                ))}
              </div>
            ) : contentError ? (
              <div className="sk-card p-6 text-center">
                <p className="text-xs text-rose-300">{contentError}</p>
                <button
                  type="button"
                  onClick={() => setRefreshTick((tick) => tick + 1)}
                  className="sk-btn-secondary mt-4"
                >
                  <RefreshCw size={13} />
                  <span>{t('Reintentar', 'Retry')}</span>
                </button>
              </div>
            ) : content.length === 0 ? (
              <div className="sk-card flex flex-col items-center justify-center px-6 py-16 text-center">
                <span className="orbit-accent-soft mb-4 flex h-14 w-14 items-center justify-center rounded-2xl">
                  <Boxes size={26} className="orbit-accent-text" />
                </span>
                <h2 className="text-base font-bold text-white">
                  {t('Esta instancia aún no tiene contenido adicional', 'This instance has no extra content yet')}
                </h2>
                <p className="mt-1.5 max-w-md text-xs leading-relaxed text-slate-400">
                  {t(
                    `Añade mods, texturas, shaders, data packs y más para Minecraft ${instance.version}${
                      instance.loader !== 'Vanilla' ? ` con ${instance.loader}` : ''
                    } directamente a «${instance.name}».`,
                    `Add mods, resource packs, shaders, data packs, and more for Minecraft ${instance.version}${
                      instance.loader !== 'Vanilla' ? ` with ${instance.loader}` : ''
                    } directly into "${instance.name}".`,
                  )}
                </p>
                <button type="button" onClick={openDownload} className="sk-btn-primary mt-5">
                  <Compass size={14} />
                  <span>{t('Explorar contenido para esta instancia', 'Browse content for this instance')}</span>
                </button>
              </div>
            ) : filteredContent.length === 0 ? (
              <div className="sk-card flex flex-col items-center justify-center px-6 py-12 text-center">
                <Package size={32} className="mb-3 text-slate-600" />
                <p className="text-sm font-semibold text-white">
                  {t('No hay contenido de este tipo', 'No content of this type')}
                </p>
                <p className="mt-1 text-xs text-slate-400">
                  {t(
                    'Prueba con otra categoría o descarga algo nuevo para la instancia.',
                    'Try another category or download something new for the instance.',
                  )}
                </p>
                <button type="button" onClick={openDownload} className="sk-btn-secondary mt-4">
                  <Plus size={13} />
                  <span>{t('Añadir contenido', 'Add content')}</span>
                </button>
              </div>
            ) : (
              <div className="sk-card overflow-hidden">
                <div className="divide-y divide-white/[0.06]">
                  {filteredContent.map((item) => {
                    const meta = KIND_META[item.kind]
                    const key = `${item.kind}:${item.fileName}`
                    const isBusy = busyKey === key
                    const confirming = confirmKey === key
                    return (
                      <div
                        key={key}
                        className={`flex flex-col gap-3 p-4 transition sm:flex-row sm:items-center ${
                          item.enabled ? 'hover:bg-white/[0.02]' : 'opacity-70'
                        }`}
                      >
                        <div className="flex min-w-0 flex-1 items-center gap-3.5">
                          <span
                            className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border ${meta.tone}`}
                          >
                            <meta.Icon size={17} />
                          </span>
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                              <h3 className="truncate text-sm font-semibold text-white" title={item.name}>
                                {item.name}
                              </h3>
                              {item.version && (
                                <span className="rounded-md border border-white/[0.08] bg-[#13161D] px-1.5 py-0.5 font-mono text-[10px] text-slate-300">
                                  v{item.version}
                                </span>
                              )}
                              <span
                                className={`rounded-md border px-1.5 py-0.5 text-[10px] font-semibold ${
                                  item.enabled
                                    ? 'border-emerald-400/25 bg-emerald-500/10 text-emerald-300'
                                    : 'border-white/[0.08] bg-[#13161D] text-slate-500'
                                }`}
                              >
                                {item.enabled ? t('Activo', 'Enabled') : t('Desactivado', 'Disabled')}
                              </span>
                              {item.loaderHint && (
                                <span className="inline-flex items-center gap-1 text-[10px] text-slate-400">
                                  <LoaderBadgeIcon loader={item.loaderHint} size={10} />
                                  {item.loaderHint}
                                </span>
                              )}
                            </div>
                            <p className="mt-0.5 truncate text-[11px] text-slate-400">
                              {t(meta.es, meta.en)}
                              {item.authors.length > 0 ? ` · ${item.authors.join(', ')}` : ''}
                              {item.description ? ` · ${item.description}` : ''}
                            </p>
                            <p className="mt-0.5 truncate font-mono text-[10px] text-slate-500" title={item.fileName}>
                              {item.fileName}
                            </p>
                          </div>
                        </div>

                        <div className="flex shrink-0 items-center justify-end gap-2">
                          <span className="mr-1 font-mono text-[10.5px] text-slate-500">
                            {formatBytes(item.sizeBytes)}
                          </span>
                          <button
                            type="button"
                            disabled={packLocked}
                            onClick={() => void handleToggle(item)}
                            title={
                              item.enabled
                                ? t('Desactivar sin borrar', 'Disable without deleting')
                                : t('Activar', 'Enable')
                            }
                            className={`inline-flex h-8 w-8 items-center justify-center rounded-lg border transition active:scale-95 disabled:cursor-not-allowed disabled:opacity-40 ${
                              item.enabled
                                ? 'border-emerald-400/25 bg-emerald-500/10 text-emerald-300 hover:bg-emerald-500/20'
                                : 'border-white/[0.08] bg-[#13161D] text-slate-500 hover:text-slate-200'
                            }`}
                          >
                            {isBusy ? (
                              <Loader2 size={14} className="animate-spin" />
                            ) : item.enabled ? (
                              <Eye size={14} />
                            ) : (
                              <EyeOff size={14} />
                            )}
                          </button>
                          <button
                            type="button"
                            disabled={packLocked}
                            onClick={() => void handleDelete(item)}
                            title={
                              confirming
                                ? t('Pulsa otra vez para confirmar', 'Click again to confirm')
                                : t('Eliminar de la instancia', 'Remove from instance')
                            }
                            className={`inline-flex h-8 items-center justify-center gap-1.5 rounded-lg border px-2.5 text-[10.5px] font-semibold transition active:scale-95 disabled:cursor-not-allowed disabled:opacity-40 ${
                              confirming
                                ? 'border-rose-500/50 bg-rose-500/20 text-rose-300'
                                : 'border-white/[0.08] bg-[#13161D] text-slate-400 hover:border-rose-500/40 hover:text-rose-300'
                            }`}
                          >
                            {isBusy ? (
                              <Loader2 size={13} className="animate-spin" />
                            ) : confirming ? (
                              <>
                                <AlertTriangle size={12} />
                                <span>{t('¿Eliminar?', 'Delete?')}</span>
                              </>
                            ) : (
                              <Trash2 size={13} />
                            )}
                          </button>
                        </div>
                      </div>
                    )
                  })}
                </div>
              </div>
            )}
          </div>
        )}

        {/* Descargar (se mantiene montado para conservar búsqueda y filtros) */}
        <div className={tab === 'download' ? 'block' : 'hidden'}>
          {downloadVisited && (
            <InstanceDownloadTab
              instance={instance}
              locked={isInstalling}
              javaPath={javaPath}
              animationsPaused={animationsPaused}
              onInstalled={() => setRefreshTick((tick) => tick + 1)}
              onInstanceChanged={onInstanceChanged}
              onModpackCreated={onModpackCreated}
              onNotify={onNotify}
            />
          )}
        </div>

        {/* Consola */}
        {tab === 'console' && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <span
                  className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-[11px] font-semibold ${
                    isRunning
                      ? 'border-emerald-400/30 bg-emerald-500/10 text-emerald-300'
                      : 'border-white/[0.08] bg-[#13161D]/85 text-slate-400'
                  }`}
                >
                  <span
                    className={`h-1.5 w-1.5 rounded-full ${
                      isRunning ? 'animate-pulse bg-emerald-400' : 'bg-slate-500'
                    }`}
                  />
                  {isRunning ? t('En ejecución', 'Running') : t('Detenida', 'Stopped')}
                </span>
                <span className="text-[11px] text-slate-500">
                  {instanceLogs.length} {t('líneas', 'lines')}
                </span>
              </div>

              <div className="flex items-center gap-2">
                {isRunning && (
                  <button
                    type="button"
                    onClick={() => onStop(instance.id)}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-rose-600 px-3.5 py-2 text-[11.5px] font-semibold text-white transition hover:bg-rose-500 active:scale-95"
                  >
                    <Square size={11} fill="currentColor" />
                    <span>{t('Detener', 'Stop')}</span>
                  </button>
                )}
                <button
                  type="button"
                  disabled={instanceLogs.length === 0}
                  onClick={() => void handleCopyLogs()}
                  className="sk-btn-secondary px-3 py-2 text-[11.5px] disabled:opacity-40"
                >
                  <Copy size={13} />
                  <span>{t('Copiar', 'Copy')}</span>
                </button>
                <button
                  type="button"
                  disabled={instanceLogs.length === 0 && !instanceCrash}
                  onClick={() => {
                    onClearLogs(instance.id)
                    onNotify(t('Consola limpiada.', 'Console cleared.'))
                  }}
                  className="sk-btn-secondary px-3 py-2 text-[11.5px] disabled:opacity-40"
                >
                  <Trash2 size={13} />
                  <span>{t('Limpiar', 'Clear')}</span>
                </button>
              </div>
            </div>

            {instanceCrash && (
              <div className="flex items-start gap-3 rounded-xl border border-rose-500/35 bg-rose-500/10 p-4">
                <AlertTriangle size={18} className="mt-0.5 shrink-0 text-rose-400" />
                <div className="min-w-0">
                  <h3 className="text-xs font-bold text-rose-200">{instanceCrash.title}</h3>
                  <p className="mt-1 text-xs leading-5 text-rose-200/80">{instanceCrash.solution}</p>
                  {instanceCrash.missingMod && (
                    <code className="mt-2 block break-all rounded bg-black/30 px-2 py-1 text-[10px] text-rose-200">
                      {instanceCrash.missingMod}
                    </code>
                  )}
                </div>
              </div>
            )}

            <div className="sk-card overflow-hidden bg-[#080A0F] p-0">
              <div className="flex items-center justify-between border-b border-white/[0.07] bg-[#0F1218] px-4 py-2.5">
                <span className="inline-flex items-center gap-2 font-mono text-[11px] font-semibold text-slate-300">
                  <span className="flex gap-1.5">
                    <span className="h-2.5 w-2.5 rounded-full bg-rose-500/70" />
                    <span className="h-2.5 w-2.5 rounded-full bg-amber-400/70" />
                    <span className="h-2.5 w-2.5 rounded-full bg-emerald-400/70" />
                  </span>
                  <span>
                    {instance.name} — {t('salida de Java en tiempo real', 'live Java output')}
                  </span>
                </span>
                <span className="font-mono text-[10px] text-slate-500">Minecraft {instance.version}</span>
              </div>
              <div className="h-[420px] select-text overflow-y-auto p-4 font-mono text-[11.5px] leading-5">
                {instanceLogs.length === 0 ? (
                  <div className="flex h-full flex-col items-center justify-center gap-2 text-center font-sans">
                    <Terminal size={28} className="text-slate-600" />
                    <p className="text-sm font-semibold text-slate-300">
                      {t('Aún no hay registros de esta instancia', 'No logs for this instance yet')}
                    </p>
                    <p className="max-w-sm text-xs text-slate-500">
                      {t(
                        'Pulsa Jugar para iniciar Minecraft y ver aquí la salida completa de Java en tiempo real.',
                        'Press Play to start Minecraft and watch the full Java output here in real time.',
                      )}
                    </p>
                  </div>
                ) : (
                  instanceLogs.map((entry, idx) => {
                    const level = entry.level.toUpperCase()
                    const tone =
                      level === 'ERROR' || level === 'SEVERE'
                        ? 'text-rose-400'
                        : level === 'WARN' || level === 'WARNING'
                          ? 'text-amber-300'
                          : 'text-zinc-300'
                    const badge =
                      level === 'ERROR' || level === 'SEVERE'
                        ? 'bg-rose-500/15 text-rose-300'
                        : level === 'WARN' || level === 'WARNING'
                          ? 'bg-amber-500/15 text-amber-300'
                          : 'bg-white/[0.05] text-zinc-500'
                    return (
                      <div key={idx} className={`flex gap-2.5 py-0.5 ${tone}`}>
                        <span
                          className={`mt-0.5 h-fit shrink-0 rounded px-1.5 py-0.5 text-[9px] font-bold leading-none ${badge}`}
                        >
                          {level === 'ERROR' || level === 'SEVERE'
                            ? 'ERR'
                            : level === 'WARN' || level === 'WARNING'
                              ? 'WARN'
                              : level === 'INFO'
                                ? 'INFO'
                                : level.slice(0, 4)}
                        </span>
                        <span className="min-w-0 whitespace-pre-wrap break-all">{entry.line}</span>
                      </div>
                    )
                  })
                )}
                <div ref={consoleEndRef} />
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
