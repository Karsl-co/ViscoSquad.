import { motion } from 'framer-motion'
import { ArrowUpCircle, ExternalLink, Loader2, RefreshCw, Sparkles, X } from 'lucide-react'
import { useI18n } from '../lib/i18n'
import type { LauncherUpdateInfo, UpdaterProgressEvent } from '../lib/tauri'

interface UpdateToastProps {
  update: LauncherUpdateInfo
  progress: UpdaterProgressEvent | null
  installing: boolean
  error: string | null
  shiftUp?: boolean
  onInstall(): void
  onDismiss(): void
}

function formatBytes(bytes: number): string {
  if (bytes <= 0) return '0 MB'
  const mb = bytes / (1024 * 1024)
  return mb >= 1 ? `${mb.toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`
}

export default function UpdateToast({
  update,
  progress,
  installing,
  error,
  shiftUp = false,
  onInstall,
  onDismiss,
}: UpdateToastProps) {
  const { t } = useI18n()
  const versionLabel = update.version ?? progress?.version ?? ''
  const percent = progress ? Math.min(100, Math.max(0, progress.percent)) : 0
  const stage = progress?.stage ?? ''

  const stageLabel =
    stage === 'restarting'
      ? t('Reiniciando Orbyn Launcher...', 'Restarting Orbyn Launcher...')
      : stage === 'installing'
        ? t('Aplicando actualización verificada...', 'Applying verified update...')
        : stage === 'downloading'
          ? progress?.totalBytes
            ? t(
                `Descargando ${formatBytes(progress.downloadedBytes)} / ${formatBytes(progress.totalBytes)}`,
                `Downloading ${formatBytes(progress.downloadedBytes)} / ${formatBytes(progress.totalBytes)}`,
              )
            : t(
                `Descargando ${formatBytes(progress?.downloadedBytes ?? 0)}`,
                `Downloading ${formatBytes(progress?.downloadedBytes ?? 0)}`,
              )
          : t('Preparando paquete seguro...', 'Preparing secure package...')

  return (
    <motion.aside
      key="orbyn-update-toast"
      initial={{ opacity: 0, y: 18, scale: 0.96 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      exit={{ opacity: 0, y: 12, scale: 0.96 }}
      transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
      aria-live="polite"
      className={`fixed left-[88px] z-50 w-[336px] rounded-2xl border border-white/[0.12] bg-[#0B0E15]/92 p-4 text-xs text-zinc-100 shadow-2xl backdrop-blur-2xl select-none ${
        shiftUp ? 'bottom-24' : 'bottom-4'
      }`}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-[#10B981]/30 bg-[#10B981]/15 text-[#10B981]">
            <Sparkles size={15} />
          </span>
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <p className="font-semibold text-white">
                {t('Actualización lista', 'Update ready')}
              </p>
              {versionLabel && (
                <span className="rounded-md border border-[#10B981]/30 bg-[#10B981]/15 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-[#10B981]">
                  v{versionLabel}
                </span>
              )}
            </div>
            <p className="mt-0.5 text-[11px] text-zinc-400">
              {update.canAutoInstall
                ? t('Instalación automática · SHA-256 verificado', 'Auto-install · SHA-256 verified')
                : t('orblrch.lat · Descarga directa disponible', 'orblrch.lat · Direct download available')}
            </p>
          </div>
        </div>

        {!installing && (
          <button
            type="button"
            onClick={onDismiss}
            aria-label={t('Ocultar aviso de actualización', 'Dismiss update notice')}
            className="rounded-lg p-1 text-zinc-500 transition hover:bg-white/[0.06] hover:text-zinc-200"
          >
            <X size={14} />
          </button>
        )}
      </div>

      {update.notes && !installing && (
        <p className="mt-2.5 line-clamp-2 rounded-xl border border-white/[0.06] bg-[#0B0D11] px-3 py-2 text-[11px] leading-4 text-zinc-400">
          {update.notes}
        </p>
      )}

      {installing && (
        <div className="mt-3 space-y-1.5 rounded-xl border border-white/[0.06] bg-[#0B0D11] p-3">
          <div className="flex items-center justify-between gap-2 text-[11px]">
            <span className="truncate text-zinc-300">{stageLabel}</span>
            <span className="shrink-0 font-mono font-semibold text-[#10B981] tabular-nums">
              {percent}%
            </span>
          </div>
          <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/[0.08]">
            <motion.div
              className="h-full rounded-full bg-[#10B981]"
              initial={{ width: '4%' }}
              animate={{ width: `${Math.max(4, percent)}%` }}
              transition={{ duration: 0.2 }}
            />
          </div>
        </div>
      )}

      {error && !installing && (
        <div className="mt-2.5 rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-[11px] text-rose-300">
          {error}
        </div>
      )}

      <div className="mt-3 flex items-center justify-end gap-2">
        {!installing && (
          <button
            type="button"
            onClick={onDismiss}
            className="rounded-xl border border-white/[0.08] bg-[#0B0D11] px-3 py-2 text-[11px] font-medium text-zinc-400 transition hover:border-white/[0.16] hover:text-white"
          >
            {t('Luego', 'Later')}
          </button>
        )}
        <button
          type="button"
          disabled={installing}
          onClick={onInstall}
          className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-white px-3.5 py-2 text-xs font-semibold text-[#090B0E] transition hover:bg-zinc-200 disabled:cursor-not-allowed disabled:opacity-65"
        >
          {installing ? (
            <>
              <Loader2 size={13} className="animate-spin" />
              <span>
                {stage === 'restarting'
                  ? t('Reiniciando...', 'Restarting...')
                  : t('Actualizando...', 'Updating...')}
              </span>
            </>
          ) : !update.canAutoInstall ? (
            <>
              <ExternalLink size={13} />
              <span>
                {t(`Descargar v${versionLabel || 'nueva'}`, `Download v${versionLabel || 'new'}`)}
              </span>
            </>
          ) : error ? (
            <>
              <RefreshCw size={13} />
              <span>{t('Reintentar actualización', 'Retry update')}</span>
            </>
          ) : (
            <>
              <ArrowUpCircle size={13} />
              <span>{t('Actualizar y reiniciar', 'Update & restart')}</span>
            </>
          )}
        </button>
      </div>
    </motion.aside>
  )
}
