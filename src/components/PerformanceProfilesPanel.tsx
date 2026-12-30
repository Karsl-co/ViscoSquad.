import { useCallback, useEffect, useState } from 'react'
import {
  Check,
  CheckCircle2,
  Cpu,
  Feather,
  Flame,
  Gauge,
  Loader2,
  ShieldCheck,
  Sparkles,
  Terminal,
  Zap,
} from 'lucide-react'
import {
  formatError,
  isTauriRuntime,
  tauriApi,
  type FpsBoostResult,
  type Instance,
  type PerformanceOverview,
  type PerformanceProfile,
} from '../lib/tauri'
import { useI18n } from '../lib/i18n'

const PROFILE_EN_COPY: Record<
  PerformanceProfile,
  { name: string; subtitle: string; description: string; gcEngine: string }
> = {
  light: {
    name: 'Light Mode',
    subtitle: 'Modest PC / Low Memory',
    description:
      'Conservative RAM and calibrated G1GC to prevent stutters and keep memory free for the OS on 4–8 GB machines.',
    gcEngine: 'Conservative G1GC',
  },
  competitive: {
    name: 'Competitive FPS',
    subtitle: 'Low Latency · PvP / Servers',
    description:
      'Balanced RAM and minimal garbage collector pauses to maximize frametime stability and smoothness.',
    gcEngine: 'Low-Latency G1GC',
  },
  ultra: {
    name: 'Ultra / Shaders & Modpacks',
    subtitle: 'Max Capacity · Auto ZGC',
    description:
      'Allocates generous RAM (within the safe 75% cap) and automatically enables Generational ZGC on Java 21+.',
    gcEngine: 'Generational ZGC (Java 21+)',
  },
}

interface PerformanceProfilesPanelProps {
  instance?: Instance
  isRunning?: boolean
  onInstanceUpdated?(updated: Instance): void
  onNotify?(message: string): void
}

function formatRamMb(mb: number): string {
  const gb = mb / 1024
  return Number.isInteger(gb) ? `${gb} GB` : `${gb.toFixed(1)} GB`
}

function ProfileIcon({ id }: { id: PerformanceProfile }) {
  if (id === 'light') return <Feather size={16} />
  if (id === 'competitive') return <Gauge size={16} />
  return <Flame size={16} />
}

export default function PerformanceProfilesPanel({
  instance,
  isRunning = false,
  onInstanceUpdated,
  onNotify,
}: PerformanceProfilesPanelProps) {
  const { t, isEn } = useI18n()
  const [overview, setOverview] = useState<PerformanceOverview | null>(null)
  const [loading, setLoading] = useState(true)
  const [applyingId, setApplyingId] = useState<PerformanceProfile | null>(null)
  const [clearing, setClearing] = useState(false)
  const [boosting, setBoosting] = useState(false)
  const [boostResult, setBoostResult] = useState<FpsBoostResult | null>(null)
  const [showFlags, setShowFlags] = useState(false)
  const [error, setError] = useState('')

  const loadOverview = useCallback(async () => {
    if (!isTauriRuntime()) {
      setLoading(false)
      return
    }
    setLoading(true)
    setError('')
    try {
      const data = await tauriApi.performance.overview(instance?.id ?? null)
      setOverview(data)
    } catch (err) {
      setError(formatError(err))
    } finally {
      setLoading(false)
    }
  }, [instance?.id])

  useEffect(() => {
    void loadOverview()
  }, [loadOverview])

  const handleApplyProfile = async (profile: PerformanceProfile) => {
    if (!instance || applyingId || clearing) return
    setApplyingId(profile)
    setError('')
    try {
      const updated = await tauriApi.performance.applyProfile(instance.id, profile)
      onInstanceUpdated?.(updated)
      const preset = overview?.presets.find((p) => p.id === profile)
      const presetName = isEn ? PROFILE_EN_COPY[profile].name : (preset?.name ?? profile)
      onNotify?.(
        t(
          `Perfil «${presetName}» aplicado a ${updated.name} (${formatRamMb(updated.memoryMb ?? 2048)} RAM).`,
          `Profile "${presetName}" applied to ${updated.name} (${formatRamMb(updated.memoryMb ?? 2048)} RAM).`,
        ),
      )
      await loadOverview()
    } catch (err) {
      setError(formatError(err))
    } finally {
      setApplyingId(null)
    }
  }

  const handleClearProfile = async () => {
    if (!instance || applyingId || clearing) return
    setClearing(true)
    setError('')
    try {
      const updated = await tauriApi.performance.clearProfile(instance.id)
      onInstanceUpdated?.(updated)
      onNotify?.(
        t(
          `Perfil automático desactivado para ${updated.name}.`,
          `Automatic profile disabled for ${updated.name}.`,
        ),
      )
      await loadOverview()
    } catch (err) {
      setError(formatError(err))
    } finally {
      setClearing(false)
    }
  }

  const handleInstallFpsBoost = async () => {
    if (!instance || boosting || isRunning) return
    setBoosting(true)
    setBoostResult(null)
    setError('')
    try {
      const res = await tauriApi.performance.installFpsBoost(instance.id)
      setBoostResult(res)
      onNotify?.(
        t(
          `Boost de FPS instalado: ${res.totalInstalled} mods de optimización verificados en ${instance.name}.`,
          `FPS Boost installed: ${res.totalInstalled} verified optimization mods in ${instance.name}.`,
        ),
      )
    } catch (err) {
      setError(formatError(err))
    } finally {
      setBoosting(false)
    }
  }

  if (loading && !overview) {
    return (
      <div className="flex items-center justify-center gap-2.5 rounded-xl border border-white/[0.08] bg-[#0B0D11] py-14 text-xs text-zinc-400">
        <Loader2 size={15} className="animate-spin text-zinc-300" />
        <span>
          {t(
            'Detectando hardware físico y memoria segura...',
            'Detecting physical hardware and safe memory limits...',
          )}
        </span>
      </div>
    )
  }

  const hw = overview?.hardware
  const activePreset = overview?.presets.find((p) => p.id === overview.activeProfile) ?? null

  return (
    <div className="space-y-4">
      {/* Telemetría de hardware detectada */}
      {hw && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-white/[0.08] bg-[#0B0D11] p-4">
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl border border-white/[0.08] bg-[#12161F] text-white">
              <Cpu size={16} />
            </div>
            <div>
              <p className="text-xs font-semibold text-white">
                {t(
                  `Memoria física detectada: ${hw.totalGb.toFixed(1)} GB RAM`,
                  `Detected physical memory: ${hw.totalGb.toFixed(1)} GB RAM`,
                )}
              </p>
              <p className="mt-0.5 text-[11px] text-zinc-500">
                {t(
                  `Disponible ahora: ${hw.availableGb.toFixed(1)} GB · Tope de seguridad 75 %: `,
                  `Available now: ${hw.availableGb.toFixed(1)} GB · Safe 75% cap: `,
                )}
                <span className="font-mono text-zinc-300">
                  {formatRamMb(hw.maxSafeMb)} ({hw.maxSafeMb} MB)
                </span>
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1.5 rounded-full border border-[#10B981]/30 bg-[#10B981]/10 px-2.5 py-1 text-[10.5px] font-semibold text-[#10B981]">
              <ShieldCheck size={12} />
              <span>{t('Protección RAM 1024 MB – 75 %', 'RAM Guard 1024 MB – 75%')}</span>
            </span>
            {overview && (
              <span className="rounded-full border border-white/[0.08] bg-[#12161F] px-2.5 py-1 font-mono text-[10.5px] text-zinc-300">
                Java {overview.estimatedJavaMajor}
                {overview.estimatedJavaMajor >= 21 ? t(' · ZGC listo', ' · ZGC ready') : ''}
              </span>
            )}
          </div>
        </div>
      )}

      {/* 3 tarjetas seleccionables de perfiles de 1 clic */}
      <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
        {(overview?.presets ?? []).map((preset) => {
          const isActive = overview?.activeProfile === preset.id
          const isBusy = applyingId === preset.id
          const enCopy = PROFILE_EN_COPY[preset.id]
          const title = isEn ? enCopy.name : preset.name
          const subtitle = isEn ? enCopy.subtitle : preset.subtitle
          const desc = isEn ? enCopy.description : preset.description
          const gcLabel = isEn && !preset.zgcActive ? enCopy.gcEngine : isEn ? enCopy.gcEngine : preset.gcEngine

          return (
            <div
              key={preset.id}
              className={`flex flex-col justify-between rounded-2xl border p-4 transition ${
                isActive
                  ? 'border-[#10B981]/60 bg-[#10B981]/[0.06]'
                  : 'border-white/[0.08] bg-[#12161F] hover:border-white/[0.18]'
              }`}
            >
              <div>
                <div className="flex items-start justify-between gap-2">
                  <span
                    className={`flex h-8 w-8 items-center justify-center rounded-xl border ${
                      isActive
                        ? 'border-[#10B981]/40 bg-[#10B981]/15 text-[#10B981]'
                        : 'border-white/[0.08] bg-[#0B0D11] text-zinc-200'
                    }`}
                  >
                    <ProfileIcon id={preset.id} />
                  </span>
                  {isActive && (
                    <span className="inline-flex items-center gap-1 rounded-full border border-[#10B981]/40 bg-[#10B981]/15 px-2 py-0.5 text-[10px] font-semibold text-[#10B981]">
                      <Check size={10} />
                      {t('Activo', 'Active')}
                    </span>
                  )}
                </div>

                <h4 className="mt-3 text-xs font-bold text-white">{title}</h4>
                <p className="mt-0.5 text-[10.5px] font-medium text-zinc-400">{subtitle}</p>
                <p className="mt-2 text-[11px] leading-4 text-zinc-400">{desc}</p>

                <div className="mt-3 space-y-1.5 border-t border-white/[0.06] pt-3">
                  <div className="flex items-center justify-between text-[11px]">
                    <span className="text-zinc-500">{t('RAM asignada', 'Assigned RAM')}</span>
                    <span className="font-mono font-semibold text-white">
                      {formatRamMb(preset.recommendedRamMb)} ({preset.recommendedRamMb} MB)
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-2 text-[11px]">
                    <span className="text-zinc-500">{t('Motor GC', 'GC Engine')}</span>
                    <span
                      className={`truncate text-right font-medium ${
                        preset.zgcActive ? 'text-[#10B981]' : 'text-zinc-300'
                      }`}
                    >
                      {gcLabel}
                    </span>
                  </div>
                </div>
              </div>

              {instance && (
                <button
                  type="button"
                  disabled={!!applyingId || clearing}
                  onClick={() => void handleApplyProfile(preset.id)}
                  className={`mt-4 inline-flex w-full items-center justify-center gap-1.5 rounded-xl px-3 py-2 text-xs font-semibold transition disabled:cursor-not-allowed disabled:opacity-50 ${
                    isActive
                      ? 'border border-[#10B981]/40 bg-[#10B981]/15 text-[#10B981] hover:bg-[#10B981]/20'
                      : 'bg-white text-[#090B0E] hover:bg-zinc-200'
                  }`}
                >
                  {isBusy ? (
                    <Loader2 size={13} className="animate-spin" />
                  ) : isActive ? (
                    <CheckCircle2 size={13} />
                  ) : (
                    <Zap size={13} />
                  )}
                  <span>
                    {isActive
                      ? t('Reaplicar perfil', 'Reapply profile')
                      : t('Aplicar con 1 clic', 'Apply in 1 click')}
                  </span>
                </button>
              )}
            </div>
          )
        })}
      </div>

      {/* Quitar perfil / ver flags activos */}
      {instance && activePreset && (
        <div className="rounded-xl border border-white/[0.08] bg-[#0B0D11] p-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <button
              type="button"
              onClick={() => setShowFlags((v) => !v)}
              className="inline-flex items-center gap-1.5 text-[11px] font-medium text-zinc-300 hover:text-white"
            >
              <Terminal size={12} className="text-[#10B981]" />
              <span>
                {showFlags ? t('Ocultar', 'Hide') : t('Ver', 'Show')}{' '}
                {t('flags JVM reales del perfil', 'JVM flags for')}{' '}
                {isEn ? PROFILE_EN_COPY[activePreset.id].name : activePreset.name}
              </span>
            </button>
            <button
              type="button"
              disabled={clearing}
              onClick={() => void handleClearProfile()}
              className="text-[11px] font-medium text-zinc-400 transition hover:text-rose-300"
            >
              {clearing
                ? t('Quitando...', 'Removing...')
                : t('Desactivar perfil automático', 'Disable automatic profile')}
            </button>
          </div>
          {showFlags && (
            <div className="mt-2.5 rounded-lg border border-white/[0.06] bg-[#090B0E] p-2.5 font-mono text-[10.5px] leading-5 text-zinc-400 break-all">
              {activePreset.flagsPreview.join(' ')}
            </div>
          )}
        </div>
      )}

      {/* Botón extra de 1 clic: Boost de FPS (Sodium + Lithium + FerriteCore) */}
      {instance && (
        <div className="rounded-2xl border border-white/[0.08] bg-[#12161F] p-4">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="flex items-start gap-3">
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-[#10B981]/30 bg-[#10B981]/15 text-[#10B981]">
                <Sparkles size={16} />
              </span>
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <p className="text-xs font-bold text-white">
                    {t('Paquete Boost de FPS (1 clic)', 'FPS Boost Pack (1 click)')}
                  </p>
                  <span className="rounded-md border border-white/[0.08] bg-[#0B0D11] px-1.5 py-0.5 font-mono text-[10px] text-zinc-300">
                    Sodium + Lithium + FerriteCore
                  </span>
                </div>
                <p className="mt-1 text-[11px] text-zinc-400">
                  {overview?.fpsBoostSupported
                    ? t(
                        `Descarga desde Modrinth con verificación SHA-512 las versiones compatibles para ${instance.loader} ${instance.version}.`,
                        `Downloads SHA-512 verified compatible versions from Modrinth for ${instance.loader} ${instance.version}.`,
                      )
                    : t(
                        `Disponible en instancias Fabric o NeoForge (esta instancia usa ${instance.loader}).`,
                        `Available on Fabric or NeoForge instances (this instance uses ${instance.loader}).`,
                      )}
                </p>
              </div>
            </div>

            <button
              type="button"
              disabled={!overview?.fpsBoostSupported || boosting || isRunning}
              onClick={() => void handleInstallFpsBoost()}
              className="inline-flex shrink-0 items-center gap-1.5 rounded-xl bg-white px-4 py-2 text-xs font-semibold text-[#090B0E] transition hover:bg-zinc-200 disabled:cursor-not-allowed disabled:opacity-45"
            >
              {boosting ? <Loader2 size={13} className="animate-spin" /> : <Zap size={13} />}
              <span>
                {boosting
                  ? t('Instalando pack...', 'Installing pack...')
                  : t('Instalar Boost de FPS', 'Install FPS Boost')}
              </span>
            </button>
          </div>

          {boostResult && (
            <div className="mt-3 space-y-1.5 border-t border-white/[0.06] pt-3">
              {boostResult.installed.map((item) => (
                <div
                  key={item.slug}
                  className="flex items-center justify-between gap-2 rounded-lg border border-[#10B981]/25 bg-[#10B981]/[0.07] px-3 py-1.5 text-[11px]"
                >
                  <span className="flex items-center gap-1.5 font-medium text-[#10B981]">
                    <CheckCircle2 size={12} />
                    <span>
                      {item.name}
                      {item.versionNumber ? ` v${item.versionNumber}` : ''}
                    </span>
                  </span>
                  <span className="truncate font-mono text-[10px] text-zinc-400">
                    {item.fileName}
                  </span>
                </div>
              ))}
              {boostResult.skipped.map((item) => (
                <div
                  key={item.slug}
                  className="flex items-center justify-between gap-2 rounded-lg border border-amber-500/25 bg-amber-500/10 px-3 py-1.5 text-[11px] text-amber-200"
                >
                  <span className="font-medium">{item.name}</span>
                  <span className="truncate text-[10.5px] text-amber-300/90">{item.message}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-300"
        >
          {error}
        </div>
      )}
    </div>
  )
}
