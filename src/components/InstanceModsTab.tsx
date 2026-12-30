import { useCallback, useEffect, useMemo, useState } from 'react'
import { open } from '@tauri-apps/plugin-dialog'
import {
  AlertTriangle,
  FolderOpen,
  Loader2,
  Package,
  Plus,
  RefreshCw,
  Search,
  Trash2,
} from 'lucide-react'
import { useI18n } from '../lib/i18n'
import {
  formatError,
  isTauriRuntime,
  tauriApi,
  type InstalledModItem,
} from '../lib/tauri'

interface InstanceModsTabProps {
  instanceId: string
  instanceName: string
  isRunning: boolean
  onNotify(message: string): void
}

function formatFileSize(bytes: number): string {
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
  }
  return `${Math.max(1, Math.round(bytes / 1024))} KB`
}

export default function InstanceModsTab({
  instanceId,
  instanceName,
  isRunning,
  onNotify,
}: InstanceModsTabProps) {
  const { t } = useI18n()
  const [mods, setMods] = useState<InstalledModItem[]>([])
  const [loading, setLoading] = useState(true)
  const [importing, setImporting] = useState(false)
  const [busyFile, setBusyFile] = useState<string | null>(null)
  const [confirmDeleteFile, setConfirmDeleteFile] = useState<string | null>(null)
  const [search, setSearch] = useState('')
  const [filter, setFilter] = useState<'all' | 'enabled' | 'disabled'>('all')
  const [error, setError] = useState('')

  const loadMods = useCallback(async () => {
    if (!isTauriRuntime()) {
      setLoading(false)
      return
    }
    setLoading(true)
    setError('')
    try {
      const list = await tauriApi.mods.list(instanceId)
      setMods(list)
    } catch (err) {
      setError(formatError(err))
    } finally {
      setLoading(false)
    }
  }, [instanceId])

  useEffect(() => {
    void loadMods()
  }, [loadMods])

  const activeCount = useMemo(() => mods.filter((m) => m.enabled).length, [mods])

  const filteredMods = useMemo(() => {
    const q = search.trim().toLowerCase()
    return mods.filter((mod) => {
      if (filter === 'enabled' && !mod.enabled) return false
      if (filter === 'disabled' && mod.enabled) return false
      if (!q) return true
      const haystack = `${mod.name} ${mod.fileName} ${mod.modId ?? ''} ${mod.authors.join(' ')} ${
        mod.description ?? ''
      }`.toLowerCase()
      return haystack.includes(q)
    })
  }, [mods, search, filter])

  const handleToggle = async (mod: InstalledModItem) => {
    if (isRunning || busyFile) return
    setBusyFile(mod.fileName)
    setConfirmDeleteFile(null)
    setError('')
    try {
      const updated = await tauriApi.mods.toggle(instanceId, mod.fileName, !mod.enabled)
      setMods((prev) =>
        prev
          .map((item) => (item.fileName === mod.fileName ? updated : item))
          .sort((a, b) => {
            if (a.enabled !== b.enabled) return a.enabled ? -1 : 1
            return a.name.toLowerCase().localeCompare(b.name.toLowerCase())
          }),
      )
    } catch (err) {
      setError(formatError(err))
    } finally {
      setBusyFile(null)
    }
  }

  const handleDelete = async (mod: InstalledModItem) => {
    if (isRunning || busyFile) return
    if (confirmDeleteFile !== mod.fileName) {
      setConfirmDeleteFile(mod.fileName)
      return
    }
    setBusyFile(mod.fileName)
    setError('')
    try {
      await tauriApi.mods.remove(instanceId, mod.fileName)
      setMods((prev) => prev.filter((item) => item.fileName !== mod.fileName))
      setConfirmDeleteFile(null)
      onNotify(
        t(
          `Mod «${mod.name}» eliminado de ${instanceName}.`,
          `Mod "${mod.name}" removed from ${instanceName}.`,
        ),
      )
    } catch (err) {
      setError(formatError(err))
    } finally {
      setBusyFile(null)
    }
  }

  const handleImportJars = async () => {
    if (!isTauriRuntime() || isRunning || importing) return
    let selected: string | string[] | null = null
    try {
      selected = await open({
        multiple: true,
        title: t(`Añadir mods (.jar) a ${instanceName}`, `Add mods (.jar) to ${instanceName}`),
        filters: [{ name: t('Mods de Minecraft (.jar)', 'Minecraft Mods (.jar)'), extensions: ['jar'] }],
      })
    } catch (err) {
      setError(formatError(err))
      return
    }
    if (!selected) return
    const paths = Array.isArray(selected) ? selected : [selected]
    if (paths.length === 0) return

    setImporting(true)
    setError('')
    try {
      const res = await tauriApi.mods.importLocal(instanceId, paths)
      await loadMods()
      if (res.imported.length > 0 && res.skipped.length === 0) {
        onNotify(
          res.imported.length === 1
            ? t(
                `Mod «${res.imported[0].name}» añadido a ${instanceName}.`,
                `Mod "${res.imported[0].name}" added to ${instanceName}.`,
              )
            : t(
                `${res.imported.length} mods añadidos correctamente a ${instanceName}.`,
                `${res.imported.length} mods added to ${instanceName}.`,
              ),
        )
      } else if (res.imported.length > 0 && res.skipped.length > 0) {
        onNotify(
          t(
            `${res.imported.length} mods añadidos; ${res.skipped.length} omitidos por validación.`,
            `${res.imported.length} mods added; ${res.skipped.length} skipped by validation.`,
          ),
        )
      } else if (res.skipped.length > 0) {
        setError(res.skipped[0])
      }
    } catch (err) {
      setError(formatError(err))
    } finally {
      setImporting(false)
    }
  }

  const handleOpenFolder = async () => {
    if (!isTauriRuntime()) return
    try {
      await tauriApi.mods.openFolder(instanceId)
    } catch (err) {
      setError(formatError(err))
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-white/[0.08] bg-[#0B0D11] p-3.5">
        <div className="flex items-center gap-3">
          <div className="flex h-9 w-9 items-center justify-center rounded-xl border border-white/[0.08] bg-[#12161F] text-white">
            <Package size={16} />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <p className="text-xs font-semibold text-white">
                {t('Mods instalados', 'Installed mods')}
              </p>
              <span className="inline-flex items-center gap-1.5 rounded-full border border-[#10B981]/30 bg-[#10B981]/10 px-2 py-0.5 font-mono text-[10px] font-semibold text-[#10B981]">
                <span className="h-1.5 w-1.5 rounded-full bg-[#10B981]" />
                {activeCount} {t('activos', 'active')} / {mods.length} total
              </span>
            </div>
            <p className="mt-0.5 text-[11px] text-zinc-500">
              {t(
                'Activa o desactiva archivos .jar con 1 clic sin borrar configuraciones',
                'Enable or disable .jar files in 1 click without losing configs',
              )}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={loading}
            onClick={() => void loadMods()}
            title={t('Recargar lista', 'Reload list')}
            className="flex h-8 w-8 items-center justify-center rounded-xl border border-white/[0.08] bg-[#12161F] text-zinc-400 transition hover:border-white/[0.18] hover:text-white disabled:opacity-40"
          >
            <RefreshCw size={13} className={loading ? 'animate-spin' : ''} />
          </button>
          <button
            type="button"
            onClick={() => void handleOpenFolder()}
            className="inline-flex items-center gap-1.5 rounded-xl border border-white/[0.08] bg-[#12161F] px-3 py-1.5 text-xs font-medium text-zinc-200 transition hover:border-white/[0.18] hover:text-white"
          >
            <FolderOpen size={13} />
            <span>{t('Abrir carpeta', 'Open folder')}</span>
          </button>
          <button
            type="button"
            disabled={isRunning || importing}
            onClick={() => void handleImportJars()}
            className="inline-flex items-center gap-1.5 rounded-xl bg-white px-3.5 py-1.5 text-xs font-semibold text-[#090B0E] transition hover:bg-zinc-200 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {importing ? <Loader2 size={13} className="animate-spin" /> : <Plus size={13} />}
            <span>{t('Añadir .jar', 'Add .jar')}</span>
          </button>
        </div>
      </div>

      {isRunning && (
        <div className="flex items-center gap-2.5 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-200">
          <AlertTriangle size={14} className="shrink-0 text-amber-400" />
          <span>
            {t(
              'Minecraft está ejecutándose en esta instancia. Detenla primero para activar, desactivar o eliminar mods.',
              'Minecraft is currently running on this instance. Stop it first to enable, disable, or delete mods.',
            )}
          </span>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2.5">
        <div className="relative min-w-[200px] flex-1">
          <Search
            size={14}
            className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-zinc-500"
          />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={t(
              'Buscar mod por nombre, autor o archivo...',
              'Search mod by name, author, or filename...',
            )}
            className="w-full rounded-xl border border-white/[0.08] bg-[#0B0D11] py-2 pl-9 pr-3 text-xs text-zinc-100 placeholder:text-zinc-500 focus:border-white/[0.24] focus:outline-none"
          />
        </div>

        <div className="flex rounded-xl border border-white/[0.08] bg-[#0B0D11] p-0.5 text-[11px]">
          {(
            [
              ['all', 'Todos', 'All'],
              ['enabled', 'Activos', 'Active'],
              ['disabled', 'Inactivos', 'Disabled'],
            ] as const
          ).map(([id, esLabel, enLabel]) => (
            <button
              key={id}
              type="button"
              onClick={() => setFilter(id)}
              className={`rounded-lg px-2.5 py-1 font-medium transition ${
                filter === id
                  ? 'bg-white text-[#090B0E] font-semibold'
                  : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              {t(esLabel, enLabel)}
            </button>
          ))}
        </div>
      </div>

      {error && (
        <div
          role="alert"
          className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-300"
        >
          {error}
        </div>
      )}

      {loading ? (
        <div className="flex items-center justify-center gap-2.5 rounded-xl border border-white/[0.08] bg-[#0B0D11] py-14 text-xs text-zinc-400">
          <Loader2 size={15} className="animate-spin text-zinc-300" />
          <span>{t('Escaneando manifiestos internos (.jar)...', 'Scanning mod manifests (.jar)...')}</span>
        </div>
      ) : filteredMods.length === 0 ? (
        <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-white/[0.1] bg-[#0B0D11] px-6 py-12 text-center">
          <Package size={28} className="mb-2.5 text-zinc-600" />
          <p className="text-xs font-semibold text-zinc-200">
            {mods.length === 0
              ? t('Todavía no hay mods en esta instancia', 'No mods in this instance yet')
              : t('No se encontraron mods con ese filtro', 'No mods match that filter')}
          </p>
          <p className="mt-1 max-w-xs text-[11px] text-zinc-500">
            {mods.length === 0
              ? t(
                  'Instala mods desde Explorar o importa archivos .jar locales desde tu equipo.',
                  'Install mods from Discover or import local .jar files from your PC.',
                )
              : t(
                  'Prueba otro término de búsqueda o cambia el filtro de estado.',
                  'Try another search term or change the status filter.',
                )}
          </p>
          {mods.length === 0 && (
            <button
              type="button"
              disabled={isRunning || importing}
              onClick={() => void handleImportJars()}
              className="mt-4 inline-flex items-center gap-1.5 rounded-xl bg-white px-3.5 py-2 text-xs font-semibold text-[#090B0E] transition hover:bg-zinc-200 disabled:opacity-50"
            >
              <Plus size={13} />
              <span>{t('Importar archivos .jar', 'Import .jar files')}</span>
            </button>
          )}
        </div>
      ) : (
        <div className="space-y-2">
          {filteredMods.map((mod) => {
            const isRowBusy = busyFile === mod.fileName
            const isConfirming = confirmDeleteFile === mod.fileName
            return (
              <div
                key={mod.fileName}
                className={`flex items-center justify-between gap-3 rounded-xl border px-3.5 py-3 transition ${
                  mod.enabled
                    ? 'border-white/[0.08] bg-[#12161F] hover:border-white/[0.16]'
                    : 'border-white/[0.05] bg-[#0B0D11]/90 opacity-70 hover:opacity-95'
                }`}
              >
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <p className="truncate text-xs font-semibold text-white" title={mod.name}>
                      {mod.name}
                    </p>
                    {mod.version && (
                      <span className="rounded-md border border-white/[0.08] bg-[#0B0D11] px-1.5 py-0.5 font-mono text-[10px] text-zinc-300">
                        v{mod.version}
                      </span>
                    )}
                    {mod.loaderHint && (
                      <span className="rounded-md border border-white/[0.06] bg-white/[0.04] px-1.5 py-0.5 text-[10px] font-medium text-zinc-400">
                        {mod.loaderHint}
                      </span>
                    )}
                    {!mod.enabled && (
                      <span className="rounded-md border border-zinc-700 bg-zinc-800/80 px-1.5 py-0.5 text-[10px] font-medium text-zinc-400">
                        {t('Desactivado', 'Disabled')}
                      </span>
                    )}
                  </div>

                  {mod.description && (
                    <p className="mt-1 line-clamp-1 text-[11px] text-zinc-400">
                      {mod.description}
                    </p>
                  )}

                  <div className="mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[10.5px] text-zinc-500">
                    {mod.authors.length > 0 && (
                      <span className="truncate">
                        {t('por', 'by')} {mod.authors.join(', ')}
                      </span>
                    )}
                    <span className="truncate font-mono text-[10px] text-zinc-600">
                      {mod.fileName}
                    </span>
                    <span className="shrink-0 font-mono text-[10px] text-zinc-600">
                      {formatFileSize(mod.sizeBytes)}
                    </span>
                  </div>
                </div>

                <div className="flex shrink-0 items-center gap-2.5">
                  <button
                    type="button"
                    role="switch"
                    aria-checked={mod.enabled}
                    aria-label={`${mod.enabled ? t('Desactivar', 'Disable') : t('Activar', 'Enable')} ${mod.name}`}
                    disabled={isRunning || isRowBusy}
                    onClick={() => void handleToggle(mod)}
                    className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border transition-colors focus:outline-none disabled:cursor-not-allowed disabled:opacity-45 ${
                      mod.enabled
                        ? 'border-[#10B981]/60 bg-[#10B981]'
                        : 'border-white/[0.1] bg-[#0B0D11]'
                    }`}
                  >
                    <span
                      className={`inline-flex h-4.5 w-4.5 transform items-center justify-center rounded-full bg-white shadow-sm transition-transform ${
                        mod.enabled ? 'translate-x-[22px]' : 'translate-x-[2px]'
                      }`}
                    >
                      {isRowBusy && <Loader2 size={10} className="animate-spin text-[#090B0E]" />}
                    </span>
                  </button>

                  <button
                    type="button"
                    disabled={isRunning || isRowBusy}
                    onClick={() => void handleDelete(mod)}
                    onBlur={() => {
                      if (isConfirming) setConfirmDeleteFile(null)
                    }}
                    title={
                      isConfirming
                        ? t('Pulsa de nuevo para confirmar', 'Click again to confirm')
                        : t('Eliminar archivo', 'Delete file')
                    }
                    className={`inline-flex h-7 items-center justify-center rounded-lg border px-2 text-[10.5px] font-medium transition disabled:cursor-not-allowed disabled:opacity-40 ${
                      isConfirming
                        ? 'border-rose-500/60 bg-rose-600 text-white'
                        : 'border-white/[0.08] bg-[#0B0D11] text-zinc-400 hover:border-rose-500/40 hover:bg-rose-500/15 hover:text-rose-300'
                    }`}
                  >
                    {isConfirming ? <span>{t('Confirmar', 'Confirm')}</span> : <Trash2 size={12} />}
                  </button>
                </div>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
