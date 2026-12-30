import { useEffect, useState } from 'react'
import { open } from '@tauri-apps/plugin-dialog'
import {
  Check,
  Coffee,
  Cpu,
  FolderOpen,
  Gauge,
  ImagePlus,
  Loader2,
  Package,
  SlidersHorizontal,
  Terminal,
} from 'lucide-react'
import Modal from './Modal'
import CoverMedia from './CoverMedia'
import InstanceIcon from './InstanceIcon'
import BlockIcon, { blockIcons } from './BlockIcon'
import InstanceModsTab from './InstanceModsTab'
import PerformanceProfilesPanel from './PerformanceProfilesPanel'
import { MacSwitch } from './Motion'
import { useI18n } from '../lib/i18n'
import {
  formatError,
  isTauriRuntime,
  tauriApi,
  type Instance,
} from '../lib/tauri'

export type InstanceModalTab = 'general' | 'mods' | 'performance'

interface InstanceSettingsModalProps {
  instance: Instance
  globalMemoryGb: number
  initialTab?: InstanceModalTab
  isRunning?: boolean
  onSaved(updated: Instance): void
  onNotify(message: string): void
  onClose(): void
}

const RAM_PRESETS_GB = [2, 4, 6, 8, 12, 16]

function formatRamLabel(mb: number): string {
  const gb = mb / 1024
  return Number.isInteger(gb) ? `${gb} GB` : `${gb.toFixed(1)} GB`
}

export default function InstanceSettingsModal({
  instance,
  globalMemoryGb,
  initialTab = 'general',
  isRunning = false,
  onSaved,
  onNotify,
  onClose,
}: InstanceSettingsModalProps) {
  const { t } = useI18n()
  const [activeTab, setActiveTab] = useState<InstanceModalTab>(initialTab)
  const [name, setName] = useState(instance.name)
  const [customRam, setCustomRam] = useState(instance.memoryMb !== null)
  const [memoryMb, setMemoryMb] = useState(instance.memoryMb ?? globalMemoryGb * 1024)
  const [maxSafeRamMb, setMaxSafeRamMb] = useState(12288)
  const [systemRamGb, setSystemRamGb] = useState(16)
  const [javaPath, setJavaPath] = useState(instance.javaPath ?? '')
  const [jvmArgs, setJvmArgs] = useState(instance.jvmArgs ?? '')
  const [showBlockPicker, setShowBlockPicker] = useState(false)
  const [currentInst, setCurrentInst] = useState(instance)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    if (!isTauriRuntime()) return
    tauriApi.performance
      .overview(instance.id)
      .then((ov) => {
        setMaxSafeRamMb(Math.max(1024, ov.hardware.maxSafeMb))
        setSystemRamGb(Math.round(ov.hardware.totalGb))
      })
      .catch(() => {
        tauriApi
          .systemMemoryGb()
          .then((gb) => {
            setSystemRamGb(gb)
            setMaxSafeRamMb(Math.max(1024, Math.floor(gb * 1024 * 0.75)))
          })
          .catch(() => {})
      })
  }, [instance.id])

  const syncInstanceUpdated = (updated: Instance) => {
    setCurrentInst(updated)
    setName(updated.name)
    if (updated.memoryMb !== null) {
      setCustomRam(true)
      setMemoryMb(updated.memoryMb)
    }
    onSaved(updated)
  }

  const handleUploadPng = async () => {
    if (!isTauriRuntime() || busy) return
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
      setError(formatError(err))
      return
    }
    if (typeof selected !== 'string') return

    setBusy(true)
    setError('')
    try {
      const updated = await tauriApi.instances.setCustomIcon(currentInst.id, selected)
      syncInstanceUpdated(updated)
      onNotify(
        t(`Imagen actualizada para «${updated.name}».`, `Icon updated for "${updated.name}".`),
      )
    } catch (err) {
      setError(formatError(err))
    } finally {
      setBusy(false)
    }
  }

  const handleUploadCover = async () => {
    if (!isTauriRuntime() || busy) return
    let selected: string | string[] | null = null
    try {
      selected = await open({
        multiple: false,
        title: t(
          'Seleccionar portada animada o imagen (.png, .jpg, .webp, .gif, .mp4, .webm)',
          'Select animated cover or image (.png, .jpg, .webp, .gif, .mp4, .webm)',
        ),
        filters: [
          {
            name: t('Portada (Imagen, GIF o Video)', 'Cover (Image, GIF, or Video)'),
            extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'mp4', 'webm'],
          },
        ],
      })
    } catch (err) {
      setError(formatError(err))
      return
    }
    if (typeof selected !== 'string') return

    setBusy(true)
    setError('')
    try {
      const updated = await tauriApi.instances.setCustomCover(currentInst.id, selected)
      syncInstanceUpdated(updated)
      onNotify(
        t(`Portada actualizada para «${updated.name}».`, `Cover updated for "${updated.name}".`),
      )
    } catch (err) {
      setError(formatError(err))
    } finally {
      setBusy(false)
    }
  }

  const handleClearCover = async () => {
    if (!isTauriRuntime() || busy) return
    setBusy(true)
    setError('')
    try {
      const updated = await tauriApi.instances.clearCustomCover(currentInst.id)
      syncInstanceUpdated(updated)
      onNotify(
        t(
          `Portada personalizada eliminada en «${updated.name}».`,
          `Custom cover removed for "${updated.name}".`,
        ),
      )
    } catch (err) {
      setError(formatError(err))
    } finally {
      setBusy(false)
    }
  }

  const handleSelectBlock = async (blockKey: string) => {
    if (!isTauriRuntime() || busy) return
    setBusy(true)
    setError('')
    try {
      const updated = await tauriApi.instances.update({
        id: currentInst.id,
        icon: blockKey,
      })
      syncInstanceUpdated(updated)
      setShowBlockPicker(false)
    } catch (err) {
      setError(formatError(err))
    } finally {
      setBusy(false)
    }
  }

  const handleBrowseJava = async () => {
    if (!isTauriRuntime()) return
    try {
      const selected = await open({
        multiple: false,
        title: t(
          'Seleccionar ejecutable Java para esta instancia',
          'Select Java executable for this instance',
        ),
        filters: [{ name: t('Ejecutable Java', 'Java executable'), extensions: ['exe', 'bin', '*'] }],
      })
      if (typeof selected === 'string') {
        setJavaPath(selected)
      }
    } catch (err) {
      setError(formatError(err))
    }
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (busy) return
    const trimmedName = name.trim()
    if (!trimmedName) {
      setError(
        t('El nombre de la instancia no puede estar vacío.', 'Instance name cannot be empty.'),
      )
      return
    }
    const clampedMb = Math.max(1024, Math.min(maxSafeRamMb, Math.round(memoryMb)))
    setBusy(true)
    setError('')
    try {
      const updated = await tauriApi.instances.update({
        id: currentInst.id,
        name: trimmedName,
        memoryMb: customRam ? clampedMb : null,
        clearMemoryMb: !customRam,
        javaPath: javaPath.trim() ? javaPath.trim() : null,
        clearJavaPath: !javaPath.trim(),
        jvmArgs: jvmArgs.trim() ? jvmArgs.trim() : null,
        clearJvmArgs: !jvmArgs.trim(),
      })
      onSaved(updated)
      onNotify(
        customRam
          ? t(
              `Ajustes guardados para «${updated.name}» (${formatRamLabel(clampedMb)} RAM).`,
              `Settings saved for "${updated.name}" (${formatRamLabel(clampedMb)} RAM).`,
            )
          : t(
              `Ajustes guardados para «${updated.name}» (RAM global: ${globalMemoryGb} GB).`,
              `Settings saved for "${updated.name}" (Global RAM: ${globalMemoryGb} GB).`,
            ),
      )
      onClose()
    } catch (err) {
      setError(formatError(err))
    } finally {
      setBusy(false)
    }
  }

  const clampedSliderMb = Math.min(Math.max(memoryMb, 1024), maxSafeRamMb)
  const sliderPercent =
    ((clampedSliderMb - 1024) / Math.max(512, maxSafeRamMb - 1024)) * 100

  const tabs: Array<{ id: InstanceModalTab; label: string; icon: typeof SlidersHorizontal }> = [
    { id: 'general', label: t('General', 'General'), icon: SlidersHorizontal },
    { id: 'mods', label: t('Mods instalados', 'Installed mods'), icon: Package },
    { id: 'performance', label: t('Rendimiento', 'Performance'), icon: Gauge },
  ]

  return (
    <Modal
      title={currentInst.name}
      subtitle={`${currentInst.loader}${
        currentInst.loaderVersion ? ` ${currentInst.loaderVersion}` : ''
      } · Minecraft ${currentInst.version}`}
      extraWide
      onClose={() => {
        if (!busy) onClose()
      }}
    >
      {/* Selector minimalista de pestañas */}
      <div className="flex items-center gap-1.5 border-b border-white/[0.07] bg-[#0B0D11] px-5 py-2.5">
        {tabs.map(({ id, label, icon: Icon }) => {
          const active = activeTab === id
          return (
            <button
              key={id}
              type="button"
              onClick={() => setActiveTab(id)}
              className={`inline-flex items-center gap-1.5 rounded-xl px-3.5 py-1.5 text-xs font-medium transition ${
                active
                  ? 'bg-white text-[#090B0E] font-semibold shadow-sm'
                  : 'text-zinc-400 hover:bg-white/[0.05] hover:text-white'
              }`}
            >
              <Icon size={13} />
              <span>{label}</span>
              {id === 'performance' && currentInst.performanceProfile && (
                <span
                  className={`h-1.5 w-1.5 rounded-full ${
                    active ? 'bg-[#090B0E]' : 'bg-[#10B981]'
                  }`}
                />
              )}
            </button>
          )
        })}
      </div>

      {activeTab === 'general' && (
        <form
          onSubmit={(e) => void handleSubmit(e)}
          className="max-h-[72vh] space-y-5 overflow-y-auto bg-[#090B0E]/60 p-5"
        >
          {/* Icono y Nombre */}
          {/* Resumen técnico: versión de Minecraft y del cargador */}
          <div className="flex flex-wrap items-center gap-2 rounded-xl border border-white/[0.08] bg-[#12161F] px-4 py-3 text-[11px]">
            <span className="inline-flex items-center gap-1.5 rounded-lg border border-white/[0.08] bg-[#0B0D11] px-2.5 py-1 font-mono text-zinc-200">
              <Check size={11} className="text-emerald-400" />
              Minecraft {currentInst.version}
            </span>
            <span className="inline-flex items-center gap-1.5 rounded-lg border border-white/[0.08] bg-[#0B0D11] px-2.5 py-1 font-mono text-zinc-200">
              {currentInst.loader}
              {currentInst.loaderVersion
                ? ` ${currentInst.loaderVersion}`
                : currentInst.loader !== 'Vanilla'
                  ? ` · ${t('versión automática', 'automatic version')}`
                  : ''}
            </span>
            {currentInst.loaderVersion && (
              <span className="text-zinc-500">
                {t('Versión del cargador', 'Loader version')}:{' '}
                <strong className="font-mono font-semibold text-white">
                  {currentInst.loaderVersion}
                </strong>
              </span>
            )}
          </div>

          <div className="flex items-start gap-4">
            <div className="flex flex-col items-center gap-1.5">
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleUploadPng()}
                title={t(
                  'Subir imagen personalizada (.png / .jpg / .webp)',
                  'Upload custom image (.png / .jpg / .webp)',
                )}
                className="group relative flex h-16 w-16 shrink-0 items-center justify-center overflow-hidden rounded-2xl border border-white/[0.08] bg-[#0B0D11] transition hover:border-white/[0.28]"
              >
                <InstanceIcon
                  icon={currentInst.icon}
                  iconDataUrl={currentInst.iconDataUrl}
                  name={currentInst.name}
                  size={currentInst.iconDataUrl ? 62 : 44}
                />
                <span className="absolute inset-0 flex items-center justify-center bg-black/55 opacity-0 transition group-hover:opacity-100">
                  <ImagePlus size={16} className="text-white" />
                </span>
              </button>
              <button
                type="button"
                onClick={() => setShowBlockPicker((v) => !v)}
                className="text-[10px] font-medium text-zinc-400 hover:text-white hover:underline"
              >
                {showBlockPicker ? t('Ocultar bloques', 'Hide blocks') : t('Bloque 3D', '3D Block')}
              </button>
            </div>

            <div className="flex-1 space-y-1.5">
              <label className="block text-xs font-semibold text-zinc-200">
                {t('Nombre de la instancia', 'Instance name')}
              </label>
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                maxLength={80}
                className="sk-input"
                placeholder={t('Mi instancia', 'My instance')}
              />
              <p className="text-[11px] text-zinc-500">
                {t(
                  'Pulsa la imagen para subir un PNG/JPG/WebP o cambia al icono de bloque 3D.',
                  'Click the icon to upload a PNG/JPG/WebP or switch to a 3D block icon.',
                )}
              </p>
            </div>
          </div>

          {showBlockPicker && (
            <div className="grid grid-cols-4 gap-2 rounded-xl border border-white/[0.08] bg-[#0B0D11] p-3">
              {blockIcons.map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  disabled={busy}
                  title={label}
                  onClick={() => void handleSelectBlock(key)}
                  className={`flex flex-col items-center gap-1 rounded-xl border bg-[#12161F] p-2 transition ${
                    !currentInst.iconDataUrl && currentInst.icon === key
                      ? 'border-[#10B981] bg-[#10B981]/15'
                      : 'border-white/[0.08] hover:border-white/[0.2]'
                  }`}
                >
                  <BlockIcon icon={key} size={30} />
                </button>
              ))}
            </div>
          )}

          {/* Portada Hero personalizada (Imagen, GIF animado o Video MP4/WebM) */}
          <div className="space-y-3 rounded-xl border border-white/[0.08] bg-[#12161F] p-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <p className="text-xs font-bold text-white">
                  {t('Portada Hero de la instancia', 'Instance Hero cover')}
                </p>
                <p className="mt-0.5 text-[11px] text-zinc-500">
                  {t(
                    'Admite PNG, JPG, WebP, GIF animado y videos cortos MP4/WebM.',
                    'Supports PNG, JPG, WebP, animated GIF, and short MP4/WebM videos.',
                  )}
                </p>
              </div>
              <div className="flex items-center gap-2">
                {currentInst.coverPath && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleClearCover()}
                    className="rounded-xl border border-white/[0.1] bg-[#0B0D11] px-3 py-1.5 text-[11px] font-medium text-zinc-300 transition active:scale-95 hover:border-white/25 hover:text-white disabled:opacity-50"
                  >
                    {t('Restaurar automática', 'Reset to auto')}
                  </button>
                )}
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleUploadCover()}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-white px-3.5 py-1.5 text-[11px] font-bold text-[#090B0E] transition active:scale-95 hover:bg-zinc-200 disabled:opacity-50"
                >
                  <ImagePlus size={13} />
                  <span>{t('Cambiar portada', 'Change cover')}</span>
                </button>
              </div>
            </div>

            <div className="relative h-28 w-full overflow-hidden rounded-xl border border-white/[0.1] bg-[#080A0F]">
              <CoverMedia instance={currentInst} compact kenBurns={false} />
              <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/65 via-transparent to-transparent" />
              <span className="absolute bottom-2 left-2.5 rounded-full border border-white/15 bg-black/65 px-2.5 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-wider text-zinc-200 backdrop-blur-md">
                {currentInst.coverPath
                  ? currentInst.coverMediaType === 'video'
                    ? t('Video personalizado', 'Custom video')
                    : currentInst.coverMediaType === 'gif'
                      ? t('GIF animado', 'Animated GIF')
                      : t('Portada personalizada', 'Custom cover')
                  : currentInst.coverUrl
                    ? t('Galería oficial', 'Official gallery')
                    : t('Fondo atmosférico automático', 'Auto atmospheric fallback')}
              </span>
            </div>
          </div>

          {/* Memoria RAM por instancia */}
          <div className="space-y-3.5 rounded-xl border border-white/[0.08] bg-[#12161F] p-4">
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <span className="flex h-8 w-8 items-center justify-center rounded-lg border border-white/[0.08] bg-[#0B0D11] text-white">
                  <Cpu size={15} />
                </span>
                <div>
                  <p className="text-xs font-bold text-white">
                    {t('Memoria RAM personalizada', 'Custom RAM memory')}
                  </p>
                  <p className="text-[11px] text-zinc-500">
                    {customRam
                      ? `${t('Asignada a esta instancia:', 'Assigned to this instance:')} ${formatRamLabel(clampedSliderMb)} (${clampedSliderMb} MB)`
                      : `${t('Usando el ajuste global de ViscoSquad', 'Using ViscoSquad global setting')} (${globalMemoryGb} GB)`}
                  </p>
                </div>
              </div>
              <MacSwitch
                label={t('Memoria RAM personalizada', 'Custom RAM memory')}
                checked={customRam}
                onChange={(checked) => {
                  setCustomRam(checked)
                  if (checked && !memoryMb) {
                    setMemoryMb(Math.min(globalMemoryGb * 1024, maxSafeRamMb))
                  }
                }}
              />
            </div>

            {customRam && (
              <div className="space-y-3 border-t border-white/[0.08] pt-3.5">
                <div className="flex items-center justify-between gap-3">
                  <span className="text-xs font-semibold text-zinc-300">
                    {t('RAM máxima (-Xmx)', 'Max RAM (-Xmx)')}
                  </span>
                  <div className="flex items-center gap-2">
                    <input
                      type="number"
                      min={1024}
                      max={maxSafeRamMb}
                      step={256}
                      value={clampedSliderMb}
                      onChange={(e) => setMemoryMb(Number(e.target.value) || 1024)}
                      className="w-24 rounded-lg border border-white/[0.08] bg-[#0B0D11] px-2.5 py-1 text-right font-mono text-xs font-semibold text-white focus:border-white/[0.25] focus:outline-none"
                    />
                    <span className="text-xs font-bold text-[#10B981]">
                      MB ({formatRamLabel(clampedSliderMb)})
                    </span>
                  </div>
                </div>

                <input
                  type="range"
                  min={1024}
                  max={maxSafeRamMb}
                  step={512}
                  value={clampedSliderMb}
                  onChange={(e) => setMemoryMb(Number(e.target.value))}
                  className="ram-slider"
                  style={{ ['--fill' as string]: `${sliderPercent}%` }}
                />

                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap gap-1.5">
                    {RAM_PRESETS_GB.filter((gb) => gb * 1024 <= maxSafeRamMb).map((gb) => {
                      const active = clampedSliderMb === gb * 1024
                      return (
                        <button
                          key={gb}
                          type="button"
                          onClick={() => setMemoryMb(gb * 1024)}
                          className={`rounded-lg border px-2.5 py-1 text-[11px] font-semibold transition ${
                            active
                              ? 'border-[#10B981]/60 bg-[#10B981]/15 text-[#10B981]'
                              : 'border-white/[0.08] bg-[#0B0D11] text-zinc-400 hover:text-white'
                          }`}
                        >
                          {gb} GB
                        </button>
                      )
                    })}
                  </div>
                  <span className="text-[10px] text-zinc-500">
                    {t('Equipo:', 'System:')} {systemRamGb} GB ·{' '}
                    {t('Máx. seguro 75 %:', 'Safe 75% max:')} {formatRamLabel(maxSafeRamMb)}
                  </span>
                </div>
              </div>
            )}
          </div>

          {/* Java y argumentos JVM personalizados */}
          <div className="space-y-3 rounded-xl border border-white/[0.08] bg-[#12161F] p-4">
            <div>
              <label className="mb-1.5 flex items-center gap-1.5 text-xs font-semibold text-zinc-200">
                <Coffee size={13} className="text-zinc-400" />
                <span>
                  {t('Ruta de Java para esta instancia (opcional)', 'Java path for this instance (optional)')}
                </span>
              </label>
              <div className="flex gap-2">
                <input
                  value={javaPath}
                  onChange={(e) => setJavaPath(e.target.value)}
                  placeholder={t(
                    'Vacío = usar Java automático de ViscoSquad',
                    'Blank = use ViscoSquad automatic Java',
                  )}
                  className="sk-input flex-1 py-2 text-xs"
                />
                <button
                  type="button"
                  onClick={() => void handleBrowseJava()}
                  className="sk-btn-secondary shrink-0"
                >
                  <FolderOpen size={13} />
                  <span>{t('Buscar', 'Browse')}</span>
                </button>
              </div>
            </div>

            <div>
              <label className="mb-1.5 flex items-center gap-1.5 text-xs font-semibold text-zinc-200">
                <Terminal size={13} className="text-zinc-400" />
                <span>
                  {t('Argumentos JVM adicionales (opcional)', 'Additional JVM arguments (optional)')}
                </span>
              </label>
              <input
                value={jvmArgs}
                onChange={(e) => setJvmArgs(e.target.value)}
                placeholder="-XX:+UseG1GC -XX:+UnlockExperimentalVMOptions"
                className="sk-input py-2 font-mono text-xs"
              />
            </div>
          </div>

          {error && (
            <div
              role="alert"
              className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-300"
            >
              {error}
            </div>
          )}

          <div className="flex items-center justify-end gap-2.5 border-t border-white/[0.08] pt-4">
            <button type="button" disabled={busy} onClick={onClose} className="sk-btn-secondary">
              {t('Cancelar', 'Cancel')}
            </button>
            <button
              type="submit"
              disabled={busy}
              className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-white px-5 py-2 text-xs font-semibold text-[#090B0E] transition hover:bg-zinc-200 disabled:opacity-50"
            >
              {busy ? <Loader2 size={14} className="animate-spin" /> : <Check size={14} />}
              <span>{t('Guardar instancia', 'Save instance')}</span>
            </button>
          </div>
        </form>
      )}

      {activeTab === 'mods' && (
        <div className="max-h-[72vh] overflow-y-auto bg-[#090B0E]/60 p-5">
          <InstanceModsTab
            instanceId={currentInst.id}
            instanceName={currentInst.name}
            isRunning={isRunning}
            onNotify={onNotify}
          />
        </div>
      )}

      {activeTab === 'performance' && (
        <div className="max-h-[72vh] overflow-y-auto bg-[#090B0E]/60 p-5">
          <PerformanceProfilesPanel
            instance={currentInst}
            isRunning={isRunning}
            onInstanceUpdated={syncInstanceUpdated}
            onNotify={onNotify}
          />
        </div>
      )}
    </Modal>
  )
}
