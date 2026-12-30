import { useEffect, useRef } from 'react'
import { motion } from 'framer-motion'
import { Terminal, X, Trash2, Copy, AlertTriangle, Square } from 'lucide-react'
import { reducedVariants, sheetVariants } from '../utils/animations'
import { useMotionPreference } from './Motion'
import { useI18n } from '../lib/i18n'
import type { CrashDiagnostic, GameLogEvent, Instance } from '../lib/tauri'

interface ConsoleDrawerProps {
  logs: GameLogEvent[]
  crash: CrashDiagnostic | null
  instances: Instance[]
  runningIds: string[]
  onStopInstance(id: string): void
  onClear(): void
  onClose(): void
  onNotify(msg: string): void
}

export default function ConsoleDrawer({
  logs,
  crash,
  instances,
  runningIds,
  onStopInstance,
  onClear,
  onClose,
  onNotify,
}: ConsoleDrawerProps) {
  const reduced = useMotionPreference()
  const { t } = useI18n()
  const bottomRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ block: 'end' })
  }, [logs.length])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const handleCopy = async () => {
    try {
      const text = logs.map((l) => `[${l.level}] ${l.line}`).join('\n')
      await navigator.clipboard.writeText(text)
      onNotify(
        t(
          'Logs copiados al portapapeles (tokens redactados).',
          'Logs copied to clipboard (tokens redacted).',
        ),
      )
    } catch {
      onNotify(t('No se pudo copiar al portapapeles.', 'Could not copy to clipboard.'))
    }
  }

  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
      className="fixed inset-0 top-[var(--orbit-topbar-h,2rem)] z-40 flex justify-end bg-black/55 backdrop-blur-sm select-none"
    >
      <motion.aside
        variants={reduced ? reducedVariants : sheetVariants}
        initial="hidden"
        animate="visible"
        exit="exit"
        className="flex h-full w-[580px] max-w-[94vw] flex-col border-l border-white/[0.08] bg-[#0F1218]/95 shadow-2xl backdrop-blur-2xl"
      >
        <header className="flex items-center justify-between border-b border-white/[0.07] bg-[#13161D] px-5 py-3.5">
          <div className="flex items-center gap-2.5">
            <Terminal size={16} className="text-sky-400" />
            <div>
              <h2 className="text-sm font-bold text-white">
                {t('Consola de Minecraft', 'Minecraft Console')}
              </h2>
              <p className="text-[11px] text-zinc-400">
                {t(
                  'Salida Java en tiempo real · secretos redactados automáticamente',
                  'Real-time Java output · secrets automatically redacted',
                )}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => void handleCopy()}
              disabled={logs.length === 0}
              title={t('Copiar logs', 'Copy logs')}
              className="rounded-lg p-1.5 text-zinc-400 transition hover:bg-[#24242D] hover:text-white disabled:opacity-40"
            >
              <Copy size={14} />
            </button>
            <button
              type="button"
              onClick={onClear}
              disabled={logs.length === 0}
              title={t('Limpiar consola', 'Clear console')}
              className="rounded-lg p-1.5 text-zinc-400 transition hover:bg-[#24242D] hover:text-white disabled:opacity-40"
            >
              <Trash2 size={14} />
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label={t('Cerrar consola', 'Close console')}
              className="rounded-lg p-1.5 text-zinc-400 transition hover:bg-[#24242D] hover:text-white"
            >
              <X size={15} />
            </button>
          </div>
        </header>

        {/* Instancias en ejecución */}
        {runningIds.length > 0 && (
          <div className="flex flex-wrap items-center gap-2 border-b border-white/[0.08] bg-[#181C25] px-5 py-2.5">
            {runningIds.map((id) => {
              const inst = instances.find((i) => i.id === id)
              return (
                <div
                  key={id}
                  className="flex items-center gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-1 text-xs text-emerald-300"
                >
                  <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-400" />
                  <span>{inst?.name ?? id.slice(0, 8)}</span>
                  <button
                    type="button"
                    onClick={() => onStopInstance(id)}
                    className="ml-1 inline-flex items-center gap-1 rounded bg-rose-600 px-2 py-0.5 text-[10px] font-semibold text-white hover:bg-rose-500"
                  >
                    <Square size={9} fill="currentColor" /> {t('Detener', 'Stop')}
                  </button>
                </div>
              )
            })}
          </div>
        )}

        {/* Diagnóstico automático de crash */}
        {crash && (
          <div className="m-4 mb-0 rounded-xl border border-rose-500/35 bg-rose-500/10 p-4">
            <div className="flex items-start gap-3">
              <AlertTriangle size={18} className="mt-0.5 shrink-0 text-rose-400" />
              <div className="min-w-0">
                <h3 className="text-xs font-bold text-rose-200">{crash.title}</h3>
                <p className="mt-1 text-xs leading-5 text-rose-200/80">{crash.solution}</p>
                {crash.missingMod && (
                  <code className="mt-2 block break-all rounded bg-black/30 px-2 py-1 text-[10px] text-rose-200">
                    {crash.missingMod}
                  </code>
                )}
              </div>
            </div>
          </div>
        )}

        {/* Stream de logs */}
        <div className="flex-1 select-text overflow-y-auto p-4 font-mono text-[11px] leading-5">
          {logs.length === 0 ? (
            <p className="py-12 text-center font-sans text-xs text-zinc-500">
              {t(
                'Inicia una instancia para ver la salida de Java en tiempo real.',
                'Launch an instance to view real-time Java output.',
              )}
            </p>
          ) : (
            logs.map((entry, idx) => (
              <div
                key={idx}
                className={`whitespace-pre-wrap break-all ${
                  entry.level === 'ERROR'
                    ? 'text-rose-400'
                    : entry.level === 'WARN'
                      ? 'text-amber-300'
                      : 'text-zinc-300'
                }`}
              >
                {entry.line}
              </div>
            ))
          )}
          <div ref={bottomRef} />
        </div>
      </motion.aside>
    </motion.div>
  )
}
