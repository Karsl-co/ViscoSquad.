import { useEffect, useRef, useState } from 'react'
import { AnimatePresence, motion } from 'framer-motion'
import {
  Search,
  Download,
  Loader2,
  ChevronLeft,
  ChevronRight,
  Package,
  Check,
  Sparkles,
  Wrench,
  PlusCircle,
  KeyRound,
  Tag,
  User,
} from 'lucide-react'
import { CurseForgeLogo, LoaderBadgeIcon, ModrinthLogo } from './BrandIcons'
import Modal from './Modal'
import ProjectCover from './ProjectCover'
import { appleSpring, cardItem, reducedVariants, staggerContainer } from '../utils/animations'
import { useMotionPreference } from './Motion'
import { useI18n } from '../lib/i18n'
import {
  formatError,
  isTauriRuntime,
  tauriApi,
  type ContentProjectType,
  type InstallProgressEvent,
  type Instance,
  type ModLoader,
  type ModrinthHit,
  type ModrinthProjectCompatibility,
  type ProjectVersionOption,
} from '../lib/tauri'

const CONTENT_TYPES: { id: ContentProjectType; es: string; en: string }[] = [
  { id: 'modpack', es: 'Modpack', en: 'Modpack' },
  { id: 'mod', es: 'Mod', en: 'Mod' },
  { id: 'shader', es: 'Shader', en: 'Shader' },
  { id: 'resourcepack', es: 'Recursos', en: 'Resource Pack' },
  { id: 'datapack', es: 'Data Pack', en: 'Data Pack' },
  { id: 'world', es: 'Mundo', en: 'World' },
]

const CONTENT_LOADERS = ['Fabric', 'Forge', 'NeoForge', 'Quilt'] as const
const FALLBACK_MC_VERSIONS = [
  '1.21.4',
  '1.21.3',
  '1.21.1',
  '1.21',
  '1.20.6',
  '1.20.4',
  '1.20.2',
  '1.20.1',
  '1.19.4',
  '1.19.2',
  '1.18.2',
  '1.16.5',
  '1.12.2',
]
const PAGE_SIZE = 12

type CatalogSource = 'modrinth' | 'curseforge'

// Keep catalog results separate by provider, search text and loader.
const verifiedVersions = new Map<string, { found: Set<string>; checked: Set<string>; expires: number }>()

function usePackVersions(source: CatalogSource, enabled: boolean, query: string, loader: string, releases: string[]) {
  const key = JSON.stringify([source, query.trim(), loader])
  const [state, setState] = useState({ key: '', versions: [] as string[], loading: false, failed: false })
  useEffect(() => {
    if (!enabled || !isTauriRuntime()) return
    let cancelled = false
    let timer: number
    const run = async () => {
      let cached = verifiedVersions.get(key)
      if (!cached || cached.expires < Date.now()) {
        cached = { found: new Set(), checked: new Set(), expires: Date.now() + 900000 }
        if (verifiedVersions.size >= 24) verifiedVersions.delete(verifiedVersions.keys().next().value!)
        verifiedVersions.set(key, cached)
      }
      const { found, checked } = cached
      const publish = (loading: boolean, failed = false) => {
        if (!cancelled) setState({ key, versions: releases.filter(v => found.has(v)), loading, failed })
      }
      const params = { projectType: 'modpack' as const, query: query.trim(), loader, offset: 0, version: '' }
      const remember = (hits: ModrinthHit[]) => {
        for (const hit of hits) for (const v of hit.versions ?? []) found.add(v)
      }
      publish(true)
      try {
        if (!checked.size && !found.size) {
          const provider = source === 'curseforge' ? tauriApi.curseforge : tauriApi.content
          const result = await provider.search({ ...params, limit: 24 })
          if (cancelled) return
          remember(result.hits)
          if (result.hits.length >= result.total_hits && (!result.total_hits || found.size)) {
            releases.forEach(v => checked.add(v))
          }
          publish(true)
        }
        // Modrinth supports OR facets. A single empty response rules out an entire group.
        // CurseForge only accepts one gameVersion per search.
        while (!cancelled) {
          const missing = releases.filter(v => !found.has(v) && !checked.has(v)).reverse()
          if (!missing.length) break
          const group = missing.slice(0, source === 'modrinth' ? 32 : 1)
          const result = source === 'modrinth'
            ? await tauriApi.content.search({ ...params, anyVersions: group, limit: 24 })
            : await tauriApi.curseforge.search({ ...params, version: group[0], limit: 1 })
          if (cancelled) return
          remember(result.hits)
          if (group.length === 1 && result.hits.length) found.add(group[0])
          if (result.hits.length >= result.total_hits || group.length === 1) {
            group.forEach(v => checked.add(v))
          } else if (!group.some(v => found.has(v))) {
            throw new Error('Missing catalog version metadata')
          }
          publish(true)
          await new Promise(resolve => window.setTimeout(resolve, source === 'curseforge' ? 400 : 250))
        }
        publish(false)
      } catch {
        publish(false, true)
      }
    }
    timer = window.setTimeout(run, 650)
    return () => { cancelled = true; window.clearTimeout(timer) }
  }, [source, enabled, query, loader, releases, key])
  return state.key === key ? state : { versions: [] as string[], loading: enabled, failed: false }
}

interface ContentHubProps {
  instances: Instance[]
  installs: Record<string, InstallProgressEvent>
  javaPath: string
  animationsPaused?: boolean
  onInstanceCreatedOrUpdated(goToLibrary?: boolean): void
  onNotify(message: string): void
}

interface PendingModResolution {
  source: CatalogSource
  hit: ModrinthHit
  compat: ModrinthProjectCompatibility
  selectedLoader: ModLoader
  selectedVersion: string
  targetVanillaInstance: Instance | null
}

type VersionChannelFilter = 'both' | 'release' | 'beta'

interface PendingModpackVersionPicker {
  source: CatalogSource
  hit: ModrinthHit
  versions: ProjectVersionOption[]
  selectedVersionId: string
  mcFilter: string
  channelFilter: VersionChannelFilter
}

function formatDownloads(n: number): string {
  return Intl.NumberFormat('es', { notation: 'compact' }).format(n)
}

function parseCurseForgeId(raw: string, label: string): number {
  const parsed = Number(raw)
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    throw new Error(`Identificador de ${label} inválido.`)
  }
  return parsed
}

function safeHttpsIcon(url?: string | null): string | null {
  if (!url) return null
  return url.startsWith('https://') ? url : null
}

function formatShortDate(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  return d.toLocaleDateString('es', { day: '2-digit', month: 'short', year: 'numeric' })
}

export default function ContentHub({
  instances,
  installs,
  javaPath,
  animationsPaused = false,
  onInstanceCreatedOrUpdated,
  onNotify,
}: ContentHubProps) {
  const [source, setSource] = useState<CatalogSource>('modrinth')
  const [cfHasKey, setCfHasKey] = useState<boolean | null>(null)
  const [cfKeyDraft, setCfKeyDraft] = useState('')
  const [savingCfKey, setSavingCfKey] = useState(false)

  const [query, setQuery] = useState('')
  const [projectType, setProjectType] = useState<ContentProjectType>('modpack')
  const [loaderFilter, setLoaderFilter] = useState('')
  const [versionFilter, setVersionFilter] = useState('')
  const [mcVersions, setMcVersions] = useState<string[]>([...FALLBACK_MC_VERSIONS].reverse())
  const packs = usePackVersions(source, projectType === 'modpack' && (source === 'modrinth' || !!cfHasKey), query, loaderFilter, mcVersions)
  const [offset, setOffset] = useState(0)
  const [results, setResults] = useState<ModrinthHit[]>([])
  const [totalHits, setTotalHits] = useState(0)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [targetId, setTargetId] = useState(instances[0]?.id ?? '')
  const [installingId, setInstallingId] = useState<string | null>(null)
  const [retryTick, setRetryTick] = useState(0)

  const [modModal, setModModal] = useState<PendingModResolution | null>(null)
  const [versionPicker, setVersionPicker] = useState<PendingModpackVersionPicker | null>(null)
  const [modalBusy, setModalBusy] = useState(false)
  const generation = useRef(0)

  const reduced = useMotionPreference()
  const { isEn, t } = useI18n()
  const itemVariants = reduced ? reducedVariants : cardItem

  useEffect(() => {
    if (!instances.some((inst) => inst.id === targetId)) {
      setTargetId(instances[0]?.id ?? '')
    }
  }, [instances, targetId])

  useEffect(() => {
    if (!isTauriRuntime()) return
    tauriApi.curseforge
      .hasApiKey()
      .then(setCfHasKey)
      .catch(() => setCfHasKey(false))
    tauriApi.minecraft
      .versions()
      .then((list) => {
        const releases = list.filter((v) => v.type === 'release' && /^\d+(?:\.\d+){1,2}$/.test(v.id))
          .sort((a,b) => Date.parse(a.releaseTime) - Date.parse(b.releaseTime)).map((v) => v.id)
        if (releases.length > 0) setMcVersions(releases)
      })
      .catch(() => {})
  }, [])

  useEffect(() => {
    const current = ++generation.current
    if (source === 'curseforge' && cfHasKey === null) {
      return
    }
    if (source === 'curseforge' && cfHasKey === false) {
      setLoading(false)
      setResults([])
      setTotalHits(0)
      setError('')
      return
    }

    setLoading(true)
    setError('')

    const timer = setTimeout(() => {
      if (!isTauriRuntime()) {
        if (generation.current === current) {
          setError('Ejecuta ViscoSquad en Tauri para consultar el catálogo.')
          setLoading(false)
        }
        return
      }

      const searchFn =
        source === 'curseforge' ? tauriApi.curseforge.search : tauriApi.content.search

      searchFn({
        query,
        projectType,
        version: versionFilter,
        loader: loaderFilter,
        offset,
        limit: PAGE_SIZE,
      })
        .then((res) => {
          if (generation.current === current) {
            setResults(res.hits)
            setTotalHits(res.total_hits)
          }
        })
        .catch((err) => {
          if (generation.current === current) setError(formatError(err))
        })
        .finally(() => {
          if (generation.current === current) setLoading(false)
        })
    }, 260)

    return () => {
      clearTimeout(timer)
      generation.current++
    }
  }, [source, cfHasKey, query, projectType, loaderFilter, versionFilter, offset, retryTick])

  const handleSaveCfKey = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!cfKeyDraft.trim() || savingCfKey) return
    setSavingCfKey(true)
    try {
      await tauriApi.curseforge.saveApiKey(cfKeyDraft.trim())
      setCfKeyDraft('')
      setCfHasKey(true)
      setRetryTick((t) => t + 1)
      onNotify('API Key de CurseForge guardada cifrada en el llavero del sistema.')
    } catch (err) {
      onNotify(formatError(err))
    } finally {
      setSavingCfKey(false)
    }
  }

  const targetInstance = instances.find((i) => i.id === targetId) ?? null
  const targetBusy =
    !!targetId &&
    (installs[targetId]?.status === 'queued' || installs[targetId]?.status === 'installing')

  const handleInstall = async (hit: ModrinthHit) => {
    if (!isTauriRuntime() || installingId) return

    if (hit.project_type === 'modpack') {
      setInstallingId(hit.project_id)
      try {
        const versions =
          source === 'curseforge'
            ? await tauriApi.curseforge.versions(parseCurseForgeId(hit.project_id, 'proyecto'))
            : await tauriApi.content.versions(hit.project_id)
        if (!versions.length) {
          onNotify(`No se encontraron versiones descargables para «${hit.title}».`)
          return
        }
        const preferredVersion =
          versions.find((v) => v.channel === 'release' && v.gameVersions.includes(versionFilter)) ??
          versions.find((v) => v.gameVersions.includes(versionFilter)) ??
          versions.find((v) => v.channel === 'release') ?? versions[0]
        setVersionPicker({
          source,
          hit,
          versions: versions.reverse().sort((a,b) => Date.parse(a.publishedAt) - Date.parse(b.publishedAt)),
          selectedVersionId: preferredVersion.id,
          mcFilter: versionFilter,
          channelFilter: 'both',
        })
      } catch (err) {
        onNotify(`Error obteniendo versiones de «${hit.title}»: ${formatError(err)}`)
      } finally {
        setInstallingId(null)
      }
      return
    }

    if (
      hit.project_type === 'shader' ||
      hit.project_type === 'resourcepack' ||
      hit.project_type === 'datapack' ||
      hit.project_type === 'world'
    ) {
      if (!targetInstance) {
        onNotify('Selecciona primero una instancia en el selector «Instalar en» de la barra superior.')
        return
      }
      if (targetBusy) {
        onNotify('Espera a que termine la instalación actual de esa instancia.')
        return
      }
      setInstallingId(hit.project_id)
      try {
        const res =
          source === 'curseforge'
            ? await tauriApi.curseforge.install({
                projectId: parseCurseForgeId(hit.project_id, 'proyecto'),
                instanceId: targetInstance.id,
                version: targetInstance.version,
                loader: targetInstance.loader,
              })
            : await tauriApi.content.install({
                projectId: hit.project_id,
                instanceId: targetInstance.id,
                version: targetInstance.version,
                loader: targetInstance.loader,
              })
        onNotify(`${hit.title}: ${res.message}`)
      } catch (err) {
        onNotify(`No se pudo instalar ${hit.title}: ${formatError(err)}`)
      } finally {
        setInstallingId(null)
      }
      return
    }

    if (!targetInstance || targetInstance.loader === 'Vanilla') {
      setInstallingId(hit.project_id)
      try {
        const compat =
          source === 'curseforge'
            ? await tauriApi.curseforge.inspect(parseCurseForgeId(hit.project_id, 'proyecto'))
            : await tauriApi.content.inspect(hit.project_id)
        const preferredLoader: ModLoader =
          compat.recommendedLoader ?? compat.supportedLoaders[0] ?? 'Fabric'
        const preferredVersion =
          (targetInstance && compat.gameVersions.includes(targetInstance.version)
            ? targetInstance.version
            : compat.recommendedGameVersion ?? compat.gameVersions[0]) || '1.21.4'

        setModModal({
          source,
          hit,
          compat,
          selectedLoader: preferredLoader,
          selectedVersion: preferredVersion,
          targetVanillaInstance: targetInstance?.loader === 'Vanilla' ? targetInstance : null,
        })
      } catch (err) {
        onNotify(`No se pudo inspeccionar ${hit.title}: ${formatError(err)}`)
      } finally {
        setInstallingId(null)
      }
      return
    }

    if (targetBusy) {
      onNotify('Espera a que termine la instalación de esa instancia.')
      return
    }
    setInstallingId(hit.project_id)
    try {
      const res =
        source === 'curseforge'
          ? await tauriApi.curseforge.install({
              projectId: parseCurseForgeId(hit.project_id, 'proyecto'),
              instanceId: targetInstance.id,
              version: targetInstance.version,
              loader: targetInstance.loader,
            })
          : await tauriApi.content.install({
              projectId: hit.project_id,
              instanceId: targetInstance.id,
              version: targetInstance.version,
              loader: targetInstance.loader,
            })
      onNotify(`${hit.title}: ${res.message}`)
    } catch (err) {
      onNotify(`No se pudo instalar ${hit.title}: ${formatError(err)}`)
    } finally {
      setInstallingId(null)
    }
  }

  const handleConfirmModpackInstall = async () => {
    if (!versionPicker || modalBusy) return
    const { source: src, hit, selectedVersionId } = versionPicker
    setModalBusy(true)
    setVersionPicker(null)
    setInstallingId(hit.project_id)
    onNotify(`Instalando «${hit.title}» y creando su instancia con icono oficial...`)
    try {
      const res =
        src === 'curseforge'
          ? await tauriApi.curseforge.installModpack({
              projectId: parseCurseForgeId(hit.project_id, 'modpack'),
              fileId: parseCurseForgeId(selectedVersionId, 'archivo'),
              javaPath,
            })
          : await tauriApi.content.installModpack({
              projectId: hit.project_id,
              versionId: selectedVersionId,
              javaPath,
            })
      onInstanceCreatedOrUpdated(true)
      onNotify(res.message)
    } catch (err) {
      onNotify(`Error instalando modpack «${hit.title}»: ${formatError(err)}`)
    } finally {
      setModalBusy(false)
      setInstallingId(null)
    }
  }

  const handleUpgradeVanillaAndInstall = async () => {
    if (!modModal || !modModal.targetVanillaInstance || modalBusy) return
    const { source: src, hit, selectedLoader, targetVanillaInstance } = modModal
    setModalBusy(true)
    setModModal(null)
    setInstallingId(hit.project_id)
    onNotify(
      `Instalando ${selectedLoader} en «${targetVanillaInstance.name}» y descargando ${hit.title}...`,
    )
    try {
      const res =
        src === 'curseforge'
          ? await tauriApi.curseforge.upgradeLoaderAndInstallMod({
              instanceId: targetVanillaInstance.id,
              projectId: parseCurseForgeId(hit.project_id, 'mod'),
              targetLoader: selectedLoader,
              javaPath,
            })
          : await tauriApi.content.upgradeLoaderAndInstallMod({
              instanceId: targetVanillaInstance.id,
              projectId: hit.project_id,
              targetLoader: selectedLoader,
              javaPath,
            })
      onInstanceCreatedOrUpdated(false)
      onNotify(
        `${selectedLoader} añadido a «${targetVanillaInstance.name}». ${hit.title}: ${res.message}`,
      )
    } catch (err) {
      onNotify(`Error actualizando instancia: ${formatError(err)}`)
    } finally {
      setModalBusy(false)
      setInstallingId(null)
    }
  }

  const handleCreateCompatibleAndInstall = async () => {
    if (!modModal || modalBusy) return
    const { source: src, hit, selectedLoader, selectedVersion } = modModal
    setModalBusy(true)
    setModModal(null)
    setInstallingId(hit.project_id)
    onNotify(`Creando instancia ${selectedLoader} ${selectedVersion} e instalando ${hit.title}...`)
    try {
      const res =
        src === 'curseforge'
          ? await tauriApi.curseforge.createCompatibleInstanceAndInstallMod({
              projectId: parseCurseForgeId(hit.project_id, 'mod'),
              mcVersion: selectedVersion,
              loader: selectedLoader,
              javaPath,
            })
          : await tauriApi.content.createCompatibleInstanceAndInstallMod({
              projectId: hit.project_id,
              mcVersion: selectedVersion,
              loader: selectedLoader,
              javaPath,
            })
      onInstanceCreatedOrUpdated(true)
      onNotify(res.message)
    } catch (err) {
      onNotify(`Error creando instancia compatible: ${formatError(err)}`)
    } finally {
      setModalBusy(false)
      setInstallingId(null)
    }
  }

  const pickerSearchMatches = versionPicker
    ? versionPicker.versions.filter((v) => {
        const needle = versionPicker.mcFilter.trim().toLowerCase()
        if (!needle) return true
        return (
          v.name.toLowerCase().includes(needle) ||
          v.versionNumber.toLowerCase().includes(needle) ||
          v.gameVersions.some((gv) => gv.toLowerCase().includes(needle)) ||
          v.loaders.some((ld) => ld.toLowerCase().includes(needle))
        )
      })
    : []

  const pickerReleaseCount = pickerSearchMatches.filter((v) => v.channel === 'release').length
  const pickerBetaCount = pickerSearchMatches.filter((v) => v.channel !== 'release').length

  const pickerFilteredVersions = versionPicker
    ? pickerSearchMatches.filter((v) => {
        if (versionPicker.channelFilter === 'release') return v.channel === 'release'
        if (versionPicker.channelFilter === 'beta') return v.channel !== 'release'
        return true
      })
    : []

  const setPickerChannelFilter = (channelFilter: VersionChannelFilter) => {
    setVersionPicker((prev) => {
      if (!prev) return null
      const needle = prev.mcFilter.trim().toLowerCase()
      const matches = prev.versions.filter((v) => {
        const textOk =
          !needle ||
          v.name.toLowerCase().includes(needle) ||
          v.versionNumber.toLowerCase().includes(needle) ||
          v.gameVersions.some((gv) => gv.toLowerCase().includes(needle)) ||
          v.loaders.some((ld) => ld.toLowerCase().includes(needle))
        if (!textOk) return false
        if (channelFilter === 'release') return v.channel === 'release'
        if (channelFilter === 'beta') return v.channel !== 'release'
        return true
      })
      const keepsCurrent = matches.some((v) => v.id === prev.selectedVersionId)
      return {
        ...prev,
        channelFilter,
        selectedVersionId: keepsCurrent ? prev.selectedVersionId : (matches[0]?.id ?? ''),
      }
    })
  }

  return (
    <div className="sk-workspace h-full overflow-y-auto p-6 text-slate-100 select-none">
      <div className="mx-auto max-w-[1220px] space-y-5">
        {/* Encabezado compacto + selector de fuente */}
        <header className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <p className="text-[11px] font-semibold uppercase tracking-[0.12em] text-sky-400">
              {t('Catálogo verificado', 'Verified catalog')}
            </p>
            <h1 className="mt-0.5 text-2xl font-bold tracking-tight text-white">
              {t('Centro de contenido', 'Content Hub')}
            </h1>
            <p className="mt-0.5 text-xs text-slate-400">
              {loading
                ? `${t('Consultando', 'Fetching')} ${source === 'curseforge' ? 'CurseForge' : 'Modrinth'}...`
                : `${totalHits.toLocaleString(isEn ? 'en' : 'es')} ${t('resultados · instalación verificada SHA-512', 'results · SHA-512 verified install')}`}
            </p>
          </div>

          {/* Selector segmentado Modrinth / CurseForge */}
          <div className="inline-flex rounded-xl border border-white/[0.08] bg-[#13161D]/90 p-1 backdrop-blur-xl">
            {(
              [
                { id: 'modrinth', label: 'Modrinth' },
                { id: 'curseforge', label: 'CurseForge' },
              ] as const
            ).map((item) => {
              const active = source === item.id
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    setSource(item.id)
                    setVersionFilter('')
                    setOffset(0)
                  }}
                  className={`relative flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-xs font-semibold transition ${
                    active ? 'text-white' : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {active && (
                    <motion.span
                      layoutId="orbitCatalogSource"
                      transition={reduced ? { duration: 0 } : appleSpring}
                      className="orbit-accent-pill absolute inset-0 rounded-lg"
                    />
                  )}
                  <span className="relative z-10 flex items-center gap-1.5">
                    {item.id === 'modrinth' ? (
                      <ModrinthLogo size={14} />
                    ) : (
                      <CurseForgeLogo size={14} />
                    )}
                    <span>{item.label}</span>
                  </span>
                </button>
              )
            })}
          </div>
        </header>

        {/* Buscador + Barra superior horizontal de filtros */}
        {source === 'curseforge' && cfHasKey === false ? (
          <div className="sk-card mx-auto max-w-lg space-y-4 p-6">
            <div className="flex items-center gap-3">
              <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-sky-500/15 text-sky-400">
                <KeyRound size={20} />
              </span>
              <div>
                <h2 className="text-sm font-semibold text-white">
                  {t('Conectar API Key de CurseForge', 'Connect CurseForge API Key')}
                </h2>
                <p className="text-xs text-slate-400">
                  {t(
                    'Se guarda cifrada en el llavero del sistema.',
                    'Saved encrypted in your system keychain.',
                  )}
                </p>
              </div>
            </div>
            <form onSubmit={handleSaveCfKey} className="space-y-3">
              <input
                type="password"
                required
                value={cfKeyDraft}
                onChange={(e) => setCfKeyDraft(e.target.value)}
                placeholder={t(
                  'Pega tu API Key de CurseForge ($2a$10$...)',
                  'Paste your CurseForge API Key ($2a$10$...)',
                )}
                className="sk-input font-mono text-xs"
              />
              <button
                type="submit"
                disabled={savingCfKey || cfKeyDraft.trim().length < 16}
                className="sk-btn-primary w-full py-2.5"
              >
                {savingCfKey && <Loader2 size={14} className="animate-spin" />}
                <span>{t('Guardar y activar CurseForge', 'Save and enable CurseForge')}</span>
              </button>
            </form>
          </div>
        ) : (
          <>
            <div className="space-y-3">
              {/* Buscador */}
              <div className="relative">
                <Search
                  size={16}
                  className="pointer-events-none absolute left-4 top-3 text-slate-500"
                />
                <input
                  type="text"
                  value={query}
                  onChange={(e) => {
                    setQuery(e.target.value)
                    setOffset(0)
                  }}
                  placeholder={`${t('Buscar en', 'Search')} ${source === 'curseforge' ? 'CurseForge' : 'Modrinth'}...`}
                  className="sk-input bg-[#13161D]/90 py-2.5 pl-11 pr-20"
                />
                {query && (
                  <button
                    type="button"
                    onClick={() => {
                      setQuery('')
                      setOffset(0)
                    }}
                    className="absolute right-3.5 top-2.5 text-xs text-slate-400 hover:text-white"
                  >
                    {t('Limpiar', 'Clear')}
                  </button>
                )}
              </div>

              {/* Barra horizontal de filtros */}
              <div className="flex flex-wrap items-center gap-2 rounded-2xl border border-white/[0.07] bg-[#13161D]/85 p-2.5 backdrop-blur-xl">
                <label className="flex items-center gap-1.5 rounded-full border border-white/[0.08] bg-[#181C25] px-3 py-1.5 text-xs text-slate-400">
                  <span className="font-medium text-slate-500">{t('Tipo:', 'Type:')}</span>
                  <select
                    value={projectType}
                    onChange={(e) => {
                      setProjectType(e.target.value as ContentProjectType)
                      setVersionFilter('')
                      setOffset(0)
                    }}
                    className="bg-transparent font-semibold text-white focus:outline-none"
                  >
                    {CONTENT_TYPES.map((ct) => (
                      <option key={ct.id} value={ct.id} className="bg-[#13161D]">
                        {t(ct.es, ct.en)}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="flex items-center gap-1.5 rounded-full border border-white/[0.08] bg-[#181C25] px-3 py-1.5 text-xs text-slate-400">
                  <span className="font-medium text-slate-500">{t('Cargador:', 'Loader:')}</span>
                  {loaderFilter && <LoaderBadgeIcon loader={loaderFilter} size={12} />}
                  <select
                    value={loaderFilter}
                    onChange={(e) => {
                      setLoaderFilter(e.target.value)
                      setOffset(0)
                    }}
                    className="bg-transparent font-semibold text-white focus:outline-none"
                  >
                    <option value="" className="bg-[#13161D]">
                      {t('Todos', 'All')}
                    </option>
                    {CONTENT_LOADERS.map((ld) => (
                      <option key={ld} value={ld} className="bg-[#13161D]">
                        {ld}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="flex items-center gap-1.5 rounded-full border border-white/[0.08] bg-[#181C25] px-3 py-1.5 text-xs text-slate-400">
                  <span className="font-medium text-slate-500">{t('Versión:', 'Version:')}</span>
                  <select
                    value={versionFilter}
                    onChange={(e) => {
                      setVersionFilter(e.target.value)
                      setOffset(0)
                    }}
                    className="bg-transparent font-semibold text-white focus:outline-none"
                  >
                    <option value="" className="bg-[#13161D]">
                      {t('Cualquiera', 'Any')}
                    </option>
                    {(projectType === 'modpack' ? packs.versions : mcVersions).map((ver) => (
                      <option key={ver} value={ver} className="bg-[#13161D]">
                        {ver}
                      </option>
                    ))}
                    {projectType === 'modpack' && versionFilter && !packs.versions.includes(versionFilter) && (
                      <option hidden value={versionFilter}>{versionFilter}</option>
                    )}
                    {projectType === 'modpack' && packs.loading && <option disabled>{t('Comprobando versiones…', 'Checking versions…')}</option>}
                    {projectType === 'modpack' && packs.failed && <option disabled>{t('Lista incompleta', 'Incomplete list')}</option>}
                  </select>
                </label>

                <div className="ml-auto flex items-center gap-2">
                  {projectType === 'modpack' ? (
                    <span className="inline-flex items-center gap-1.5 rounded-full border border-sky-400/25 bg-sky-500/10 px-3 py-1.5 text-[11px] font-medium text-sky-300">
                      <Sparkles size={12} />
                      <span>{t('Crea instancia automática', 'Auto-creates instance')}</span>
                    </span>
                  ) : (
                    <label className="flex items-center gap-1.5 rounded-full border border-sky-400/25 bg-sky-500/10 px-3 py-1.5 text-xs text-sky-300">
                      <span className="font-medium text-sky-300/80">
                        {t('Instalar en:', 'Install into:')}
                      </span>
                      <select
                        value={targetId}
                        disabled={!!installingId}
                        onChange={(e) => setTargetId(e.target.value)}
                        className="max-w-[200px] bg-transparent font-semibold text-white focus:outline-none"
                      >
                        <option value="" className="bg-[#13161D]">
                          {t('Selecciona instancia', 'Select instance')}
                        </option>
                        {instances.map((inst) => (
                          <option key={inst.id} value={inst.id} className="bg-[#13161D]">
                            {inst.name} ({inst.loader} {inst.version})
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                </div>
              </div>
            </div>

            {/* Cuadrícula limpia de 3 columnas */}
            {loading ? (
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
                {Array.from({ length: 6 }, (_, idx) => (
                  <div
                    key={idx}
                    className={`${
                      projectType === 'modpack' ||
                      projectType === 'shader' ||
                      projectType === 'resourcepack' ||
                      projectType === 'world'
                        ? 'h-64'
                        : 'h-44'
                    } animate-pulse rounded-2xl border border-white/[0.07] bg-[#181C25]`}
                  />
                ))}
              </div>
            ) : error ? (
              <div className="sk-card p-6 text-center">
                <p className="text-xs text-rose-300">{error}</p>
                <button
                  type="button"
                  onClick={() => setRetryTick((tick) => tick + 1)}
                  className="sk-btn-secondary mt-4"
                >
                  {t('Reintentar', 'Retry')}
                </button>
              </div>
            ) : results.length > 0 ? (
              <motion.div
                key={`${source}-${query}-${projectType}-${loaderFilter}-${versionFilter}-${offset}`}
                variants={reduced ? reducedVariants : staggerContainer}
                initial="hidden"
                animate="visible"
                className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3"
              >
                {results.map((hit) => {
                  const isBusy = installingId === hit.project_id
                  const isModpack = hit.project_type === 'modpack'
                  const showBanner =
                    isModpack ||
                    hit.project_type === 'shader' ||
                    hit.project_type === 'resourcepack' ||
                    hit.project_type === 'world'
                  const needsTargetButMissing =
                    !isModpack && hit.project_type !== 'mod' && !targetInstance

                  return (
                    <motion.article
                      key={`${source}-${hit.project_id}`}
                      variants={itemVariants}
                      whileHover={reduced ? undefined : { y: -4 }}
                      transition={appleSpring}
                      className={`sk-card group flex flex-col justify-between overflow-hidden transition-all duration-300 hover:border-sky-400/60 hover:shadow-[0_18px_38px_-14px_rgba(56,189,248,0.3)] ${
                        showBanner ? 'p-0' : 'p-4'
                      }`}
                    >
                      {showBanner ? (
                        <>
                          <ProjectCover
                            project={hit}
                            source={source}
                            heightClass="h-32"
                            showSourceBadge
                            paused={animationsPaused}
                          />

                          <div className="flex flex-1 flex-col justify-between p-4 pt-3">
                            <div className="min-w-0">
                              <h3
                                className="truncate text-[14.5px] font-bold text-white"
                                title={hit.title}
                              >
                                {hit.title}
                              </h3>
                              <p className="mt-0.5 flex items-center gap-1 truncate text-[11px] text-slate-400">
                                <User size={10} className="shrink-0 text-slate-500" />
                                <span className="truncate">{hit.author}</span>
                              </p>
                              <p className="mt-2 line-clamp-2 min-h-[2.25rem] text-[12px] leading-[1.45] text-slate-400">
                                {hit.description}
                              </p>
                            </div>

                            <div className="mt-3.5 flex items-center justify-between border-t border-white/[0.06] pt-3">
                              <span className="flex items-center gap-1.5 font-mono text-[11.5px] font-medium text-slate-400">
                                <Download size={12} className="text-slate-500" />
                                {formatDownloads(hit.downloads)}
                              </span>

                              <button
                                type="button"
                                disabled={!!installingId || needsTargetButMissing}
                                onClick={() => void handleInstall(hit)}
                                className="sk-btn-primary rounded-full px-4 py-1.5 text-[11.5px] active:scale-95"
                              >
                                {isBusy ? (
                                  <Loader2 size={12} className="animate-spin" />
                                ) : (
                                  <Download size={12} />
                                )}
                                <span>
                                  {isBusy ? t('Cargando...', 'Loading...') : t('Instalar', 'Install')}
                                </span>
                              </button>
                            </div>
                          </div>
                        </>
                      ) : (
                        <>
                          <div className="flex items-start gap-3.5">
                            <div className="flex h-14 w-14 shrink-0 items-center justify-center overflow-hidden rounded-2xl border border-white/[0.1] bg-[#0B0D11] shadow-lg shadow-black/45">
                              {safeHttpsIcon(hit.icon_url) ? (
                                <img
                                  src={safeHttpsIcon(hit.icon_url)!}
                                  alt={hit.title}
                                  loading="lazy"
                                  referrerPolicy="no-referrer"
                                  onError={(e) => {
                                    e.currentTarget.style.display = 'none'
                                  }}
                                  className="h-full w-full object-cover"
                                />
                              ) : (
                                <Package size={24} className="text-sky-400" />
                              )}
                            </div>

                            <div className="min-w-0 flex-1">
                              <div className="flex items-center justify-between gap-2">
                                <h3
                                  className="truncate text-[14px] font-semibold text-white"
                                  title={hit.title}
                                >
                                  {hit.title}
                                </h3>
                                <span
                                  className={`shrink-0 ${
                                    source === 'curseforge' ? 'text-[#F16436]' : 'text-sky-400'
                                  }`}
                                >
                                  {source === 'curseforge' ? (
                                    <CurseForgeLogo size={13} />
                                  ) : (
                                    <ModrinthLogo size={13} />
                                  )}
                                </span>
                              </div>
                              <p className="mt-0.5 flex items-center gap-1 truncate text-[11px] text-slate-400">
                                <User size={10} className="shrink-0 text-slate-500" />
                                <span className="truncate">{hit.author}</span>
                              </p>
                              <p className="mt-2 line-clamp-2 min-h-[2.25rem] text-[12px] leading-[1.45] text-slate-400">
                                {hit.description}
                              </p>
                            </div>
                          </div>

                          <div className="mt-4 flex items-center justify-between border-t border-white/[0.06] pt-3">
                            <span className="flex items-center gap-1.5 font-mono text-[11.5px] font-medium text-slate-400">
                              <Download size={12} className="text-slate-500" />
                              {formatDownloads(hit.downloads)}
                            </span>

                            <button
                              type="button"
                              disabled={!!installingId || needsTargetButMissing}
                              onClick={() => void handleInstall(hit)}
                              className="sk-btn-primary rounded-full px-4 py-1.5 text-[11.5px]"
                            >
                              {isBusy ? (
                                <Loader2 size={12} className="animate-spin" />
                              ) : (
                                <Download size={12} />
                              )}
                              <span>
                                {isBusy ? t('Cargando...', 'Loading...') : t('Instalar', 'Install')}
                              </span>
                            </button>
                          </div>
                        </>
                      )}
                    </motion.article>
                  )
                })}
              </motion.div>
            ) : (
              <div className="sk-card flex flex-col items-center justify-center py-16 text-center">
                <Package size={36} className="mb-3 text-slate-600" />
                <p className="text-sm font-semibold text-white">
                  {t('Sin resultados', 'No results')}
                </p>
                <p className="mt-1 text-xs text-slate-400">
                  {t(
                    'Prueba otro término de búsqueda o cambia los filtros superiores.',
                    'Try another search term or adjust the filters above.',
                  )}
                </p>
              </div>
            )}

            {!loading && !error && results.length > 0 && (
              <div className="flex items-center justify-between pt-2">
                <button
                  type="button"
                  disabled={offset === 0}
                  onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}
                  className="sk-btn-secondary"
                >
                  <ChevronLeft size={14} />
                  <span>{t('Anterior', 'Previous')}</span>
                </button>
                <span className="text-xs text-slate-400">
                  {t('Página', 'Page')} {Math.floor(offset / PAGE_SIZE) + 1}
                </span>
                <button
                  type="button"
                  disabled={offset + PAGE_SIZE >= totalHits || offset + PAGE_SIZE > 10_000}
                  onClick={() => setOffset(offset + PAGE_SIZE)}
                  className="sk-btn-secondary"
                >
                  <span>{t('Siguiente', 'Next')}</span>
                  <ChevronRight size={14} />
                </button>
              </div>
            )}
          </>
        )}
      </div>

      {/* Modal selector de versión del Modpack */}
      <AnimatePresence>
        {versionPicker && (
          <Modal
            wide
            title={`${t('Instalar', 'Install')} ${versionPicker.hit.title}`}
            subtitle={`${t('Elige la versión del modpack', 'Choose modpack version')} (${versionPicker.source === 'curseforge' ? 'CurseForge' : 'Modrinth'})`}
            onClose={() => {
              if (!modalBusy) setVersionPicker(null)
            }}
          >
            <div className="space-y-3.5 p-5">
              <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center">
                <div className="relative flex-1">
                  <Search
                    size={14}
                    className="pointer-events-none absolute left-3 top-2.5 text-zinc-500"
                  />
                  <input
                    value={versionPicker.mcFilter}
                    onChange={(e) =>
                      setVersionPicker((prev) =>
                        prev ? { ...prev, mcFilter: e.target.value } : null,
                      )
                    }
                    placeholder={t(
                      'Filtrar por versión de Minecraft (ej. 1.21.4, 1.20.1) o loader...',
                      'Filter by Minecraft version (e.g. 1.21.4, 1.20.1) or loader...',
                    )}
                    className="sk-input py-2 pl-9 text-xs"
                  />
                </div>

                <div
                  role="tablist"
                  aria-label={t('Filtrar versiones por canal', 'Filter versions by channel')}
                  className="inline-flex shrink-0 items-center gap-1 rounded-xl border border-white/[0.08] bg-[#0B0D11] p-1"
                >
                  {(
                    [
                      {
                        id: 'both' as const,
                        label: t('Los 2', 'Both'),
                        count: pickerSearchMatches.length,
                        dot: null,
                      },
                      {
                        id: 'release' as const,
                        label: 'Release',
                        count: pickerReleaseCount,
                        dot: 'bg-emerald-400',
                      },
                      {
                        id: 'beta' as const,
                        label: 'Beta',
                        count: pickerBetaCount,
                        dot: 'bg-amber-400',
                      },
                    ]
                  ).map((opt) => {
                    const active = versionPicker.channelFilter === opt.id
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        role="tab"
                        aria-selected={active}
                        onClick={() => setPickerChannelFilter(opt.id)}
                        className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[11px] font-semibold transition ${
                          active
                            ? 'bg-white text-[#090B0E]'
                            : 'text-zinc-400 hover:bg-white/[0.05] hover:text-white'
                        }`}
                      >
                        {opt.dot && (
                          <span
                            className={`h-1.5 w-1.5 rounded-full ${
                              active ? 'bg-[#090B0E]' : opt.dot
                            }`}
                          />
                        )}
                        <span>{opt.label}</span>
                        <span
                          className={`font-mono text-[10px] ${
                            active ? 'text-[#090B0E]/70' : 'text-zinc-500'
                          }`}
                        >
                          {opt.count}
                        </span>
                      </button>
                    )
                  })}
                </div>
              </div>

              <p className="truncate text-[11px] text-slate-400">
                {t('Más antigua → Más reciente · Selección: ', 'Oldest → Newest · Selected: ')}
                {pickerFilteredVersions.find(v => v.id === versionPicker.selectedVersionId)?.name ?? '—'}
              </p>
              <div className="max-h-72 space-y-1.5 overflow-y-auto pr-1">
                {pickerFilteredVersions.map((ver) => {
                  const selected = versionPicker.selectedVersionId === ver.id
                  return (
                    <button
                      key={ver.id}
                      type="button"
                      onClick={() =>
                        setVersionPicker((prev) =>
                          prev ? { ...prev, selectedVersionId: ver.id } : null,
                        )
                      }
                      className={`flex w-full items-center justify-between gap-3 rounded-xl border px-3.5 py-2.5 text-left transition ${
                        selected
                          ? 'border-white bg-[#181D27] shadow-[0_0_0_1px_rgba(255,255,255,0.16)]'
                          : 'border-white/[0.07] bg-[#0B0D11] hover:border-white/[0.16] hover:bg-[#12161F]'
                      }`}
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <Tag
                            size={12}
                            className={`shrink-0 ${
                              ver.channel === 'release' ? 'text-emerald-400' : 'text-amber-400'
                            }`}
                          />
                          <span className="truncate text-xs font-semibold text-white">
                            {ver.name}
                          </span>
                          <span
                            className={`rounded px-1.5 py-0.5 text-[9px] font-bold uppercase ${
                              ver.channel === 'release'
                                ? 'bg-emerald-500/15 text-emerald-400'
                                : ver.channel === 'beta'
                                  ? 'bg-amber-500/15 text-amber-300'
                                  : 'bg-rose-500/15 text-rose-300'
                            }`}
                          >
                            {ver.channel}
                          </span>
                        </div>
                        <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[10px] text-zinc-400">
                          {ver.gameVersions.slice(0, 4).map((gv) => (
                            <span
                              key={gv}
                              className="rounded border border-white/[0.07] bg-[#12161F] px-1.5 py-0.5 font-mono text-zinc-300"
                            >
                              MC {gv}
                            </span>
                          ))}
                          {ver.loaders.map((ld) => (
                            <span
                              key={ld}
                              className="rounded border border-white/[0.1] bg-white/[0.05] px-1.5 py-0.5 capitalize text-zinc-200"
                            >
                              {ld}
                            </span>
                          ))}
                          {ver.publishedAt && (
                            <span className="text-zinc-500">{formatShortDate(ver.publishedAt)}</span>
                          )}
                        </div>
                      </div>
                      {selected && <Check size={15} className="shrink-0 text-white" />}
                    </button>
                  )
                })}
                {pickerFilteredVersions.length === 0 && (
                  <p className="py-6 text-center text-xs text-zinc-500">
                    {t('Ninguna versión coincide con ese filtro.', 'No versions match that filter.')}
                  </p>
                )}
              </div>

              <footer className="flex items-center justify-end gap-2 border-t border-white/[0.07] pt-4">
                <button
                  type="button"
                  onClick={() => setVersionPicker(null)}
                  className="sk-btn-secondary"
                >
                  {t('Cancelar', 'Cancel')}
                </button>
                <button
                  type="button"
                  disabled={!pickerFilteredVersions.some(v => v.id === versionPicker.selectedVersionId) || modalBusy}
                  onClick={() => void handleConfirmModpackInstall()}
                  className="sk-btn-primary"
                >
                  {modalBusy ? (
                    <Loader2 size={14} className="animate-spin" />
                  ) : (
                    <Download size={14} />
                  )}
                  <span>{t('Instalar versión seleccionada', 'Install selected version')}</span>
                </button>
              </footer>
            </div>
          </Modal>
        )}
      </AnimatePresence>

      {/* Modal inteligente para mods individuales en instancias Vanilla */}
      <AnimatePresence>
        {modModal && (
          <Modal
            title={`${t('Instalar', 'Install')} ${modModal.hit.title}`}
            subtitle={t(
              'Este mod requiere un cargador (Fabric, Forge, NeoForge o Quilt)',
              'This mod requires a mod loader (Fabric, Forge, NeoForge, or Quilt)',
            )}
            onClose={() => {
              if (!modalBusy) setModModal(null)
            }}
          >
            <div className="space-y-4 p-5">
              <p className="text-xs leading-5 text-slate-300">
                {modModal.targetVanillaInstance ? (
                  isEn ? (
                    <>
                      Instance{' '}
                      <strong className="text-white">
                        &ldquo;{modModal.targetVanillaInstance.name}&rdquo;
                      </strong>{' '}
                      is <strong className="text-amber-300">Vanilla</strong>. Choose how you want to
                      install this mod:
                    </>
                  ) : (
                    <>
                      La instancia{' '}
                      <strong className="text-white">«{modModal.targetVanillaInstance.name}»</strong>{' '}
                      es <strong className="text-amber-300">Vanilla</strong>. Elige cómo quieres
                      instalar este mod:
                    </>
                  )
                ) : (
                  t(
                    'Aún no tienes una instancia con cargador seleccionada. Crea una compatible en 1 clic:',
                    'You have no modded instance selected yet. Create a compatible one in 1 click:',
                  )
                )}
              </p>

              {modModal.compat.supportedLoaders.length > 0 && (
                <div>
                  <p className="mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                    {t('Cargador compatible', 'Compatible loader')}
                  </p>
                  <div className="flex flex-wrap gap-1.5">
                    {modModal.compat.supportedLoaders.map((ld) => (
                      <button
                        key={ld}
                        type="button"
                        onClick={() =>
                          setModModal((prev) => (prev ? { ...prev, selectedLoader: ld } : null))
                        }
                        className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-semibold transition ${
                          modModal.selectedLoader === ld
                            ? 'border-[#0EA5E9] bg-sky-500/15 text-white'
                            : 'border-white/[0.08] bg-[#0F1218] text-slate-400 hover:text-white'
                        }`}
                      >
                        <LoaderBadgeIcon loader={ld} size={12} />
                        {ld}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              <div className="space-y-2.5 pt-1">
                {modModal.targetVanillaInstance && (
                  <button
                    type="button"
                    disabled={modalBusy}
                    onClick={() => void handleUpgradeVanillaAndInstall()}
                    className="sk-btn-primary w-full justify-start px-4 py-3 text-left"
                  >
                    <Wrench size={16} className="shrink-0" />
                    <span>
                      <strong className="block text-xs">
                        {t(
                          `Instalar ${modModal.selectedLoader} en «${modModal.targetVanillaInstance.name}»`,
                          `Install ${modModal.selectedLoader} on "${modModal.targetVanillaInstance.name}"`,
                        )}
                      </strong>
                      <small className="block text-[11px] font-normal opacity-70">
                        {t(
                          `Actualiza esta instancia a ${modModal.selectedLoader} e instala el mod en mods/`,
                          `Upgrades this instance to ${modModal.selectedLoader} and installs the mod into mods/`,
                        )}
                      </small>
                    </span>
                  </button>
                )}

                <button
                  type="button"
                  disabled={modalBusy}
                  onClick={() => void handleCreateCompatibleAndInstall()}
                  className="sk-btn-secondary w-full justify-start px-4 py-3 text-left hover:border-sky-400/50"
                >
                  <PlusCircle size={16} className="shrink-0 text-sky-400" />
                  <span>
                    <strong className="block text-xs text-white">
                      {t(
                        `Crear nueva instancia compatible (${modModal.selectedLoader} ${modModal.selectedVersion})`,
                        `Create new compatible instance (${modModal.selectedLoader} ${modModal.selectedVersion})`,
                      )}
                    </strong>
                    <small className="block text-[11px] font-normal text-slate-400">
                      {t(
                        `Crea una instancia nueva lista con ${modModal.selectedLoader} y el mod instalado`,
                        `Creates a fresh instance with ${modModal.selectedLoader} and the mod pre-installed`,
                      )}
                    </small>
                  </span>
                </button>
              </div>

              <div className="flex justify-end pt-1">
                <button
                  type="button"
                  onClick={() => setModModal(null)}
                  className="sk-btn-secondary"
                >
                  {t('Cancelar', 'Cancel')}
                </button>
              </div>
            </div>
          </Modal>
        )}
      </AnimatePresence>
    </div>
  )
}
