import { useEffect, useMemo, useState } from 'react'
import { AnimatePresence, motion, type Variants } from 'framer-motion'
import {
  AlertTriangle,
  ArrowRight,
  Check,
  Download,
  Loader2,
  Package,
  Play,
  Plus,
  RotateCw,
  Search,
  Square,
} from 'lucide-react'
import { appleSpring, reducedVariants } from '../utils/animations'
import { useMotionPreference } from './Motion'
import AccountSwitcher from './AccountSwitcher'
import InstanceIcon from './InstanceIcon'
import { LoaderBadgeIcon } from './BrandIcons'
import OrbynLogo from './OrbynLogo'
import Modal from './Modal'
import { useI18n } from '../lib/i18n'
import {
  isTauriRuntime,
  tauriApi,
  type Account,
  type InstallProgressEvent,
  type Instance,
  type JavaStatusReport,
  type ModrinthHit,
} from '../lib/tauri'
import type { TabId } from '../lib/state'

type JavaMajor = 8 | 17 | 21 | 25

interface PlayViewProps {
  instances: Instance[]
  selectedInstanceId: string | null
  installs: Record<string, InstallProgressEvent>
  runningIds: string[]
  accounts: Account[]
  account: Account | null
  activeSkinUrl: string | null
  javaReport: JavaStatusReport | null
  onSelectInstance(instanceId: string): void
  onSelectAccount(accountId: string): void
  onRemoveAccount(accountId: string): void
  onOpenAccountModal(): void
  onPlay(instance: Instance): void
  onStop(instanceId: string): void
  onInstall(instance: Instance): void
  onOpenNewInstance(): void
  onOpenJavaPrompt(major: JavaMajor): void
  onNavigate(tab: TabId): void
}

/** Versión exacta de Java requerida según la versión de Minecraft (26+ → 25, 1.20.5–1.21 → 21, 1.17–1.20.4 → 17, resto → 8). */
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

function byRecent(a: Instance, b: Instance): number {
  return (b.lastPlayed ?? b.createdAt) - (a.lastPlayed ?? a.createdAt)
}

function isBusy(progress?: InstallProgressEvent): boolean {
  return progress?.status === 'queued' || progress?.status === 'installing'
}

const stagger: Variants = {
  hidden: { opacity: 0 },
  visible: { opacity: 1, transition: { staggerChildren: 0.06, delayChildren: 0.04 } },
}

const rise: Variants = {
  hidden: { opacity: 0, y: 14 },
  visible: { opacity: 1, y: 0, transition: appleSpring },
}

export default function PlayView({
  instances,
  selectedInstanceId,
  installs,
  runningIds,
  accounts,
  account,
  activeSkinUrl,
  javaReport,
  onSelectInstance,
  onSelectAccount,
  onRemoveAccount,
  onOpenAccountModal,
  onPlay,
  onStop,
  onInstall,
  onOpenNewInstance,
  onOpenJavaPrompt,
  onNavigate,
}: PlayViewProps) {
  const reduced = useMotionPreference()
  const { t } = useI18n()
  const spring = reduced ? { duration: 0 } : appleSpring
  const container = reduced ? reducedVariants : stagger
  const item = reduced ? reducedVariants : rise

  const [pickerOpen, setPickerOpen] = useState(false)
  const [pickerQuery, setPickerQuery] = useState('')
  const [featured, setFeatured] = useState<ModrinthHit | null>(null)
  const [featuredBroken, setFeaturedBroken] = useState(false)

  const sorted = useMemo(() => [...instances].sort(byRecent), [instances])
  const selected = useMemo(
    () => instances.find((i) => i.id === selectedInstanceId) ?? sorted[0] ?? null,
    [instances, selectedInstanceId, sorted],
  )

  // Dos tarjetas estables: las 2 más recientes; si la seleccionada no está, ocupa el segundo hueco
  const pair = useMemo(() => {
    const top = sorted.slice(0, 2)
    if (selected && !top.some((i) => i.id === selected.id)) {
      return top.length === 0 ? [selected] : [top[0], selected]
    }
    return top
  }, [sorted, selected])

  // Miniatura del banner inferior: un modpack destacado de Modrinth
  useEffect(() => {
    if (!isTauriRuntime()) return
    let live = true
    tauriApi.content
      .search({ query: '', projectType: 'modpack', version: '', loader: '', offset: 0, limit: 1 })
      .then((res) => {
        if (live) setFeatured(res.hits[0] ?? null)
      })
      .catch(() => {})
    return () => {
      live = false
    }
  }, [])

  const featuredThumb = (() => {
    if (!featured || featuredBroken) return null
    const candidate = featured.featured_gallery || featured.gallery?.[0] || featured.icon_url
    return candidate && candidate.startsWith('https://') ? candidate : null
  })()

  const progress = selected ? installs[selected.id] : undefined
  const installing = isBusy(progress)
  const installError = progress?.status === 'error'
  const running = !!selected && runningIds.includes(selected.id)
  const activeDownload =
    (installing ? progress : undefined) ?? Object.values(installs).find((p) => isBusy(p))

  const javaMajor = selected ? requiredJavaFor(selected.version) : 21
  const matchingJava =
    javaReport?.installations.find((j) =>
      javaMajor === 25 ? j.majorVersion >= 25 : j.majorVersion === javaMajor,
    ) ?? null
  const javaReady = !!matchingJava

  // ── Píldora de estado (esquina superior izquierda)
  const statusPill = (() => {
    if (running) return { tone: 'emerald', pulse: true, label: t('En ejecución', 'Running') }
    if (activeDownload) {
      return {
        tone: 'download',
        pulse: false,
        label: `${t('Descargando', 'Downloading')} · ${Math.round(activeDownload.percent)}%`,
      }
    }
    if (!selected) return { tone: 'muted', pulse: false, label: t('Sin instancias', 'No instances') }
    if (installError)
      return { tone: 'rose', pulse: false, label: t('Error de instalación', 'Install error') }
    if (!selected.installed)
      return { tone: 'amber', pulse: false, label: t('Pendiente de instalar', 'Install required') }
    if (javaReport && !javaReady)
      return { tone: 'amber', pulse: false, label: t(`Java ${javaMajor} requerido`, `Java ${javaMajor} required`) }
    return { tone: 'emerald', pulse: false, label: t('Listo para jugar', 'Ready to play') }
  })()

  const pillDot: Record<string, string> = {
    emerald: 'orbit-status-dot',
    download: 'bg-white',
    muted: 'bg-zinc-600',
    rose: 'bg-rose-500',
    amber: 'bg-amber-400',
  }
  const pillText: Record<string, string> = {
    emerald: 'text-emerald-400',
    download: 'text-zinc-200',
    muted: 'text-zinc-500',
    rose: 'text-rose-400',
    amber: 'text-amber-300',
  }

  // ── Toast de entorno (esquina inferior izquierda)
  const envToast = (() => {
    if (!selected) return null
    const loaderName = selected.loader === 'Vanilla' ? 'Minecraft' : selected.loader
    if (installing && progress) {
      return {
        tone: 'progress' as const,
        title: `${t('Preparando', 'Preparing')} ${loaderName} ${selected.version}`,
        subtitle: progress.phase || t('Descargando archivos verificados...', 'Downloading verified files...'),
        onClick: undefined,
      }
    }
    if (javaReport && !javaReady) {
      return {
        tone: 'warn' as const,
        title: t(`Java ${javaMajor} requerido`, `Java ${javaMajor} required`),
        subtitle: t('Pulsa para instalarlo en 1 clic', 'Click to install in 1 click'),
        onClick: () => onOpenJavaPrompt(javaMajor),
      }
    }
    if (!selected.installed) {
      return {
        tone: 'warn' as const,
        title: `${loaderName} ${selected.version} ${t('pendiente', 'pending')}`,
        subtitle: t('Se descargará al pulsar Instalar', 'Will download when you click Install'),
        onClick: undefined,
      }
    }
    if (!javaReport) {
      return {
        tone: 'progress' as const,
        title: t('Comprobando entorno', 'Checking environment'),
        subtitle: t('Detectando Java en tu equipo...', 'Detecting Java on your system...'),
        onClick: undefined,
      }
    }
    return {
      tone: 'ok' as const,
      title: `Java ${matchingJava?.majorVersion ?? javaMajor} & ${loaderName} ${t('listos', 'ready')}`,
      subtitle: matchingJava?.managed
        ? t('Instalado por el launcher', 'Managed by launcher')
        : t('Detectado en tu sistema', 'Detected on your system'),
      onClick: undefined,
    }
  })()

  // ── Botón principal
  const handlePrimary = () => {
    if (!selected) return onOpenNewInstance()
    if (running) return onStop(selected.id)
    if (installing) return
    if (installError || !selected.installed) return onInstall(selected)
    onPlay(selected)
  }

  const subtitle = selected
    ? `${selected.loader === 'Vanilla' ? 'Vanilla' : selected.loader}${
        selected.loaderVersion ? ` ${selected.loaderVersion}` : ''
      } Edition · Minecraft ${selected.version}`
    : t('Crea tu primera instancia para despegar', 'Create your first instance to take off')

  const filteredPicker = sorted.filter((inst) =>
    `${inst.name} ${inst.loader} ${inst.loaderVersion ?? ''} ${inst.version}`
      .toLowerCase()
      .includes(pickerQuery.trim().toLowerCase()),
  )

  return (
    <div className="orbit-canvas relative flex h-full w-full select-none flex-col overflow-hidden">
      <div aria-hidden="true" className="orbit-stars" />

      {/* Fila superior: estado + cuenta */}
      <div className="relative z-20 flex shrink-0 items-start justify-between px-6 pt-5">
        <motion.div
          key={statusPill.label}
          initial={reduced ? false : { opacity: 0, y: -4 }}
          animate={{ opacity: 1, y: 0 }}
          transition={spring}
          className="orbit-card flex items-center gap-2 rounded-full px-3 py-1.5"
        >
          {statusPill.tone === 'download' ? (
            <Loader2 size={11} className="animate-spin text-zinc-200" />
          ) : (
            <span
              className={`h-1.5 w-1.5 rounded-full ${pillDot[statusPill.tone]} ${
                statusPill.pulse ? 'animate-pulse' : ''
              }`}
            />
          )}
          <span
            className={`font-mono text-[10.5px] font-semibold uppercase tracking-[0.18em] ${pillText[statusPill.tone]}`}
          >
            {statusPill.label}
          </span>
        </motion.div>

        <AccountSwitcher
          accounts={accounts}
          account={account}
          activeSkinUrl={activeSkinUrl}
          onSelectAccount={onSelectAccount}
          onRemoveAccount={onRemoveAccount}
          onOpenAccountModal={onOpenAccountModal}
        />
      </div>

      {/* Bloque central */}
      <motion.div
        variants={container}
        initial="hidden"
        animate="visible"
        className="relative z-10 flex min-h-0 flex-1 flex-col items-center justify-center px-6"
      >
        <motion.div variants={item} className="mb-3 flex items-center justify-center">
          <OrbynLogo size={36} className="opacity-95" />
        </motion.div>
        <motion.h1
          variants={item}
          className="bg-gradient-to-b from-white to-zinc-400 bg-clip-text text-center text-[52px] font-semibold leading-none tracking-[-0.04em] text-transparent"
        >
          Orbyn
        </motion.h1>
        <motion.p
          variants={item}
          className="mt-4 text-center text-[11px] font-medium uppercase tracking-[0.25em] text-zinc-500"
        >
          {subtitle}
        </motion.p>

        {/* Tarjetas selectoras */}
        <motion.div variants={item} className="mt-8 w-full max-w-md">
          <div className="orbit-card grid grid-cols-2 gap-1.5 rounded-2xl p-1.5">
            {pair.length === 0 ? (
              <button
                type="button"
                onClick={onOpenNewInstance}
                className="col-span-2 flex h-[58px] items-center justify-center gap-2 rounded-xl border border-dashed border-white/[0.12] text-[12.5px] font-medium text-zinc-400 transition hover:border-white/[0.25] hover:text-white"
              >
                <Plus size={15} />
                <span>{t('Crea tu primera instancia', 'Create your first instance')}</span>
              </button>
            ) : (
              <>
                {pair.map((inst) => {
                  const isSel = inst.id === selected?.id
                  const instRunning = runningIds.includes(inst.id)
                  const instProgress = installs[inst.id]
                  return (
                    <button
                      key={inst.id}
                      type="button"
                      onClick={() => onSelectInstance(inst.id)}
                      aria-pressed={isSel}
                      className="relative flex h-[58px] min-w-0 items-center gap-3 rounded-xl px-3 text-left"
                    >
                      {isSel && (
                        <motion.span
                          layoutId="playSelectedCard"
                          transition={spring}
                          className="absolute inset-0 rounded-xl border border-white/[0.12] bg-[#1A2030]"
                        />
                      )}
                      <span
                        className={`relative z-10 flex h-9 w-9 shrink-0 items-center justify-center overflow-hidden rounded-lg transition-colors ${
                          isSel ? 'bg-white' : 'bg-[#181D27]'
                        }`}
                      >
                        {inst.iconDataUrl ? (
                          <InstanceIcon
                            icon={inst.icon}
                            iconDataUrl={inst.iconDataUrl}
                            name={inst.name}
                            size={36}
                          />
                        ) : (
                          <LoaderBadgeIcon
                            loader={inst.loader}
                            size={18}
                            className={isSel ? 'text-[#090B0E]' : 'text-zinc-400'}
                          />
                        )}
                      </span>
                      <span className="relative z-10 min-w-0 flex-1">
                        <span className="block truncate text-[13px] font-semibold text-white">
                          {inst.name}
                        </span>
                        <span className="block truncate font-mono text-[10.5px] text-zinc-500">
                          {isBusy(instProgress)
                            ? `${Math.round(instProgress!.percent)}% · ${t('descargando', 'downloading')}`
                            : `${inst.loader} ${inst.version}${inst.loaderVersion ? ` · ${inst.loaderVersion}` : ''}`}
                        </span>
                      </span>
                      <span
                        className={`relative z-10 flex h-4 w-4 shrink-0 items-center justify-center rounded-full border ${
                          isSel ? 'border-white' : 'border-zinc-600'
                        }`}
                      >
                        <AnimatePresence>
                          {isSel && (
                            <motion.span
                              initial={{ scale: 0 }}
                              animate={{ scale: 1 }}
                              exit={{ scale: 0 }}
                              transition={spring}
                              className="h-2 w-2 rounded-full bg-white"
                            />
                          )}
                        </AnimatePresence>
                      </span>
                      {instRunning && (
                        <span className="orbit-status-dot absolute right-2 top-2 z-10 h-1.5 w-1.5 rounded-full" />
                      )}
                    </button>
                  )
                })}
                {pair.length === 1 && (
                  <button
                    type="button"
                    onClick={onOpenNewInstance}
                    className="flex h-[58px] items-center justify-center gap-2 rounded-xl border border-dashed border-white/[0.1] text-[12px] font-medium text-zinc-500 transition hover:border-white/[0.22] hover:text-white"
                  >
                    <Plus size={14} />
                    <span>{t('Nueva instancia', 'New instance')}</span>
                  </button>
                )}
              </>
            )}
          </div>
        </motion.div>

        {/* Botón principal */}
        <motion.div variants={item} className="mt-3 w-full max-w-md">
          <motion.button
            type="button"
            onClick={handlePrimary}
            disabled={installing}
            whileHover={reduced || installing ? undefined : { y: -1 }}
            whileTap={reduced || installing ? undefined : { scale: 0.985 }}
            transition={spring}
            className="orbit-btn-play relative flex h-14 w-full items-center justify-center gap-3 overflow-hidden rounded-xl text-[14px] font-bold uppercase tracking-[0.22em] disabled:cursor-wait"
          >
            {installing && progress && (
              <motion.span
                aria-hidden="true"
                className="absolute inset-y-0 left-0 bg-black/10"
                initial={false}
                animate={{ width: `${progress.percent}%` }}
                transition={{ duration: 0.25 }}
              />
            )}
            <span className="relative z-10 flex items-center gap-3">
              {!selected ? (
                <>
                  <Plus size={16} strokeWidth={2.5} />
                  <span>{t('Crear instancia', 'Create instance')}</span>
                </>
              ) : running ? (
                <>
                  <Square size={13} fill="currentColor" className="text-rose-600" />
                  <span>{t('Detener', 'Stop')}</span>
                </>
              ) : installing ? (
                <>
                  <Loader2 size={16} className="animate-spin" />
                  <span>
                    {t('Descargando', 'Downloading')} {Math.round(progress?.percent ?? 0)}%
                  </span>
                </>
              ) : installError ? (
                <>
                  <RotateCw size={15} strokeWidth={2.5} />
                  <span>{t('Reintentar', 'Retry')}</span>
                </>
              ) : !selected.installed ? (
                <>
                  <Download size={16} strokeWidth={2.5} />
                  <span>{t('Instalar', 'Install')}</span>
                </>
              ) : (
                <>
                  <Play size={15} fill="currentColor" />
                  <span>{t('Jugar', 'Play')}</span>
                </>
              )}
            </span>
          </motion.button>
        </motion.div>

        {instances.length > 2 && (
          <motion.button
            variants={item}
            type="button"
            onClick={() => {
              setPickerQuery('')
              setPickerOpen(true)
            }}
            className="mt-4 text-[11.5px] font-medium text-zinc-500 underline-offset-4 transition hover:text-zinc-200 hover:underline"
          >
            {t('Ver todas las instancias', 'View all instances')} ({instances.length})
          </motion.button>
        )}
      </motion.div>

      {/* Toast de entorno (inferior izquierda) */}
      <AnimatePresence>
        {envToast && (
          <motion.div
            key={envToast.title}
            initial={reduced ? false : { opacity: 0, x: -12 }}
            animate={{ opacity: 1, x: 0 }}
            exit={{ opacity: 0, x: -12 }}
            transition={spring}
            className="absolute bottom-[108px] left-5 z-20"
          >
            <button
              type="button"
              disabled={!envToast.onClick}
              onClick={envToast.onClick}
              className="orbit-card flex max-w-[280px] items-center gap-3 rounded-2xl py-3 pl-3 pr-5 text-left shadow-[0_20px_40px_-20px_rgba(0,0,0,0.8)] disabled:cursor-default"
            >
              <span
                className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full border ${
                  envToast.tone === 'ok'
                    ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-400'
                    : envToast.tone === 'warn'
                      ? 'border-amber-500/40 bg-amber-500/10 text-amber-300'
                      : 'border-white/[0.12] bg-white/[0.04] text-zinc-300'
                }`}
              >
                {envToast.tone === 'ok' ? (
                  <Check size={15} strokeWidth={2.5} />
                ) : envToast.tone === 'warn' ? (
                  <AlertTriangle size={14} />
                ) : (
                  <Loader2 size={14} className="animate-spin" />
                )}
              </span>
              <span className="min-w-0">
                <span className="block truncate text-[13px] font-semibold text-white">
                  {envToast.title}
                </span>
                <span className="block truncate text-[11.5px] text-zinc-500">{envToast.subtitle}</span>
              </span>
            </button>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Banner inferior compacto */}
      <div className="relative z-10 flex shrink-0 justify-center px-6 pb-5">
        <motion.button
          type="button"
          onClick={() => onNavigate('content')}
          initial={reduced ? false : { opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ ...spring, delay: reduced ? 0 : 0.18 }}
          className="orbit-card group flex w-full max-w-2xl items-center gap-4 rounded-2xl p-2.5 pr-3 text-left transition hover:border-white/[0.16]"
        >
          <span className="relative flex h-14 w-24 shrink-0 items-center justify-center overflow-hidden rounded-xl bg-[#181D27]">
            {featuredThumb ? (
              <img
                src={featuredThumb}
                alt=""
                loading="lazy"
                referrerPolicy="no-referrer"
                onError={() => setFeaturedBroken(true)}
                className="h-full w-full object-cover transition duration-300 group-hover:scale-105"
              />
            ) : (
              <Package size={20} className="text-zinc-500" />
            )}
          </span>
          <span className="min-w-0 flex-1">
            <span className="block font-mono text-[9.5px] font-semibold uppercase tracking-[0.22em] text-zinc-500">
              {t('Explorar contenido', 'Browse content')}
            </span>
            <span className="mt-1 block truncate text-[14px] font-semibold text-white">
              {t('Descubre modpacks y shaders en Modrinth', 'Discover modpacks & shaders on Modrinth')}
            </span>
          </span>
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-white/[0.1] bg-[#181D27] text-zinc-300 transition group-hover:border-white/[0.25] group-hover:text-white">
            <ArrowRight size={15} />
          </span>
        </motion.button>
      </div>

      {/* Selector completo de instancias */}
      <AnimatePresence>
        {pickerOpen && (
          <Modal
            title={t('Elegir instancia', 'Choose instance')}
            subtitle={`${instances.length} ${t('instancias configuradas', 'configured instances')}`}
            onClose={() => setPickerOpen(false)}
          >
            <div className="space-y-3 p-4">
              <div className="relative">
                <Search
                  size={14}
                  className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-zinc-500"
                />
                <input
                  autoFocus
                  value={pickerQuery}
                  onChange={(e) => setPickerQuery(e.target.value)}
                  placeholder={t(
                    'Buscar por nombre, cargador o versión...',
                    'Search by name, loader, or version...',
                  )}
                  className="sk-input py-2 pl-9 text-xs"
                />
              </div>
              <div className="max-h-[50vh] space-y-1 overflow-y-auto pr-0.5">
                {filteredPicker.map((inst) => {
                  const isSel = inst.id === selected?.id
                  return (
                    <button
                      key={inst.id}
                      type="button"
                      onClick={() => {
                        onSelectInstance(inst.id)
                        setPickerOpen(false)
                      }}
                      className={`flex w-full items-center gap-3 rounded-xl border px-3 py-2.5 text-left transition ${
                        isSel
                          ? 'border-white/[0.14] bg-[#1A2030]'
                          : 'border-transparent hover:border-white/[0.08] hover:bg-white/[0.03]'
                      }`}
                    >
                      <span className="flex h-9 w-9 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-[#181D27]">
                        <InstanceIcon
                          icon={inst.icon}
                          iconDataUrl={inst.iconDataUrl}
                          name={inst.name}
                          size={inst.iconDataUrl ? 36 : 24}
                        />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[13px] font-semibold text-white">
                          {inst.name}
                        </span>
                        <span className="block truncate font-mono text-[10.5px] text-zinc-500">
                          {inst.loader} {inst.version}
                          {inst.loaderVersion ? ` · ${inst.loaderVersion}` : ''}
                          {!inst.installed && ` · ${t('pendiente', 'pending')}`}
                        </span>
                      </span>
                      <span
                        className={`flex h-4 w-4 shrink-0 items-center justify-center rounded-full border ${
                          isSel ? 'border-white' : 'border-zinc-600'
                        }`}
                      >
                        {isSel && <span className="h-2 w-2 rounded-full bg-white" />}
                      </span>
                    </button>
                  )
                })}
                {filteredPicker.length === 0 && (
                  <p className="py-6 text-center text-xs text-zinc-500">
                    {t(
                      'Ninguna instancia coincide con la búsqueda.',
                      'No instances match your search.',
                    )}
                  </p>
                )}
              </div>
            </div>
          </Modal>
        )}
      </AnimatePresence>
    </div>
  )
}
