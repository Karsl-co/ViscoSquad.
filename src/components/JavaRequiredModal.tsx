import { useState } from 'react'
import { openUrl } from '@tauri-apps/plugin-opener'
import {
  AlertTriangle,
  CheckCircle2,
  Coffee,
  Download,
  ExternalLink,
  Loader2,
  Play,
} from 'lucide-react'
import Modal from './Modal'
import { useI18n } from '../lib/i18n'
import {
  formatError,
  tauriApi,
  type DetectedJava,
  type JavaInstallProgressEvent,
  type JavaStatusReport,
} from '../lib/tauri'

type JavaMajor = 8 | 17 | 21 | 25

interface JavaRequiredModalProps {
  requiredMajor: JavaMajor
  reason?: string
  report: JavaStatusReport | null
  progress: JavaInstallProgressEvent | null
  canRetryLaunch?: boolean
  onInstalled(installed: DetectedJava): void
  onRetryLaunch?(): void
  onClose(): void
}

export default function JavaRequiredModal({
  requiredMajor,
  reason,
  report,
  progress,
  canRetryLaunch,
  onInstalled,
  onRetryLaunch,
  onClose,
}: JavaRequiredModalProps) {
  const [installingMajor, setInstallingMajor] = useState<number | null>(null)
  const [doneJava, setDoneJava] = useState<DetectedJava | null>(null)
  const [error, setError] = useState('')
  const { t } = useI18n()

  const handleInstall = async (major: JavaMajor) => {
    if (installingMajor !== null) return
    setInstallingMajor(major)
    setError('')
    setDoneJava(null)
    try {
      const installed = await tauriApi.java.install(major)
      setDoneJava(installed)
      onInstalled(installed)
    } catch (err) {
      setError(formatError(err))
    } finally {
      setInstallingMajor(null)
    }
  }

  const secondaryMajor: JavaMajor =
    requiredMajor === 25 ? 21 : requiredMajor === 21 ? 17 : requiredMajor === 17 ? 8 : 21
  const isInstalling = installingMajor !== null
  const activeProgress =
    isInstalling && progress && progress.majorVersion === installingMajor ? progress : null

  return (
    <Modal
      title={
        doneJava
          ? t(`Java ${doneJava.majorVersion} instalado`, `Java ${doneJava.majorVersion} installed`)
          : t(`Java ${requiredMajor} requerido`, `Java ${requiredMajor} required`)
      }
      subtitle={t(
        'Runtime oficial Eclipse Temurin verificado con SHA-256',
        'Official Eclipse Temurin runtime verified with SHA-256',
      )}
      onClose={() => {
        if (!isInstalling) onClose()
      }}
    >
      <div className="space-y-4 p-5">
        {doneJava ? (
          <div className="space-y-4">
            <div className="flex items-start gap-3 rounded-xl border border-emerald-500/35 bg-emerald-500/10 p-4">
              <CheckCircle2 size={20} className="mt-0.5 shrink-0 text-emerald-400" />
              <div>
                <p className="text-xs font-bold text-emerald-200">
                  {t(
                    `¡Java ${doneJava.majorVersion} quedó instalado y configurado automáticamente!`,
                    `Java ${doneJava.majorVersion} has been installed and configured automatically!`,
                  )}
                </p>
                <p className="mt-1 text-[11px] leading-4 text-zinc-300">
                  {t(
                    'ViscoSquad usará este runtime automáticamente cada vez que juegues Minecraft.',
                    'ViscoSquad will automatically use this runtime whenever you play Minecraft.',
                  )}
                </p>
              </div>
            </div>

            <div className="flex justify-end gap-2">
              <button type="button" onClick={onClose} className="sk-btn-secondary">
                {t('Cerrar', 'Close')}
              </button>
              {canRetryLaunch && onRetryLaunch && (
                <button
                  type="button"
                  onClick={() => {
                    onClose()
                    onRetryLaunch()
                  }}
                  className="sk-btn-primary"
                >
                  <Play size={13} fill="currentColor" />
                  <span>{t('Iniciar Minecraft ahora', 'Launch Minecraft now')}</span>
                </button>
              )}
            </div>
          </div>
        ) : (
          <>
            <div className="flex items-start gap-3 rounded-xl border border-amber-500/30 bg-amber-500/10 p-3.5">
              <AlertTriangle size={18} className="mt-0.5 shrink-0 text-amber-400" />
              <div className="space-y-1">
                <p className="text-xs font-bold text-amber-100">
                  {report?.hasAnyJava
                    ? t(
                        `Necesitas Java ${requiredMajor} para esta versión de Minecraft`,
                        `You need Java ${requiredMajor} for this Minecraft version`,
                      )
                    : t(
                        'No se detectó Java instalado en tu equipo',
                        'No Java installation was detected on your PC',
                      )}
                </p>
                <p className="text-[11px] leading-4 text-zinc-300">
                  {reason ||
                    t(
                      `Minecraft requiere una versión específica de Java (Java 25 para 26.1+, Java 21 para 1.20.5–1.21, Java 17 para 1.17–1.20.4 y Java 8 para 1.16.5 o inferior). ViscoSquad puede descargar e instalar Eclipse Temurin Java ${requiredMajor} automáticamente.`,
                      `Minecraft requires a specific Java version (Java 25 for 26.1+, Java 21 for 1.20.5–1.21, Java 17 for 1.17–1.20.4, and Java 8 for 1.16.5 or lower). ViscoSquad can download and install Eclipse Temurin Java ${requiredMajor} automatically.`,
                    )}
                </p>
              </div>
            </div>

            {report && report.installations.length > 0 && (
              <div className="rounded-xl border border-white/[0.08] bg-[#0F1218] p-3">
                <p className="mb-1.5 text-[10px] font-bold uppercase tracking-wider text-zinc-500">
                  {t('Java detectado actualmente', 'Currently detected Java')}
                </p>
                <div className="space-y-1">
                  {report.installations.slice(0, 3).map((j) => (
                    <div
                      key={j.path}
                      className="flex items-center justify-between gap-2 text-[11px]"
                    >
                      <span className="flex items-center gap-1.5 font-medium text-zinc-200">
                        <Coffee size={12} className="text-zinc-400" />
                        {j.label}
                      </span>
                      <span className="truncate font-mono text-[10px] text-zinc-500">
                        {j.path}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {isInstalling && (
              <div className="space-y-2 rounded-xl border border-[#0EA5E9]/40 bg-[#0F1218] p-3.5">
                <div className="flex items-center justify-between text-xs">
                  <span className="flex items-center gap-2 font-medium text-zinc-200">
                    <Loader2 size={13} className="animate-spin text-[#0EA5E9]" />
                    <span>
                      {activeProgress?.phase ??
                        t(`Descargando Java ${installingMajor}...`, `Downloading Java ${installingMajor}...`)}
                    </span>
                  </span>
                  <span className="font-bold tabular-nums text-[#0EA5E9]">
                    {activeProgress?.percent ?? 5}%
                  </span>
                </div>
                <div className="h-2 w-full overflow-hidden rounded-full bg-[#1E2330]">
                  <div
                    className="h-full rounded-full bg-[#0EA5E9] transition-all duration-200"
                    style={{ width: `${activeProgress?.percent ?? 5}%` }}
                  />
                </div>
              </div>
            )}

            {error && (
              <div
                role="alert"
                className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-xs leading-5 text-rose-300"
              >
                {error}
              </div>
            )}

            <div className="space-y-2 pt-1">
              <button
                type="button"
                disabled={isInstalling}
                onClick={() => void handleInstall(requiredMajor)}
                className="sk-btn-primary w-full py-2.5"
              >
                {installingMajor === requiredMajor ? (
                  <Loader2 size={14} className="animate-spin" />
                ) : (
                  <Download size={14} />
                )}
                <span>
                  {t(
                    `Instalar Java ${requiredMajor} automáticamente (Recomendado)`,
                    `Install Java ${requiredMajor} automatically (Recommended)`,
                  )}
                </span>
              </button>

              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  disabled={isInstalling}
                  onClick={() => void handleInstall(secondaryMajor)}
                  className="sk-btn-secondary py-2"
                >
                  {installingMajor === secondaryMajor ? (
                    <Loader2 size={13} className="animate-spin" />
                  ) : (
                    <Download size={13} />
                  )}
                  <span>{t(`Instalar Java ${secondaryMajor}`, `Install Java ${secondaryMajor}`)}</span>
                </button>
                <button
                  type="button"
                  disabled={isInstalling}
                  onClick={() =>
                    void openUrl('https://adoptium.net/temurin/releases/').catch((err) =>
                      setError(formatError(err)),
                    )
                  }
                  className="sk-btn-secondary py-2"
                >
                  <ExternalLink size={13} />
                  <span>{t('Descargar manual', 'Manual download')}</span>
                </button>
              </div>
            </div>

            <div className="flex justify-end pt-1">
              <button
                type="button"
                disabled={isInstalling}
                onClick={onClose}
                className="text-xs font-medium text-zinc-400 transition hover:text-white disabled:opacity-40"
              >
                {t('Recordármelo más tarde', 'Remind me later')}
              </button>
            </div>
          </>
        )}
      </div>
    </Modal>
  )
}
