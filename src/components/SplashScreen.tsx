import { useEffect, useRef, useState } from 'react'
import { motion } from 'framer-motion'
import { Sparkles } from 'lucide-react'
import { useMotionPreference } from './Motion'
import { useI18n } from '../lib/i18n'

export type StartupUpdateCheckState = 'checking' | 'available' | 'up-to-date' | 'done'

interface SplashScreenProps {
  version: string
  updateCheckState?: StartupUpdateCheckState
  availableVersion?: string | null
  onFinished(): void
}

export default function SplashScreen({
  version,
  updateCheckState = 'done',
  availableVersion = null,
  onFinished,
}: SplashScreenProps) {
  const reduced = useMotionPreference()
  const { t } = useI18n()
  const [phaseIdx, setPhaseIdx] = useState(0)
  const [minElapsed, setMinElapsed] = useState(false)
  const [maxElapsed, setMaxElapsed] = useState(false)
  const finishedRef = useRef(false)
  const onFinishedRef = useRef(onFinished)
  onFinishedRef.current = onFinished

  useEffect(() => {
    const phaseTimer = window.setTimeout(() => setPhaseIdx(1), reduced ? 120 : 620)
    const minTimer = window.setTimeout(() => setMinElapsed(true), reduced ? 420 : 1600)
    const maxTimer = window.setTimeout(() => setMaxElapsed(true), reduced ? 900 : 2700)
    return () => {
      window.clearTimeout(phaseTimer)
      window.clearTimeout(minTimer)
      window.clearTimeout(maxTimer)
    }
  }, [reduced])

  useEffect(() => {
    if (finishedRef.current) return
    if (maxElapsed || (minElapsed && updateCheckState !== 'checking')) {
      finishedRef.current = true
      const extraDelay = updateCheckState === 'available' && !reduced ? 380 : 0
      const timer = window.setTimeout(() => onFinishedRef.current(), extraDelay)
      return () => window.clearTimeout(timer)
    }
  }, [minElapsed, maxElapsed, updateCheckState, reduced])

  const statusText = (() => {
    if (phaseIdx === 0) {
      return t('Iniciando motor nativo Rust...', 'Starting native Rust engine...')
    }
    if (updateCheckState === 'checking') {
      return t('Buscando actualizaciones...', 'Checking for updates...')
    }
    if (updateCheckState === 'available' && availableVersion) {
      return t(
        `¡Nueva versión v${availableVersion} encontrada!`,
        `New version v${availableVersion} found!`,
      )
    }
    if (updateCheckState === 'up-to-date') {
      return t(`ViscoSquad v${version} · Listo`, `ViscoSquad v${version} · Ready`)
    }
    return t('Preparando tus mundos y perfiles...', 'Preparing your worlds and profiles...')
  })()

  const isUpdateFound = phaseIdx > 0 && updateCheckState === 'available' && !!availableVersion

  return (
    <motion.div
      key="orbyn-splash-screen"
      initial={{ opacity: 1 }}
      exit={{ opacity: 0, scale: reduced ? 1 : 1.035 }}
      transition={{ duration: reduced ? 0.16 : 0.42, ease: [0.22, 1, 0.36, 1] }}
      className="fixed inset-0 z-[100] flex flex-col items-center justify-center overflow-hidden bg-[#07090D] text-white select-none"
      aria-label={t('Cargando ViscoSquad', 'Loading ViscoSquad')}
    >
      {/* Brillo ambiental radial animado */}
      <motion.div
        aria-hidden="true"
        initial={{ opacity: 0, scale: 0.7 }}
        animate={{ opacity: 1, scale: 1 }}
        transition={{ duration: 0.9, ease: [0.16, 1, 0.3, 1] }}
        className="pointer-events-none absolute h-[480px] w-[480px] rounded-full bg-[radial-gradient(circle,rgba(255,255,255,0.09)_0%,rgba(14,165,233,0.05)_36%,transparent_72%)] blur-2xl"
      />

      {/* Campo estelar sutil */}
      <div aria-hidden="true" className="orbit-stars opacity-45" />

      {/* Núcleo central animado */}
      <div className="relative z-10 flex flex-col items-center">
        <div className="relative flex h-28 w-28 items-center justify-center">
          {/* Onda orbital expansiva */}
          {!reduced && (
            <motion.span
              aria-hidden="true"
              initial={{ scale: 0.65, opacity: 0 }}
              animate={{ scale: [0.75, 1.55], opacity: [0.35, 0] }}
              transition={{ delay: 0.42, duration: 1.05, ease: [0.16, 1, 0.3, 1] }}
              className="pointer-events-none absolute h-24 w-24 rounded-full border border-white/30"
            />
          )}

          {/* Placa obsidiana con el emblema Orbyn dibujándose en vivo */}
          <motion.div
            initial={reduced ? undefined : { scale: 0.82, opacity: 0 }}
            animate={{ scale: 1, opacity: 1 }}
            transition={{ duration: 0.48, ease: [0.22, 1, 0.36, 1] }}
            className="flex h-24 w-24 items-center justify-center rounded-[26px] border border-white/[0.14] bg-[linear-gradient(155deg,#171D28_0%,#0D1118_52%,#07090D_100%)] shadow-[0_24px_64px_-18px_rgba(0,0,0,0.9),0_0_40px_-10px_rgba(255,255,255,0.12)]"
          >
            <svg
              width="58"
              height="58"
              viewBox="0 0 32 32"
              fill="none"
              xmlns="http://www.w3.org/2000/svg"
              aria-hidden="true"
            >
              <motion.path
                d="M 26.42 11.14 A 11.5 11.5 0 1 1 20.86 5.58"
                stroke="#FFFFFF"
                strokeWidth="2.1"
                strokeLinecap="round"
                initial={reduced ? undefined : { pathLength: 0, opacity: 0.25 }}
                animate={{ pathLength: 1, opacity: 1 }}
                transition={{ duration: 0.72, ease: [0.22, 1, 0.36, 1] }}
              />
              <motion.circle
                cx="16"
                cy="16"
                r="3.85"
                fill="#FFFFFF"
                initial={reduced ? undefined : { scale: 0, opacity: 0 }}
                animate={{ scale: 1, opacity: 1 }}
                transition={{
                  delay: reduced ? 0 : 0.34,
                  type: 'spring',
                  stiffness: 340,
                  damping: 20,
                }}
              />
            </svg>
          </motion.div>
        </div>

        {/* Tipografía display + versión */}
        <motion.div
          initial={reduced ? undefined : { opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ delay: reduced ? 0 : 0.28, duration: 0.48, ease: [0.22, 1, 0.36, 1] }}
          className="mt-6 flex flex-col items-center"
        >
          <div className="flex items-center gap-2.5">
            <h1 className="font-display text-[26px] font-bold tracking-[0.22em] text-white">
              ViscoSquad
            </h1>
            <span className="rounded-md border border-white/[0.12] bg-white/[0.06] px-2 py-0.5 font-mono text-[10.5px] font-semibold text-zinc-300">
              v{version}
            </span>
          </div>
          <p className="mt-1.5 text-[11px] font-medium uppercase tracking-[0.26em] text-zinc-500">
            Minecraft Launcher
          </p>
        </motion.div>

        {/* Barra de carga ultra limpia + estado de búsqueda de actualizaciones */}
        <motion.div
          initial={reduced ? undefined : { opacity: 0 }}
          animate={{ opacity: 1 }}
          transition={{ delay: reduced ? 0 : 0.35, duration: 0.3 }}
          className="mt-7 flex w-64 flex-col items-center gap-2.5"
        >
          <div className="h-[3px] w-full overflow-hidden rounded-full bg-white/[0.08]">
            <motion.div
              initial={{ width: '8%' }}
              animate={{ width: updateCheckState === 'checking' && !maxElapsed ? '82%' : '100%' }}
              transition={{ duration: reduced ? 0.35 : 1.15, ease: [0.22, 1, 0.36, 1] }}
              className="h-full rounded-full bg-gradient-to-r from-zinc-300 via-white to-emerald-400 shadow-[0_0_12px_rgba(255,255,255,0.65)]"
            />
          </div>
          <p
            className={`inline-flex items-center gap-1.5 font-mono text-[10.5px] ${
              isUpdateFound ? 'font-semibold text-emerald-400' : 'text-zinc-500'
            }`}
          >
            {isUpdateFound && <Sparkles size={11} className="shrink-0 text-emerald-400" />}
            <span>{statusText}</span>
          </p>
        </motion.div>
      </div>
    </motion.div>
  )
}
