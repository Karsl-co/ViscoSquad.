import { useCallback, useEffect, useRef, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { Download, RefreshCw, Check } from 'lucide-react'
import { fetchCatalog, parseCatalog, type CatalogEntry, type CommunityCatalogData } from '../lib/catalog'
import { formatError, isTauriRuntime, tauriApi, type Instance, type ModpackInstallResult } from '../lib/tauri'
import { wallpaperForName } from './CoverMedia'

const cacheKey = 'orbyn.community.catalog.v1'
const installedKey = 'orbyn.community.installed.v1'
type Installed = Record<string, { instanceId: string; revision: number }>
function readInstalled(): Installed {
  try {
    const data = JSON.parse(localStorage.getItem(installedKey) ?? '{}')
    if (!data || typeof data !== 'object' || Array.isArray(data)) return {}
    return Object.fromEntries(Object.entries(data).filter(([, item]) => {
      const v = item as { instanceId?: unknown; revision?: unknown } | null
      return v && typeof v.instanceId === 'string' && Number.isSafeInteger(v.revision)
    })) as Installed
  } catch { return {} }
}

export default function CommunityCatalog({ instances, onRefreshInstances, onNotify }: {
  instances: Instance[]
  onRefreshInstances(): Promise<void>
  onNotify(message: string): void
}) {
  const [catalog, setCatalog] = useState<CommunityCatalogData | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const [installed, setInstalled] = useState(readInstalled)
  const fetching = useRef(false)
  const installing = useRef(false)
  const refresh = useCallback(async () => {
    if (fetching.current) return
    fetching.current = true
    setLoading(true)
    try {
      const next = await fetchCatalog()
      setCatalog(next)
      setError('')
      if (next) {
        try { localStorage.setItem(cacheKey, JSON.stringify(next)) } catch { /* Cache is optional. */ }
      }
    } catch (err) {
      setError(`No se pudo sincronizar. ${formatError(err)}`)
      try {
        const cached = parseCatalog(JSON.parse(localStorage.getItem(cacheKey) ?? 'null'))
        setCatalog(previous => previous ?? cached)
      } catch { /* No valid previous catalog. */ }
      // Keep the last successfully fetched catalog visible on transient errors.
    } finally { setLoading(false); fetching.current = false }
  }, [])
  useEffect(() => {
    void refresh()
    const timer = window.setInterval(() => void refresh(), 60_000)
    const focus = () => void refresh()
    window.addEventListener('focus', focus)
    return () => { window.clearInterval(timer); window.removeEventListener('focus', focus) }
  }, [refresh])

  const install = async (entry: CatalogEntry) => {
    if (!isTauriRuntime()) { onNotify('Abre el launcher de Windows para instalar esta instancia.'); return }
    if (installing.current) return
    installing.current = true
    setBusy(entry.id)
    try {
      const instance = entry.communityPack
        ? (await invoke<ModpackInstallResult>('install_community_pack', { id: entry.id })).instance
        : entry.modrinthProjectId
        ? (await tauriApi.content.installModpack({ projectId: entry.modrinthProjectId, versionId: entry.modrinthVersionId })).instance
        : await tauriApi.instances.create({
          name: entry.name, version: entry.version, loader: entry.loader,
          loaderVersion: entry.loaderVersion, memoryMb: entry.memoryMb,
        })
      const next = { ...readInstalled(), [entry.id]: { instanceId: instance.id, revision: entry.revision } }
      setInstalled(next)
      try { localStorage.setItem(installedKey, JSON.stringify(next)) } catch {
        onNotify('Instancia creada, pero no se pudo guardar el vínculo con el catálogo.')
      }
      await onRefreshInstances()
      onNotify(`«${entry.name}» añadida a tu biblioteca. Ya puedes prepararla y jugar.`)
    } catch (err) { onNotify(formatError(err)) }
    finally { setBusy(null); installing.current = false }
  }

  return <section className="community-catalog">
    <div className="community-section-heading"><div><p className="community-eyebrow">EL MISMO CATÁLOGO PARA TODOS</p>
      <h2>{catalog?.title ?? 'Instancias de la comunidad'}</h2></div>
      <button onClick={() => void refresh()} disabled={loading}><RefreshCw size={15} className={loading ? 'animate-spin' : ''} /> {loading ? 'Sincronizando' : 'Actualizar'}</button>
    </div>
    {error && <p className="community-error" role="alert">{error}</p>}
    {!catalog && !loading && <div className="community-empty"><strong>{error ? 'Catálogo no disponible' : 'Tu comunidad, conectada.'}</strong>
      {error ? 'Puedes seguir jugando con tus instancias locales e intentar sincronizar de nuevo.' : 'El administrador debe configurar la dirección del catálogo al compilar. Consulta docs/COMUNIDAD-WINDOWS.md.'}</div>}
    {catalog?.instances.length === 0 && <div className="community-empty"><strong>Todo listo para empezar.</strong>Las instancias que añada el administrador aparecerán aquí automáticamente.</div>}
    <div className="community-catalog-grid">{catalog?.instances.map(entry => {
      const record = installed[entry.id]
      const exists = record && instances.some(i => i.id === record.instanceId)
      const current = exists && record.revision === entry.revision
      return <article className="community-catalog-card" key={entry.id}>
        <div className="community-catalog-art"><img src={entry.iconUrl ?? wallpaperForName(entry.name)} alt="" onError={e => { e.currentTarget.onerror = null; e.currentTarget.src = wallpaperForName(entry.name) }} /><span>{entry.modrinthProjectId || entry.communityPack ? 'MODPACK' : entry.loader.toUpperCase()} · {entry.version}</span></div>
        <div className="community-catalog-body"><h3>{entry.name}</h3><p>{entry.description}</p>
          <button className="community-primary" disabled={!!busy || !!current} onClick={() => void install(entry)}>
            {current ? <Check size={15} /> : <Download size={15} />}
            {busy === entry.id ? 'Preparando instancia…' : current ? 'En tu biblioteca' : exists ? 'Instalar nueva revisión' : 'Añadir a mi biblioteca'}
          </button>
        </div>
      </article>
    })}</div>
  </section>
}
