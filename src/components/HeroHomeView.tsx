import { useMemo, useState } from 'react'
import { AnimatePresence, motion } from 'framer-motion'
import { open } from '@tauri-apps/plugin-dialog'
import {
  AlertTriangle,
  Compass,
  Download,
  FolderOpen,
  ImagePlus,
  Loader2,
  Package,
  Play,
  Plus,
  RotateCw,
  Settings,
  Sparkles,
  Square,
} from 'lucide-react'
import { appleSpring, heroCrossfadeVariants, reducedVariants } from '../utils/animations'
import { useMotionPreference } from './Motion'
import CoverMedia from './CoverMedia'
import InstanceIcon from './InstanceIcon'
import { LoaderBadgeIcon } from './BrandIcons'
import OrbynLogo from './OrbynLogo'
import { useI18n } from '../lib/i18n'
import {
  formatError,
  isTauriRuntime,
  tauriApi,
  type HomeBackgroundItem,
  type InstallProgressEvent,
  type Instance,
  type JavaStatusReport,
} from '../lib/tauri'
import type { TabId } from '../lib/state'
import type { InstanceModalTab } from './InstanceSettingsModal'

type JavaMajor = 8 | 17 | 21 | 25

function requiredJavaFor(mcVersion: string): JavaMajor {
  const clean = mcVersion.trim()
  const modernMatch = /^(\d+)\.(\d+)/.exec(clean)
  if (modernMatch) {
    const major = Number(modernMatch[1])
    const minor = Number(modernMatch[2])
    if (major >= 26) return 25
    if (major === 1) {
      const patchMatch = /^1\.\d+\.(\d+)/.exec(clean)
      const patch = patchMatch ? Number(patchMatch[1]) : 0
      if (minor > 20 || (minor === 20 && patch >= 5)) return 21
      if (minor >= 17) return 17
      return 8
    }
  }
  const snapMatch = /^(\d{2})w(\d{2})/.exec(clean)
  if (snapMatch) {
    const year = Number(snapMatch[1])
    const week = Number(snapMatch[2])
    if (year >= 26) return 25
    if (year >= 25 || (year === 24 && week >= 14)) return 21
    if (year >= 22 || (year === 21 && week >= 19)) return 17
    return 8
  }
  return 21
}

function formatRamLabel(memoryMb: number | null, globalMemoryGb: number): string {
  const gb = (memoryMb ?? globalMemoryGb * 1024) / 1024
  return Number.isInteger(gb) ? `${gb} GB RAM` : `${gb.toFixed(1)} GB RAM`
}

export interface HeroHomeViewProps {
  instances: Instance[]
  selectedInstanceId: string | null
  installs: Record<string, InstallProgressEvent>
  runningIds: string[]
  launchingIds: string[]
  globalMemoryGb: number
  javaReport: JavaStatusReport | null
  activeHomeBackground: HomeBackgroundItem | null
  animationsPaused: boolean
  onPlay(instance: Instance): void
  onStop(instanceId: string): void
  onInstall(instance: Instance): void
  onOpenNewInstance(): void
  onOpenInstance(instance: Instance): void
  onOpenFolder(instanceId: string): void
  onOpenInstanceSettings(instance: Instance, tab: InstanceModalTab): void
  onInstanceUpdated(updated: Instance): void
  onOpenJavaPrompt(major: JavaMajor): void
  onNavigate(tab: TabId): void
  onNotify(message: string): void
}

/**
 * Vista Principal Full-Bleed estilo Hero (Apple Glassmorphism):
 * - Fondo dinámico 100% a sangre con fundido cruzado (400ms) + Ken Burns GPU + video/GIF/fallback.
 * - Degradados oscuros sutiles en bordes izquierdo e inferior para máxima legibilidad.
 * - Barra flotante de lanzamiento en esquina inferior derecha con metadatos, accesos rápidos y botón Jugar.
 */
export default function HeroHomeView({
  instances,
  selectedInstanceId,
  installs,
  runningIds,
  launchingIds,
  globalMemoryGb,
  javaReport,
  activeHomeBackground,
  animationsPaused,
  onPlay,
  onStop,
  onInstall,
  onOpenNewInstance,
  onOpenFolder,
  onOpenInstanceSettings,
  onInstanceUpdated,
  onOpenJavaPrompt,
  onNavigate,
  onNotify,
}: HeroHomeViewProps) {
  const reduced = useMotionPreference()
  const { t } = useI18n()
  const spring = reduced ? { duration: 0 } : appleSpring
  const [coverBusy, setCoverBusy] = useState(false)

  const sorted = useMemo(
    () =>
      [...instances].sort((a, b) => (b.lastPlayed ?? b.createdAt) - (a.lastPlayed ?? a.createdAt)),
    [instances],
  )

  const selected = useMemo(
    () => instances.find((i) => i.id === selectedInstanceId) ?? sorted[0] ?? null,
    [instances, selectedInstanceId, sorted],
  )

  const progress = selected ? installs[selected.id] : undefined
  const isInstalling = progress?.status === 'queued' || progress?.status === 'installing'
  const installError = progress?.status === 'error'
  const isRunning = !!selected && runningIds.includes(selected.id)
  const isLaunching = !!selected && launchingIds.includes(selected.id)

  const javaMajor = selected ? requiredJavaFor(selected.version) : 21
  const matchingJava =
    javaReport?.installations.find((j) =>
      javaMajor === 25 ? j.majorVersion >= 25 : j.majorVersion === javaMajor,
    ) ?? null
  const javaMissing = !!selected && !!javaReport && !matchingJava

  const handleQuickChangeCover = async () => {
    if (!selected || !isTauriRuntime() || coverBusy) return
    let picked: string | string[] | null = null
    try {
      picked = await open({
        multiple: false,
        title: t(
          'Seleccionar portada (imagen, GIF o video MP4/WebM)',
          'Select cover (image, GIF, or MP4/WebM video)',
        ),
        filters: [
          {
            name: t('Portada animada o imagen', 'Animated cover or image'),
            extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'mp4', 'webm'],
          },
        ],
      })
    } catch (err) {
      onNotify(formatError(err))
      return
    }
    if (typeof picked !== 'string') return

    setCoverBusy(true)
    try {
      const updated = await tauriApi.instances.setCustomCover(selected.id, picked)
      onInstanceUpdated(updated)
      onNotify(
        t(
          `Portada actualizada para «${updated.name}».`,
          `Cover updated for "${updated.name}".`,
        ),
      )
    } catch (err) {
      onNotify(formatError(err))
    } finally {
      setCoverBusy(false)
    }
  }

  const handlePrimaryClick = () => {
    if (!selected) return onOpenNewInstance()
    if (isRunning) return onStop(selected.id)
    if (isInstalling || isLaunching) return
    if (installError || !selected.installed) return onInstall(selected)
    onPlay(selected)
  }

  const heroKey = selected
    ? `${selected.id}:${selected.coverPath ?? ''}:${selected.coverUrl ?? ''}:${activeHomeBackground?.filePath ?? ''}`
    : `empty:${activeHomeBackground?.filePath ?? ''}`

  const statusMeta = (() => {
    if (!selected) return null
    if (isRunning) {
      return {
        dot: 'orbit-status-dot animate-pulse',
        text: 'text-emerald-300',
        label: t('En ejecución', 'Running'),
        onClick: undefined,
      }
    }
    if (isLaunching) {
      return {
        dot: 'bg-sky-400 animate-pulse',
        text: 'text-sky-200',
        label: t('Iniciando Minecraft...', 'Launching Minecraft...'),
        onClick: undefined,
      }
    }
    if (isInstalling && progress) {
      return {
        dot: 'bg-white animate-pulse',
        text: 'text-zinc-100',
        label: `${progress.phase || t('Instalando', 'Installing')} · ${Math.round(progress.percent)}%`,
        onClick: undefined,
      }
    }
    if (installError) {
      return {
        dot: 'bg-rose-500',
        text: 'text-rose-300',
        label: t('Error de instalación', 'Install error'),
        onClick: undefined,
      }
    }
    if (!selected.installed) {
      return {
        dot: 'bg-amber-400',
        text: 'text-amber-200',
        label: t('Pendiente de instalar', 'Ready to install'),
        onClick: undefined,
      }
    }
    if (javaMissing) {
      return {
        dot: 'bg-amber-400 animate-pulse',
        text: 'text-amber-200',
        label: t(`Java ${javaMajor} requerido · Instalar`, `Java ${javaMajor} required · Install`),
        onClick: () => onOpenJavaPrompt(javaMajor),
      }
    }
    return {
      dot: 'orbit-status-dot',
      text: 'text-emerald-300',
      label: t('Listo para jugar', 'Ready to play'),
      onClick: undefined,
    }
  })()

  return (
    <div className="orbyn-hero-overlay relative h-full w-full select-none overflow-hidden bg-[#07090D]">
      {/* Fondo Hero Full-Bleed con fundido cruzado de 400ms y efecto Ken Burns sutil */}
      <AnimatePresence mode="sync">
        <motion.div
          key={heroKey}
          variants={reduced ? reducedVariants : heroCrossfadeVariants}
          initial="hidden"
          animate="visible"
          exit="exit"
          className="absolute inset-0 z-0"
        >
          <CoverMedia
            instance={selected}
            globalBackgroundPath={activeHomeBackground?.filePath ?? null}
            globalBackgroundType={activeHomeBackground?.mediaType ?? null}
            paused={animationsPaused}
            kenBurns={!reduced}
          />
        </motion.div>
      </AnimatePresence>

      {/* Degradados sutiles en bordes izquierdo, inferior y superior para contraste cristalino */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 z-[1]"
        style={{
          background:
            'linear-gradient(90deg, rgba(6,8,13,0.72) 0%, rgba(6,8,13,0.22) 26%, transparent 52%), linear-gradient(0deg, rgba(6,8,13,0.86) 0%, rgba(6,8,13,0.34) 28%, transparent 58%)',
        }}
      />

      {/* Píldora discreta de estado + botón rápido "Cambiar portada" (superior izquierda junto al dock) */}
      {selected && (
        <div className="absolute left-[88px] top-3.5 z-20 flex flex-wrap items-center gap-2">
          {statusMeta && (
            <button
              type="button"
              disabled={!statusMeta.onClick}
              onClick={statusMeta.onClick}
              className={`orbyn-hero-glass inline-flex items-center gap-2 rounded-full px-3 py-1.5 text-[11px] font-semibold tracking-wide transition ${
                statusMeta.onClick ? 'cursor-pointer hover:border-amber-300/50 active:scale-95' : 'cursor-default'
              }`}
            >
              {isInstalling || isLaunching ? (
                <Loader2 size={11} className="animate-spin text-white" />
              ) : (
                <span className={`h-2 w-2 rounded-full ${statusMeta.dot}`} />
              )}
              <span className={statusMeta.text}>{statusMeta.label}</span>
            </button>
          )}

          <motion.button
            type="button"
            disabled={coverBusy}
            whileHover={reduced ? undefined : { scale: 1.03 }}
            whileTap={reduced ? undefined : { scale: 0.95 }}
            transition={spring}
            onClick={() => void handleQuickChangeCover()}
            className="orbyn-hero-glass inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-[11px] font-medium text-zinc-200 transition hover:border-white/30 hover:text-white disabled:opacity-50"
          >
            {coverBusy ? (
              <Loader2 size={11} className="animate-spin" />
            ) : (
              <ImagePlus size={12} />
            )}
            <span>{t('Cambiar portada', 'Change cover')}</span>
          </motion.button>
        </div>
      )}

      {/* Estado vacío elegante cuando el usuario aún no tiene instancias */}
      {!selected && (
        <div className="relative z-20 flex h-full w-full items-center justify-center pl-[72px] pr-6">
          <motion.div
            initial={reduced ? false : { opacity: 0, y: 16, scale: 0.96 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            transition={spring}
            className="orbyn-hero-glass flex max-w-md flex-col items-center rounded-3xl p-8 text-center"
          >
            <div className="mb-4 flex h-14 w-14 items-center justify-center rounded-2xl border border-white/15 bg-white/[0.06] shadow-xl">
              <OrbynLogo size={34} />
            </div>
            <h1 className="text-2xl font-bold tracking-tight text-white">
              {t('Bienvenido a Orbyn', 'Welcome to Orbyn')}
            </h1>
            <p className="mt-2 text-xs leading-relaxed text-zinc-300">
              {t(
                'Crea tu primera instancia Vanilla, Fabric, Forge o NeoForge, o instala un modpack oficial en 1 clic.',
                'Create your first Vanilla, Fabric, Forge, or NeoForge instance, or install an official modpack in 1 click.',
              )}
            </p>
            <div className="mt-6 flex flex-wrap items-center justify-center gap-2.5">
              <motion.button
                type="button"
                whileHover={reduced ? undefined : { scale: 1.03 }}
                whileTap={reduced ? undefined : { scale: 0.95 }}
                transition={spring}
                onClick={onOpenNewInstance}
                className="inline-flex items-center gap-2 rounded-2xl bg-white px-5 py-2.5 text-xs font-bold text-[#090B0E] shadow-xl transition hover:bg-zinc-100"
              >
                <Plus size={15} strokeWidth={2.4} />
                <span>{t('Nueva instancia', 'New instance')}</span>
              </motion.button>
              <motion.button
                type="button"
                whileHover={reduced ? undefined : { scale: 1.03 }}
                whileTap={reduced ? undefined : { scale: 0.95 }}
                transition={spring}
                onClick={() => onNavigate('content')}
                className="inline-flex items-center gap-2 rounded-2xl border border-white/15 bg-white/[0.08] px-4 py-2.5 text-xs font-semibold text-white backdrop-blur-xl transition hover:bg-white/[0.14]"
              >
                <Compass size={14} />
                <span>{t('Explorar Modpacks', 'Browse Modpacks')}</span>
              </motion.button>
            </div>
          </motion.div>
        </div>
      )}

      {/* Barra Flotante de Lanzamiento (Inferior Derecha) + Barra de progreso si descarga */}
      {selected && (
        <motion.div
          key={selected.id}
          initial={reduced ? false : { opacity: 0, y: 16, scale: 0.98 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          transition={spring}
          className="absolute bottom-5 right-5 z-20 flex max-w-[calc(100%-108px)] flex-col items-end gap-2.5"
        >
          {/* Progreso en vivo cuando la instancia está descargando / instalando */}
          <AnimatePresence>
            {isInstalling && progress && (
              <motion.div
                initial={{ opacity: 0, y: 8, scale: 0.96 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, y: 6, scale: 0.96 }}
                transition={spring}
                className="orbyn-hero-glass w-full min-w-[300px] max-w-md rounded-2xl px-4 py-2.5"
              >
                <div className="flex items-center justify-between gap-3 text-[11px]">
                  <span className="truncate font-medium text-zinc-200">
                    {progress.phase || t('Descargando archivos...', 'Downloading files...')}
                  </span>
                  <span className="shrink-0 font-mono font-bold text-white tabular-nums">
                    {Math.round(progress.percent)}%
                  </span>
                </div>
                <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-white/[0.12]">
                  <motion.div
                    className="h-full rounded-full bg-white shadow-[0_0_12px_rgba(255,255,255,0.75)]"
                    initial={false}
                    animate={{ width: `${Math.min(100, Math.max(4, progress.percent))}%` }}
                    transition={{ duration: 0.25, ease: 'easeOut' }}
                  />
                </div>
              </motion.div>
            )}
          </AnimatePresence>

          {/* Alerta de error de instalación si ocurrió un fallo */}
          {installError && progress?.error && (
            <div className="orbyn-hero-glass flex max-w-md items-center gap-2 rounded-2xl border-rose-400/40 bg-rose-950/70 px-3.5 py-2 text-[11px] text-rose-200">
              <AlertTriangle size={13} className="shrink-0 text-rose-400" />
              <span className="line-clamp-2">{progress.error}</span>
            </div>
          )}

          {/* Dock Flotante Principal de Lanzamiento */}
          <div className="orbyn-hero-glass flex flex-wrap items-center gap-3 rounded-2xl p-2.5 pl-3">
            {/* Ícono + Título + Metadatos (Versión • Loader • RAM) */}
            <div className="flex min-w-0 items-center gap-3 pr-1">
              <div className="flex h-11 w-11 shrink-0 items-center justify-center overflow-hidden rounded-xl border border-white/15 bg-black/50 shadow-lg">
                <InstanceIcon
                  icon={selected.icon}
                  iconDataUrl={selected.iconDataUrl}
                  name={selected.name}
                  size={selected.iconDataUrl ? 44 : 30}
                />
              </div>
              <div className="min-w-0 max-w-[230px] sm:max-w-[270px]">
                <h2
                  className="truncate text-[14.5px] font-bold leading-tight tracking-tight text-white"
                  title={selected.name}
                >
                  {selected.name}
                </h2>
                <div className="mt-1 flex flex-wrap items-center gap-1.5 font-mono text-[10.5px] font-medium text-zinc-300/90">
                  <span className="inline-flex items-center gap-1">
                    <LoaderBadgeIcon loader={selected.loader} size={11} />
                    <span>{selected.version}</span>
                  </span>
                  <span className="text-white/30">•</span>
                  <span className="uppercase" title={t('Cargador', 'Loader')}>
                    {selected.loader}
                    {selected.loaderVersion ? ` ${selected.loaderVersion}` : ''}
                  </span>
                  <span className="text-white/30">•</span>
                  <button
                    type="button"
                    onClick={() => onOpenInstanceSettings(selected, 'general')}
                    className="transition hover:text-white hover:underline"
                    title={t('Configurar RAM y rendimiento', 'Configure RAM & performance')}
                  >
                    {formatRamLabel(selected.memoryMb, globalMemoryGb)}
                  </button>
                </div>
              </div>
            </div>

            {/* Separador vertical */}
            <div className="hidden h-7 w-px bg-white/[0.12] sm:block" />

            {/* Botones rápidos: Mods, Ajustes, Carpeta, Cambiar Portada */}
            <div className="flex items-center gap-1">
              <motion.button
                type="button"
                whileHover={reduced ? undefined : { scale: 1.08 }}
                whileTap={reduced ? undefined : { scale: 0.92 }}
                transition={spring}
                onClick={() => onOpenInstanceSettings(selected, 'mods')}
                title={t('Mods instalados', 'Installed mods')}
                className="flex h-9 w-9 items-center justify-center rounded-xl border border-white/[0.08] bg-white/[0.05] text-zinc-300 transition hover:border-white/25 hover:bg-white/[0.12] hover:text-white"
              >
                <Package size={15} />
              </motion.button>

              <motion.button
                type="button"
                whileHover={reduced ? undefined : { scale: 1.08 }}
                whileTap={reduced ? undefined : { scale: 0.92 }}
                transition={spring}
                onClick={() => onOpenInstanceSettings(selected, 'general')}
                title={t('Ajustes de instancia y RAM', 'Instance settings & RAM')}
                className="flex h-9 w-9 items-center justify-center rounded-xl border border-white/[0.08] bg-white/[0.05] text-zinc-300 transition hover:border-white/25 hover:bg-white/[0.12] hover:text-white"
              >
                <Settings size={15} />
              </motion.button>

              <motion.button
                type="button"
                whileHover={reduced ? undefined : { scale: 1.08 }}
                whileTap={reduced ? undefined : { scale: 0.92 }}
                transition={spring}
                onClick={() => onOpenFolder(selected.id)}
                title={t('Abrir carpeta de la instancia', 'Open instance folder')}
                className="flex h-9 w-9 items-center justify-center rounded-xl border border-white/[0.08] bg-white/[0.05] text-zinc-300 transition hover:border-white/25 hover:bg-white/[0.12] hover:text-white"
              >
                <FolderOpen size={15} />
              </motion.button>
            </div>

            {/* Botón Principal de Alto Contraste: Jugar / Preparando / Instalar / Detener */}
            <motion.button
              type="button"
              disabled={isInstalling || isLaunching}
              whileHover={reduced || isInstalling || isLaunching ? undefined : { scale: 1.03 }}
              whileTap={reduced || isInstalling || isLaunching ? undefined : { scale: 0.95 }}
              transition={spring}
              onClick={handlePrimaryClick}
              className={`relative flex h-11 min-w-[144px] items-center justify-center gap-2 overflow-hidden rounded-xl px-6 text-[13px] font-bold tracking-wide shadow-2xl transition active:scale-95 ${
                isRunning
                  ? 'bg-rose-600 text-white shadow-[0_12px_30px_-8px_rgba(225,29,72,0.7)] hover:bg-rose-500'
                  : isInstalling || isLaunching
                    ? 'border border-white/20 bg-white/[0.14] text-white'
                    : 'bg-white text-[#090B0E] shadow-[0_14px_34px_-10px_rgba(255,255,255,0.6)] hover:bg-zinc-100'
              }`}
            >
              {/* Barra fluida de progreso y pulso sutil mientras prepara/inicia */}
              {(isInstalling || isLaunching) && (
                <>
                  <motion.span
                    aria-hidden="true"
                    className="absolute inset-y-0 left-0 bg-white/20"
                    initial={{ width: '10%' }}
                    animate={{
                      width: isInstalling
                        ? `${Math.min(100, Math.max(8, progress?.percent ?? 12))}%`
                        : '100%',
                    }}
                    transition={{ duration: isLaunching ? 1.8 : 0.25, ease: 'easeOut' }}
                  />
                  <span
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-0 animate-pulse bg-gradient-to-r from-transparent via-white/15 to-transparent"
                  />
                </>
              )}

              <span className="relative z-10 flex items-center gap-2">
                {isRunning ? (
                  <>
                    <Square size={12} fill="currentColor" />
                    <span>{t('Detener', 'Stop')}</span>
                  </>
                ) : isLaunching ? (
                  <>
                    <Loader2 size={14} className="animate-spin" />
                    <span>{t('Iniciando...', 'Launching...')}</span>
                  </>
                ) : isInstalling ? (
                  <>
                    <Loader2 size={14} className="animate-spin" />
                    <span className="font-mono tabular-nums">
                      {Math.round(progress?.percent ?? 0)}%
                    </span>
                  </>
                ) : installError ? (
                  <>
                    <RotateCw size={14} />
                    <span>{t('Reintentar', 'Retry')}</span>
                  </>
                ) : !selected.installed ? (
                  <>
                    <Download size={14} strokeWidth={2.3} />
                    <span>{t('Instalar', 'Install')}</span>
                  </>
                ) : (
                  <>
                    <Play size={14} fill="currentColor" />
                    <span>{t('Jugar', 'Play')}</span>
                    {selected.performanceProfile && (
                      <Sparkles size={12} className="text-emerald-600" />
                    )}
                  </>
                )}
              </span>
            </motion.button>
          </div>
        </motion.div>
      )}
    </div>
  )
}
