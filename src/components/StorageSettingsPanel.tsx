import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  AlertTriangle,
  ArrowUpDown,
  Box,
  Check,
  Coffee,
  Folder,
  FolderOpen,
  HardDrive,
  Layers,
  Loader2,
  Package,
  RefreshCw,
  Shirt,
  Trash2,
} from 'lucide-react'
import {
  formatError,
  isTauriRuntime,
  tauriApi,
  type StorageItem,
  type StorageOverview,
} from '../lib/tauri'
import { useI18n } from '../lib/i18n'

type SortKey = 'size' | 'name' | 'instances' | 'shared'

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let value = bytes
  let idx = 0
  while (value >= 1024 && idx < units.length - 1) {
    value /= 1024
    idx += 1
  }
  const digits = idx === 0 ? 0 : value >= 100 ? 0 : value >= 10 ? 1 : 2
  return `${value.toFixed(digits)} ${units[idx]}`
}

function itemIcon(item: StorageItem) {
  if (item.kind === 'instance') return Layers
  if (item.id === 'shared:runtimes') return Coffee
  if (item.id === 'shared:skins') return Shirt
  if (item.id === 'shared:libraries' || item.id === 'shared:assets') return Package
  return Box
}

export default function StorageSettingsPanel() {
  const { t, isEn } = useI18n()
  const [overview, setOverview] = useState<StorageOverview | null>(null)
  const [loading, setLoading] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [sortBy, setSortBy] = useState<SortKey>('size')
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set())
  const [confirmOpen, setConfirmOpen] = useState(false)
  const [feedback, setFeedback] = useState<{ tone: 'info' | 'error'; text: string } | null>(null)

  const refresh = useCallback(async () => {
    if (!isTauriRuntime()) return
    setLoading(true)
    try {
      const data = await tauriApi.storage.overview()
      setOverview(data)
      setSelectedIds((prev) => {
        const valid = new Set(data.items.filter((i) => i.removable).map((i) => i.id))
        const next = new Set<string>()
        for (const id of prev) {
          if (valid.has(id)) next.add(id)
        }
        return next
      })
    } catch (err) {
      setFeedback({ tone: 'error', text: formatError(err) })
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void refresh()
  }, [refresh])

  const sortedItems = useMemo(() => {
    const list = [...(overview?.items ?? [])]
    if (sortBy === 'name') {
      return list.sort((a, b) => a.name.localeCompare(b.name, 'es'))
    }
    if (sortBy === 'instances') {
      return list.sort((a, b) => {
        if (a.kind !== b.kind) return a.kind === 'instance' ? -1 : 1
        return b.sizeBytes - a.sizeBytes
      })
    }
    if (sortBy === 'shared') {
      return list.sort((a, b) => {
        if (a.kind !== b.kind) return a.kind === 'shared' ? -1 : 1
        return b.sizeBytes - a.sizeBytes
      })
    }
    return list.sort((a, b) => b.sizeBytes - a.sizeBytes || a.name.localeCompare(b.name, 'es'))
  }, [overview, sortBy])

  const selectedBytes = useMemo(() => {
    if (!overview) return 0
    return overview.items
      .filter((item) => selectedIds.has(item.id))
      .reduce((acc, item) => acc + item.sizeBytes, 0)
  }, [overview, selectedIds])

  const toggleSelect = (item: StorageItem) => {
    if (!item.removable) return
    setConfirmOpen(false)
    setSelectedIds((prev) => {
      const next = new Set(prev)
      if (next.has(item.id)) next.delete(item.id)
      else next.add(item.id)
      return next
    })
  }

  const handleOpenFolder = async (itemId?: string) => {
    if (!isTauriRuntime()) return
    try {
      await tauriApi.storage.openFolder(itemId ?? null)
    } catch (err) {
      setFeedback({ tone: 'error', text: formatError(err) })
    }
  }

  const handleConfirmDelete = async () => {
    if (!isTauriRuntime() || selectedIds.size === 0 || deleting) return
    setDeleting(true)
    setFeedback(null)
    try {
      const res = await tauriApi.storage.deleteItems(Array.from(selectedIds))
      setSelectedIds(new Set())
      setConfirmOpen(false)
      if (res.removedCount > 0) {
        const extra =
          res.skipped.length > 0
            ? ` · ${t('Omitidos', 'Skipped')}: ${res.skipped.join(' | ')}`
            : ''
        setFeedback({
          tone: 'info',
          text: isEn
            ? `Deleted ${res.removedCount} item(s) · freed ${formatBytes(res.freedBytes)}.${extra}`
            : `Eliminados ${res.removedCount} elemento(s) · liberados ${formatBytes(res.freedBytes)}.${extra}`,
        })
      } else if (res.skipped.length > 0) {
        setFeedback({ tone: 'error', text: res.skipped.join(' | ') })
      }
      await refresh()
    } catch (err) {
      setFeedback({ tone: 'error', text: formatError(err) })
    } finally {
      setDeleting(false)
    }
  }

  // Cálculo de porcentajes para la barra de disco (otros archivos + instancias + compartido + libre)
  const diskTotal = Math.max(1, overview?.diskTotalBytes ?? 1)
  const diskFree = Math.min(diskTotal, overview?.diskFreeBytes ?? 0)
  const instancesBytes = overview?.instancesBytes ?? 0
  const sharedBytes = overview?.sharedBytes ?? 0
  const otherUsedBytes = Math.max(0, diskTotal - diskFree - instancesBytes - sharedBytes)

  const otherPct = (otherUsedBytes / diskTotal) * 100
  const instancesPct =
    instancesBytes > 0 ? Math.max(1.2, (instancesBytes / diskTotal) * 100) : 0
  const sharedPct = sharedBytes > 0 ? Math.max(1.2, (sharedBytes / diskTotal) * 100) : 0

  return (
    <div className="space-y-5">
      {/* Tarjeta superior: Ubicación + espacio libre en disco + barra de uso */}
      <div className="rounded-2xl border border-white/[0.08] bg-[#141821] p-4 sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <span className="flex h-8 w-8 items-center justify-center rounded-xl border border-white/[0.08] bg-[#0B0D11] text-zinc-200">
              <HardDrive size={15} />
            </span>
            <div>
              <p className="text-xs font-bold text-white">{t('Ubicación', 'Location')}</p>
              <p className="text-[10.5px] text-zinc-500">
                {t('Espacio usado por ViscoSquad:', 'Space used by ViscoSquad:')}{' '}
                {formatBytes(overview?.totalOrbynBytes ?? 0)}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {overview && overview.diskTotalBytes > 0 && (
              <span className="font-mono text-[11px] font-medium text-zinc-300">
                {formatBytes(overview.diskFreeBytes)} {t('libres de', 'free of')}{' '}
                {formatBytes(overview.diskTotalBytes)}
              </span>
            )}
            <button
              type="button"
              disabled={loading}
              onClick={() => void refresh()}
              title={t('Volver a calcular espacio en disco', 'Recalculate disk usage')}
              className="flex h-7 w-7 items-center justify-center rounded-lg border border-white/[0.08] bg-[#0B0D11] text-zinc-400 transition hover:border-white/[0.2] hover:text-white disabled:opacity-40"
            >
              <RefreshCw size={12} className={loading ? 'animate-spin' : ''} />
            </button>
          </div>
        </div>

        {/* Barra de ruta con acceso directo a la carpeta */}
        <div className="mt-3.5 flex items-center gap-2 rounded-xl border border-white/[0.08] bg-[#0B0D11] px-3 py-2.5">
          <Folder size={14} className="shrink-0 text-zinc-500" />
          <span
            title={overview?.dataDir ?? ''}
            className="min-w-0 flex-1 truncate font-mono text-[11.5px] text-zinc-200"
          >
            {overview?.dataDir ??
              (loading
                ? t('Analizando directorio de datos...', 'Scanning data directory...')
                : 'app_data_dir')}
          </span>
          <button
            type="button"
            onClick={() => void handleOpenFolder()}
            title={t('Abrir carpeta de ViscoSquad en el explorador', 'Open ViscoSquad folder in file explorer')}
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-zinc-400 transition hover:bg-white/[0.08] hover:text-white"
          >
            <FolderOpen size={14} />
          </button>
        </div>

        <p className="mt-2.5 text-[11px] leading-relaxed text-zinc-500">
          {t(
            'Carpeta aislada donde ViscoSquad guarda tus instancias, mundos, versiones de Minecraft, runtimes de Java y galería de skins.',
            'Isolated folder where ViscoSquad stores your instances, worlds, Minecraft versions, Java runtimes, and skin gallery.',
          )}
        </p>

        {/* Barra segmentada de espacio en disco */}
        <div className="mt-4 border-t border-white/[0.06] pt-4">
          <div className="flex h-2.5 w-full overflow-hidden rounded-full bg-white/[0.06]">
            {instancesPct > 0 && (
              <div
                style={{ width: `${Math.min(100, instancesPct)}%` }}
                title={`${t('Instancias', 'Instances')}: ${formatBytes(instancesBytes)}`}
                className="h-full bg-sky-400 transition-all duration-300"
              />
            )}
            {sharedPct > 0 && (
              <div
                style={{ width: `${Math.min(100, sharedPct)}%` }}
                title={`${t('Compartido', 'Shared')}: ${formatBytes(sharedBytes)}`}
                className="h-full bg-amber-400 transition-all duration-300"
              />
            )}
            {otherPct > 0 && (
              <div
                style={{ width: `${Math.max(0, Math.min(100 - instancesPct - sharedPct, otherPct))}%` }}
                title={`${t('Otros archivos del equipo', 'Other system files')}: ${formatBytes(otherUsedBytes)}`}
                className="h-full bg-zinc-600/70 transition-all duration-300"
              />
            )}
          </div>

          <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1.5 text-[11px]">
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2 w-2 rounded-full bg-sky-400" />
              <span className="text-[10px] font-semibold uppercase tracking-wider text-zinc-400">
                {t('Instancias', 'Instances')}
              </span>
              <span className="font-mono font-bold text-white">
                {formatBytes(instancesBytes)}
              </span>
            </span>

            <span className="inline-flex items-center gap-1.5">
              <span className="h-2 w-2 rounded-full bg-amber-400" />
              <span className="text-[10px] font-semibold uppercase tracking-wider text-zinc-400">
                {t('Compartido', 'Shared')}
              </span>
              <span className="font-mono font-bold text-white">{formatBytes(sharedBytes)}</span>
            </span>

            <span className="inline-flex items-center gap-1.5">
              <span className="h-2 w-2 rounded-full bg-zinc-600" />
              <span className="text-[10px] font-semibold uppercase tracking-wider text-zinc-400">
                {t('Libre', 'Free')}
              </span>
              <span className="font-mono font-bold text-white">{formatBytes(diskFree)}</span>
            </span>
          </div>
        </div>
      </div>

      {/* Cabecera de elementos + ordenamiento + botón Desinstalar */}
      <div className="space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <h4 className="text-xs font-bold text-white">{t('Elementos', 'Items')}</h4>
            <span className="rounded-md border border-white/[0.08] bg-[#0B0D11] px-2 py-0.5 font-mono text-[10.5px] font-semibold text-zinc-400">
              {sortedItems.length}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="relative flex items-center">
              <ArrowUpDown
                size={12}
                className="pointer-events-none absolute left-2.5 text-zinc-500"
              />
              <select
                value={sortBy}
                onChange={(e) => setSortBy(e.target.value as SortKey)}
                aria-label={t('Ordenar elementos de almacenamiento', 'Sort storage items')}
                className="h-8 cursor-pointer appearance-none rounded-xl border border-white/[0.08] bg-[#0B0D11] pl-7 pr-6 text-[11.5px] font-medium text-zinc-200 focus:border-white/25 focus:outline-none"
              >
                <option value="size">{t('Tamaño en disco', 'Size on disk')}</option>
                <option value="instances">{t('Instancias primero', 'Instances first')}</option>
                <option value="shared">{t('Compartido primero', 'Shared first')}</option>
                <option value="name">{t('Nombre A-Z', 'Name A-Z')}</option>
              </select>
            </div>

            <button
              type="button"
              disabled={selectedIds.size === 0 || deleting}
              onClick={() => setConfirmOpen(true)}
              className={`inline-flex h-8 items-center gap-1.5 rounded-xl border px-3 text-[11.5px] font-semibold transition ${
                selectedIds.size > 0
                  ? 'border-rose-500/45 bg-rose-500/15 text-rose-300 hover:bg-rose-500/25 hover:text-white'
                  : 'cursor-not-allowed border-white/[0.07] bg-[#0B0D11] text-zinc-600'
              }`}
            >
              {deleting ? (
                <Loader2 size={12} className="animate-spin" />
              ) : (
                <Trash2 size={12} />
              )}
              <span>
                {t('Desinstalar', 'Uninstall')}
                {selectedIds.size > 0 ? ` (${selectedIds.size})` : ''}
              </span>
            </button>
          </div>
        </div>

        {/* Confirmación segura en línea antes de borrar */}
        {confirmOpen && selectedIds.size > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-rose-500/35 bg-rose-500/10 px-3.5 py-2.5 text-xs">
            <div className="flex min-w-0 items-center gap-2 text-rose-200">
              <AlertTriangle size={14} className="shrink-0 text-rose-400" />
              <span className="leading-snug">
                {isEn ? (
                  <>
                    Delete <strong>{selectedIds.size}</strong> item(s) and free{' '}
                    <strong className="font-mono">{formatBytes(selectedBytes)}</strong>? Worlds in
                    selected instances will be permanently deleted.
                  </>
                ) : (
                  <>
                    ¿Eliminar <strong>{selectedIds.size}</strong> elemento(s) y liberar{' '}
                    <strong className="font-mono">{formatBytes(selectedBytes)}</strong>? Los mundos
                    de las instancias seleccionadas se borrarán permanentemente.
                  </>
                )}
              </span>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              <button
                type="button"
                disabled={deleting}
                onClick={() => setConfirmOpen(false)}
                className="rounded-lg border border-white/[0.12] bg-[#0B0D11] px-2.5 py-1 text-[11px] font-semibold text-zinc-300 transition hover:text-white"
              >
                {t('Cancelar', 'Cancel')}
              </button>
              <button
                type="button"
                disabled={deleting}
                onClick={() => void handleConfirmDelete()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-rose-600 px-3 py-1 text-[11px] font-bold text-white transition hover:bg-rose-500 disabled:opacity-50"
              >
                {deleting && <Loader2 size={11} className="animate-spin" />}
                <span>{t('Confirmar borrado', 'Confirm delete')}</span>
              </button>
            </div>
          </div>
        )}

        {feedback && (
          <p
            className={`rounded-xl border px-3 py-2 text-[11.5px] ${
              feedback.tone === 'error'
                ? 'border-rose-500/30 bg-rose-500/10 text-rose-300'
                : 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
            }`}
          >
            {feedback.text}
          </p>
        )}

        {/* Lista de elementos reales en disco */}
        {loading && !overview ? (
          <div className="flex items-center justify-center gap-2 rounded-2xl border border-white/[0.07] bg-[#141821] py-10 text-xs text-zinc-400">
            <Loader2 size={14} className="animate-spin" />
            <span>{t('Calculando espacio ocupado en disco...', 'Calculating disk space usage...')}</span>
          </div>
        ) : (
          <div className="space-y-2">
            {sortedItems.map((item) => {
              const Icon = itemIcon(item)
              const checked = selectedIds.has(item.id)
              return (
                <div
                  key={item.id}
                  onClick={() => toggleSelect(item)}
                  className={`group flex items-center gap-3 rounded-xl border px-3.5 py-3 transition ${
                    item.removable ? 'cursor-pointer' : 'cursor-not-allowed opacity-65'
                  } ${
                    checked
                      ? 'border-rose-500/45 bg-rose-500/[0.07]'
                      : 'border-white/[0.07] bg-[#141821] hover:border-white/[0.16] hover:bg-[#181D27]'
                  }`}
                >
                  <span
                    className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border ${
                      item.kind === 'instance'
                        ? 'border-sky-400/25 bg-sky-500/10 text-sky-300'
                        : 'border-amber-400/20 bg-amber-500/10 text-amber-300'
                    }`}
                  >
                    <Icon size={16} />
                  </span>

                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <p className="truncate text-xs font-bold text-white">{item.name}</p>
                      {item.subtitle && (
                        <span className="truncate text-[10.5px] text-zinc-500">
                          {item.subtitle}
                        </span>
                      )}
                      {item.running && (
                        <span className="rounded-md border border-emerald-500/30 bg-emerald-500/10 px-1.5 py-0.5 text-[9.5px] font-semibold text-emerald-400">
                          {t('En uso', 'In use')}
                        </span>
                      )}
                    </div>
                    <p
                      title={item.path}
                      className="mt-0.5 truncate font-mono text-[10.5px] text-zinc-500"
                    >
                      {item.path}
                    </p>
                  </div>

                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation()
                      void handleOpenFolder(item.id)
                    }}
                    title={`${t('Abrir', 'Open')} ${item.name}`}
                    className="hidden h-7 w-7 shrink-0 items-center justify-center rounded-lg text-zinc-500 transition hover:bg-white/[0.08] hover:text-white sm:flex"
                  >
                    <FolderOpen size={13} />
                  </button>

                  <div className="shrink-0 text-right">
                    <p className="font-mono text-xs font-bold text-zinc-100">
                      {formatBytes(item.sizeBytes)}
                    </p>
                    {item.fileCount > 0 && (
                      <p className="font-mono text-[9.5px] text-zinc-500">
                        {item.fileCount.toLocaleString(isEn ? 'en-US' : 'es-ES')}{' '}
                        {t('arch.', 'files')}
                      </p>
                    )}
                  </div>

                  <span
                    aria-hidden="true"
                    className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-md border transition ${
                      !item.removable
                        ? 'border-white/[0.08] bg-[#0B0D11]/50 text-transparent'
                        : checked
                          ? 'border-rose-400 bg-rose-500 text-white'
                          : 'border-white/[0.2] bg-[#0B0D11] text-transparent group-hover:border-white/40'
                    }`}
                  >
                    <Check size={12} strokeWidth={3} />
                  </span>
                </div>
              )
            })}
          </div>
        )}
      </div>
    </div>
  )
}
