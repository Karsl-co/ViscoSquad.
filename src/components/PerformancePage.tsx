import { useMemo } from 'react'
import { motion } from 'framer-motion'
import { Plus, Rocket, Sparkles } from 'lucide-react'
import PerformanceProfilesPanel from './PerformanceProfilesPanel'
import { useI18n } from '../lib/i18n'
import { useMotionPreference } from './Motion'
import { viewVariants, reducedVariants } from '../utils/animations'
import type { Instance } from '../lib/tauri'

interface PerformancePageProps {
  instances: Instance[]
  selectedInstanceId: string | null
  runningIds: string[]
  onSelectInstance(id: string): void
  onInstanceUpdated(updated: Instance): void
  onOpenNewInstance(): void
  onNotify(message: string): void
}

export default function PerformancePage({
  instances,
  selectedInstanceId,
  runningIds,
  onSelectInstance,
  onInstanceUpdated,
  onOpenNewInstance,
  onNotify,
}: PerformancePageProps) {
  const { t } = useI18n()
  const reduced = useMotionPreference()

  const activeInstance = useMemo(() => {
    if (instances.length === 0) return undefined
    return (
      instances.find((inst) => inst.id === selectedInstanceId) ??
      instances.find((inst) => inst.installed) ??
      instances[0]
    )
  }, [instances, selectedInstanceId])

  const isRunning = activeInstance ? runningIds.includes(activeInstance.id) : false

  return (
    <motion.div
      variants={reduced ? reducedVariants : viewVariants}
      initial="hidden"
      animate="visible"
      exit="exit"
      className="orbit-canvas sk-workspace h-full overflow-y-auto overflow-x-hidden px-5 py-6 text-zinc-100 select-none sm:px-6"
    >
      <div className="mx-auto w-full max-w-[1160px] space-y-5">
        {/* Cabecera estilo Rocket Boost */}
        <header className="flex flex-wrap items-center justify-between gap-4">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2.5">
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-emerald-400/30 bg-emerald-500/15 text-emerald-400 shadow-[0_0_24px_-6px_rgba(16,185,129,0.55)]">
                <Rocket size={18} />
              </span>
              <h1 className="text-[24px] font-bold tracking-tight text-white">
                {t('Rendimiento y Boost', 'Performance & Boost')}
              </h1>
              <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-0.5 font-mono text-[10px] font-bold uppercase tracking-wider text-emerald-400">
                <Sparkles size={10} />
                <span>FPS</span>
              </span>
            </div>
            <p className="mt-1 text-xs text-zinc-400">
              {t(
                'Aplica perfiles calibrados de RAM + GC (G1GC / ZGC) e instala el paquete Boost de FPS en 1 clic.',
                'Apply calibrated RAM + GC profiles (G1GC / ZGC) and install the 1-click FPS Boost pack.',
              )}
            </p>
          </div>

          {/* Selector rápido de instancia objetivo */}
          {instances.length > 0 ? (
            <div className="flex flex-wrap items-center gap-2 rounded-2xl border border-white/[0.09] bg-[#12161F] px-3.5 py-2">
              <span className="text-[11px] font-medium text-zinc-400">
                {t('Optimizar instancia:', 'Optimize instance:')}
              </span>
              <select
                value={activeInstance?.id ?? ''}
                onChange={(e) => onSelectInstance(e.target.value)}
                aria-label={t('Instancia a optimizar', 'Instance to optimize')}
                className="max-w-[240px] cursor-pointer truncate bg-transparent text-xs font-bold text-white focus:outline-none"
              >
                {instances.map((inst) => (
                  <option key={inst.id} value={inst.id} className="bg-[#12161F]">
                    {inst.name} ({inst.loader} {inst.version})
                    {runningIds.includes(inst.id)
                      ? t(' · En ejecución', ' · Running')
                      : ''}
                  </option>
                ))}
              </select>
            </div>
          ) : (
            <button
              type="button"
              onClick={onOpenNewInstance}
              className="orbit-btn-play inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-bold"
            >
              <Plus size={14} />
              <span>{t('Crear instancia', 'Create instance')}</span>
            </button>
          )}
        </header>

        {/* Aviso amigable si aún no hay instancias creadas */}
        {!activeInstance && (
          <div className="orbit-card flex flex-wrap items-center justify-between gap-3 rounded-2xl px-4 py-3 text-xs text-zinc-300">
            <span>
              {t(
                'Crea tu primera instancia para aplicar perfiles de rendimiento e instalar el Boost de FPS.',
                'Create your first instance to apply performance profiles and install the FPS Boost pack.',
              )}
            </span>
            <button
              type="button"
              onClick={onOpenNewInstance}
              className="sk-btn-primary py-1.5"
            >
              <Plus size={13} />
              <span>{t('Nueva instancia', 'New instance')}</span>
            </button>
          </div>
        )}

        {/* Panel interactivo completo de perfiles + Boost de FPS */}
        <PerformanceProfilesPanel
          instance={activeInstance}
          isRunning={isRunning}
          onInstanceUpdated={onInstanceUpdated}
          onNotify={onNotify}
        />
      </div>
    </motion.div>
  )
}
