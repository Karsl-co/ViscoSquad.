import { useState } from 'react'
import { AnimatePresence, motion } from 'framer-motion'
import { open } from '@tauri-apps/plugin-dialog'
import {
  Plus,
  Search,
  Play,
  Square,
  Trash2,
  FolderOpen,
  Download,
  RotateCw,
  Box,
  Boxes,
  LayoutGrid,
  List,
  AlertTriangle,
  ArrowUpDown,
  Loader2,
  ImagePlus,
  Settings,
  Cpu,
  Package,
  Gauge,
  Link2,
} from 'lucide-react'
import { appleSpring, cardItem, reducedVariants, staggerContainer } from '../utils/animations'
import { useMotionPreference } from './Motion'
import BlockIcon, { blockIcons } from './BlockIcon'
import { LoaderBadgeIcon } from './BrandIcons'
import CoverMedia from './CoverMedia'
import InstanceIcon from './InstanceIcon'
import InstanceSettingsModal, { type InstanceModalTab } from './InstanceSettingsModal'
import Modal from './Modal'
import { useI18n } from '../lib/i18n'
import {
  formatError,
  isTauriRuntime,
  tauriApi,
  type InstallProgressEvent,
  type Instance,
  type PerformanceProfile,
} from '../lib/tauri'

interface LibraryProps {
  instances: Instance[]
  installs: Record<string, InstallProgressEvent>
  runningIds: string[]
  globalMemoryGb: number
  importingMrpack: boolean
  onImportMrpack(filePath: string): void
  onImportEmsp(link: string): void
  onInstanceUpdated(updated: Instance): void
  onNotify(message: string): void
  onOpenNewInstance(): void
  onOpenInstance(instance: Instance): void
  onPlayInstance(instance: Instance): void
  onStopInstance(instanceId: string): void
  onInstallInstance(instance: Instance): void
  onOpenFolder(instanceId: string): void
  onDeleteInstance(instance: Instance): void
}

type SortMode = 'lastPlayed' | 'name' | 'newest'

function formatInstanceRam(memoryMb: number | null, globalMemoryGb: number): string {
  const gb = (memoryMb ?? globalMemoryGb * 1024) / 1024
  return Number.isInteger(gb) ? `${gb} GB` : `${gb.toFixed(1)} GB`
}

function formatProfileShort(profile: PerformanceProfile, isEn: boolean): string {
  if (profile === 'light') return isEn ? 'Light' : 'Ligero'
  if (profile === 'competitive') return isEn ? 'Competitive' : 'Competitivo'
  return 'Ultra'
}

export default function Library({
  instances,
  installs,
  runningIds,
  globalMemoryGb,
  importingMrpack,
  onImportMrpack,
  onImportEmsp,
  onInstanceUpdated,
  onNotify,
  onOpenNewInstance,
  onOpenInstance,
  onPlayInstance,
  onStopInstance,
  onInstallInstance,
  onOpenFolder,
  onDeleteInstance,
}: LibraryProps) {
  const [query, setQuery] = useState('')
  const [sortBy, setSortBy] = useState<SortMode>('lastPlayed')
  const [viewMode, setViewMode] = useState<'grid' | 'list'>('grid')
  const [editingIconInst, setEditingIconInst] = useState<Instance | null>(null)
  const [settingsModal, setSettingsModal] = useState<{
    instance: Instance
    tab: InstanceModalTab
  } | null>(null)
  const [iconBusy, setIconBusy] = useState(false)
  const [importOpen, setImportOpen] = useState(false)
  const [emspLink, setEmspLink] = useState('')
  const reduced = useMotionPreference()
  const { isEn, t } = useI18n()
  const itemVariants = reduced ? reducedVariants : cardItem

  const handleChooseMrpack = async () => {
    if (!isTauriRuntime() || importingMrpack) return
    try {
      const selected = await open({
        multiple: false,
        title: t('Importar modpack (.mrpack)', 'Import modpack (.mrpack)'),
        filters: [{ name: 'Modrinth Modpack', extensions: ['mrpack'] }],
      })
      if (typeof selected === 'string') {
        setImportOpen(false)
        onImportMrpack(selected)
      }
    } catch (err) {
      onNotify(formatError(err))
    }
  }

  const handleChooseCustomPng = async () => {
    if (!editingIconInst || !isTauriRuntime() || iconBusy) return
    let selected: string | string[] | null = null
    try {
      selected = await open({
        multiple: false,
        title: t(
          'Seleccionar imagen para la instancia (.png, .jpg, .webp)',
          'Select image for instance (.png, .jpg, .webp)',
        ),
        filters: [{ name: t('Imagen', 'Image'), extensions: ['png', 'jpg', 'jpeg', 'webp'] }],
      })
    } catch (err) {
      onNotify(formatError(err))
      return
    }
    if (typeof selected !== 'string') return

    setIconBusy(true)
    try {
      const updated = await tauriApi.instances.setCustomIcon(editingIconInst.id, selected)
      onInstanceUpdated(updated)
      setEditingIconInst(null)
      onNotify(
        t(`Imagen actualizada para «${updated.name}».`, `Icon updated for "${updated.name}".`),
      )
    } catch (err) {
      onNotify(formatError(err))
    } finally {
      setIconBusy(false)
    }
  }

  const handleChooseCustomCover = async (inst: Instance) => {
    if (!isTauriRuntime() || iconBusy) return
    let selected: string | string[] | null = null
    try {
      selected = await open({
        multiple: false,
        title: t(
          'Cambiar portada (PNG, JPG, WebP, GIF, MP4 o WebM)',
          'Change cover (PNG, JPG, WebP, GIF, MP4, or WebM)',
        ),
        filters: [
          {
            name: t('Portada (Imagen, GIF o Video)', 'Cover (Image, GIF, or Video)'),
            extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'mp4', 'webm'],
          },
        ],
      })
    } catch (err) {
      onNotify(formatError(err))
      return
    }
    if (typeof selected !== 'string') return

    setIconBusy(true)
    try {
      const updated = await tauriApi.instances.setCustomCover(inst.id, selected)
      onInstanceUpdated(updated)
      onNotify(
        t(`Portada actualizada para «${updated.name}».`, `Cover updated for "${updated.name}".`),
      )
    } catch (err) {
      onNotify(formatError(err))
    } finally {
      setIconBusy(false)
    }
  }

  const handleChooseBlockIcon = async (blockKey: string) => {
    if (!editingIconInst || !isTauriRuntime() || iconBusy) return
    setIconBusy(true)
    try {
      const updated = await tauriApi.instances.update({
        id: editingIconInst.id,
        icon: blockKey,
      })
      onInstanceUpdated(updated)
      setEditingIconInst(null)
      onNotify(
        t(`Icono de «${updated.name}» actualizado.`, `Icon updated for "${updated.name}".`),
      )
    } catch (err) {
      onNotify(formatError(err))
    } finally {
      setIconBusy(false)
    }
  }

  const filtered = [...instances]
    .filter((inst) =>
      `${inst.name} ${inst.version} ${inst.loader} ${inst.loaderVersion ?? ''}`
        .toLowerCase()
        .includes(query.toLowerCase()),
    )
    .sort((a, b) => {
      if (sortBy === 'name') return a.name.localeCompare(b.name)
      if (sortBy === 'newest') return b.createdAt - a.createdAt
      return (b.lastPlayed ?? b.createdAt) - (a.lastPlayed ?? a.createdAt)
    })

  return (
    <div className="sk-workspace h-full overflow-y-auto p-6 select-none">
      <div className="mx-auto max-w-[1220px] space-y-5">
        <header className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <p className="text-[11px] font-semibold uppercase tracking-[0.12em] text-sky-400">
              {t('Tus mundos configurados', 'Your configured worlds')}
            </p>
            <h1 className="mt-0.5 text-2xl font-bold tracking-tight text-white">
              {t('Biblioteca', 'Library')}
            </h1>
            <p className="mt-0.5 text-xs text-slate-400">
              {t(
                'Carpetas aisladas por instancia con memoria RAM y cargador independientes',
                'Isolated folders per instance with independent RAM and mod loader',
              )}
            </p>
          </div>

          <div className="flex items-center gap-2.5">
            <button
              type="button"
              disabled={importingMrpack}
              onClick={() => setImportOpen(true)}
              className="sk-btn-secondary"
            >
              {importingMrpack ? (
                <Loader2 size={14} className="animate-spin" />
              ) : (
                <Download size={14} />
              )}
              <span>
                {importingMrpack
                  ? t('Importando...', 'Importing...')
                  : t('Importar modpack', 'Import modpack')}
              </span>
            </button>
            <button type="button" onClick={onOpenNewInstance} className="sk-btn-primary">
              <Plus size={15} />
              <span>{t('Nueva instancia', 'New instance')}</span>
            </button>
          </div>
        </header>

        <div className="flex flex-wrap items-center gap-3">
          <div className="relative min-w-[240px] flex-1">
            <Search
              size={15}
              className="pointer-events-none absolute left-3.5 top-3 text-slate-500"
            />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t(
                'Buscar instancias por nombre, versión o cargador...',
                'Search instances by name, version, or loader...',
              )}
              className="sk-input bg-[#13161D]/90 pl-10"
            />
          </div>

          <div className="flex items-center gap-1.5 rounded-xl border border-white/[0.08] bg-[#13161D]/90 px-3 py-2 text-xs text-slate-300">
            <ArrowUpDown size={12} className="text-slate-500" />
            <select
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as SortMode)}
              aria-label={t('Ordenar instancias', 'Sort instances')}
              className="bg-transparent text-xs text-slate-200 focus:outline-none"
            >
              <option value="lastPlayed" className="bg-[#13161D]">
                {t('Última vez jugado', 'Last played')}
              </option>
              <option value="newest" className="bg-[#13161D]">
                {t('Más recientes', 'Newest')}
              </option>
              <option value="name" className="bg-[#13161D]">
                {t('Nombre (A-Z)', 'Name (A-Z)')}
              </option>
            </select>
          </div>

          <div className="flex rounded-xl border border-white/[0.08] bg-[#13161D]/90 p-0.5">
            <button
              type="button"
              onClick={() => setViewMode('grid')}
              aria-label={t('Vista en cuadrícula', 'Grid view')}
              className={`rounded-lg p-1.5 transition ${
                viewMode === 'grid'
                  ? 'orbit-accent-soft orbit-accent-text'
                  : 'text-slate-500 hover:text-slate-200'
              }`}
            >
              <LayoutGrid size={14} />
            </button>
            <button
              type="button"
              onClick={() => setViewMode('list')}
              aria-label={t('Vista en lista', 'List view')}
              className={`rounded-lg p-1.5 transition ${
                viewMode === 'list'
                  ? 'orbit-accent-soft orbit-accent-text'
                  : 'text-slate-500 hover:text-slate-200'
              }`}
            >
              <List size={14} />
            </button>
          </div>
        </div>

        {filtered.length > 0 ? (
          <motion.div
            key={`${sortBy}-${viewMode}`}
            variants={reduced ? reducedVariants : staggerContainer}
            initial="hidden"
            animate="visible"
            className={
              viewMode === 'grid'
                ? 'grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3'
                : 'space-y-2.5'
            }
          >
            {filtered.map((inst) => {
              const progress = installs[inst.id]
              const isInstalling =
                progress?.status === 'queued' || progress?.status === 'installing'
              const hasInstallError = progress?.status === 'error'
              const isRunning = runningIds.includes(inst.id)

              return (
                <motion.article
                  key={inst.id}
                  variants={itemVariants}
                  whileHover={reduced ? undefined : { y: -4 }}
                  transition={appleSpring}
                  className={`sk-card group relative flex overflow-hidden transition ${
                    viewMode === 'list'
                      ? 'flex-row items-center justify-between gap-4 px-4 py-3'
                      : 'flex-col justify-between p-0'
                  } ${
                    isRunning
                      ? 'border-emerald-400/60 shadow-[0_0_24px_-10px_rgba(52,211,153,0.45)]'
                      : 'hover:border-sky-400/55 hover:shadow-[0_18px_36px_-14px_rgba(56,189,248,0.28)]'
                  }`}
                >
                  {viewMode === 'grid' && (
                    <div className="relative h-24 w-full overflow-hidden border-b border-white/[0.07] bg-[#090B10]">
                      <div className="h-full w-full transition duration-500 ease-out group-hover:scale-105">
                        <CoverMedia instance={inst} compact kenBurns={false} />
                      </div>
                      <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-[#12161F] via-[#12161F]/25 to-transparent" />
                      <div className="absolute right-2.5 top-2.5 flex items-center gap-1.5">
                        <span className="inline-flex items-center gap-1 rounded-full border border-white/15 bg-black/65 px-2.5 py-0.5 text-[10px] font-semibold text-slate-100 backdrop-blur-md">
                          <LoaderBadgeIcon loader={inst.loader} size={10} />
                          <span>{inst.loader}</span>
                        </span>
                        <span className="rounded-full border border-white/15 bg-black/65 px-2 py-0.5 font-mono text-[10px] text-slate-200 backdrop-blur-md">
                          {inst.loader !== 'Vanilla' && inst.loaderVersion
                            ? `${inst.version} · ${inst.loaderVersion}`
                            : inst.version}
                        </span>
                      </div>
                      <button
                        type="button"
                        disabled={iconBusy}
                        onClick={() => void handleChooseCustomCover(inst)}
                        title={t('Cambiar portada (imagen, GIF o video)', 'Change cover (image, GIF, or video)')}
                        className="absolute bottom-2 right-2.5 inline-flex items-center gap-1 rounded-lg border border-white/15 bg-black/65 px-2 py-1 text-[10px] font-medium text-zinc-200 opacity-0 backdrop-blur-md transition active:scale-95 hover:border-white/35 hover:text-white group-hover:opacity-100"
                      >
                        <ImagePlus size={11} />
                        <span>{t('Portada', 'Cover')}</span>
                      </button>
                    </div>
                  )}

                  <div
                    className={
                      viewMode === 'list'
                        ? 'flex min-w-0 flex-1 items-center gap-3.5'
                        : 'flex flex-1 flex-col justify-between p-4 pt-3'
                    }
                  >
                    <div className={viewMode === 'list' ? 'flex min-w-0 flex-1 items-center gap-3.5' : ''}>
                      <div className="flex items-start justify-between gap-2">
                        <button
                          type="button"
                          onClick={() => setEditingIconInst(inst)}
                          title={t('Cambiar icono o subir imagen PNG', 'Change icon or upload PNG')}
                          className={`relative flex h-13 w-13 shrink-0 items-center justify-center overflow-hidden rounded-2xl border border-white/[0.14] bg-[#0F1218] p-1 shadow-lg transition hover:border-sky-400/70 ${
                            viewMode === 'grid' ? '-mt-9 z-10' : ''
                          }`}
                        >
                          <InstanceIcon
                            icon={inst.icon}
                            iconDataUrl={inst.iconDataUrl}
                            name={inst.name}
                            size={inst.iconDataUrl ? 48 : 34}
                          />
                          <span className="absolute inset-0 flex items-center justify-center bg-black/55 opacity-0 transition hover:opacity-100">
                            <ImagePlus size={14} className="text-white" />
                          </span>
                        </button>
                      </div>

                    <div className={viewMode === 'grid' ? 'mt-3' : 'min-w-0 flex-1'}>
                      <h3
                        className="truncate text-[14.5px] font-semibold text-white"
                        title={t('Abrir página de la instancia (contenido, mods y consola)', 'Open instance page (content, mods, and console)')}
                      >
                        <button
                          type="button"
                          onClick={() => onOpenInstance(inst)}
                          className="block max-w-full truncate text-left transition hover:text-sky-300"
                        >
                          {inst.name}
                        </button>
                      </h3>
                      <div className="mt-1 flex flex-wrap items-center gap-2 text-[11px] text-slate-400">
                        <span>
                          {inst.lastPlayed
                            ? `${t('Jugado el', 'Played')} ${new Date(inst.lastPlayed).toLocaleDateString(
                                isEn ? 'en' : 'es',
                                { day: 'numeric', month: 'short' },
                              )}`
                            : t('Lista para explorar', 'Ready to explore')}
                        </span>
                        <button
                          type="button"
                          onClick={() => setSettingsModal({ instance: inst, tab: 'performance' })}
                          title={t('Configurar RAM y perfil de rendimiento', 'Configure RAM & performance profile')}
                          className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-medium transition hover:border-white/30 hover:text-white ${
                            inst.memoryMb !== null
                              ? 'border-[#10B981]/35 bg-[#10B981]/10 text-[#10B981]'
                              : 'border-white/[0.08] bg-[#13161D] text-slate-400'
                          }`}
                        >
                          <Cpu size={10} />
                          <span>{formatInstanceRam(inst.memoryMb, globalMemoryGb)}</span>
                        </button>
                        {inst.performanceProfile && (
                          <button
                            type="button"
                            onClick={() => setSettingsModal({ instance: inst, tab: 'performance' })}
                            title={t('Cambiar perfil de rendimiento', 'Change performance profile')}
                            className="inline-flex items-center gap-1 rounded-full border border-[#10B981]/35 bg-[#10B981]/10 px-2 py-0.5 text-[10px] font-semibold text-[#10B981] transition hover:bg-[#10B981]/20"
                          >
                            <Gauge size={10} />
                            <span>{formatProfileShort(inst.performanceProfile, isEn)}</span>
                          </button>
                        )}
                        {!inst.installed && !isInstalling && !hasInstallError && (
                          <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/10 px-2 py-0.5 text-[10px] text-amber-300">
                            <AlertTriangle size={10} />
                            {t('Pendiente', 'Pending')}
                          </span>
                        )}
                      </div>
                    </div>

                    {isInstalling && (
                      <div className="orbit-accent-soft mt-3 space-y-1.5 rounded-xl p-2.5">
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

                    {hasInstallError && progress.error && (
                      <div className="mt-3 rounded-xl border border-rose-500/30 bg-rose-500/10 p-2.5 text-[11px] text-rose-300">
                        <p className="line-clamp-2">{progress.error}</p>
                      </div>
                    )}
                  </div>

                  {/* Acciones rápidas */}
                  <div
                    className={`flex items-center justify-between gap-2 ${
                      viewMode === 'grid' ? 'mt-4 border-t border-white/[0.06] pt-3' : 'shrink-0'
                    }`}
                  >
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        disabled={iconBusy}
                        onClick={() => void handleChooseCustomCover(inst)}
                        title={t('Cambiar portada (imagen, GIF o video)', 'Change cover (image, GIF, or video)')}
                        className="rounded-lg border border-white/[0.07] bg-[#13161D] p-1.5 text-slate-400 transition active:scale-95 hover:border-sky-400/50 hover:text-sky-300 disabled:opacity-40"
                      >
                        <ImagePlus size={13} />
                      </button>
                      <button
                        type="button"
                        onClick={() => onOpenInstance(inst)}
                        title={t('Contenido de la instancia: mods, texturas, shaders, data packs y consola', 'Instance content: mods, resource packs, shaders, data packs, and console')}
                        className="rounded-lg border border-white/[0.07] bg-[#13161D] p-1.5 text-slate-400 transition active:scale-95 hover:border-[#10B981]/50 hover:text-[#10B981]"
                      >
                        <Boxes size={13} />
                      </button>
                      <button
                        type="button"
                        onClick={() => setSettingsModal({ instance: inst, tab: 'performance' })}
                        title={t('Perfiles de rendimiento y Boost de FPS', 'Performance profiles & FPS Boost')}
                        className="rounded-lg border border-white/[0.07] bg-[#13161D] p-1.5 text-slate-400 transition active:scale-95 hover:border-[#10B981]/50 hover:text-[#10B981]"
                      >
                        <Gauge size={13} />
                      </button>
                      <button
                        type="button"
                        onClick={() => setSettingsModal({ instance: inst, tab: 'general' })}
                        title={t('Ajustes y memoria RAM', 'Settings & RAM')}
                        className="rounded-lg border border-white/[0.07] bg-[#13161D] p-1.5 text-slate-400 transition active:scale-95 hover:border-white/30 hover:text-white"
                      >
                        <Settings size={13} />
                      </button>
                      <button
                        type="button"
                        onClick={() => onOpenFolder(inst.id)}
                        title={t('Abrir carpeta', 'Open folder')}
                        className="rounded-lg border border-white/[0.07] bg-[#13161D] p-1.5 text-slate-400 transition active:scale-95 hover:border-white/30 hover:text-white"
                      >
                        <FolderOpen size={13} />
                      </button>
                      <button
                        type="button"
                        disabled={isInstalling || isRunning}
                        onClick={() => onDeleteInstance(inst)}
                        title={t('Eliminar instancia', 'Delete instance')}
                        className="rounded-lg border border-white/[0.07] bg-[#13161D] p-1.5 text-slate-400 transition active:scale-95 hover:border-rose-500/40 hover:bg-rose-500/15 hover:text-rose-400 disabled:opacity-30"
                      >
                        <Trash2 size={13} />
                      </button>
                    </div>

                    <div>
                      {isRunning ? (
                        <button
                          type="button"
                          onClick={() => onStopInstance(inst.id)}
                          className="inline-flex items-center gap-1.5 rounded-xl bg-rose-600 px-3.5 py-1.5 text-xs font-semibold text-white transition active:scale-95 hover:bg-rose-500"
                        >
                          <Square size={11} fill="currentColor" />
                          <span>{t('Detener', 'Stop')}</span>
                        </button>
                      ) : hasInstallError ? (
                        <button
                          type="button"
                          onClick={() => onInstallInstance(inst)}
                          className="sk-btn-secondary py-1.5"
                        >
                          <RotateCw size={12} />
                          <span>{t('Reintentar', 'Retry')}</span>
                        </button>
                      ) : !inst.installed && !isInstalling ? (
                        <button
                          type="button"
                          onClick={() => onInstallInstance(inst)}
                          className="sk-btn-primary py-1.5"
                        >
                          <Download size={12} />
                          <span>{t('Instalar', 'Install')}</span>
                        </button>
                      ) : (
                        <button
                          type="button"
                          disabled={isInstalling}
                          onClick={() => onPlayInstance(inst)}
                          className="sk-btn-primary px-4 py-1.5"
                        >
                          <Play size={11} fill="currentColor" />
                          <span>{isInstalling ? `${progress.percent}%` : t('Jugar', 'Play')}</span>
                        </button>
                      )}
                    </div>
                  </div>
                  </div>
                </motion.article>
              )
            })}
          </motion.div>
        ) : (
          <div className="sk-card flex flex-col items-center justify-center py-16 text-center">
            <Box size={38} className="mb-3 text-slate-600" />
            <h2 className="text-base font-semibold text-white">
              {instances.length > 0
                ? t('Sin resultados', 'No results')
                : t('Tu biblioteca está vacía', 'Your library is empty')}
            </h2>
            <p className="mt-1 max-w-sm text-xs text-slate-400">
              {instances.length > 0
                ? t('Prueba otro término de búsqueda.', 'Try a different search term.')
                : t(
                    'Crea tu primera instancia o importa un .mrpack o enlace EMSP para despegar.',
                    'Create your first instance or import a .mrpack or EMSP link to take off.',
                  )}
            </p>
            {instances.length === 0 && (
              <button type="button" onClick={onOpenNewInstance} className="sk-btn-primary mt-5">
                <Plus size={15} />
                <span>{t('Nueva instancia', 'New instance')}</span>
              </button>
            )}
          </div>
        )}
      </div>

      {/* Modal para importar modpack desde archivo .mrpack o enlace EMSP */}
      <AnimatePresence>
        {importOpen && (
          <Modal
            title={t('Importar modpack', 'Import modpack')}
            subtitle={t(
              'Desde un archivo .mrpack o un enlace EMSP',
              'From a .mrpack file or an EMSP link',
            )}
            onClose={() => {
              if (!importingMrpack) setImportOpen(false)
            }}
          >
            <div className="space-y-4 p-5 text-xs leading-relaxed text-slate-300">
              <section className="rounded-xl border border-white/[0.08] bg-[#0F1218] p-4">
                <div className="flex items-center gap-2 text-sm font-semibold text-white">
                  <Download size={15} className="text-sky-400" />
                  <span>{t('Archivo .mrpack', '.mrpack file')}</span>
                </div>
                <p className="mt-1.5 text-slate-400">
                  {t(
                    'Elige un modpack de Modrinth o un .mrpack compartido por un amigo. Se instalarán todos sus mods y configuraciones.',
                    'Choose a Modrinth modpack or a .mrpack shared by a friend. All of its mods and settings will be installed.',
                  )}
                </p>
                <button
                  type="button"
                  disabled={importingMrpack}
                  onClick={() => void handleChooseMrpack()}
                  className="sk-btn-secondary mt-3 w-full"
                >
                  <Download size={14} />
                  <span>{t('Elegir archivo .mrpack', 'Choose .mrpack file')}</span>
                </button>
              </section>

              <section className="rounded-xl border border-white/[0.08] bg-[#0F1218] p-4">
                <div className="flex items-center gap-2 text-sm font-semibold text-white">
                  <Link2 size={15} className="text-emerald-400" />
                  <span>{t('Enlace EMSP', 'EMSP link')}</span>
                </div>
                <p className="mt-1.5 break-all text-slate-400">
                  {t(
                    'Pega un enlace con formato EMSP:usuario/modpack. Por ejemplo: EMSP:papelito69/cobblemon-definitive-jugadores-bd77a2',
                    'Paste a link in the form EMSP:user/modpack. For example: EMSP:papelito69/cobblemon-definitive-jugadores-bd77a2',
                  )}
                </p>
                <form
                  className="mt-3 flex gap-2"
                  onSubmit={(e) => {
                    e.preventDefault()
                    const link = emspLink.trim()
                    if (!link || importingMrpack) return
                    setImportOpen(false)
                    onImportEmsp(link)
                  }}
                >
                  <input
                    type="text"
                    value={emspLink}
                    onChange={(e) => setEmspLink(e.target.value)}
                    placeholder="EMSP:usuario/modpack"
                    spellCheck={false}
                    autoComplete="off"
                    className="sk-input min-w-0 flex-1"
                  />
                  <button
                    type="submit"
                    disabled={importingMrpack || !emspLink.trim()}
                    className="sk-btn-primary shrink-0"
                  >
                    {importingMrpack ? (
                      <Loader2 size={14} className="animate-spin" />
                    ) : (
                      <Link2 size={14} />
                    )}
                    <span>{t('Importar', 'Import')}</span>
                  </button>
                </form>
              </section>
            </div>
          </Modal>
        )}
      </AnimatePresence>

      {/* Modal de configuración, Mods instalados y Rendimiento por instancia */}
      <AnimatePresence>
        {settingsModal && (
          <InstanceSettingsModal
            key={`${settingsModal.instance.id}-${settingsModal.tab}`}
            instance={
              instances.find((item) => item.id === settingsModal.instance.id) ??
              settingsModal.instance
            }
            globalMemoryGb={globalMemoryGb}
            initialTab={settingsModal.tab}
            isRunning={runningIds.includes(settingsModal.instance.id)}
            onSaved={onInstanceUpdated}
            onNotify={onNotify}
            onClose={() => setSettingsModal(null)}
          />
        )}
      </AnimatePresence>

      {/* Modal para cambiar foto (PNG/JPG/WebP) o bloque 3D */}
      <AnimatePresence>
        {editingIconInst && (
          <Modal
            title={t('Icono de instancia', 'Instance icon')}
            subtitle={editingIconInst.name}
            onClose={() => {
              if (!iconBusy) setEditingIconInst(null)
            }}
          >
            <div className="space-y-4 p-5">
              <button
                type="button"
                disabled={iconBusy}
                onClick={() => void handleChooseCustomPng()}
                className="flex w-full items-center justify-center gap-2 rounded-xl border border-dashed border-white/[0.15] bg-[#0F1218] py-3.5 text-xs font-semibold text-slate-200 transition hover:border-[#0EA5E9] hover:text-white"
              >
                {iconBusy ? (
                  <Loader2 size={15} className="animate-spin text-sky-400" />
                ) : (
                  <ImagePlus size={15} className="text-sky-400" />
                )}
                <span>
                  {t(
                    'Subir imagen personalizada (.png / .jpg / .webp)',
                    'Upload custom image (.png / .jpg / .webp)',
                  )}
                </span>
              </button>

              <div>
                <p className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                  {t('O elegir un bloque 3D predeterminado', 'Or choose a default 3D block')}
                </p>
                <div className="grid grid-cols-4 gap-2">
                  {blockIcons.map(([key, label]) => (
                    <button
                      key={key}
                      type="button"
                      disabled={iconBusy}
                      title={label}
                      onClick={() => void handleChooseBlockIcon(key)}
                      className={`flex flex-col items-center gap-1 rounded-xl border bg-[#0F1218] p-2.5 transition ${
                        !editingIconInst.iconDataUrl && editingIconInst.icon === key
                          ? 'border-[#0EA5E9] bg-sky-500/15'
                          : 'border-white/[0.07] hover:border-white/[0.18]'
                      }`}
                    >
                      <BlockIcon icon={key} size={34} />
                    </button>
                  ))}
                </div>
              </div>
            </div>
          </Modal>
        )}
      </AnimatePresence>
    </div>
  )
}
