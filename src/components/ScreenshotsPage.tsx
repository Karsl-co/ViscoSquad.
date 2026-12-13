import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { AnimatePresence, motion } from 'framer-motion'
import { save } from '@tauri-apps/plugin-dialog'
import {
  ArrowUpDown,
  Camera,
  ChevronLeft,
  ChevronRight,
  Copy,
  Download,
  ExternalLink,
  FolderOpen,
  FolderPlus,
  Image as ImageIcon,
  Layers,
  Loader2,
  Maximize2,
  RefreshCw,
  Search,
  Tag,
  Trash2,
  X,
} from 'lucide-react'
import Modal from './Modal'
import { appleSpring, cardItem, modalVariants, reducedVariants, staggerContainer } from '../utils/animations'
import { useMotionPreference } from './Motion'
import { useI18n } from '../lib/i18n'
import {
  formatError,
  isTauriRuntime,
  tauriApi,
  type Instance,
  type ScreenshotItem,
} from '../lib/tauri'

interface ScreenshotGroup {
  id: string
  name: string
  itemIds: string[]
}

interface ScreenshotsPageProps {
  instances: Instance[]
  onNotify(message: string): void
}

type SortMode = 'newest' | 'oldest' | 'name'
type GroupMode = 'date' | 'instance' | 'custom'

const GROUPS_STORAGE_KEY = 'orbyn.screenshotGroups.v1'
const LEGACY_GROUPS_STORAGE_KEY = 'orbit.screenshotGroups.v1'

function loadGroups(): ScreenshotGroup[] {
  try {
    let raw = localStorage.getItem(GROUPS_STORAGE_KEY)
    if (!raw) {
      raw = localStorage.getItem(LEGACY_GROUPS_STORAGE_KEY)
      if (raw) {
        try {
          localStorage.setItem(GROUPS_STORAGE_KEY, raw)
        } catch {
          // ignorar errores de cuota
        }
      }
    }
    if (!raw) return []
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed.filter(
      (g): g is ScreenshotGroup =>
        Boolean(g) &&
        typeof g === 'object' &&
        typeof g.id === 'string' &&
        typeof g.name === 'string' &&
        Array.isArray(g.itemIds),
    )
  } catch {
    return []
  }
}

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

function formatFullDate(ts: number, isEn: boolean): string {
  if (!ts) return isEn ? 'Unknown date' : 'Fecha desconocida'
  return new Date(ts).toLocaleString(isEn ? 'en' : 'es', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })
}

function dateBucketLabel(ts: number, isEn: boolean): string {
  if (!ts) return isEn ? 'No date' : 'Sin fecha'
  const now = new Date()
  const d = new Date(ts)
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
  const diffDays = Math.floor((startOfToday - new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()) / 86_400_000)

  if (diffDays <= 0) return isEn ? 'Today' : 'Hoy'
  if (diffDays === 1) return isEn ? 'Yesterday' : 'Ayer'
  if (diffDays < 7) return isEn ? 'This week' : 'Esta semana'
  if (d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth()) {
    return isEn ? 'This month' : 'Este mes'
  }
  const monthLabel = d.toLocaleDateString(isEn ? 'en' : 'es', { month: 'long', year: 'numeric' })
  return monthLabel.charAt(0).toUpperCase() + monthLabel.slice(1)
}

function dataUrlToBlob(dataUrl: string): Blob {
  const commaIdx = dataUrl.indexOf(',')
  if (commaIdx === -1) throw new Error('Data URL inválido')
  const header = dataUrl.slice(0, commaIdx)
  const base64 = dataUrl.slice(commaIdx + 1)
  const mimeMatch = /^data:([^;]+);base64$/i.exec(header)
  const mime = mimeMatch?.[1] ?? 'image/png'
  const binary = atob(base64)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i)
  }
  return new Blob([bytes], { type: mime })
}

export default function ScreenshotsPage({ instances, onNotify }: ScreenshotsPageProps) {
  const [shots, setShots] = useState<ScreenshotItem[]>([])
  const [loading, setLoading] = useState(true)
  const [query, setQuery] = useState('')
  const [sortBy, setSortBy] = useState<SortMode>('newest')
  const [groupBy, setGroupBy] = useState<GroupMode>('date')
  const [instanceFilter, setInstanceFilter] = useState<string>('all')

  const [groups, setGroups] = useState<ScreenshotGroup[]>(loadGroups)
  const [newGroupModal, setNewGroupModal] = useState(false)
  const [newGroupName, setNewGroupName] = useState('')
  const [assigningShot, setAssigningShot] = useState<ScreenshotItem | null>(null)

  const [lightboxShot, setLightboxShot] = useState<ScreenshotItem | null>(null)
  const [lightboxFullUrl, setLightboxFullUrl] = useState<string | null>(null)
  const [lightboxLoading, setLightboxLoading] = useState(false)
  const [deletingId, setDeletingId] = useState<string | null>(null)

  const reduced = useMotionPreference()
  const { isEn, t } = useI18n()
  const itemVariants = reduced ? reducedVariants : cardItem
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  useEffect(() => {
    try {
      localStorage.setItem(GROUPS_STORAGE_KEY, JSON.stringify(groups))
    } catch {
      // ignorar errores de almacenamiento
    }
  }, [groups])

  const loadScreenshots = useCallback(async () => {
    if (!isTauriRuntime()) {
      setLoading(false)
      return
    }
    setLoading(true)
    try {
      const list = await tauriApi.screenshots.list()
      if (mountedRef.current) setShots(list)
    } catch (err) {
      if (mountedRef.current) {
        onNotify(`${t('No se pudieron cargar las capturas:', 'Could not load screenshots:')} ${formatError(err)}`)
      }
    } finally {
      if (mountedRef.current) setLoading(false)
    }
  }, [onNotify, t])

  useEffect(() => {
    void loadScreenshots()
  }, [loadScreenshots])

  const filteredShots = useMemo(() => {
    const needle = query.trim().toLowerCase()
    const base = shots.filter((s) => {
      if (instanceFilter !== 'all' && s.instanceId !== instanceFilter) return false
      if (!needle) return true
      const dateText = formatFullDate(s.modifiedAt, isEn).toLowerCase()
      return (
        s.fileName.toLowerCase().includes(needle) ||
        s.instanceName.toLowerCase().includes(needle) ||
        dateText.includes(needle)
      )
    })

    return [...base].sort((a, b) => {
      if (sortBy === 'oldest') return a.modifiedAt - b.modifiedAt
      if (sortBy === 'name') return a.fileName.localeCompare(b.fileName)
      return b.modifiedAt - a.modifiedAt
    })
  }, [shots, query, sortBy, instanceFilter, isEn])

  const groupedSections = useMemo(() => {
    if (groupBy === 'custom') {
      const sections: { key: string; title: string; items: ScreenshotItem[]; groupId?: string }[] =
        groups.map((g) => ({
          key: `grp-${g.id}`,
          title: g.name,
          groupId: g.id,
          items: filteredShots.filter((s) => g.itemIds.includes(s.id)),
        }))

      const assigned = new Set(groups.flatMap((g) => g.itemIds))
      const ungrouped = filteredShots.filter((s) => !assigned.has(s.id))
      if (ungrouped.length > 0 || sections.length === 0) {
        sections.push({
          key: 'grp-ungrouped',
          title: t('Sin grupo', 'Ungrouped'),
          items: ungrouped,
        })
      }
      return sections
    }

    const map = new Map<string, ScreenshotItem[]>()
    for (const s of filteredShots) {
      const bucket = groupBy === 'instance' ? s.instanceName : dateBucketLabel(s.modifiedAt, isEn)
      const existing = map.get(bucket)
      if (existing) existing.push(s)
      else map.set(bucket, [s])
    }
    return Array.from(map.entries()).map(([title, items]) => ({
      key: `${groupBy}-${title}`,
      title,
      items,
      groupId: undefined as string | undefined,
    }))
  }, [filteredShots, groupBy, groups, isEn, t])

  // Cargar imagen en resolución completa cuando se abre el visor Lightbox
  useEffect(() => {
    if (!lightboxShot || !isTauriRuntime()) {
      setLightboxFullUrl(null)
      return
    }
    let live = true
    setLightboxLoading(true)
    setLightboxFullUrl(null)
    tauriApi.screenshots
      .getFull(lightboxShot.instanceId, lightboxShot.fileName)
      .then((url) => {
        if (live) setLightboxFullUrl(url)
      })
      .catch(() => {
        if (live) setLightboxFullUrl(lightboxShot.thumbDataUrl)
      })
      .finally(() => {
        if (live) setLightboxLoading(false)
      })
    return () => {
      live = false
    }
  }, [lightboxShot])

  // Atajos de teclado en el visor Lightbox (Esc, ←, →)
  useEffect(() => {
    if (!lightboxShot) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setLightboxShot(null)
        return
      }
      const idx = filteredShots.findIndex((s) => s.id === lightboxShot.id)
      if (idx === -1) return
      if (e.key === 'ArrowRight' && idx < filteredShots.length - 1) {
        setLightboxShot(filteredShots[idx + 1])
      } else if (e.key === 'ArrowLeft' && idx > 0) {
        setLightboxShot(filteredShots[idx - 1])
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [lightboxShot, filteredShots])

  const handleCreateGroup = (e: React.FormEvent) => {
    e.preventDefault()
    const clean = newGroupName.trim()
    if (!clean) return
    const created: ScreenshotGroup = {
      id: `grp-${Date.now()}`,
      name: clean,
      itemIds: assigningShot ? [assigningShot.id] : [],
    }
    setGroups((prev) => [created, ...prev])
    setNewGroupName('')
    setNewGroupModal(false)
    setAssigningShot(null)
    setGroupBy('custom')
    onNotify(t(`Grupo «${clean}» creado.`, `Group "${clean}" created.`))
  }

  const toggleShotInGroup = (groupId: string, shotId: string) => {
    setGroups((prev) =>
      prev.map((g) => {
        if (g.id !== groupId) return g
        const exists = g.itemIds.includes(shotId)
        return {
          ...g,
          itemIds: exists ? g.itemIds.filter((id) => id !== shotId) : [...g.itemIds, shotId],
        }
      }),
    )
  }

  const handleDeleteGroup = (groupId: string, name: string) => {
    setGroups((prev) => prev.filter((g) => g.id !== groupId))
    onNotify(
      t(
        `Grupo «${name}» eliminado (las capturas siguen en disco).`,
        `Group "${name}" deleted (screenshots remain on disk).`,
      ),
    )
  }

  const handleDeleteScreenshot = async (shot: ScreenshotItem) => {
    if (deletingId) return
    setDeletingId(shot.id)
    try {
      await tauriApi.screenshots.delete(shot.instanceId, shot.fileName)
      setShots((prev) => prev.filter((s) => s.id !== shot.id))
      setGroups((prev) =>
        prev.map((g) => ({ ...g, itemIds: g.itemIds.filter((id) => id !== shot.id) })),
      )
      if (lightboxShot?.id === shot.id) setLightboxShot(null)
      onNotify(t(`Captura «${shot.fileName}» eliminada.`, `Screenshot "${shot.fileName}" deleted.`))
    } catch (err) {
      onNotify(formatError(err))
    } finally {
      setDeletingId(null)
    }
  }

  const handleExportScreenshot = async (shot: ScreenshotItem) => {
    if (!isTauriRuntime()) return
    try {
      const dest = await save({
        title: t('Guardar captura como', 'Save screenshot as'),
        defaultPath: shot.fileName,
        filters: [{ name: t('Imagen PNG', 'PNG Image'), extensions: ['png', 'jpg', 'webp'] }],
      })
      if (!dest) return
      await tauriApi.screenshots.exportFile(shot.instanceId, shot.fileName, dest)
      onNotify(t(`Captura guardada en «${dest}».`, `Screenshot saved to "${dest}".`))
    } catch (err) {
      onNotify(formatError(err))
    }
  }

  const handleCopyScreenshot = async (shot: ScreenshotItem) => {
    if (!isTauriRuntime()) return
    try {
      const dataUrl =
        lightboxShot?.id === shot.id && lightboxFullUrl
          ? lightboxFullUrl
          : await tauriApi.screenshots.getFull(shot.instanceId, shot.fileName)
      const blob = dataUrlToBlob(dataUrl)
      await navigator.clipboard.write([new ClipboardItem({ [blob.type || 'image/png']: blob })])
      onNotify(t('Captura copiada al portapapeles.', 'Screenshot copied to clipboard.'))
    } catch {
      onNotify(t('No se pudo copiar la imagen al portapapeles.', 'Could not copy image to clipboard.'))
    }
  }

  const currentLightboxIndex = lightboxShot
    ? filteredShots.findIndex((s) => s.id === lightboxShot.id)
    : -1

  return (
    <div className="sk-workspace h-full overflow-y-auto p-6 text-slate-100 select-none">
      <div className="mx-auto max-w-[1180px] space-y-5">
        {/* Encabezado */}
        <header className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <div className="flex items-center gap-2.5">
              <h1 className="text-2xl font-bold tracking-tight text-white">
                {t('Capturas de pantalla', 'Screenshots')}
              </h1>
              <span className="rounded-md border border-white/[0.08] bg-[#181C25] px-2 py-0.5 text-xs font-semibold text-zinc-400">
                {shots.length}
              </span>
            </div>
            <p className="mt-0.5 text-xs text-zinc-400">
              {t(
                'Todas las capturas tomadas con F2 en tus instancias de Minecraft',
                'All screenshots captured with F2 across your Minecraft instances',
              )}
            </p>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={loading}
              onClick={() => void loadScreenshots()}
              className="sk-btn-secondary"
            >
              <RefreshCw size={13} className={loading ? 'animate-spin' : ''} />
              <span>{t('Actualizar', 'Refresh')}</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setAssigningShot(null)
                setNewGroupName('')
                setNewGroupModal(true)
              }}
              className="sk-btn-primary"
            >
              <FolderPlus size={14} />
              <span>{t('Nuevo grupo', 'New group')}</span>
            </button>
          </div>
        </header>

        {/* Buscador y barra de orden / agrupación */}
        <div className="space-y-3">
          <div className="relative">
            <Search
              size={15}
              className="pointer-events-none absolute left-3.5 top-3 text-zinc-500"
            />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t(
                'Buscar capturas por nombre, instancia o fecha...',
                'Search screenshots by name, instance, or date...',
              )}
              className="sk-input pl-10 pr-20"
            />
            {query && (
              <button
                type="button"
                onClick={() => setQuery('')}
                className="absolute right-3 top-2.5 text-xs text-zinc-400 hover:text-white"
              >
                {t('Limpiar', 'Clear')}
              </button>
            )}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2.5">
            <div className="flex flex-wrap items-center gap-2">
              <div className="flex items-center gap-1.5 rounded-xl border border-white/[0.08] bg-[#181C25] px-2.5 py-1.5 text-xs text-zinc-300">
                <ArrowUpDown size={12} className="text-zinc-500" />
                <select
                  value={sortBy}
                  onChange={(e) => setSortBy(e.target.value as SortMode)}
                  aria-label={t('Ordenar capturas', 'Sort screenshots')}
                  className="bg-transparent text-xs text-zinc-200 focus:outline-none"
                >
                  <option value="newest" className="bg-[#181C25]">
                    {t('Más recientes', 'Newest')}
                  </option>
                  <option value="oldest" className="bg-[#181C25]">
                    {t('Más antiguas', 'Oldest')}
                  </option>
                  <option value="name" className="bg-[#181C25]">
                    {t('Nombre (A-Z)', 'Name (A-Z)')}
                  </option>
                </select>
              </div>

              <div className="flex items-center gap-1.5 rounded-xl border border-white/[0.08] bg-[#181C25] px-2.5 py-1.5 text-xs text-zinc-300">
                <Layers size={12} className="text-zinc-500" />
                <select
                  value={groupBy}
                  onChange={(e) => setGroupBy(e.target.value as GroupMode)}
                  aria-label={t('Agrupar capturas', 'Group screenshots')}
                  className="bg-transparent text-xs text-zinc-200 focus:outline-none"
                >
                  <option value="date" className="bg-[#181C25]">
                    {t('Por fecha', 'By date')}
                  </option>
                  <option value="instance" className="bg-[#181C25]">
                    {t('Por instancia', 'By instance')}
                  </option>
                  <option value="custom" className="bg-[#181C25]">
                    {t('Por grupos', 'By groups')} ({groups.length})
                  </option>
                </select>
              </div>

              {instances.length > 0 && (
                <select
                  value={instanceFilter}
                  onChange={(e) => setInstanceFilter(e.target.value)}
                  aria-label={t('Filtrar por instancia', 'Filter by instance')}
                  className="rounded-xl border border-white/[0.08] bg-[#181C25] px-3 py-1.5 text-xs text-zinc-200 focus:border-[#0EA5E9] focus:outline-none"
                >
                  <option value="all" className="bg-[#181C25]">
                    {t('Todas las instancias', 'All instances')}
                  </option>
                  {instances.map((inst) => (
                    <option key={inst.id} value={inst.id} className="bg-[#181C25]">
                      {inst.name}
                    </option>
                  ))}
                </select>
              )}
            </div>

            {instanceFilter !== 'all' && (
              <button
                type="button"
                onClick={() =>
                  void tauriApi.screenshots
                    .openFolder(instanceFilter)
                    .catch((err) => onNotify(formatError(err)))
                }
                className="sk-btn-secondary py-1.5"
              >
                <FolderOpen size={13} />
                <span>{t('Abrir carpeta de capturas', 'Open screenshots folder')}</span>
              </button>
            )}
          </div>
        </div>

        {/* Contenido principal */}
        {loading ? (
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
            {Array.from({ length: 6 }, (_, i) => (
              <div
                key={i}
                className="aspect-video animate-pulse rounded-xl border border-white/[0.08] bg-[#181C25]"
              />
            ))}
          </div>
        ) : filteredShots.length > 0 ? (
          <div className="space-y-6">
            {groupedSections.map((section) => (
              <section key={section.key} className="space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <h2 className="text-sm font-bold text-zinc-200">{section.title}</h2>
                    <span className="rounded-md border border-white/[0.08] bg-[#181C25] px-1.5 py-0.5 text-[11px] font-semibold text-zinc-400">
                      {section.items.length}
                    </span>
                  </div>
                  {section.groupId && (
                    <button
                      type="button"
                      onClick={() => handleDeleteGroup(section.groupId!, section.title)}
                      className="text-[11px] text-zinc-500 transition hover:text-rose-400"
                    >
                      {t('Eliminar grupo', 'Delete group')}
                    </button>
                  )}
                </div>

                {section.items.length === 0 ? (
                  <p className="rounded-xl border border-dashed border-white/[0.08] bg-[#181C25]/50 px-4 py-6 text-center text-xs text-zinc-500">
                    {t(
                      'Este grupo todavía no tiene capturas. Pasa el cursor sobre cualquier captura y pulsa el icono de etiqueta para añadirla.',
                      'This group has no screenshots yet. Hover any screenshot and click the tag icon to add it.',
                    )}
                  </p>
                ) : (
                  <motion.div
                    variants={reduced ? reducedVariants : staggerContainer}
                    initial="hidden"
                    animate="visible"
                    className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3"
                  >
                    {section.items.map((shot) => (
                      <motion.article
                        key={`${section.key}-${shot.id}`}
                        variants={itemVariants}
                        whileHover={reduced ? undefined : { y: -2 }}
                        transition={appleSpring}
                        className="group relative aspect-video overflow-hidden rounded-xl border border-white/[0.08] bg-[#181C25] transition hover:border-[#0EA5E9]"
                      >
                        <button
                          type="button"
                          onClick={() => setLightboxShot(shot)}
                          className="block h-full w-full text-left"
                        >
                          <img
                            src={shot.thumbDataUrl}
                            alt={shot.fileName}
                            loading="lazy"
                            className="h-full w-full object-cover transition duration-300 group-hover:scale-[1.03]"
                          />
                        </button>

                        {/* Etiqueta superior izquierda: instancia */}
                        <div className="pointer-events-none absolute left-2.5 top-2.5 flex items-center gap-1.5">
                          <span className="rounded-lg border border-white/10 bg-[#13161D]/85 px-2 py-0.5 text-[10px] font-semibold text-zinc-100 backdrop-blur-md">
                            {shot.instanceName}
                          </span>
                        </div>

                        {/* Acciones rápidas en hover */}
                        <div className="absolute right-2 top-2 flex items-center gap-1 opacity-0 transition group-hover:opacity-100">
                          <button
                            type="button"
                            onClick={() => setLightboxShot(shot)}
                            title={t('Ver en grande', 'View fullscreen')}
                            className="rounded-lg border border-white/10 bg-[#13161D]/85 p-1.5 text-zinc-200 backdrop-blur-md transition hover:border-[#0EA5E9] hover:text-white"
                          >
                            <Maximize2 size={12} />
                          </button>
                          <button
                            type="button"
                            onClick={() => setAssigningShot(shot)}
                            title={t('Añadir a grupo', 'Add to group')}
                            className="rounded-lg border border-white/10 bg-[#13161D]/85 p-1.5 text-zinc-200 backdrop-blur-md transition hover:border-[#0EA5E9] hover:text-white"
                          >
                            <Tag size={12} />
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleCopyScreenshot(shot)}
                            title={t('Copiar imagen', 'Copy image')}
                            className="rounded-lg border border-white/10 bg-[#13161D]/85 p-1.5 text-zinc-200 backdrop-blur-md transition hover:border-[#0EA5E9] hover:text-white"
                          >
                            <Copy size={12} />
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              void tauriApi.screenshots.openFolder(shot.instanceId).catch(() => {})
                            }
                            title={t('Abrir carpeta', 'Open folder')}
                            className="rounded-lg border border-white/10 bg-[#13161D]/85 p-1.5 text-zinc-200 backdrop-blur-md transition hover:border-[#0EA5E9] hover:text-white"
                          >
                            <FolderOpen size={12} />
                          </button>
                          <button
                            type="button"
                            disabled={deletingId === shot.id}
                            onClick={() => void handleDeleteScreenshot(shot)}
                            title={t('Eliminar captura', 'Delete screenshot')}
                            className="rounded-lg border border-white/10 bg-[#13161D]/85 p-1.5 text-zinc-200 backdrop-blur-md transition hover:border-rose-500/60 hover:bg-rose-600/80 hover:text-white"
                          >
                            <Trash2 size={12} />
                          </button>
                        </div>

                        {/* Pie con metadatos */}
                        <div className="pointer-events-none absolute inset-x-0 bottom-0 flex items-end justify-between bg-gradient-to-t from-black/85 via-black/40 to-transparent px-3 pb-2.5 pt-8 opacity-0 transition group-hover:opacity-100">
                          <div className="min-w-0">
                            <p className="truncate text-xs font-semibold text-white">
                              {shot.fileName}
                            </p>
                            <p className="text-[10px] text-zinc-300">
                              {formatFullDate(shot.modifiedAt, isEn)} · {shot.width}×{shot.height}
                            </p>
                          </div>
                        </div>
                      </motion.article>
                    ))}
                  </motion.div>
                )}
              </section>
            ))}
          </div>
        ) : (
          <div className="sk-card flex flex-col items-center justify-center py-16 text-center">
            <span className="mb-3 flex h-12 w-12 items-center justify-center rounded-2xl border border-white/[0.08] bg-[#0F1218] text-zinc-500">
              {shots.length > 0 ? <ImageIcon size={24} /> : <Camera size={24} />}
            </span>
            <h2 className="text-base font-bold text-white">
              {shots.length > 0
                ? t('Sin capturas que coincidan', 'No matching screenshots')
                : t('Aún no tienes capturas de pantalla', 'No screenshots yet')}
            </h2>
            <p className="mt-1 max-w-sm text-xs leading-5 text-zinc-400">
              {shots.length > 0
                ? t(
                    'Prueba otro término de búsqueda o cambia el filtro de instancia.',
                    'Try another search term or change the instance filter.',
                  )
                : t(
                    'Cuando presiones F2 dentro de Minecraft, tus capturas aparecerán automáticamente aquí organizadas por fecha e instancia.',
                    'When you press F2 in Minecraft, your screenshots will automatically appear here organized by date and instance.',
                  )}
            </p>
            {instances.length > 0 && shots.length === 0 && (
              <button
                type="button"
                onClick={() =>
                  void tauriApi.screenshots.openFolder(instances[0].id).catch(() => {})
                }
                className="sk-btn-secondary mt-5"
              >
                <FolderOpen size={14} />
                <span>
                  {t(
                    `Abrir carpeta de capturas de «${instances[0].name}»`,
                    `Open screenshots folder for "${instances[0].name}"`,
                  )}
                </span>
              </button>
            )}
          </div>
        )}
      </div>

      {/* Modal: Nuevo grupo */}
      <AnimatePresence>
        {newGroupModal && (
          <Modal
            title={t('Nuevo grupo de capturas', 'New screenshot group')}
            subtitle={t(
              'Organiza tus mejores momentos en colecciones',
              'Organize your best moments into collections',
            )}
            onClose={() => setNewGroupModal(false)}
          >
            <form onSubmit={handleCreateGroup} className="space-y-4 p-5">
              <div>
                <label className="mb-1.5 block text-xs font-semibold text-zinc-200">
                  {t('Nombre del grupo', 'Group name')}
                </label>
                <input
                  autoFocus
                  required
                  maxLength={50}
                  value={newGroupName}
                  onChange={(e) => setNewGroupName(e.target.value)}
                  placeholder={t(
                    'Ej. Mundo Survival, Construcciones, Shaders...',
                    'e.g. Survival World, Builds, Shaders...',
                  )}
                  className="sk-input"
                />
              </div>
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setNewGroupModal(false)}
                  className="sk-btn-secondary"
                >
                  {t('Cancelar', 'Cancel')}
                </button>
                <button
                  type="submit"
                  disabled={!newGroupName.trim()}
                  className="sk-btn-primary"
                >
                  <FolderPlus size={14} />
                  <span>{t('Crear grupo', 'Create group')}</span>
                </button>
              </div>
            </form>
          </Modal>
        )}
      </AnimatePresence>

      {/* Modal: Asignar captura a grupos */}
      <AnimatePresence>
        {assigningShot && !newGroupModal && (
          <Modal
            title={t('Añadir a un grupo', 'Add to a group')}
            subtitle={assigningShot.fileName}
            onClose={() => setAssigningShot(null)}
          >
            <div className="space-y-3 p-5">
              {groups.length === 0 ? (
                <p className="text-xs text-zinc-400">
                  {t(
                    'Todavía no has creado ningún grupo. Crea uno para organizar tus capturas.',
                    'You have not created any groups yet. Create one to organize your screenshots.',
                  )}
                </p>
              ) : (
                <div className="space-y-1.5">
                  {groups.map((g) => {
                    const checked = g.itemIds.includes(assigningShot.id)
                    return (
                      <label
                        key={g.id}
                        className="flex cursor-pointer items-center justify-between rounded-xl border border-white/[0.08] bg-[#0F1218] px-3.5 py-2.5 text-xs transition hover:border-[#0EA5E9]"
                      >
                        <span className="font-semibold text-zinc-100">{g.name}</span>
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleShotInGroup(g.id, assigningShot.id)}
                          className="accent-[#0EA5E9]"
                        />
                      </label>
                    )
                  })}
                </div>
              )}

              <div className="flex items-center justify-between border-t border-white/[0.08] pt-3">
                <button
                  type="button"
                  onClick={() => {
                    setNewGroupName('')
                    setNewGroupModal(true)
                  }}
                  className="sk-btn-secondary"
                >
                  <FolderPlus size={13} />
                  <span>{t('Crear nuevo grupo', 'Create new group')}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setAssigningShot(null)}
                  className="sk-btn-primary"
                >
                  {t('Listo', 'Done')}
                </button>
              </div>
            </div>
          </Modal>
        )}
      </AnimatePresence>

      {/* Visor Lightbox en pantalla completa */}
      <AnimatePresence>
        {lightboxShot && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onMouseDown={(e) => {
              if (e.target === e.currentTarget) setLightboxShot(null)
            }}
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 p-5 backdrop-blur-md"
            role="dialog"
            aria-modal="true"
            aria-label={lightboxShot.fileName}
          >
            <motion.div
              variants={reduced ? reducedVariants : modalVariants}
              initial="hidden"
              animate="visible"
              exit="exit"
              className="flex max-h-[92vh] w-full max-w-5xl flex-col overflow-hidden rounded-2xl border border-white/[0.08] bg-[#0F1218] shadow-2xl"
            >
              {/* Cabecera */}
              <div className="flex items-center justify-between gap-3 border-b border-white/[0.08] bg-[#13161D] px-4 py-3">
                <div className="min-w-0">
                  <p className="truncate text-sm font-bold text-white">{lightboxShot.fileName}</p>
                  <p className="text-[11px] text-zinc-400">
                    {lightboxShot.instanceName} · {formatFullDate(lightboxShot.modifiedAt, isEn)} ·{' '}
                    {lightboxShot.width}×{lightboxShot.height} ·{' '}
                    {formatFileSize(lightboxShot.sizeBytes)}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setLightboxShot(null)}
                  aria-label={t('Cerrar vista ampliada', 'Close fullscreen view')}
                  className="flex h-8 w-8 items-center justify-center rounded-xl border border-white/[0.08] bg-[#181C25] text-zinc-400 transition hover:border-[#0EA5E9] hover:text-white"
                >
                  <X size={15} />
                </button>
              </div>

              {/* Imagen */}
              <div className="relative flex min-h-[320px] flex-1 items-center justify-center overflow-hidden bg-black/60 p-3">
                {currentLightboxIndex > 0 && (
                  <button
                    type="button"
                    onClick={() => setLightboxShot(filteredShots[currentLightboxIndex - 1])}
                    aria-label={t('Captura anterior', 'Previous screenshot')}
                    className="absolute left-3 z-10 flex h-10 w-10 items-center justify-center rounded-full border border-white/15 bg-[#13161D]/80 text-white backdrop-blur-md transition hover:border-[#0EA5E9] hover:bg-[#0EA5E9]"
                  >
                    <ChevronLeft size={18} />
                  </button>
                )}

                <img
                  src={lightboxFullUrl || lightboxShot.thumbDataUrl}
                  alt={lightboxShot.fileName}
                  className="max-h-[68vh] max-w-full rounded-lg object-contain shadow-2xl"
                />

                {lightboxLoading && (
                  <span className="absolute right-4 top-4 flex items-center gap-1.5 rounded-lg border border-white/10 bg-[#13161D]/85 px-2.5 py-1 text-[11px] text-zinc-300 backdrop-blur-md">
                    <Loader2 size={12} className="animate-spin text-[#0EA5E9]" />
                    {t('Cargando resolución original...', 'Loading full resolution...')}
                  </span>
                )}

                {currentLightboxIndex >= 0 && currentLightboxIndex < filteredShots.length - 1 && (
                  <button
                    type="button"
                    onClick={() => setLightboxShot(filteredShots[currentLightboxIndex + 1])}
                    aria-label={t('Siguiente captura', 'Next screenshot')}
                    className="absolute right-3 z-10 flex h-10 w-10 items-center justify-center rounded-full border border-white/15 bg-[#13161D]/80 text-white backdrop-blur-md transition hover:border-[#0EA5E9] hover:bg-[#0EA5E9]"
                  >
                    <ChevronRight size={18} />
                  </button>
                )}
              </div>

              {/* Barra inferior de acciones */}
              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-white/[0.08] bg-[#13161D] px-4 py-3">
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void handleCopyScreenshot(lightboxShot)}
                    className="sk-btn-primary py-1.5"
                  >
                    <Copy size={13} />
                    <span>{t('Copiar imagen', 'Copy image')}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleExportScreenshot(lightboxShot)}
                    className="sk-btn-secondary py-1.5"
                  >
                    <Download size={13} />
                    <span>{t('Guardar como...', 'Save as...')}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      void tauriApi.screenshots
                        .openFile(lightboxShot.instanceId, lightboxShot.fileName)
                        .catch((err) => onNotify(formatError(err)))
                    }
                    className="sk-btn-secondary py-1.5"
                  >
                    <ExternalLink size={13} />
                    <span>{t('Abrir', 'Open')}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      void tauriApi.screenshots
                        .openFolder(lightboxShot.instanceId)
                        .catch((err) => onNotify(formatError(err)))
                    }
                    className="sk-btn-secondary py-1.5"
                  >
                    <FolderOpen size={13} />
                    <span>{t('Carpeta', 'Folder')}</span>
                  </button>
                </div>

                <button
                  type="button"
                  disabled={deletingId === lightboxShot.id}
                  onClick={() => void handleDeleteScreenshot(lightboxShot)}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-1.5 text-xs font-semibold text-rose-300 transition hover:bg-rose-600 hover:text-white"
                >
                  <Trash2 size={13} />
                  <span>{t('Eliminar', 'Delete')}</span>
                </button>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  )
}
