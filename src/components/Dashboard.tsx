import { useEffect, useState } from 'react'
import { motion } from 'framer-motion'
import {
  AlertTriangle,
  Download,
  FolderKanban,
  Loader2,
  Play,
  Plus,
  Square,
} from 'lucide-react'
import { useMotionPreference } from './Motion'
import { appleSpring, cardItem, reducedVariants, staggerContainer } from '../utils/animations'
import InstanceIcon from './InstanceIcon'
import ProjectCover from './ProjectCover'
import { useI18n } from '../lib/i18n'
import {
  formatError,
  isTauriRuntime,
  tauriApi,
  type InstallProgressEvent,
  type Instance,
  type JavaStatusReport,
  type ModrinthHit,
} from '../lib/tauri'
import type { TabId } from '../lib/state'

interface DashboardProps {
  username: string
  instances: Instance[]
  runningIds: string[]
  playSeconds: number
  memoryGb: number
  javaPath: string
  javaReport: JavaStatusReport | null
  installs: Record<string, InstallProgressEvent>
  onNavigate(tab: TabId): void
  onOpenNewInstance(): void
  onOpenJavaPrompt(): void
  onPlayInstance(instance: Instance): void
  onStopInstance(instanceId: string): void
  onInstallInstance(instance: Instance): void
  onInstanceCreated(): void
  onNotify(message: string): void
}

function formatDownloads(n: number, isEn: boolean): string {
  return Intl.NumberFormat(isEn ? 'en' : 'es', { notation: 'compact' }).format(n)
}

const WEEK_BAR_HEIGHTS = [24, 30, 18, 34, 28, 52, 26]
const WEEK_DAYS_ES = ['Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb', 'Dom']
const WEEK_DAYS_EN = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']

export default function Dashboard({
  username,
  instances,
  runningIds,
  playSeconds,
  memoryGb,
  javaPath,
  javaReport,
  installs,
  onNavigate,
  onOpenNewInstance,
  onOpenJavaPrompt,
  onPlayInstance,
  onStopInstance,
  onInstallInstance,
  onInstanceCreated,
  onNotify,
}: DashboardProps) {
  const [packs, setPacks] = useState<ModrinthHit[]>([])
  const [loadingPacks, setLoadingPacks] = useState(true)
  const [catalogError, setCatalogError] = useState('')
  const [installingPackId, setInstallingPackId] = useState<string | null>(null)

  const reduced = useMotionPreference()
  const { isEn, t } = useI18n()
  const container = reduced ? reducedVariants : staggerContainer
  const item = reduced ? reducedVariants : cardItem

  useEffect(() => {
    let live = true
    if (!isTauriRuntime()) {
      setLoadingPacks(false)
      setCatalogError(
        t(
          'Ejecuta Orbyn Launcher en Tauri para consultar Modrinth.',
          'Run Orbyn Launcher in Tauri to browse Modrinth.',
        ),
      )
      return
    }

    tauriApi.content
      .search({
        query: '',
        projectType: 'modpack',
        version: '',
        loader: '',
        offset: 0,
        limit: 3,
      })
      .then((res) => {
        if (live) setPacks(res.hits.slice(0, 3))
      })
      .catch(() => {
        if (live)
          setCatalogError(
            t(
              'No se pudo conectar con Modrinth en este momento.',
              'Could not connect to Modrinth right now.',
            ),
          )
      })
      .finally(() => {
        if (live) setLoadingPacks(false)
      })

    return () => {
      live = false
    }
  }, [t])

  const handleQuickGetModpack = async (pack: ModrinthHit) => {
    if (!isTauriRuntime() || installingPackId) return
    setInstallingPackId(pack.project_id)
    onNotify(
      t(
        `Obteniendo «${pack.title}» y configurando su instancia automáticamente...`,
        `Fetching "${pack.title}" and setting up its instance automatically...`,
      ),
    )
    try {
      const res = await tauriApi.content.installModpack({
        projectId: pack.project_id,
        javaPath,
      })
      onInstanceCreated()
      onNotify(res.message)
    } catch (err) {
      onNotify(`${t('No se pudo instalar', 'Could not install')} ${pack.title}: ${formatError(err)}`)
    } finally {
      setInstallingPackId(null)
    }
  }

  const recentInstances = [...instances]
    .sort((a, b) => (b.lastPlayed ?? b.createdAt) - (a.lastPlayed ?? a.createdAt))
    .slice(0, 3)

  const hours = Math.floor(playSeconds / 3600)
  const minutes = Math.floor((playSeconds % 3600) / 60)
  const activeDownloads = Object.values(installs).filter(
    (entry) => entry.status === 'queued' || entry.status === 'installing',
  )
  const todayIdx = (new Date().getDay() + 6) % 7
  const weekDays = isEn ? WEEK_DAYS_EN : WEEK_DAYS_ES
  const installedJavaMajors = Array.from(
    new Set((javaReport?.installations ?? []).map((j) => j.majorVersion)),
  )
    .sort((a, b) => b - a)
    .slice(0, 4)

  return (
    <motion.div
      variants={container}
      initial="hidden"
      animate="visible"
      className="orbit-canvas sk-workspace h-full overflow-y-auto p-6 select-none"
    >
      <div className="mx-auto max-w-[1220px] space-y-5">
        {/* Cabecera estilo Clásico */}
        <motion.header
          variants={item}
          className="flex flex-wrap items-center justify-between gap-4"
        >
          <div>
            <h1 className="text-[24px] font-bold tracking-tight text-white">
              {t('Listo para despegar,', 'Ready for liftoff,')} {username || t('Explorador', 'Explorer')}
            </h1>
            <p className="mt-0.5 text-xs text-zinc-400">
              {t(
                'Centro de control · Tus mundos configurados',
                'Mission control · Your configured worlds',
              )}
            </p>
          </div>

          <button
            type="button"
            onClick={onOpenNewInstance}
            className="orbit-btn-play inline-flex items-center gap-1.5 rounded-full px-4 py-2 text-xs font-bold active:scale-[0.98]"
          >
            <Plus size={14} strokeWidth={2.5} />
            <span>{t('Nueva instancia', 'New instance')}</span>
          </button>
        </motion.header>

        {/* Descargas activas */}
        {activeDownloads.length > 0 && (
          <motion.section variants={item} className="orbit-card space-y-2.5 rounded-2xl p-4">
            <p className="text-xs font-semibold text-white">
              {t('Instalaciones en curso', 'Active installations')}
            </p>
            {activeDownloads.map((dl) => {
              const inst = instances.find((i) => i.id === dl.instanceId)
              return (
                <div key={dl.instanceId} className="space-y-1.5">
                  <div className="flex items-center justify-between text-[11px] text-zinc-400">
                    <span className="truncate font-medium text-zinc-200">
                      {inst?.name ?? t('Instancia', 'Instance')} · {dl.phase}
                    </span>
                    <span className="font-mono font-semibold text-white tabular-nums">
                      {Math.round(dl.percent)}%
                    </span>
                  </div>
                  <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/[0.08]">
                    <div
                      className="h-full rounded-full bg-white transition-all duration-200"
                      style={{ width: `${dl.percent}%` }}
                    />
                  </div>
                </div>
              )
            })}
          </motion.section>
        )}

        {/* Bento Grid Principal: Instancias recientes + Telemetría de sesión */}
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
          {/* Izquierda: Tus instancias recientes */}
          <motion.section
            variants={item}
            className="orbit-card flex flex-col justify-between rounded-2xl p-5 lg:col-span-7"
          >
            <div>
              <div className="mb-4 flex items-center justify-between gap-3">
                <h2 className="text-[13.5px] font-semibold text-white">
                  {t('Tus instancias recientes', 'Your recent instances')}
                </h2>
                <button
                  type="button"
                  onClick={() => onNavigate('library')}
                  className="rounded-full border border-white/[0.08] bg-[#0B0D11] px-2.5 py-0.5 text-[11px] font-medium text-zinc-400 transition hover:border-white/[0.18] hover:text-white"
                >
                  {instances.length}{' '}
                  {isEn ? 'ready' : instances.length === 1 ? 'lista' : 'listas'}
                </button>
              </div>

              {recentInstances.length > 0 ? (
                <div className="space-y-2.5">
                  {recentInstances.map((inst) => {
                    const progress = installs[inst.id]
                    const isInstalling =
                      progress?.status === 'queued' || progress?.status === 'installing'
                    const isRunning = runningIds.includes(inst.id)
                    const ramGb = ((inst.memoryMb ?? memoryGb * 1024) / 1024).toFixed(
                      inst.memoryMb && inst.memoryMb % 1024 !== 0 ? 1 : 0,
                    )

                    return (
                      <motion.div
                        key={inst.id}
                        whileHover={reduced ? undefined : { y: -1 }}
                        transition={appleSpring}
                        className={`flex items-center justify-between gap-3 rounded-xl border bg-[#0B0D11]/90 px-4 py-3 transition ${
                          isRunning
                            ? 'border-emerald-500/45'
                            : 'border-white/[0.07] hover:border-white/[0.16]'
                        }`}
                      >
                        <div className="flex min-w-0 flex-1 items-center gap-3">
                          <div className="flex h-9 w-9 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-white/[0.08] bg-[#12161F]">
                            <InstanceIcon
                              icon={inst.icon}
                              iconDataUrl={inst.iconDataUrl}
                              name={inst.name}
                              size={inst.iconDataUrl ? 36 : 24}
                            />
                          </div>
                          <div className="min-w-0 flex-1">
                            <h3
                              className="truncate text-[13.5px] font-semibold text-white"
                              title={inst.name}
                            >
                              {inst.name}
                            </h3>
                            <p className="mt-0.5 truncate text-[11px] text-zinc-500">
                              {isInstalling
                                ? `${progress.phase} (${Math.round(progress.percent)}%)`
                                : `${inst.loader}${inst.loaderVersion ? ` ${inst.loaderVersion}` : ''} · ${inst.version} · ${ramGb} GB RAM`}
                            </p>
                          </div>
                        </div>

                        <div className="shrink-0">
                          {isRunning ? (
                            <button
                              type="button"
                              onClick={() => onStopInstance(inst.id)}
                              className="inline-flex items-center gap-1.5 rounded-lg bg-rose-600 px-3.5 py-1.5 text-xs font-semibold text-white transition hover:bg-rose-500"
                            >
                              <Square size={10} fill="currentColor" />
                              <span>{t('Detener', 'Stop')}</span>
                            </button>
                          ) : isInstalling ? (
                            <span className="inline-flex items-center gap-1.5 rounded-lg border border-white/[0.1] bg-[#181D27] px-3 py-1.5 font-mono text-xs font-semibold text-zinc-200">
                              <Loader2 size={12} className="animate-spin" />
                              <span>{Math.round(progress.percent)}%</span>
                            </span>
                          ) : !inst.installed ? (
                            <button
                              type="button"
                              onClick={() => onInstallInstance(inst)}
                              className="inline-flex items-center gap-1.5 rounded-lg border border-white/[0.14] bg-[#181D27] px-3.5 py-1.5 text-xs font-semibold text-white transition hover:border-white hover:bg-white hover:text-[#090B0E]"
                            >
                              <Download size={11} />
                              <span>{t('Instalar', 'Install')}</span>
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() => onPlayInstance(inst)}
                              className="inline-flex items-center gap-1.5 rounded-lg border border-white/[0.14] bg-[#181D27] px-3.5 py-1.5 text-xs font-semibold text-white transition hover:border-white hover:bg-white hover:text-[#090B0E]"
                            >
                              <Play size={10} fill="currentColor" />
                              <span>{t('Jugar', 'Play')}</span>
                            </button>
                          )}
                        </div>
                      </motion.div>
                    )
                  })}
                </div>
              ) : (
                <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-white/[0.1] bg-[#0B0D11]/60 py-9 text-center">
                  <span className="mb-2.5 flex h-10 w-10 items-center justify-center rounded-xl border border-white/[0.08] bg-[#12161F] text-zinc-400">
                    <FolderKanban size={18} />
                  </span>
                  <p className="text-sm font-semibold text-white">
                    {t('Aún no has creado mundos', 'No worlds created yet')}
                  </p>
                  <p className="mt-1 max-w-xs text-xs text-zinc-400">
                    {t(
                      'Crea una instancia Vanilla, Fabric o Forge, o instala un modpack abajo.',
                      'Create a Vanilla, Fabric, or Forge instance, or install a modpack below.',
                    )}
                  </p>
                  <button
                    type="button"
                    onClick={onOpenNewInstance}
                    className="sk-btn-primary mt-4"
                  >
                    <Plus size={14} />
                    <span>{t('Crear primera instancia', 'Create first instance')}</span>
                  </button>
                </div>
              )}
            </div>
          </motion.section>

          {/* Derecha: Telemetría de sesión */}
          <motion.section
            variants={item}
            className="orbit-card flex flex-col justify-between rounded-2xl p-5 lg:col-span-5"
          >
            <div>
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-[13.5px] font-semibold text-white">
                  {t('Telemetría de sesión', 'Session telemetry')}
                </h2>
                <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-400">
                  <span className="orbit-status-dot h-1.5 w-1.5 rounded-full" />
                  <span>Rust</span>
                </span>
              </div>

              <div className="mt-4">
                <p className="text-[32px] font-bold leading-none tracking-tight text-white tabular-nums">
                  {hours > 0 ? `${hours}h ${minutes}m` : `${minutes}m`}
                </p>
                <button
                  type="button"
                  onClick={onOpenJavaPrompt}
                  className="mt-2 inline-flex items-center gap-1.5 text-xs text-zinc-400 transition hover:text-white"
                >
                  {installedJavaMajors.length > 0 ? (
                    <span>
                      {t('Esta semana', 'This week')} · Java {installedJavaMajors.join(' / ')}{' '}
                      {t('listo', 'ready')}
                    </span>
                  ) : (
                    <>
                      <AlertTriangle size={12} className="text-amber-400" />
                      <span className="text-amber-300">
                        {t(
                          'Java automático al instalar · Pulsa para gestionar',
                          'Auto-Java on install · Click to manage',
                        )}
                      </span>
                    </>
                  )}
                </button>
              </div>
            </div>

            {/* Gráfico minimalista de barras de 7 días */}
            <div className="mt-6 grid h-16 grid-cols-7 items-end gap-2">
              {weekDays.map((day, idx) => {
                const isToday = idx === todayIdx
                const heightPx = isToday
                  ? Math.max(42, Math.min(56, 42 + Math.floor(playSeconds / 600)))
                  : WEEK_BAR_HEIGHTS[idx]
                return (
                  <div key={day} className="flex flex-col items-center gap-1.5" title={day}>
                    <div
                      className={`w-full rounded-md transition-all ${
                        isToday
                          ? 'bg-white shadow-[0_0_16px_rgba(255,255,255,0.25)]'
                          : 'bg-white/[0.12]'
                      }`}
                      style={{ height: `${heightPx}px` }}
                    />
                  </div>
                )
              })}
            </div>
          </motion.section>
        </div>

        {/* Fila inferior: Explorar Modpacks · Modrinth & CurseForge */}
        <motion.section variants={item}>
          <div className="mb-3 flex items-center justify-between">
            <h2 className="text-[13.5px] font-semibold text-white">
              {t(
                'Explorar Modpacks · Modrinth & CurseForge',
                'Explore Modpacks · Modrinth & CurseForge',
              )}
            </h2>
            <button
              type="button"
              onClick={() => onNavigate('content')}
              className="text-xs font-medium text-zinc-400 transition hover:text-white"
            >
              {t('Abrir catálogo →', 'Open catalog →')}
            </button>
          </div>

          {loadingPacks ? (
            <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
              {[0, 1, 2].map((idx) => (
                <div
                  key={idx}
                  className="h-48 animate-pulse rounded-2xl border border-white/[0.08] bg-[#12161F]"
                />
              ))}
            </div>
          ) : packs.length > 0 ? (
            <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
              {packs.map((pack) => {
                const isBusy = installingPackId === pack.project_id
                return (
                  <motion.article
                    key={pack.project_id}
                    whileHover={reduced ? undefined : { y: -2 }}
                    transition={appleSpring}
                    className="orbit-card group overflow-hidden rounded-2xl transition hover:border-white/[0.18]"
                  >
                    <ProjectCover
                      project={pack}
                      source="modrinth"
                      heightClass="h-28"
                      showSourceBadge
                    />

                    <div className="flex items-end justify-between gap-3 p-3.5">
                      <div className="min-w-0 flex-1">
                        <h3 className="truncate text-[13.5px] font-semibold text-white">
                          {pack.title}
                        </h3>
                        <p className="mt-0.5 truncate text-[11px] text-zinc-500">
                          Modrinth · {formatDownloads(pack.downloads, isEn)}{' '}
                          {t('descargas', 'downloads')}
                        </p>
                      </div>

                      <button
                        type="button"
                        disabled={!!installingPackId}
                        onClick={() => void handleQuickGetModpack(pack)}
                        className="shrink-0 rounded-full border border-white/[0.14] bg-[#181D27] px-3.5 py-1 text-[11.5px] font-semibold text-white transition hover:border-white hover:bg-white hover:text-[#090B0E] disabled:opacity-45"
                      >
                        {isBusy ? (
                          <Loader2 size={13} className="animate-spin" />
                        ) : (
                          t('Obtener', 'Get')
                        )}
                      </button>
                    </div>
                  </motion.article>
                )
              })}
            </div>
          ) : (
            <div className="orbit-card flex items-center justify-between gap-4 rounded-2xl p-4 text-xs text-zinc-400">
              <span>
                {catalogError || t('No hay modpacks disponibles ahora.', 'No modpacks available right now.')}
              </span>
              <button
                type="button"
                onClick={() => onNavigate('content')}
                className="sk-btn-secondary"
              >
                {t('Abrir catálogo', 'Open catalog')}
              </button>
            </div>
          )}
        </motion.section>
      </div>
    </motion.div>
  )
}
