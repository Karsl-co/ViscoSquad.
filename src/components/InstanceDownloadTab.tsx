import { useEffect, useMemo, useRef, useState } from 'react'
import { AnimatePresence, motion } from 'framer-motion'
import {
  Blocks,
  Check,
  ChevronLeft,
  ChevronRight,
  Database,
  Download,
  Image as ImageIcon,
  KeyRound,
  Layers,
  LayoutGrid,
  List,
  Loader2,
  Package,
  PlusCircle,
  Search,
  Sparkles,
  Tag,
  User,
  Wrench,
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
  type Instance,
  type ModLoader,
  type ModrinthHit,
  type ModrinthProjectCompatibility,
  type ProjectVersionOption,
} from '../lib/tauri'

const PAGE_SIZE = 12

type CatalogSource = 'modrinth' | 'curseforge'
type DownloadCategory = 'mod' | 'resourcepack' | 'shader' | 'datapack' | 'modpack'
type VersionChannelFilter = 'both' | 'release' | 'beta'

const CATEGORIES = [
  { id: 'mod' as const, es: 'Mods', en: 'Mods', Icon: Blocks },
  { id: 'resourcepack' as const, es: 'Texturas', en: 'Resource Packs', Icon: ImageIcon },
  { id: 'shader' as const, es: 'Shaders', en: 'Shaders', Icon: Sparkles },
  { id: 'datapack' as const, es: 'Data packs', en: 'Data Packs', Icon: Database },
  { id: 'modpack' as const, es: 'Modpacks', en: 'Modpacks', Icon: Layers },
]

interface PendingModResolution {
  source: CatalogSource
  hit: ModrinthHit
  compat: ModrinthProjectCompatibility
  selectedLoader: ModLoader
  selectedVersion: string
  targetVanillaInstance: Instance
}

interface PendingModpackVersionPicker {
  source: CatalogSource
  hit: ModrinthHit
  versions: ProjectVersionOption[]
  selectedVersionId: string
  mcFilter: string
  channelFilter: VersionChannelFilter
}

export interface InstanceDownloadTabProps {
  instance: Instance
  locked: boolean
  javaPath: string
  animationsPaused?: boolean
  onInstalled(): void
  onInstanceChanged(): void
  onModpackCreated(created: Instance): void
  onNotify(message: string): void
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

export default function InstanceDownloadTab({
  instance,
  locked,
  javaPath,
  animationsPaused = false,
  onInstalled,
  onInstanceChanged,
  onModpackCreated,
  onNotify,
}: InstanceDownloadTabProps) {
  const { isEn, t } = useI18n()
  const reduced = useMotionPreference()
  const itemVariants = reduced ? reducedVariants : cardItem

  const [source, setSource] = useState<CatalogSource>('modrinth')
  const [cfHasKey, setCfHasKey] = useState<boolean | null>(null)
  const [cfKeyDraft, setCfKeyDraft] = useState('')
  const [savingCfKey, setSavingCfKey] = useState(false)

  const [category, setCategory] = useState<DownloadCategory>('mod')
  const [query, setQuery] = useState('')
  const [offset, setOffset] = useState(0)
  const [results, setResults] = useState<ModrinthHit[]>([])
  const [totalHits, setTotalHits] = useState(0)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [retryTick, setRetryTick] = useState(0)
  const [viewMode, setViewMode] = useState<'list' | 'grid'>('list')
  const [installingId, setInstallingId] = useState<string | null>(null)

  const [modModal, setModModal] = useState<PendingModResolution | null>(null)
  const [versionPicker, setVersionPicker] = useState<PendingModpackVersionPicker | null>(null)
  const [modalBusy, setModalBusy] = useState(false)
  const generation = useRef(0)

  const searchLoader = category === 'mod' && instance.loader !== 'Vanilla' ? instance.loader : ''
  const searchVersion = category === 'modpack' ? '' : instance.version
  const activeCategory = useMemo(
    () => CATEGORIES.find((c) => c.id === category) ?? CATEGORIES[0],
    [category],
  )

  useEffect(() => {
    if (!isTauriRuntime()) return
    tauriApi.curseforge
      .hasApiKey()
      .then(setCfHasKey)
      .catch(() => setCfHasKey(false))
  }, [])

  useEffect(() => {
    const current = ++generation.current
    if (source === 'curseforge' && cfHasKey === null) return
    if (source === 'curseforge' && cfHasKey === false) {
      setLoading(false)
      setResults([])
      setTotalHits(0)
      setError('')
      return
    }

    setLoading(true)
    setError('')

    const timer = window.setTimeout(() => {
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
        projectType: category,
        version: searchVersion,
        loader: searchLoader,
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
      window.clearTimeout(timer)
      generation.current++
    }
  }, [source, cfHasKey, category, query, offset, retryTick, searchVersion, searchLoader])

  const handleSaveCfKey = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!cfKeyDraft.trim() || savingCfKey) return
    setSavingCfKey(true)
    try {
      await tauriApi.curseforge.saveApiKey(cfKeyDraft.trim())
      setCfKeyDraft('')
      setCfHasKey(true)
      setRetryTick((tick) => tick + 1)
      onNotify(
        t(
          'API Key de CurseForge guardada cifrada en el llavero del sistema.',
          'CurseForge API Key saved encrypted in the system keychain.',
        ),
      )
    } catch (err) {
      onNotify(formatError(err))
    } finally {
      setSavingCfKey(false)
    }
  }

  const handleInstall = async (hit: ModrinthHit) => {
    if (!isTauriRuntime() || installingId) return
    if (locked) {
      onNotify(
        t(
          'Espera a que termine la instalación de la instancia para añadir contenido.',
          'Wait for the instance installation to finish before adding content.',
        ),
      )
      return
    }

    if (hit.project_type === 'modpack') {
      setInstallingId(hit.project_id)
      try {
        const versions =
          source === 'curseforge'
            ? await tauriApi.curseforge.versions(parseCurseForgeId(hit.project_id, 'proyecto'))
            : await tauriApi.content.versions(hit.project_id)
        if (!versions.length) {
          onNotify(
            t(
              `No se encontraron versiones descargables para «${hit.title}».`,
              `No downloadable versions found for "${hit.title}".`,
            ),
          )
          return
        }
        const preferredVersion =
          versions.find(
            (v) => v.channel === 'release' && v.gameVersions.includes(instance.version),
          ) ??
          versions.find((v) => v.gameVersions.includes(instance.version)) ??
          versions.find((v) => v.channel === 'release') ??
          versions[0]
        setVersionPicker({
          source,
          hit,
          versions: versions.reverse().sort((a,b) => Date.parse(a.publishedAt) - Date.parse(b.publishedAt)),
          selectedVersionId: preferredVersion.id,
          mcFilter: '',
          channelFilter: 'both',
        })
      } catch (err) {
        onNotify(
          `${t('Error obteniendo versiones de', 'Error fetching versions for')} «${hit.title}»: ${formatError(err)}`,
        )
      } finally {
        setInstallingId(null)
      }
      return
    }

    if (hit.project_type === 'mod' && instance.loader === 'Vanilla') {
      setInstallingId(hit.project_id)
      try {
        const compat =
          source === 'curseforge'
            ? await tauriApi.curseforge.inspect(parseCurseForgeId(hit.project_id, 'proyecto'))
            : await tauriApi.content.inspect(hit.project_id)
        const preferredLoader: ModLoader =
          compat.recommendedLoader ?? compat.supportedLoaders[0] ?? 'Fabric'
        const preferredVersion =
          (compat.gameVersions.includes(instance.version)
            ? instance.version
            : (compat.recommendedGameVersion ?? compat.gameVersions[0])) || instance.version
        setModModal({
          source,
          hit,
          compat,
          selectedLoader: preferredLoader,
          selectedVersion: preferredVersion,
          targetVanillaInstance: instance,
        })
      } catch (err) {
        onNotify(
          `${t('No se pudo inspeccionar', 'Could not inspect')} ${hit.title}: ${formatError(err)}`,
        )
      } finally {
        setInstallingId(null)
      }
      return
    }

    setInstallingId(hit.project_id)
    try {
      const res =
        source === 'curseforge'
          ? await tauriApi.curseforge.install({
              projectId: parseCurseForgeId(hit.project_id, 'proyecto'),
              instanceId: instance.id,
              version: instance.version,
              loader: instance.loader,
            })
          : await tauriApi.content.install({
              projectId: hit.project_id,
              instanceId: instance.id,
              version: instance.version,
              loader: instance.loader,
            })
      onNotify(`${hit.title}: ${res.message}`)
      onInstalled()
    } catch (err) {
      onNotify(
        `${t('No se pudo instalar', 'Could not install')} ${hit.title}: ${formatError(err)}`,
      )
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
    onNotify(
      t(
        `Instalando «${hit.title}» y creando su instancia con icono oficial...`,
        `Installing "${hit.title}" and creating its instance with the official icon...`,
      ),
    )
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
      onNotify(res.message)
      onModpackCreated(res.instance)
    } catch (err) {
      onNotify(
        `${t('Error instalando modpack', 'Error installing modpack')} «${hit.title}»: ${formatError(err)}`,
      )
    } finally {
      setModalBusy(false)
      setInstallingId(null)
    }
  }

  const handleUpgradeVanillaAndInstall = async () => {
    if (!modModal || modalBusy) return
    const { source: src, hit, selectedLoader, targetVanillaInstance } = modModal
    setModalBusy(true)
    setModModal(null)
    setInstallingId(hit.project_id)
    onNotify(
      t(
        `Instalando ${selectedLoader} en «${targetVanillaInstance.name}» y descargando ${hit.title}...`,
        `Installing ${selectedLoader} on "${targetVanillaInstance.name}" and downloading ${hit.title}...`,
      ),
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
      onInstanceChanged()
      onInstalled()
      onNotify(
        `${selectedLoader} ${t('añadido a', 'added to')} «${targetVanillaInstance.name}». ${hit.title}: ${res.message}`,
      )
    } catch (err) {
      onNotify(`${t('Error actualizando instancia', 'Error updating instance')}: ${formatError(err)}`)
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
    onNotify(
      t(
        `Creando instancia ${selectedLoader} ${selectedVersion} e instalando ${hit.title}...`,
        `Creating ${selectedLoader} ${selectedVersion} instance and installing ${hit.title}...`,
      ),
    )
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
      onNotify(res.message)
      onModpackCreated(res.instance)
    } catch (err) {
      onNotify(`${t('Error creando instancia compatible', 'Error creating compatible instance')}: ${formatError(err)}`)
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

  const renderInstallButton = (hit: ModrinthHit) => {
    const isBusy = installingId === hit.project_id
    return (
      <button
        type="button"
        disabled={!!installingId || locked}
        onClick={() => void handleInstall(hit)}
        className="sk-btn-primary rounded-full px-4 py-1.5 text-[11.5px] active:scale-95 disabled:opacity-50"
      >
        {isBusy ? <Loader2 size={12} className="animate-spin" /> : <Download size={12} />}
        <span>{isBusy ? t('Cargando...', 'Loading...') : t('Instalar', 'Install')}</span>
      </button>
    )
  }

  return (
    <div className="space-y-4">
      {/* Categorías + chip de compatibilidad */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div
          role="tablist"
          aria-label={t('Categorías de contenido', 'Content categories')}
          className="flex flex-wrap items-center gap-2"
        >
          {CATEGORIES.map((ct) => {
            const active = category === ct.id
            return (
              <button
                key={ct.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => {
                  setCategory(ct.id)
                  setOffset(0)
                }}
                className={`relative inline-flex items-center gap-1.5 rounded-full border px-3.5 py-1.5 text-xs font-semibold transition ${
                  active
                    ? 'border-transparent text-white'
                    : 'border-white/[0.08] bg-[#13161D]/85 text-slate-400 hover:border-white/20 hover:text-white'
                }`}
              >
                {active && (
                  <motion.span
                    layoutId="instanceDownloadCategory"
                    transition={reduced ? { duration: 0 } : appleSpring}
                    className="orbit-accent-pill absolute inset-0 rounded-full"
                  />
                )}
                <span className="relative z-10 flex items-center gap-1.5">
                  <ct.Icon size={13} />
                  <span>{t(ct.es, ct.en)}</span>
                </span>
              </button>
            )
          })}
        </div>

        <span className="inline-flex items-center gap-1.5 rounded-full border border-white/[0.08] bg-[#0F1218] px-3 py-1.5 text-[11px] text-slate-400">
          <span>{searchVersion ? t('Compatible con', 'Compatible with') : t('Todas las versiones', 'All versions')}</span>
          <strong className="font-mono text-slate-200">Minecraft {searchVersion}</strong>
          {category === 'mod' && instance.loader !== 'Vanilla' && (
            <>
              <span className="text-slate-600">·</span>
              <LoaderBadgeIcon loader={instance.loader} size={11} />
              <strong className="text-slate-200">{instance.loader}</strong>
            </>
          )}
        </span>
      </div>

      {category === 'modpack' && (
        <div className="flex items-start gap-2.5 rounded-xl border border-sky-400/20 bg-sky-500/[0.07] px-3.5 py-2.5 text-[11.5px] leading-relaxed text-sky-200/90">
          <Layers size={14} className="mt-0.5 shrink-0 text-sky-300" />
          <span>
            {t(
              'Los modpacks crean una nueva instancia independiente con su propio Minecraft, cargador y mods. Al instalarlo te llevaremos a su página.',
              'Modpacks create a new standalone instance with its own Minecraft, loader, and mods. After installing we will take you to its page.',
            )}
          </span>
        </div>
      )}

      {category === 'mod' && instance.loader === 'Vanilla' && (
        <div className="flex items-start gap-2.5 rounded-xl border border-amber-400/20 bg-amber-500/[0.07] px-3.5 py-2.5 text-[11.5px] leading-relaxed text-amber-200/90">
          <Wrench size={14} className="mt-0.5 shrink-0 text-amber-300" />
          <span>
            {t(
              'Esta instancia es Vanilla. Al instalar un mod te ofreceremos activar Fabric, Forge, NeoForge o Quilt en ella o crear una instancia compatible nueva.',
              'This instance is Vanilla. When installing a mod we will offer to enable Fabric, Forge, NeoForge, or Quilt on it or create a new compatible instance.',
            )}
          </span>
        </div>
      )}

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
          {/* Buscador + fuente + vista */}
          <div className="flex flex-col gap-2.5 lg:flex-row lg:items-center">
            <div className="relative flex-1">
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
                placeholder={`${t('Buscar', 'Search')} ${t(activeCategory.es.toLowerCase(), activeCategory.en.toLowerCase())} ${t('en', 'on')} ${source === 'curseforge' ? 'CurseForge' : 'Modrinth'}...`}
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

            <div className="flex flex-wrap items-center gap-2">
              <div className="inline-flex rounded-xl border border-white/[0.08] bg-[#13161D]/90 p-1 backdrop-blur-xl">
                {(
                  [
                    { id: 'modrinth' as const, label: 'Modrinth' },
                    { id: 'curseforge' as const, label: 'CurseForge' },
                  ] as const
                ).map((item) => {
                  const active = source === item.id
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => {
                        setSource(item.id)
                        setOffset(0)
                      }}
                      className={`relative flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                        active ? 'text-white' : 'text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      {active && (
                        <motion.span
                          layoutId="instanceDownloadSource"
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

              <div className="inline-flex rounded-xl border border-white/[0.08] bg-[#13161D]/90 p-1 backdrop-blur-xl">
                <button
                  type="button"
                  onClick={() => setViewMode('list')}
                  title={t('Vista en lista', 'List view')}
                  aria-pressed={viewMode === 'list'}
                  className={`rounded-lg px-2.5 py-1.5 transition ${
                    viewMode === 'list'
                      ? 'orbit-accent-soft orbit-accent-text'
                      : 'text-slate-500 hover:text-slate-200'
                  }`}
                >
                  <List size={14} />
                </button>
                <button
                  type="button"
                  onClick={() => setViewMode('grid')}
                  title={t('Vista en cuadrícula', 'Grid view')}
                  aria-pressed={viewMode === 'grid'}
                  className={`rounded-lg px-2.5 py-1.5 transition ${
                    viewMode === 'grid'
                      ? 'orbit-accent-soft orbit-accent-text'
                      : 'text-slate-500 hover:text-slate-200'
                  }`}
                >
                  <LayoutGrid size={14} />
                </button>
              </div>
            </div>
          </div>

          {/* Contador de resultados */}
          <div className="flex items-center justify-between text-[11px] text-slate-400">
            <span>
              {loading
                ? `${t('Consultando', 'Fetching')} ${source === 'curseforge' ? 'CurseForge' : 'Modrinth'}...`
                : `${totalHits.toLocaleString(isEn ? 'en' : 'es')} ${t('resultados para', 'results for')} ${t(activeCategory.es, activeCategory.en)} · Minecraft ${searchVersion}`}
            </span>
            {locked && (
              <span className="inline-flex items-center gap-1.5 text-amber-300">
                <Loader2 size={11} className="animate-spin" />
                {t('Instalando la instancia...', 'Installing the instance...')}
              </span>
            )}
          </div>

          {/* Resultados */}
          {loading ? (
            viewMode === 'list' ? (
              <div className="sk-card space-y-3 p-4">
                {Array.from({ length: 6 }, (_, idx) => (
                  <div key={idx} className="flex animate-pulse items-center gap-4">
                    <div className="h-[68px] w-[68px] shrink-0 rounded-xl bg-[#181C25]" />
                    <div className="flex-1 space-y-2">
                      <div className="h-3.5 w-1/3 rounded bg-[#181C25]" />
                      <div className="h-3 w-1/5 rounded bg-[#181C25]" />
                      <div className="h-3 w-4/5 rounded bg-[#181C25]" />
                    </div>
                    <div className="h-8 w-24 rounded-full bg-[#181C25]" />
                  </div>
                ))}
              </div>
            ) : (
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
                {Array.from({ length: 6 }, (_, idx) => (
                  <div
                    key={idx}
                    className="h-60 animate-pulse rounded-2xl border border-white/[0.07] bg-[#181C25]"
                  />
                ))}
              </div>
            )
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
          ) : results.length === 0 ? (
            <div className="sk-card flex flex-col items-center justify-center py-16 text-center">
              <Package size={36} className="mb-3 text-slate-600" />
              <p className="text-sm font-semibold text-white">
                {t('Sin resultados', 'No results')}
              </p>
              <p className="mt-1 max-w-sm text-xs text-slate-400">
                {t(
                  `No hay ${activeCategory.es.toLowerCase()} compatibles con Minecraft ${instance.version}${category === 'mod' && instance.loader !== 'Vanilla' ? ` y ${instance.loader}` : ''} para esa búsqueda.`,
                  `No ${activeCategory.en.toLowerCase()} compatible with Minecraft ${instance.version}${category === 'mod' && instance.loader !== 'Vanilla' ? ` and ${instance.loader}` : ''} found for that search.`,
                )}
              </p>
            </div>
          ) : viewMode === 'list' ? (
            <div className="sk-card overflow-hidden">
              <div className="divide-y divide-white/[0.06]">
                {results.map((hit) => {
                  const icon = safeHttpsIcon(hit.icon_url)
                  return (
                    <article
                      key={`${source}-${hit.project_id}`}
                      className="group flex flex-col gap-3 p-3.5 transition hover:bg-white/[0.025] sm:flex-row sm:items-center sm:gap-4"
                    >
                      <div className="relative flex h-[68px] w-[68px] shrink-0 items-center justify-center overflow-hidden rounded-xl border border-white/[0.1] bg-[#0B0D11] shadow-lg shadow-black/30">
                        {icon ? (
                          <img
                            src={icon}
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
                        <div className="flex items-center gap-2">
                          <h3
                            className="truncate text-sm font-bold text-white"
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
                              <CurseForgeLogo size={12} />
                            ) : (
                              <ModrinthLogo size={12} />
                            )}
                          </span>
                        </div>
                        <p className="mt-0.5 flex items-center gap-1 truncate text-[11px] text-slate-400">
                          <User size={10} className="shrink-0 text-slate-500" />
                          <span className="truncate">{hit.author}</span>
                        </p>
                        <p className="mt-1.5 line-clamp-2 text-xs leading-[1.45] text-slate-400">
                          {hit.description}
                        </p>
                      </div>

                      <div className="flex shrink-0 items-center justify-between gap-4 sm:flex-col sm:items-end sm:gap-2">
                        <span className="flex items-center gap-1.5 font-mono text-[11.5px] font-medium text-slate-400">
                          <Download size={12} className="text-slate-500" />
                          {formatDownloads(hit.downloads)}
                        </span>
                        {renderInstallButton(hit)}
                      </div>
                    </article>
                  )
                })}
              </div>
            </div>
          ) : (
            <motion.div
              key={`${source}-${category}-${query}-${offset}`}
              variants={reduced ? reducedVariants : staggerContainer}
              initial="hidden"
              animate="visible"
              className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3"
            >
              {results.map((hit) => (
                <motion.article
                  key={`${source}-${hit.project_id}`}
                  variants={itemVariants}
                  whileHover={reduced ? undefined : { y: -4 }}
                  transition={appleSpring}
                  className="sk-card group flex flex-col justify-between overflow-hidden p-0 transition-all duration-300 hover:border-sky-400/60 hover:shadow-[0_18px_38px_-14px_rgba(56,189,248,0.3)]"
                >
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
                      {renderInstallButton(hit)}
                    </div>
                  </div>
                </motion.article>
              ))}
            </motion.div>
          )}

          {!loading && !error && results.length > 0 && (
            <div className="flex items-center justify-between pt-1">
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
              <p className="rounded-xl border border-sky-400/20 bg-sky-500/[0.07] px-3.5 py-2.5 text-[11.5px] leading-relaxed text-sky-200/90">
                {t(
                  'El modpack se instalará como una nueva instancia independiente. Tu instancia actual no se modificará.',
                  'The modpack will be installed as a new standalone instance. Your current instance will not be modified.',
                )}
              </p>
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

      {/* Modal para mods en instancias Vanilla */}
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
                {isEn ? (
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
