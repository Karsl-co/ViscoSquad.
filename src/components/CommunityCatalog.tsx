import { useCallback, useEffect, useRef, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { Download, RefreshCw, Check, Loader2 } from 'lucide-react'
import { fetchCatalog, parseCatalog, type CatalogEntry, type CommunityCatalogData } from '../lib/catalog'
import { formatError, isTauriRuntime, tauriApi, type Instance, type ModpackInstallResult } from '../lib/tauri'
import { wallpaperForName } from './CoverMedia'
import { useI18n } from '../lib/i18n'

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

export function isViscolandInstall(id: string) {
  return readInstalled()['visco-2']?.instanceId === id
}

export function useCommunityCatalog({ instances, onRefreshInstances, onNotify, onOpenInstance }: {
  instances: Instance[]
  onOpenInstance(instance: Instance): void
  onRefreshInstances(): Promise<void>
  onNotify(message: string): void
}) {
  const { t } = useI18n()
  const [catalog, setCatalog] = useState<CommunityCatalogData | null>(() => {
    try { return parseCatalog(JSON.parse(localStorage.getItem(cacheKey) ?? 'null')) }
    catch { return null }
  })
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const [installed, setInstalled] = useState(readInstalled)
  useEffect(() => {
    if (!isTauriRuntime() || instances.some(i => i.id === installed['visco-2']?.instanceId)) return
    let alive = true
    void Promise.all(instances.map(async i => {
      const status = await tauriApi.content.packStatus(i.id).catch(() => null)
      return status?.community ? i : null
    })).then(items => {
      const linked = items.find(Boolean)
      if (alive && linked) setInstalled(prev => ({ ...prev, 'visco-2': { instanceId: linked.id, revision: 1 } }))
    })
    return () => { alive = false }
  }, [instances, installed])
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

  const packs = catalog?.instances.filter(entry => entry.communityPack || entry.modrinthProjectId)
  const featured = packs?.find(entry => /viscoland/i.test(entry.name)) ?? packs?.[0]
  const record = featured && installed[featured.id]
  const local = record && instances.find(instance => instance.id === record.instanceId)
  const current = local && (featured?.id === 'visco-2' || record?.revision === featured?.revision)
  const downloading = featured && busy === featured.id
  const card = <aside className="visco-pack orbyn-hero-glass" aria-label={t('Comunidad de la ViscoSquad','ViscoSquad Community')}>
    {featured?.iconUrl && <img key={featured.iconUrl} src={featured.iconUrl} alt="" onError={e => { e.currentTarget.hidden = true }}/>}
    <div className="min-w-0 flex-1">
      <p className="truncate text-[11px] text-white/75">{t('Comunidad de la ViscoSquad','ViscoSquad Community')}</p>
      <div className="flex items-baseline gap-2">
        <strong className="truncate text-sm">{featured?.name ?? (loading ? t('Cargando…','Loading…') : t('Sin modpacks','No modpacks'))}</strong>
        {featured && <small className="text-white/70">{featured.version}</small>}
      </div>
    </div>
    {featured ? <button disabled={!!busy} onClick={() => current && local ? onOpenInstance(local) : void install(featured)}>
      {downloading ? <Loader2 className="animate-spin" size={15}/> : current ? <Check size={15}/> : <Download size={15}/>}
      {downloading ? t('Instalando…','Installing…') : current ? t('Abrir','Open') : local ? t('Actualizar','Update') : t('Descargar','Download')}
    </button> : <button disabled={loading} onClick={() => void refresh()}><RefreshCw className={loading ? 'animate-spin' : ''} size={15}/>{t('Actualizar','Refresh')}</button>}
  </aside>

  const fullCatalog = <section className="community-catalog">
    <div className="community-section-heading"><div><p className="community-eyebrow">{t('EL MISMO CATÁLOGO PARA TODOS','ONE CATALOG FOR EVERYONE')}</p>
      <h2>{t('Comunidad de la ViscoSquad','ViscoSquad Community')}</h2></div>
      <button onClick={() => void refresh()} disabled={loading}><RefreshCw size={15} className={loading ? 'animate-spin' : ''} /> {loading ? t('Sincronizando','Syncing') : t('Actualizar','Refresh')}</button>
    </div>
    {error && <p className="community-error" role="alert">{error}</p>}
    {!catalog && !loading && <div className="community-empty"><strong>{error ? 'Catálogo no disponible' : 'Tu comunidad, conectada.'}</strong>
      {error ? 'Puedes seguir jugando con tus instancias locales e intentar sincronizar de nuevo.' : 'El administrador debe configurar la dirección del catálogo al compilar. Consulta docs/COMUNIDAD-WINDOWS.md.'}</div>}
    {catalog?.instances.length === 0 && <div className="community-empty"><strong>Todo listo para empezar.</strong>Las instancias que añada el administrador aparecerán aquí automáticamente.</div>}
    <div className="community-catalog-grid">{catalog?.instances.map(entry => {
      const record = installed[entry.id]
      const exists = record && instances.some(i => i.id === record.instanceId)
      const current = exists && (entry.id === 'visco-2' || record.revision === entry.revision)
      return <article className="community-catalog-card" key={entry.id}>
        <div className="community-catalog-art"><img src={entry.iconUrl ?? wallpaperForName(entry.name)} alt="" onError={e => { e.currentTarget.onerror = null; e.currentTarget.src = wallpaperForName(entry.name) }} /><span>{entry.modrinthProjectId || entry.communityPack ? 'MODPACK' : entry.loader.toUpperCase()} · {entry.version}</span></div>
        <div className="community-catalog-body"><h3>{entry.name}</h3><p>{entry.description}</p>
          <button className="community-primary" disabled={!!busy || !!current} onClick={() => void install(entry)}>
            {current ? <Check size={15} /> : <Download size={15} />}
            {busy === entry.id ? t('Preparando instancia…','Preparing instance…') : current ? t('En tu biblioteca','In your library') : exists ? t('Instalar nueva revisión','Install new revision') : t('Añadir a mi biblioteca','Add to my library')}
          </button>
        </div>
      </article>
    })}</div>
  </section>
  return { card, fullCatalog }
}
