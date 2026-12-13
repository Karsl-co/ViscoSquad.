import { useEffect, useState } from 'react'
import { AnimatePresence, motion } from 'framer-motion'
import { open } from '@tauri-apps/plugin-dialog'
import {
  Plus,
  Loader2,
  Search,
  Check,
  ChevronDown,
  ImagePlus,
  X,
} from 'lucide-react'
import { LoaderBadgeIcon } from './BrandIcons'
import Modal from './Modal'
import { MacSwitch, useMotionPreference } from './Motion'
import BlockIcon, { blockIcons } from './BlockIcon'
import { appleSpring, modalVariants, reducedVariants } from '../utils/animations'
import { useI18n } from '../lib/i18n'
import {
  formatError,
  isTauriRuntime,
  tauriApi,
  type Instance,
  type MinecraftVersionEntry,
  type ModLoader,
} from '../lib/tauri'

const LOADER_OPTIONS: ModLoader[] = ['Vanilla', 'Fabric', 'Forge', 'NeoForge', 'Quilt']

interface NewInstanceModalProps {
  onClose(): void
  onCreated(instance: Instance, autoLaunch: boolean): void
}

export default function NewInstanceModal({
  onClose,
  onCreated,
}: NewInstanceModalProps) {
  const [name, setName] = useState('')
  const [icon, setIcon] = useState<string>(blockIcons[0][0])
  const [customIconPath, setCustomIconPath] = useState<string | null>(null)
  const [showIconPicker, setShowIconPicker] = useState(false)
  const [versions, setVersions] = useState<MinecraftVersionEntry[]>([])
  const [loadingVersions, setLoadingVersions] = useState(true)
  const [selectedVersion, setSelectedVersion] = useState('')
  const [versionMenuOpen, setVersionMenuOpen] = useState(false)
  const [versionSearch, setVersionSearch] = useState('')
  const [showSnapshots, setShowSnapshots] = useState(false)
  const [loader, setLoader] = useState<ModLoader>('Vanilla')
  const [customLoaderVersion, setCustomLoaderVersion] = useState('')
  const [launchAfter, setLaunchAfter] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState('')

  const reduced = useMotionPreference()
  const { t } = useI18n()

  useEffect(() => {
    let live = true
    if (!isTauriRuntime()) {
      setLoadingVersions(false)
      setError(
        t(
          'Ejecuta ViscoSquad en Tauri para consultar las versiones de Mojang.',
          'Run ViscoSquad in Tauri to fetch Mojang versions.',
        ),
      )
      return
    }

    setLoadingVersions(true)
    tauriApi.minecraft
      .versions()
      .then((list) => {
        if (!live) return
        setVersions(list)
        const latestRelease = list.find((v) => v.type === 'release')
        if (latestRelease) setSelectedVersion(latestRelease.id)
      })
      .catch((err) => {
        if (live) setError(formatError(err))
      })
      .finally(() => {
        if (live) setLoadingVersions(false)
      })

    return () => {
      live = false
    }
  }, [t])

  const pickCustomImage = async () => {
    if (!isTauriRuntime()) return
    try {
      const selected = await open({
        multiple: false,
        title: t(
          'Elegir imagen de instancia (.png, .jpg, .webp)',
          'Choose instance image (.png, .jpg, .webp)',
        ),
        filters: [{ name: t('Imagen', 'Image'), extensions: ['png', 'jpg', 'jpeg', 'webp'] }],
      })
      if (typeof selected === 'string') {
        setCustomIconPath(selected)
        setShowIconPicker(false)
      }
    } catch (err) {
      setError(formatError(err))
    }
  }

  const filteredVersions = versions.filter(
    (v) =>
      (showSnapshots || v.type === 'release') &&
      v.id.toLowerCase().includes(versionSearch.toLowerCase()),
  )

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault()
    if (!selectedVersion || submitting) return
    setSubmitting(true)
    setError('')

    try {
      const created = await tauriApi.instances.create({
        name: name.trim(),
        icon,
        customIconPath,
        version: selectedVersion,
        loader,
        loaderVersion:
          loader !== 'Vanilla' && customLoaderVersion.trim()
            ? customLoaderVersion.trim()
            : null,
      })

      onCreated(created, launchAfter)
      onClose()
    } catch (err) {
      setError(formatError(err))
      setSubmitting(false)
    }
  }

  const customFileName = customIconPath ? customIconPath.split(/[\\/]/).pop() : null

  return (
    <Modal
      wide
      title={t('Nueva instancia', 'New instance')}
      subtitle={t(
        'Configura tu mundo con descarga paralela verificada en Rust',
        'Set up your world with SHA-verified parallel Rust downloads',
      )}
      onClose={() => {
        if (!submitting) onClose()
      }}
    >
      <form onSubmit={handleSubmit} className="p-6">
        {error && (
          <div
            role="alert"
            className="mb-4 rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-300"
          >
            {error}
          </div>
        )}

        <fieldset disabled={submitting} className="flex flex-col gap-5 sm:flex-row">
          {/* Selector de icono o imagen PNG */}
          <div className="relative shrink-0">
            <p className="mb-2 text-xs font-semibold text-slate-200">{t('Icono', 'Icon')}</p>
            <button
              type="button"
              onClick={() => setShowIconPicker((prev) => !prev)}
              aria-label={t('Elegir icono o imagen PNG', 'Choose icon or PNG image')}
              className="flex h-24 w-24 flex-col items-center justify-center rounded-2xl border border-white/[0.09] bg-[#181C25] p-2 transition hover:border-[#0EA5E9]"
            >
              {customFileName ? (
                <>
                  <ImagePlus size={26} className="text-sky-400" />
                  <span className="mt-1.5 w-full truncate text-center text-[10px] text-slate-300">
                    {customFileName}
                  </span>
                </>
              ) : (
                <BlockIcon icon={icon} size={62} />
              )}
            </button>

            {customIconPath && (
              <button
                type="button"
                onClick={() => setCustomIconPath(null)}
                title={t('Volver a bloque 3D', 'Back to 3D block')}
                className="mt-1.5 flex w-24 items-center justify-center gap-1 rounded-lg border border-white/[0.08] bg-[#0F1218] py-1 text-[10px] text-slate-400 hover:text-white"
              >
                <X size={10} /> {t('Quitar PNG', 'Remove PNG')}
              </button>
            )}

            <AnimatePresence>
              {showIconPicker && (
                <motion.div
                  variants={reduced ? reducedVariants : modalVariants}
                  initial="hidden"
                  animate="visible"
                  exit="exit"
                  className="absolute left-0 top-28 z-30 w-56 rounded-2xl border border-white/[0.09] bg-[#13161D]/95 p-2.5 shadow-2xl backdrop-blur-2xl"
                >
                  <p className="mb-1.5 px-1 text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                    {t('Bloques 3D', '3D Blocks')}
                  </p>
                  <div className="grid grid-cols-4 gap-1.5">
                    {blockIcons.map(([key, label]) => (
                      <button
                        key={key}
                        type="button"
                        title={label}
                        onClick={() => {
                          setIcon(key)
                          setCustomIconPath(null)
                          setShowIconPicker(false)
                        }}
                        className={`flex h-11 w-11 items-center justify-center rounded-xl border transition ${
                          !customIconPath && icon === key
                            ? 'border-[#0EA5E9] bg-sky-500/15'
                            : 'border-transparent hover:bg-white/[0.06]'
                        }`}
                      >
                        <BlockIcon icon={key} size={30} />
                      </button>
                    ))}
                  </div>
                  <div className="my-2 h-px bg-white/[0.07]" />
                  <button
                    type="button"
                    onClick={() => void pickCustomImage()}
                    className="flex w-full items-center justify-center gap-1.5 rounded-xl border border-dashed border-white/[0.14] bg-[#0F1218] py-2 text-xs font-medium text-slate-200 transition hover:border-[#0EA5E9] hover:text-white"
                  >
                    <ImagePlus size={14} className="text-sky-400" />
                    <span>{t('Subir imagen (.png / .jpg)', 'Upload image (.png / .jpg)')}</span>
                  </button>
                </motion.div>
              )}
            </AnimatePresence>
          </div>

          {/* Formulario derecho */}
          <div className="min-w-0 flex-1 space-y-4">
            <div>
              <label className="mb-1.5 block text-xs font-semibold text-slate-200">
                {t('Nombre de la instancia', 'Instance name')}
              </label>
              <input
                autoFocus
                maxLength={80}
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={t(
                  'Introduce un nombre o deja vacío para automático',
                  'Enter a name or leave blank for auto',
                )}
                className="sk-input"
              />
            </div>

            <div className="relative">
              <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-semibold text-slate-200">
                  {t('Versión de Minecraft', 'Minecraft version')}
                </span>
                <div className="flex items-center gap-2 text-[11px] text-slate-400">
                  <span>{t('Snapshots e históricas', 'Snapshots & older')}</span>
                  <MacSwitch
                    label={t('Mostrar snapshots e históricas', 'Show snapshots & older')}
                    checked={showSnapshots}
                    onChange={(next) => {
                      setShowSnapshots(next)
                      if (!next) {
                        const current = versions.find((v) => v.id === selectedVersion)
                        if (current && current.type !== 'release') {
                          const latest = versions.find((v) => v.type === 'release')
                          setSelectedVersion(latest?.id ?? '')
                        }
                      }
                    }}
                  />
                </div>
              </div>

              <button
                type="button"
                disabled={loadingVersions}
                onClick={() => setVersionMenuOpen((prev) => !prev)}
                className="sk-input flex items-center justify-between text-left"
              >
                <span className={selectedVersion ? 'text-white' : 'text-slate-500'}>
                  {loadingVersions
                    ? t('Cargando versiones de Mojang...', 'Loading Mojang versions...')
                    : selectedVersion || t('Seleccionar versión de Minecraft', 'Select Minecraft version')}
                </span>
                <ChevronDown size={15} className="text-slate-400" />
              </button>

              <AnimatePresence>
                {versionMenuOpen && (
                  <motion.div
                    variants={reduced ? reducedVariants : modalVariants}
                    initial="hidden"
                    animate="visible"
                    exit="exit"
                    className="absolute left-0 right-0 top-full z-30 mt-1.5 overflow-hidden rounded-2xl border border-white/[0.09] bg-[#13161D]/95 p-2 shadow-2xl backdrop-blur-2xl"
                  >
                    <div className="relative mb-2">
                      <Search
                        size={14}
                        className="pointer-events-none absolute left-3 top-2.5 text-slate-500"
                      />
                      <input
                        autoFocus
                        value={versionSearch}
                        onChange={(e) => setVersionSearch(e.target.value)}
                        placeholder={t('Buscar versión...', 'Search version...')}
                        className="w-full rounded-xl border border-white/[0.08] bg-[#0B0D11] py-1.5 pl-8 pr-3 text-xs text-white placeholder-slate-500 focus:border-[#0EA5E9] focus:outline-none"
                      />
                    </div>
                    <div className="max-h-44 space-y-0.5 overflow-y-auto">
                      {filteredVersions.slice(0, 120).map((entry) => (
                        <button
                          key={entry.id}
                          type="button"
                          onClick={() => {
                            setSelectedVersion(entry.id)
                            setVersionMenuOpen(false)
                          }}
                          className={`flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-xs transition ${
                            selectedVersion === entry.id
                              ? 'bg-sky-500/20 text-white'
                              : 'text-slate-300 hover:bg-white/[0.06]'
                          }`}
                        >
                          <span className="font-medium">{entry.id}</span>
                          <span className="flex items-center gap-2">
                            <small className="text-[10px] text-slate-500">{entry.type}</small>
                            {selectedVersion === entry.id && (
                              <Check size={13} className="text-sky-400" />
                            )}
                          </span>
                        </button>
                      ))}
                      {filteredVersions.length === 0 && (
                        <p className="p-3 text-center text-xs text-slate-500">
                          {t('No se encontraron versiones.', 'No versions found.')}
                        </p>
                      )}
                    </div>
                  </motion.div>
                )}
              </AnimatePresence>
            </div>

            {/* Selector segmentado para el cargador */}
            <div>
              <p className="mb-2 text-xs font-semibold text-slate-200">
                {t('Cargador de mods', 'Mod loader')}
              </p>
              <div className="grid grid-cols-5 gap-1 rounded-xl border border-white/[0.08] bg-[#0F1218] p-1">
                {LOADER_OPTIONS.map((id) => {
                  const active = loader === id
                  return (
                    <button
                      key={id}
                      type="button"
                      onClick={() => {
                        setLoader(id)
                        setCustomLoaderVersion('')
                      }}
                      className={`relative flex items-center justify-center gap-1 rounded-lg py-2 text-[11.5px] font-medium transition ${
                        active ? 'text-white' : 'text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      {active && (
                        <motion.span
                          layoutId="newInstanceLoaderSeg"
                          transition={reduced ? { duration: 0 } : appleSpring}
                          className="orbit-accent-pill absolute inset-0 rounded-lg"
                        />
                      )}
                      <span className="relative z-10 flex items-center gap-1">
                        {!active && <LoaderBadgeIcon loader={id} size={12} />}
                        <span>{id}</span>
                      </span>
                    </button>
                  )
                })}
              </div>

              <AnimatePresence>
                {loader !== 'Vanilla' && (
                  <motion.div
                    initial={{ opacity: 0, height: 0 }}
                    animate={{ opacity: 1, height: 'auto' }}
                    exit={{ opacity: 0, height: 0 }}
                    transition={reduced ? { duration: 0 } : appleSpring}
                    className="overflow-hidden"
                  >
                    <div className="mt-3">
                      <label className="mb-1 block text-[11px] font-medium text-slate-400">
                        {t(`Versión de ${loader} (opcional)`, `${loader} version (optional)`)}
                      </label>
                      <input
                        value={customLoaderVersion}
                        onChange={(e) => setCustomLoaderVersion(e.target.value)}
                        placeholder={t(
                          'Última recomendada automáticamente',
                          'Latest recommended automatically',
                        )}
                        maxLength={80}
                        className="sk-input py-2 text-xs"
                      />
                    </div>
                  </motion.div>
                )}
              </AnimatePresence>
            </div>
          </div>
        </fieldset>

        <footer className="mt-7 flex flex-wrap items-center justify-between gap-4 border-t border-white/[0.07] pt-4">
          <div className="flex items-center gap-2.5 text-xs text-slate-300">
            <MacSwitch
              label={t('Iniciar tras instalar', 'Launch after install')}
              checked={launchAfter}
              onChange={setLaunchAfter}
              disabled={submitting}
            />
            <span>{t('Iniciar tras instalar', 'Launch after install')}</span>
          </div>

          <div className="flex items-center gap-2.5">
            <button
              type="button"
              disabled={submitting}
              onClick={onClose}
              className="sk-btn-secondary"
            >
              {t('Cancelar', 'Cancel')}
            </button>
            <button
              type="submit"
              disabled={!selectedVersion || submitting}
              className="sk-btn-primary px-5"
            >
              {submitting ? (
                <Loader2 size={14} className="animate-spin" />
              ) : (
                <Plus size={14} />
              )}
              <span>
                {submitting ? t('Creando...', 'Creating...') : t('Crear instancia', 'Create instance')}
              </span>
            </button>
          </div>
        </footer>
      </form>
    </Modal>
  )
}
