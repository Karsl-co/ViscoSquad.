import { useEffect, useMemo, useRef, useState } from 'react'
import { AnimatePresence, motion } from 'framer-motion'
import { open } from '@tauri-apps/plugin-dialog'
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  CloudDownload,
  CloudUpload,
  Clock,
  Eye,
  EyeOff,
  Film,
  ImagePlus,
  KeyRound,
  Loader2,
  Minus,
  Monitor,
  Palette,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  ShieldCheck,
  Sparkles,
  Trash2,
  Type,
} from 'lucide-react'
import {
  ACCENT_PRESETS,
  FONT_OPTIONS,
  FONT_SCALE_MAX,
  FONT_SCALE_MIN,
  FONT_SCALE_STEP,
  THEME_PRESETS,
  buildAppearanceSnapshot,
  clampFontScale,
  getFontOption,
  getPreset,
  type AppearanceSyncMeta,
  type ThemePresetMeta,
} from '../lib/appearance'
import type { LauncherSettings } from '../lib/state'
import {
  formatError,
  isTauriRuntime,
  tauriApi,
  toAssetUrl,
  type HomeBackgroundItem,
  type RemoteAppearance,
} from '../lib/tauri'
import { useI18n } from '../lib/i18n'
import { useMotionPreference } from './Motion'
import { appleSpring } from '../utils/animations'

interface AppearancePageProps {
  focusBackgrounds: boolean
  onSelectBackground(fileName: string | null): void
  settings: LauncherSettings
  appVersion: string
  homeBackgrounds: HomeBackgroundItem[]
  syncMeta: AppearanceSyncMeta | null
  syncChecking: boolean
  syncError: string | null
  lastCheckedAt: number | null
  onHomeBackgroundsChange(items: HomeBackgroundItem[]): void
  onPreviewChange(value: LauncherSettings | null): void
  onSave(value: LauncherSettings): void
  onCheckRemoteSync(): void
  onRemotePublished(remote: RemoteAppearance): void
  onNotify(message: string): void
}

const SURFACES = [
  ['system', 'Sistema', 'System', 'bg-gradient-to-br from-zinc-200 via-zinc-400 to-[#0F1218]'],
  ['light', 'Claro', 'Light', 'bg-zinc-200'],
  ['dark', 'Oscuro', 'Dark', 'bg-[#0F1218]'],
  ['oled', 'OLED', 'OLED', 'bg-black'],
] as const

const AUTO_PUBLISH_KEY = 'orbyn.appearance.autopublish.v1'

function formatBgSize(bytes: number): string {
  const mb = bytes / (1024 * 1024)
  return mb >= 1 ? `${mb.toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`
}

function formatSyncDate(iso: string | null | undefined, locale: string): string {
  if (!iso) return ''
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso
  try {
    return date.toLocaleString(locale, {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    })
  } catch {
    return iso
  }
}

function readAutoPublish(): boolean {
  try {
    return localStorage.getItem(AUTO_PUBLISH_KEY) !== 'false'
  } catch {
    return true
  }
}

/* Mini maqueta del launcher para la previsualización de propuestas */
function PresetMiniPreview({ preset, large = false }: { preset: ThemePresetMeta; large?: boolean }) {
  const [bg, panel, accent, text] = preset.swatches
  return (
    <div
      className={`relative overflow-hidden rounded-xl border ${
        large ? 'h-[168px] w-full' : 'h-[92px] w-full'
      }`}
      style={{ background: bg, borderColor: `${accent}55` }}
    >
      <div
        className="absolute inset-y-0 left-0 flex flex-col gap-1.5 p-2"
        style={{ width: large ? 64 : 48, background: panel && `${panel}` }}
      >
        <span className="h-2 w-6 rounded-sm" style={{ background: accent }} />
        <span className="h-1.5 w-full rounded-sm" style={{ background: `${text}66` }} />
        <span className="h-1.5 w-3/4 rounded-sm" style={{ background: `${accent}cc` }} />
        <span className="h-1.5 w-4/5 rounded-sm" style={{ background: `${text}44` }} />
        {large && <span className="h-1.5 w-2/3 rounded-sm" style={{ background: `${text}33` }} />}
      </div>
      <div className="absolute inset-y-0 right-0 flex flex-col justify-between p-3" style={{ left: large ? 72 : 54 }}>
        <div className="space-y-1">
          <span className="block h-2 w-2/3 rounded-sm" style={{ background: text }} />
          <span className="block h-1.5 w-1/2 rounded-sm" style={{ background: `${text}77` }} />
          {large && (
            <span className="block h-1.5 w-2/5 rounded-sm" style={{ background: `${text}55` }} />
          )}
        </div>
        <div className="flex items-center gap-1.5">
          <span
            className="inline-block h-4 rounded-md"
            style={{ width: large ? 58 : 40, background: accent }}
          />
          <span
            className="inline-block h-4 rounded-md"
            style={{ width: large ? 34 : 24, background: `${text}22` }}
          />
        </div>
      </div>
    </div>
  )
}

export default function AppearancePage({
  focusBackgrounds,
  onSelectBackground,
  settings,
  appVersion,
  homeBackgrounds,
  syncMeta,
  syncChecking,
  syncError,
  lastCheckedAt,
  onHomeBackgroundsChange,
  onPreviewChange,
  onSave,
  onCheckRemoteSync,
  onRemotePublished,
  onNotify,
}: AppearancePageProps) {
  const { isEn, t } = useI18n()
  const reduced = useMotionPreference()
  const [draft, setDraft] = useState<LauncherSettings>(settings)
  const [bgList, setBgList] = useState<HomeBackgroundItem[]>(homeBackgrounds)
  const [bgBusy, setBgBusy] = useState(false)
  const [bgError, setBgError] = useState('')

  const [hasToken, setHasToken] = useState(false)
  const [tokenInput, setTokenInput] = useState('')
  const [showToken, setShowToken] = useState(false)
  const [tokenBusy, setTokenBusy] = useState(false)
  const [tokenMsg, setTokenMsg] = useState('')
  const [tokenError, setTokenError] = useState('')
  const [autoPublish, setAutoPublish] = useState<boolean>(() => readAutoPublish())
  const [publishing, setPublishing] = useState(false)
  const [publishMsg, setPublishMsg] = useState('')
  const [publishError, setPublishError] = useState('')

  const draftRef = useRef(draft)
  draftRef.current = draft
  const publishSnapshotRef = useRef<(value: LauncherSettings, prefix: string) => Promise<void>>(
    async () => {},
  )

  const backgroundsRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (focusBackgrounds) backgroundsRef.current?.scrollIntoView({ block: 'center' })
  }, [focusBackgrounds])

  const previousSettings = useRef(settings)
  useEffect(() => {
    const before = previousSettings.current
    previousSettings.current = settings
    if (before.activeHomeBackground !== settings.activeHomeBackground) {
      setDraft(old => ({ ...old, activeHomeBackground: settings.activeHomeBackground }))
    } else setDraft(settings)
  }, [settings])

  useEffect(() => {
    setBgList(homeBackgrounds)
  }, [homeBackgrounds])

  useEffect(() => {
    if (!isTauriRuntime()) return
    tauriApi.appearance
      .hasSyncToken()
      .then(setHasToken)
      .catch(() => {})
  }, [])

  // Limpiar la previsualización al salir de la página
  useEffect(() => {
    return () => onPreviewChange(null)
  }, [onPreviewChange])

  const dirty = useMemo(
    () =>
      JSON.stringify(buildAppearanceSnapshot(draft)) !==
      JSON.stringify(buildAppearanceSnapshot(settings)),
    [draft, settings],
  )

  const update = (patch: Partial<LauncherSettings>) => {
    if (patch.activeHomeBackground !== undefined) onSelectBackground(patch.activeHomeBackground)
    const next = { ...draftRef.current, ...patch }
    draftRef.current = next
    setDraft(next)
    onPreviewChange(next)
  }

  const applyPreset = (preset: ThemePresetMeta) => {
    const current = draftRef.current
    const patch: Partial<LauncherSettings> = {
      themePreset: preset.id,
      accent: preset.accent,
      fontFamily: preset.defaultFont,
    }
    if (preset.id !== 'default' && (current.theme === 'light' || current.theme === 'oled')) {
      patch.theme = 'dark'
    }
    update(patch)
  }

  const handleDiscard = () => {
    const reset = { ...settings }
    draftRef.current = reset
    setDraft(reset)
    onPreviewChange(null)
  }

  const publishSnapshot = async (value: LauncherSettings, prefix: string) => {
    if (!isTauriRuntime() || publishing) return
    setPublishing(true)
    setPublishError('')
    setPublishMsg('')
    try {
      const remote = await tauriApi.appearance.publishRemote(
        buildAppearanceSnapshot(value),
        'Administrador',
      )
      onRemotePublished(remote)
      const msg = `${prefix} (v${remote.version}).`
      setPublishMsg(msg)
      onNotify(msg)
    } catch (err) {
      const msg = formatError(err)
      setPublishError(msg)
      onNotify(msg)
    } finally {
      setPublishing(false)
    }
  }
  publishSnapshotRef.current = publishSnapshot

  const handleSave = async () => {
    const toSave = { ...draftRef.current }
    onSave(toSave)
    onPreviewChange(null)
    onNotify(t('Apariencia guardada.', 'Appearance saved.'))
    if (hasToken && autoPublish && !publishing) {
      await publishSnapshotRef.current(
        toSave,
        t('Apariencia guardada y publicada para todos', 'Appearance saved and published to everyone'),
      )
    }
  }

  const handleResetDefaults = () => {
    const current = draftRef.current
    update({
      theme: 'dark',
      themePreset: 'default',
      fontFamily: 'outfit',
      fontScale: 1,
      accent: '#0EA5E9',
      backgroundMode: 'auto',
      compact: false,
      motion: true,
      layoutMode: 'classic',
    })
    if (current.theme === 'light' || current.theme === 'oled') {
      // el update anterior ya fija theme: 'dark'
    }
  }

  /* ---------- Fondos de inicio ---------- */

  const handleAddHomeBackground = async () => {
    if (!isTauriRuntime() || bgBusy) return
    let selected: string | string[] | null = null
    try {
      selected = await open({
        multiple: false,
        title: t(
          'Subir fondo de inicio (.mp4, .webm, .gif, .png, .jpg, .webp)',
          'Upload Home background (.mp4, .webm, .gif, .png, .jpg, .webp)',
        ),
        filters: [
          {
            name: t('Video o Imagen', 'Video or Image'),
            extensions: ['mp4', 'webm', 'gif', 'webp', 'png', 'jpg', 'jpeg'],
          },
        ],
      })
    } catch (err) {
      setBgError(formatError(err))
      return
    }
    if (typeof selected !== 'string') return

    setBgBusy(true)
    setBgError('')
    try {
      const added = await tauriApi.backgrounds.add(selected)
      const nextList = [added, ...bgList.filter((b) => b.fileName !== added.fileName)]
      setBgList(nextList)
      onHomeBackgroundsChange(nextList)
      update({ activeHomeBackground: added.fileName })
    } catch (err) {
      setBgError(formatError(err))
    } finally {
      setBgBusy(false)
    }
  }

  const handleDeleteHomeBackground = async (fileName: string) => {
    if (!isTauriRuntime() || bgBusy) return
    setBgBusy(true)
    setBgError('')
    try {
      const updated = await tauriApi.backgrounds.delete(fileName)
      setBgList(updated)
      onHomeBackgroundsChange(updated)
      if (draftRef.current.activeHomeBackground === fileName) {
        update({ activeHomeBackground: null })
      }
    } catch (err) {
      setBgError(formatError(err))
    } finally {
      setBgBusy(false)
    }
  }

  /* ---------- Token de administrador / sincronización ---------- */

  const handleSaveToken = async () => {
    if (!isTauriRuntime() || tokenBusy) return
    setTokenBusy(true)
    setTokenError('')
    setTokenMsg('')
    try {
      await tauriApi.appearance.saveSyncToken(tokenInput)
      setHasToken(true)
      setTokenInput('')
      setTokenMsg(
        t(
          'Token guardado de forma segura en el llavero de Windows.',
          'Token securely stored in the Windows keychain.',
        ),
      )
    } catch (err) {
      setTokenError(formatError(err))
    } finally {
      setTokenBusy(false)
    }
  }

  const handleDeleteToken = async () => {
    if (!isTauriRuntime() || tokenBusy) return
    setTokenBusy(true)
    setTokenError('')
    setTokenMsg('')
    try {
      await tauriApi.appearance.deleteSyncToken()
      setHasToken(false)
      setTokenMsg(t('Token eliminado.', 'Token removed.'))
    } catch (err) {
      setTokenError(formatError(err))
    } finally {
      setTokenBusy(false)
    }
  }

  const toggleAutoPublish = (value: boolean) => {
    setAutoPublish(value)
    try {
      localStorage.setItem(AUTO_PUBLISH_KEY, value ? 'true' : 'false')
    } catch {
      // ignorar
    }
  }

  const handlePublishNow = async () => {
    await publishSnapshotRef.current(
      draftRef.current,
      t('Apariencia publicada para todos los usuarios', 'Appearance published to all users'),
    )
  }

  const preset = getPreset(draft.themePreset)
  const font = getFontOption(draft.fontFamily)
  const fontScale = clampFontScale(draft.fontScale)
  const locale = isEn ? 'en-US' : 'es-ES'

  return (
    <motion.div
      variants={reduced ? { hidden: { opacity: 0 }, visible: { opacity: 1 } } : undefined}
      initial="hidden"
      animate="visible"
      exit="exit"
      className="orbit-canvas sk-workspace h-full overflow-y-auto overflow-x-hidden px-5 py-6 text-zinc-100 select-none sm:px-6"
    >
      <div className="mx-auto w-full max-w-[1160px] space-y-5 pb-16">
        {/* Cabecera */}
        <header className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2.5">
              <span
                className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border"
                style={{
                  borderColor: 'rgba(var(--orbit-accent-rgb), 0.35)',
                  background: 'rgba(var(--orbit-accent-rgb), 0.14)',
                  color: 'var(--orbit-accent-text)',
                }}
              >
                <Palette size={18} />
              </span>
              <h1 className="text-[24px] font-bold tracking-tight text-white">
                {t('Apariencia', 'Appearance')}
              </h1>
              <span
                className="inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 font-mono text-[10px] font-bold uppercase tracking-wider"
                style={{
                  borderColor: 'rgba(var(--orbit-accent-rgb), 0.35)',
                  background: 'rgba(var(--orbit-accent-rgb), 0.1)',
                  color: 'var(--orbit-accent-text)',
                }}
              >
                <Sparkles size={10} />
                <span>
                  {t(preset.labelEs, preset.labelEn)} · {font.labelEs}
                </span>
              </span>
            </div>
            <p className="mt-1 max-w-2xl text-xs text-zinc-400">
              {t(
                'Temas, fuentes, fondos y sincronización remota. Los cambios se previsualizan al instante en todo el launcher.',
                'Themes, fonts, backgrounds and remote sync. Changes preview live across the whole launcher.',
              )}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleResetDefaults}
              className="sk-btn-secondary"
              title={t('Restablecer apariencia', 'Reset appearance')}
            >
              <RotateCcw size={13} />
              <span>{t('Restablecer', 'Reset')}</span>
            </button>
            <button
              type="button"
              disabled={!dirty}
              onClick={handleDiscard}
              className="sk-btn-secondary disabled:opacity-40"
            >
              <span>{t('Descartar', 'Discard')}</span>
            </button>
            <button
              type="button"
              disabled={!dirty || publishing}
              onClick={() => void handleSave()}
              className="sk-btn-primary disabled:opacity-40"
            >
              {publishing ? (
                <Loader2 size={13} className="animate-spin" />
              ) : (
                <Save size={13} />
              )}
              <span>
                {publishing
                  ? t('Publicando...', 'Publishing...')
                  : t('Guardar cambios', 'Save changes')}
              </span>
            </button>
          </div>
        </header>

        <AnimatePresence initial={false}>
          {dirty && (
            <motion.div
              initial={reduced ? false : { opacity: 0, y: -6 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -6 }}
              className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-400/25 bg-amber-400/[0.08] px-4 py-2.5 text-[11px] text-amber-200"
            >
              <span className="flex items-center gap-2">
                <Clock size={13} />
                {t(
                  'Tienes cambios sin guardar. Se están previsualizando en vivo.',
                  'You have unsaved changes. They are previewing live.',
                )}
              </span>
              <button
                type="button"
                onClick={() => void handleSave()}
                className="rounded-lg bg-white px-3 py-1 text-[11px] font-bold text-[#090B0E] transition hover:bg-zinc-200"
              >
                {t('Guardar ahora', 'Save now')}
              </button>
            </motion.div>
          )}
        </AnimatePresence>

        {/* 1. Propuestas de tema */}
        <section className="rounded-2xl border border-white/[0.08] bg-[#141821]/90 p-4 sm:p-5">
          <div className="mb-4 flex flex-wrap items-end justify-between gap-2">
            <div>
              <h2 className="flex items-center gap-2 text-sm font-bold text-white">
                <Palette size={15} style={{ color: 'var(--orbit-accent-text)' }} />
                {t('Temas seleccionables', 'Selectable themes')}
              </h2>
              <p className="mt-0.5 text-[11px] text-zinc-400">
                {t(
                  'Cada propuesta cambia superficies, color de acento y fuente sugerida. Luego puedes afinar cada detalle.',
                  'Each preset changes surfaces, accent color and suggested font. Fine-tune every detail afterwards.',
                )}
              </p>
            </div>
            <span className="rounded-md border border-white/[0.08] bg-[#0B0D11] px-2 py-1 font-mono text-[10px] text-zinc-400">
              {t('Propuesta activa', 'Active preset')}: {t(preset.labelEs, preset.labelEn)}
            </span>
          </div>
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            {THEME_PRESETS.map((item) => {
              const active = draft.themePreset === item.id
              return (
                <motion.button
                  key={item.id}
                  type="button"
                  whileHover={reduced ? undefined : { y: -3 }}
                  whileTap={reduced ? undefined : { scale: 0.985 }}
                  transition={appleSpring}
                  onClick={() => applyPreset(item)}
                  aria-pressed={active}
                  className={`group relative overflow-hidden rounded-2xl border p-3 text-left transition ${
                    active
                      ? 'orbit-accent-border bg-[#181C25] shadow-[0_18px_40px_-24px_rgba(var(--orbit-accent-rgb),0.9)]'
                      : 'border-white/[0.08] bg-[#12161F] hover:border-white/25'
                  }`}
                >
                  <PresetMiniPreview preset={item} />
                  <div className="mt-3 flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="flex items-center gap-1.5 text-xs font-bold text-white">
                        <span className="truncate">{t(item.labelEs, item.labelEn)}</span>
                        {item.tagEs && (
                          <span
                            className="shrink-0 rounded-full px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wide"
                            style={{
                              background: `${item.accent}26`,
                              color: item.accent,
                            }}
                          >
                            {t(item.tagEs, item.tagEn ?? item.tagEs)}
                          </span>
                        )}
                      </p>
                      <p className="mt-1 text-[11px] leading-relaxed text-zinc-400">
                        {t(item.descEs, item.descEn)}
                      </p>
                    </div>
                    {active && (
                      <span
                        className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[#090B0E]"
                        style={{ background: item.accent }}
                      >
                        <Check size={12} strokeWidth={3} />
                      </span>
                    )}
                  </div>
                  <div className="mt-3 flex items-center gap-1.5">
                    {item.swatches.map((color, index) => (
                      <span
                        key={`${item.id}-${index}`}
                        className="h-3.5 w-3.5 rounded-full border border-white/20"
                        style={{ background: color }}
                      />
                    ))}
                    <span className="ml-auto font-mono text-[9.5px] uppercase text-zinc-500">
                      {t(getFontOption(item.defaultFont).labelEs, getFontOption(item.defaultFont).labelEn)}
                    </span>
                  </div>
                  {active && (
                    <motion.span
                      layoutId="appearance-preset-glow"
                      transition={reduced ? { duration: 0 } : appleSpring}
                      className="pointer-events-none absolute inset-x-4 top-0 h-[2px] rounded-full"
                      style={{ background: 'var(--orbit-accent)' }}
                    />
                  )}
                </motion.button>
              )
            })}
          </div>
        </section>

        {/* 2. Superficie, acento y tipografía */}
        <div className="grid gap-5 xl:grid-cols-[1.15fr_0.85fr]">
          <section className="space-y-5">
            {/* Superficie */}
            <div className="rounded-2xl border border-white/[0.08] bg-[#181C25] p-4 sm:p-5">
              <div className="flex flex-wrap items-center justify-between gap-4">
                <div>
                  <h2 className="flex items-center gap-2 text-sm font-bold text-white">
                    <Monitor size={15} style={{ color: 'var(--orbit-accent-text)' }} />
                    {t('Superficie', 'Surface')}
                  </h2>
                  <p className="mt-0.5 text-[11px] text-zinc-400">
                    {t(
                      'Modo claro, oscuro, OLED puro o sincronizado con Windows.',
                      'Light, dark, pure OLED, or synced with Windows.',
                    )}
                  </p>
                </div>
                <div className="flex gap-2">
                  {SURFACES.map(([id, labelEs, labelEn, swatch]) => (
                    <button
                      key={id}
                      type="button"
                      onClick={() => update({ theme: id })}
                      className="flex flex-col items-center gap-1"
                    >
                      <span
                        className={`h-11 w-16 rounded-lg border-2 transition ${swatch} ${
                          draft.theme === id ? 'orbit-accent-border' : 'border-white/[0.08]'
                        }`}
                      />
                      <span
                        className={`text-[10px] ${
                          draft.theme === id ? 'font-semibold text-white' : 'text-zinc-500'
                        }`}
                      >
                        {t(labelEs, labelEn)}
                      </span>
                    </button>
                  ))}
                </div>
              </div>

              {/* Color de acento */}
              <div className="mt-4 border-t border-white/[0.08] pt-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <p className="text-xs font-semibold text-white">
                      {t('Color de acento', 'Accent color')}
                    </p>
                    <p className="text-[11px] text-zinc-400">
                      {t(
                        'Afecta botones, navegación, focos y resaltados.',
                        'Affects buttons, navigation, focus rings and highlights.',
                      )}
                    </p>
                  </div>
                  <label className="flex items-center gap-2 rounded-xl border border-white/[0.08] bg-[#0B0D11] px-2.5 py-1.5 text-[11px] text-zinc-300">
                    <input
                      type="color"
                      value={/^#[0-9a-fA-F]{6}$/.test(draft.accent) ? draft.accent : '#0EA5E9'}
                      onChange={(event) => update({ accent: event.target.value.toUpperCase() })}
                      className="h-5 w-7 cursor-pointer rounded border-0 bg-transparent p-0"
                      aria-label={t('Color personalizado', 'Custom color')}
                    />
                    <span className="font-mono uppercase">{draft.accent}</span>
                  </label>
                </div>
                <div className="mt-3 flex flex-wrap gap-2">
                  {ACCENT_PRESETS.map((hex) => (
                    <button
                      key={hex}
                      type="button"
                      onClick={() => update({ accent: hex })}
                      style={{ backgroundColor: hex }}
                      aria-label={`${t('Color', 'Color')} ${hex}`}
                      className={`h-7 w-7 rounded-full transition ${
                        draft.accent.toUpperCase() === hex
                          ? 'scale-110 ring-2 ring-white ring-offset-2 ring-offset-[#181C25]'
                          : 'opacity-80 hover:scale-105 hover:opacity-100'
                      }`}
                    />
                  ))}
                </div>
              </div>
            </div>

            {/* Tipografía */}
            <div className="rounded-2xl border border-white/[0.08] bg-[#181C25] p-4 sm:p-5">
              <div className="mb-3">
                <h2 className="flex items-center gap-2 text-sm font-bold text-white">
                  <Type size={15} style={{ color: 'var(--orbit-accent-text)' }} />
                  {t('Tipografía del launcher', 'Launcher typography')}
                </h2>
                <p className="mt-0.5 text-[11px] text-zinc-400">
                  {t(
                    'Elige la fuente para títulos, menús, botones y textos. Se aplica al instante.',
                    'Choose the font for headings, menus, buttons and body text. Applied instantly.',
                  )}
                </p>
              </div>
              <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
                {FONT_OPTIONS.map((option) => {
                  const active = draft.fontFamily === option.id
                  return (
                    <button
                      key={option.id}
                      type="button"
                      onClick={() => update({ fontFamily: option.id })}
                      aria-pressed={active}
                      className={`relative overflow-hidden rounded-xl border px-3.5 py-3 text-left transition ${
                        active
                          ? 'orbit-accent-soft orbit-accent-border'
                          : 'border-white/[0.08] bg-[#12161F] hover:border-white/25'
                      }`}
                    >
                      <span
                        className={`block truncate text-[22px] leading-tight text-white ${
                          option.pixel ? 'tracking-wide' : ''
                        }`}
                        style={{ fontFamily: option.sans }}
                      >
                        Aa Bb 123
                      </span>
                      <span
                        className="mt-1 block truncate text-[11px] text-zinc-400"
                        style={{ fontFamily: option.sans }}
                      >
                        {t(option.sample, option.sample)}
                      </span>
                      <span className="mt-2 flex items-center justify-between gap-2">
                        <span className="truncate text-[11px] font-semibold text-zinc-200">
                          {t(option.labelEs, option.labelEn)}
                        </span>
                        {active && (
                          <span
                            className="flex h-4 w-4 items-center justify-center rounded-full text-[#090B0E]"
                            style={{ background: 'var(--orbit-accent)' }}
                          >
                            <Check size={10} strokeWidth={3} />
                          </span>
                        )}
                      </span>
                    </button>
                  )
                })}
              </div>

              {/* Tamaño de fuente */}
              <div className="mt-4 rounded-xl border border-white/[0.08] bg-[#12161F] p-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <p className="text-xs font-semibold text-zinc-100">
                      {t('Tamaño de la fuente', 'Font size')}
                    </p>
                    <p className="mt-0.5 text-[11px] text-zinc-400">
                      {t(
                        'Escala el texto y la interfaz de todo el launcher (85% – 130%). Se previsualiza al instante.',
                        'Scales text and UI across the whole launcher (85% – 130%). Previews instantly.',
                      )}
                    </p>
                  </div>
                  <span
                    className="rounded-md border border-white/[0.08] bg-[#0B0D11] px-2.5 py-1 font-mono text-[11px] font-bold"
                    style={{ color: 'var(--orbit-accent-text)' }}
                  >
                    {Math.round(fontScale * 100)}%
                  </span>
                </div>
                <div className="mt-3 flex items-center gap-2.5">
                  <button
                    type="button"
                    aria-label={t('Reducir tamaño de fuente', 'Decrease font size')}
                    onClick={() => update({ fontScale: clampFontScale(fontScale - FONT_SCALE_STEP) })}
                    disabled={fontScale <= FONT_SCALE_MIN + 0.001}
                    className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-white/[0.08] bg-[#181C25] text-zinc-300 transition hover:border-white/25 hover:text-white active:scale-95 disabled:opacity-35"
                  >
                    <Minus size={13} />
                  </button>
                  <input
                    type="range"
                    min={FONT_SCALE_MIN}
                    max={FONT_SCALE_MAX}
                    step={FONT_SCALE_STEP}
                    value={fontScale}
                    onChange={(event) => update({ fontScale: clampFontScale(Number(event.target.value)) })}
                    aria-label={t('Tamaño de la fuente', 'Font size')}
                    className="h-1.5 min-w-0 flex-1 cursor-pointer"
                    style={{ accentColor: 'var(--orbit-accent)' }}
                  />
                  <button
                    type="button"
                    aria-label={t('Aumentar tamaño de fuente', 'Increase font size')}
                    onClick={() => update({ fontScale: clampFontScale(fontScale + FONT_SCALE_STEP) })}
                    disabled={fontScale >= FONT_SCALE_MAX - 0.001}
                    className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-white/[0.08] bg-[#181C25] text-zinc-300 transition hover:border-white/25 hover:text-white active:scale-95 disabled:opacity-35"
                  >
                    <Plus size={13} />
                  </button>
                </div>
                <div className="mt-2.5 flex flex-wrap gap-1.5">
                  {(
                    [
                      { value: 0.9, es: 'Pequeña', en: 'Small' },
                      { value: 1, es: 'Normal', en: 'Default' },
                      { value: 1.1, es: 'Grande', en: 'Large' },
                      { value: 1.2, es: 'Muy grande', en: 'Extra large' },
                    ] as const
                  ).map((option) => {
                    const active = Math.abs(fontScale - option.value) < 0.001
                    return (
                      <button
                        key={option.value}
                        type="button"
                        onClick={() => update({ fontScale: option.value })}
                        className={`rounded-lg border px-2.5 py-1 text-[11px] font-semibold transition ${
                          active
                            ? 'orbit-accent-soft orbit-accent-border text-white'
                            : 'border-white/[0.08] bg-[#0B0D11] text-zinc-400 hover:border-white/25 hover:text-white'
                        }`}
                      >
                        {t(option.es, option.en)} · {Math.round(option.value * 100)}%
                      </button>
                    )
                  })}
                </div>
              </div>
            </div>

            {/* Movimiento y densidad */}
            <div className="rounded-2xl border border-white/[0.08] bg-[#181C25] p-4 sm:p-5">
              <h2 className="mb-3 text-sm font-bold text-white">
                {t('Interfaz y movimiento', 'Interface & motion')}
              </h2>
              <div className="grid gap-3 sm:grid-cols-2">
                <label className="rounded-xl border border-white/[0.08] bg-[#12161F] p-3 text-xs">
                  <span className="font-semibold text-zinc-100">
                    {t('Modo de fondo', 'Background mode')}
                  </span>
                  <select
                    className="sk-input mt-2 py-2 text-xs"
                    value={draft.backgroundMode}
                    onChange={(event) =>
                      update({
                        backgroundMode: event.target.value as LauncherSettings['backgroundMode'],
                      })
                    }
                  >
                    <option value="fluid">
                      {t('Fluido (auto-pausa al jugar)', 'Fluid (auto-pause while playing)')}
                    </option>
                    <option value="static">
                      {t('Estático HD (sin animación continua)', 'Static HD (no continuous animation)')}
                    </option>
                    <option value="auto">
                      {t('Automático (estático con batería)', 'Automatic (static on battery)')}
                    </option>
                  </select>
                </label>
                <div className="grid gap-2">
                  <button
                    type="button"
                    onClick={() => update({ compact: !draft.compact })}
                    className="flex items-center justify-between gap-3 rounded-xl border border-white/[0.08] bg-[#12161F] px-3 py-2.5 text-left"
                  >
                    <span>
                      <span className="block text-xs font-semibold text-zinc-100">
                        {t('Interfaz compacta', 'Compact density')}
                      </span>
                      <span className="block text-[11px] text-zinc-400">
                        {t('Menos espaciado interno', 'Tighter inner spacing')}
                      </span>
                    </span>
                    <span
                      className={`relative h-5 w-9 shrink-0 rounded-full transition ${
                        draft.compact ? 'orbit-accent-bg' : 'bg-white/15'
                      }`}
                    >
                      <span
                        className={`absolute top-0.5 h-4 w-4 rounded-full bg-white shadow transition-all ${
                          draft.compact ? 'left-[18px]' : 'left-0.5'
                        }`}
                      />
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={() => update({ motion: !draft.motion })}
                    className="flex items-center justify-between gap-3 rounded-xl border border-white/[0.08] bg-[#12161F] px-3 py-2.5 text-left"
                  >
                    <span>
                      <span className="block text-xs font-semibold text-zinc-100">
                        {t('Animaciones fluidas', 'Smooth motion')}
                      </span>
                      <span className="block text-[11px] text-zinc-400">
                        {t('Resortes, Ken Burns y auto-pausa', 'Springs, Ken Burns and auto-pause')}
                      </span>
                    </span>
                    <span
                      className={`relative h-5 w-9 shrink-0 rounded-full transition ${
                        draft.motion ? 'orbit-accent-bg' : 'bg-white/15'
                      }`}
                    >
                      <span
                        className={`absolute top-0.5 h-4 w-4 rounded-full bg-white shadow transition-all ${
                          draft.motion ? 'left-[18px]' : 'left-0.5'
                        }`}
                      />
                    </span>
                  </button>
                </div>
              </div>
            </div>
          </section>

          {/* Columna derecha: vista previa + fondos */}
          <section className="space-y-5">
            <div className="rounded-2xl border border-white/[0.08] bg-[#181C25] p-4 sm:p-5">
              <div className="mb-3 flex items-center justify-between gap-2">
                <h2 className="text-sm font-bold text-white">
                  {t('Vista previa', 'Live preview')}
                </h2>
                <span className="font-mono text-[10px] text-zinc-500">ViscoSquad {appVersion}</span>
              </div>
              <div
                className="rounded-2xl border p-3"
                style={{
                  background: preset.swatches[0],
                  borderColor: `${draft.accent}55`,
                  fontFamily: font.sans,
                }}
              >
                <PresetMiniPreview preset={{ ...preset, swatches: [preset.swatches[0], preset.swatches[1], draft.accent, preset.swatches[3]] }} large />
                <div className="mt-3 flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <p
                      className="truncate text-sm font-bold"
                      style={{ color: preset.swatches[3], fontFamily: font.display }}
                    >
                      {t('Bienvenido de nuevo', 'Welcome back')}
                    </p>
                    <p className="truncate text-[11px]" style={{ color: `${preset.swatches[3]}aa` }}>
                      {t(preset.labelEs, preset.labelEn)} · {t(font.labelEs, font.labelEn)}
                    </p>
                  </div>
                  <span
                    className="shrink-0 rounded-lg px-3 py-1.5 text-[11px] font-bold"
                    style={{ background: draft.accent, color: '#0B0D11' }}
                  >
                    {t('Jugar', 'Play')}
                  </span>
                </div>
              </div>
              <div className="mt-3 grid grid-cols-3 gap-2 text-center text-[10px] text-zinc-400">
                <div className="rounded-xl border border-white/[0.08] bg-[#12161F] px-2 py-2">
                  <span className="block font-mono text-[11px] font-bold text-white">
                    {t(preset.labelEs, preset.labelEn)}
                  </span>
                  {t('Tema', 'Theme')}
                </div>
                <div className="rounded-xl border border-white/[0.08] bg-[#12161F] px-2 py-2">
                  <span className="block font-mono text-[11px] font-bold text-white">
                    {draft.theme === 'system'
                      ? t('Sistema', 'System')
                      : draft.theme === 'light'
                        ? t('Claro', 'Light')
                        : draft.theme === 'oled'
                          ? 'OLED'
                          : t('Oscuro', 'Dark')}
                  </span>
                  {t('Superficie', 'Surface')}
                </div>
                <div className="rounded-xl border border-white/[0.08] bg-[#12161F] px-2 py-2">
                  <span className="block truncate font-mono text-[11px] font-bold text-white">
                    {t(font.labelEs, font.labelEn)}
                  </span>
                  {t('Fuente', 'Font')}
                </div>
              </div>
            </div>

            {/* Fondos de inicio */}
            <div ref={backgroundsRef} className="space-y-3 rounded-2xl border border-white/[0.08] bg-[#181C25] p-4 sm:p-5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <p className="text-sm font-bold text-white">
                    {t('Fondos de Inicio (Home)', 'Home Backgrounds')}
                  </p>
                  <p className="mt-0.5 text-[11px] text-zinc-400">
                    {t(
                      'Elige una imagen fija (PNG, JPG, JPEG o WebP), un GIF o un video (MP4 o WebM). Tu elección se guarda al instante en este equipo.',
                      'Choose a still image (PNG, JPG, JPEG or WebP), a GIF or a video (MP4 or WebM). Your choice is saved immediately on this device.',
                    )}
                  </p>
                </div>
                <button
                  type="button"
                  disabled={bgBusy}
                  onClick={() => void handleAddHomeBackground()}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-white/15 bg-white px-3.5 py-2 text-[11.5px] font-bold text-[#090B0E] transition hover:bg-zinc-200 active:scale-95 disabled:opacity-50"
                >
                  {bgBusy ? <Loader2 size={13} className="animate-spin" /> : <ImagePlus size={13} />}
                  <span>{t('Elegir imagen, GIF o video', 'Choose image, GIF or video')}</span>
                </button>
              </div>

              {bgError && (
                <p className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-[11px] text-rose-300">
                  {bgError}
                </p>
              )}

              <div className="grid grid-cols-2 gap-2.5">
                <button
                  type="button"
                  onClick={() => update({ activeHomeBackground: null })}
                  className={`group relative flex h-24 flex-col justify-between overflow-hidden rounded-xl border p-2.5 text-left transition active:scale-[0.98] ${
                    !draft.activeHomeBackground
                      ? 'orbit-accent-border orbit-accent-soft'
                      : 'border-white/[0.08] bg-[#0C0F16] hover:border-white/25'
                  }`}
                >
                  <span className="self-end rounded-md border border-white/15 bg-black/55 px-1.5 py-0.5 font-mono text-[9px] font-bold uppercase text-zinc-200">
                    AUTO
                  </span>
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate text-[11px] font-semibold text-white">
                      {t('Portada por instancia', 'Per-instance cover')}
                    </span>
                    {!draft.activeHomeBackground && (
                      <span
                        className="shrink-0 rounded-full px-1.5 py-0.5 text-[9.5px] font-bold"
                        style={{
                          background: 'rgba(var(--orbit-accent-rgb), 0.2)',
                          color: 'var(--orbit-accent-text)',
                        }}
                      >
                        {t('Activo', 'Active')}
                      </span>
                    )}
                  </div>
                </button>

                {bgList.map((bg) => {
                  const active = draft.activeHomeBackground === bg.fileName
                  const assetUrl = toAssetUrl(bg.filePath)
                  return (
                    <div
                      key={bg.id}
                      className={`group relative h-24 overflow-hidden rounded-xl border transition ${
                        active
                          ? 'orbit-accent-border shadow-[0_0_26px_-12px_rgba(var(--orbit-accent-rgb),0.8)]'
                          : 'border-white/[0.08] hover:border-white/25'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() =>
                          update({ activeHomeBackground: active ? null : bg.fileName })
                        }
                        className="relative h-full w-full text-left"
                      >
                        {assetUrl ? (
                          bg.mediaType === 'video' ? (
                            <video
                              src={assetUrl}
                              muted
                              playsInline
                              preload="metadata"
                              className="h-full w-full object-cover opacity-80 transition duration-300 group-hover:scale-105 group-hover:opacity-100"
                            />
                          ) : (
                            <img
                              src={assetUrl}
                              alt={bg.name}
                              className="h-full w-full object-cover opacity-80 transition duration-300 group-hover:scale-105 group-hover:opacity-100"
                            />
                          )
                        ) : (
                          <div className="flex h-full w-full items-center justify-center bg-[#0C0F16] text-zinc-600">
                            <Film size={18} />
                          </div>
                        )}
                        <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/85 via-black/20 to-transparent" />
                        <span className="absolute right-2 top-2 rounded-md border border-white/15 bg-black/70 px-1.5 py-0.5 font-mono text-[9px] font-bold uppercase text-white backdrop-blur-md">
                          {bg.fileName.split('.').pop()?.toUpperCase()}
                        </span>
                        <div className="absolute inset-x-2 bottom-2 flex items-center justify-between gap-1.5">
                          <span className="truncate text-[11px] font-semibold text-white">
                            {bg.name}
                          </span>
                          <span
                            className={`shrink-0 font-mono text-[9.5px] font-semibold ${
                              active ? 'text-emerald-300' : 'text-zinc-400'
                            }`}
                          >
                            {active ? t('Activo', 'Active') : formatBgSize(bg.sizeBytes)}
                          </span>
                        </div>
                      </button>
                      <button
                        type="button"
                        disabled={bgBusy}
                        onClick={() => void handleDeleteHomeBackground(bg.fileName)}
                        title={t('Eliminar fondo', 'Delete background')}
                        className="absolute left-2 top-2 flex h-6 w-6 items-center justify-center rounded-lg border border-white/15 bg-black/75 text-zinc-300 opacity-0 backdrop-blur-md transition hover:bg-rose-600 hover:text-white group-hover:opacity-100"
                      >
                        <Trash2 size={11} />
                      </button>
                    </div>
                  )
                })}
              </div>
            </div>
          </section>
        </div>

        {/* 3. Sincronización remota */}
        <section className="rounded-2xl border border-white/[0.08] bg-[#141821]/90 p-4 sm:p-5">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="min-w-0">
              <h2 className="flex items-center gap-2 text-sm font-bold text-white">
                <CloudDownload size={15} style={{ color: 'var(--orbit-accent-text)' }} />
                {t('Sincronización remota de apariencia', 'Remote appearance sync')}
              </h2>
              <p className="mt-1 max-w-2xl text-[11px] leading-relaxed text-zinc-400">
                {t(
                  'La apariencia publicada se guarda en catalog/appearance.json del repositorio RustCraft-Catalog. Todos los usuarios que abran el launcher la descargan y aplican automáticamente (al iniciar, al volver a la ventana y cada 90 segundos).',
                  'Published appearance is stored at catalog/appearance.json in the RustCraft-Catalog repository. Every user opening the launcher downloads and applies it automatically (on launch, on window focus and every 90 seconds).',
                )}
              </p>
            </div>
            <button
              type="button"
              disabled={syncChecking}
              onClick={onCheckRemoteSync}
              className="sk-btn-secondary shrink-0"
            >
              {syncChecking ? (
                <Loader2 size={13} className="animate-spin" />
              ) : (
                <RefreshCw size={13} />
              )}
              <span>
                {syncChecking
                  ? t('Buscando cambios...', 'Checking for changes...')
                  : t('Buscar cambios ahora', 'Check for changes now')}
              </span>
            </button>
          </div>

          <div className="mt-4 grid gap-3 lg:grid-cols-[0.95fr_1.05fr]">
            {/* Estado de la sincronización */}
            <div className="rounded-xl border border-white/[0.08] bg-[#181C25] p-3.5">
              <p className="text-xs font-semibold text-white">
                {t('Estado de la sincronización', 'Sync status')}
              </p>
              {syncMeta && syncMeta.appliedVersion > 0 ? (
                <div className="mt-2 space-y-1.5 text-[11px] text-zinc-300">
                  <p className="flex items-center gap-1.5 text-emerald-300">
                    <CheckCircle2 size={13} />
                    {t(
                      `Apariencia remota aplicada: versión ${syncMeta.appliedVersion}`,
                      `Remote appearance applied: version ${syncMeta.appliedVersion}`,
                    )}
                  </p>
                  {(syncMeta.updatedBy || syncMeta.updatedAt) && (
                    <p className="text-zinc-400">
                      {t('Publicada por', 'Published by')}{' '}
                      <span className="font-semibold text-zinc-200">
                        {syncMeta.updatedBy ?? t('Administrador', 'Administrator')}
                      </span>
                      {syncMeta.updatedAt
                        ? ` · ${formatSyncDate(syncMeta.updatedAt, locale)}`
                        : ''}
                    </p>
                  )}
                </div>
              ) : (
                <p className="mt-2 text-[11px] leading-relaxed text-zinc-400">
                  {t(
                    'Aún no se ha aplicado ninguna apariencia remota. Se usará tu configuración local hasta que el administrador publique una.',
                    'No remote appearance has been applied yet. Your local configuration is used until an administrator publishes one.',
                  )}
                </p>
              )}
              {lastCheckedAt && (
                <p className="mt-2 flex items-center gap-1.5 text-[10.5px] text-zinc-500">
                  <Clock size={11} />
                  {t('Última comprobación:', 'Last checked:')}{' '}
                  {formatSyncDate(new Date(lastCheckedAt).toISOString(), locale)}
                </p>
              )}
              {syncError && (
                <p className="mt-2 flex items-start gap-1.5 rounded-lg border border-amber-400/25 bg-amber-400/[0.08] px-2.5 py-2 text-[11px] text-amber-200">
                  <AlertTriangle size={12} className="mt-0.5 shrink-0" />
                  <span className="min-w-0 break-words">{syncError}</span>
                </p>
              )}
            </div>

            {/* Panel de administrador */}
            <div className="rounded-xl border border-white/[0.08] bg-[#181C25] p-3.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="flex items-center gap-1.5 text-xs font-semibold text-white">
                  <ShieldCheck size={14} style={{ color: 'var(--orbit-accent-text)' }} />
                  {t('Administrador / propietario', 'Administrator / owner')}
                </p>
                {hasToken ? (
                  <span className="inline-flex items-center gap-1 rounded-full border border-emerald-400/30 bg-emerald-500/10 px-2 py-0.5 text-[10px] font-semibold text-emerald-300">
                    <Check size={10} />
                    {t('Token configurado', 'Token configured')}
                  </span>
                ) : (
                  <span className="rounded-full border border-white/[0.08] bg-[#0B0D11] px-2 py-0.5 text-[10px] text-zinc-400">
                    {t('Solo lectura', 'Read-only')}
                  </span>
                )}
              </div>
              <p className="mt-1 text-[11px] leading-relaxed text-zinc-400">
                {t(
                  'Para publicar cambios en nombre de ViscoSquad necesitas un token de GitHub con permiso de escritura (Contents: Read and write) sobre Posho07208/RustCraft-Catalog. Se guarda cifrado en el llavero de Windows.',
                  'To publish changes on behalf of ViscoSquad you need a GitHub token with write access (Contents: Read and write) to Posho07208/RustCraft-Catalog. It is stored encrypted in the Windows keychain.',
                )}
              </p>

              <div className="mt-3 flex flex-wrap gap-2">
                <div className="relative min-w-[200px] flex-1">
                  <KeyRound
                    size={13}
                    className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-zinc-500"
                  />
                  <input
                    type={showToken ? 'text' : 'password'}
                    value={tokenInput}
                    onChange={(event) => setTokenInput(event.target.value)}
                    placeholder={
                      hasToken
                        ? t('Nuevo token (reemplazar el actual)', 'New token (replace current)')
                        : 'ghp_... / github_pat_...'
                    }
                    autoComplete="off"
                    spellCheck={false}
                    className="sk-input py-2 pl-8 pr-9 text-xs"
                  />
                  <button
                    type="button"
                    onClick={() => setShowToken((prev) => !prev)}
                    aria-label={showToken ? t('Ocultar token', 'Hide token') : t('Mostrar token', 'Show token')}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-zinc-500 hover:text-zinc-200"
                  >
                    {showToken ? <EyeOff size={13} /> : <Eye size={13} />}
                  </button>
                </div>
                <button
                  type="button"
                  disabled={tokenBusy || tokenInput.trim().length < 20}
                  onClick={() => void handleSaveToken()}
                  className="sk-btn-secondary disabled:opacity-40"
                >
                  {tokenBusy ? <Loader2 size={13} className="animate-spin" /> : <KeyRound size={13} />}
                  <span>{t('Guardar token', 'Save token')}</span>
                </button>
                {hasToken && (
                  <button
                    type="button"
                    disabled={tokenBusy}
                    onClick={() => void handleDeleteToken()}
                    className="sk-btn-secondary text-rose-300 disabled:opacity-40"
                  >
                    <Trash2 size={13} />
                    <span>{t('Quitar', 'Remove')}</span>
                  </button>
                )}
              </div>

              {tokenMsg && (
                <p className="mt-2 flex items-center gap-1.5 text-[11px] text-emerald-300">
                  <CheckCircle2 size={12} />
                  {tokenMsg}
                </p>
              )}
              {tokenError && (
                <p className="mt-2 flex items-start gap-1.5 text-[11px] text-rose-300">
                  <AlertTriangle size={12} className="mt-0.5 shrink-0" />
                  <span className="min-w-0 break-words">{tokenError}</span>
                </p>
              )}

              <div className="mt-3 border-t border-white/[0.08] pt-3">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <label className="flex cursor-pointer items-center gap-2 text-[11px] text-zinc-300">
                    <button
                      type="button"
                      role="switch"
                      aria-checked={autoPublish}
                      onClick={() => toggleAutoPublish(!autoPublish)}
                      className={`relative h-5 w-9 shrink-0 rounded-full transition ${
                        autoPublish ? 'orbit-accent-bg' : 'bg-white/15'
                      }`}
                    >
                      <span
                        className={`absolute top-0.5 h-4 w-4 rounded-full bg-white shadow transition-all ${
                          autoPublish ? 'left-[18px]' : 'left-0.5'
                        }`}
                      />
                    </button>
                    <span>
                      {t(
                        'Publicar automáticamente al guardar cambios',
                        'Auto-publish when saving changes',
                      )}
                    </span>
                  </label>
                  <button
                    type="button"
                    disabled={!hasToken || publishing}
                    onClick={() => void handlePublishNow()}
                    className="sk-btn-primary disabled:opacity-40"
                  >
                    {publishing ? (
                      <Loader2 size={13} className="animate-spin" />
                    ) : (
                      <CloudUpload size={13} />
                    )}
                    <span>
                      {publishing
                        ? t('Publicando...', 'Publishing...')
                        : t('Publicar apariencia ahora', 'Publish appearance now')}
                    </span>
                  </button>
                </div>
                {!hasToken && (
                  <p className="mt-2 text-[10.5px] text-zinc-500">
                    {t(
                      'Guarda un token para habilitar la publicación. Sin token, los cambios solo se aplican en este equipo.',
                      'Save a token to enable publishing. Without a token, changes only apply on this PC.',
                    )}
                  </p>
                )}
                {publishMsg && (
                  <p className="mt-2 flex items-center gap-1.5 text-[11px] text-emerald-300">
                    <CheckCircle2 size={12} />
                    {publishMsg}
                  </p>
                )}
                {publishError && (
                  <p className="mt-2 flex items-start gap-1.5 text-[11px] text-rose-300">
                    <AlertTriangle size={12} className="mt-0.5 shrink-0" />
                    <span className="min-w-0 break-words">{publishError}</span>
                  </p>
                )}
              </div>
            </div>
          </div>
        </section>
      </div>
    </motion.div>
  )
}
