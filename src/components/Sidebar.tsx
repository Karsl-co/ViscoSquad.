import { useMemo, useRef, useState } from 'react'
import { AnimatePresence, LayoutGroup, motion } from 'framer-motion'
import {
  Compass,
  Globe,
  Home,
  Image as ImageIcon,
  LayoutGrid,
  Loader2,
  Plus,
  Rocket,
  Settings,
  Shirt,
  Terminal,
  Users,
  type LucideIcon,
} from 'lucide-react'
import { appleSpring, dockPillVariants } from '../utils/animations'
import { useMotionPreference } from './Motion'
import { getInstanceAccentColor } from './CoverMedia'
import InstanceIcon from './InstanceIcon'
import { LoaderBadgeIcon } from './BrandIcons'
import OrbynLogo from './OrbynLogo'
import { useI18n } from '../lib/i18n'
import type { InstallProgressEvent, Instance } from '../lib/tauri'
import type { TabId } from '../lib/state'

interface NavEntry {
  key: TabId
  labelEs: string
  labelEn: string
  icon: LucideIcon
}

const DOCK_PRIMARY_NAV: NavEntry[] = [
  { key: 'dashboard', labelEs: 'Inicio', labelEn: 'Home', icon: Home },
  { key: 'library', labelEs: 'Biblioteca', labelEn: 'Library', icon: LayoutGrid },
  { key: 'content', labelEs: 'Centro de contenido', labelEn: 'Content Hub', icon: Compass },
  { key: 'performance', labelEs: 'Boost FPS', labelEn: 'FPS Boost', icon: Rocket },
  { key: 'skins', labelEs: 'Skins', labelEn: 'Skins', icon: Shirt },
  { key: 'screenshots', labelEs: 'Capturas', labelEn: 'Screenshots', icon: ImageIcon },
  { key: 'servers', labelEs: 'Servidores', labelEn: 'Servers', icon: Globe },
]

interface HoverPillState {
  top: number
  title: string
  subtitle?: string
  loader?: Instance['loader']
  accent?: string
}

export interface SidebarProps {
  activeTab: TabId
  settingsOpen: boolean
  hasConsoleError: boolean
  isRunning: boolean
  instances: Instance[]
  selectedInstanceId: string | null
  runningIds: string[]
  installs: Record<string, InstallProgressEvent>
  setActiveTab(tab: TabId): void
  onSelectInstance(instanceId: string): void
  onOpenInstance?(instanceId: string): void
  onOpenNewInstance(): void
  onOpenSettings(): void
  onOpenFriends(): void
  onOpenConsole(): void
}

/**
 * Dock Lateral Flotante estilo cristal esmerilado macOS (izquierda):
 * - Navegación principal arriba con indicador activo deslizante (`layoutId`).
 * - Botón `+` para crear/importar instancias.
 * - Lista vertical interactiva de instancias con magnificación (`scale: 1.12`),
 *   resplandor ambiental del color del ícono y píldora flotante elástica a la derecha.
 * - Utilidades (Amigos, Consola, Ajustes) ancladas al fondo.
 */
export default function Sidebar({
  activeTab,
  settingsOpen,
  hasConsoleError,
  isRunning,
  instances,
  selectedInstanceId,
  runningIds,
  installs,
  setActiveTab,
  onSelectInstance,
  onOpenNewInstance,
  onOpenSettings,
  onOpenFriends,
  onOpenConsole,
}: SidebarProps) {
  const reduced = useMotionPreference()
  const { t, isEn } = useI18n()
  const spring = reduced ? { duration: 0 } : appleSpring
  const asideRef = useRef<HTMLElement | null>(null)
  const [hoveredPill, setHoveredPill] = useState<HoverPillState | null>(null)
  const [hoveredInstId, setHoveredInstId] = useState<string | null>(null)

  const sortedInstances = useMemo(
    () =>
      [...instances].sort((a, b) => (b.lastPlayed ?? b.createdAt) - (a.lastPlayed ?? a.createdAt)),
    [instances],
  )

  const showPill = (el: HTMLElement, data: Omit<HoverPillState, 'top'>) => {
    const asideRect = asideRef.current?.getBoundingClientRect()
    const itemRect = el.getBoundingClientRect()
    if (!asideRect) return
    const top = itemRect.top - asideRect.top + itemRect.height / 2
    setHoveredPill({ top, ...data })
  }

  const clearPill = () => {
    setHoveredPill(null)
    setHoveredInstId(null)
  }

  const consoleTone = hasConsoleError ? 'bg-rose-500' : isRunning ? 'orbit-status-dot' : ''

  return (
    <aside
      ref={asideRef}
      aria-label={t('Dock lateral principal', 'Main floating dock')}
      onMouseLeave={clearPill}
      className="orbyn-hero-overlay orbyn-hero-glass absolute bottom-3 left-3 top-3 z-30 flex w-[64px] select-none flex-col items-center rounded-2xl py-3"
    >
      {/* Marca superior minimalista */}
      <motion.button
        type="button"
        whileHover={reduced ? undefined : { scale: 1.1 }}
        whileTap={reduced ? undefined : { scale: 0.94 }}
        transition={spring}
        onClick={() => setActiveTab('dashboard')}
        onMouseEnter={(e) =>
          showPill(e.currentTarget, {
            title: 'Orbyn Launcher',
            subtitle: t('Vista Hero inmersiva', 'Immersive Hero view'),
          })
        }
        onMouseLeave={clearPill}
        aria-label="Orbyn Launcher"
        className="mb-2 flex h-10 w-10 shrink-0 items-center justify-center rounded-xl transition hover:bg-white/[0.08]"
      >
        <OrbynLogo size={24} />
      </motion.button>

      {/* Navegación principal con layoutId compartido */}
      <LayoutGroup id="orbyn-floating-dock-nav">
        <nav className="flex shrink-0 flex-col items-center gap-1">
          {DOCK_PRIMARY_NAV.map((entry) => {
            const active = !settingsOpen && activeTab === entry.key
            const Icon = entry.icon
            const label = isEn ? entry.labelEn : entry.labelEs
            return (
              <motion.button
                key={entry.key}
                type="button"
                whileHover={reduced ? undefined : { scale: 1.12 }}
                whileTap={reduced ? undefined : { scale: 0.94 }}
                transition={spring}
                onClick={() => setActiveTab(entry.key)}
                onMouseEnter={(e) => showPill(e.currentTarget, { title: label })}
                onMouseLeave={clearPill}
                aria-label={label}
                aria-current={active ? 'page' : undefined}
                className={`relative flex h-10 w-10 items-center justify-center rounded-xl transition-colors ${
                  active
                    ? 'text-[#090B0E]'
                    : entry.key === 'performance'
                      ? 'text-emerald-300/85 hover:bg-emerald-500/15 hover:text-emerald-200'
                      : 'text-zinc-400 hover:bg-white/[0.08] hover:text-white'
                }`}
              >
                {active && (
                  <motion.span
                    layoutId="orbynDockActiveIndicator"
                    transition={spring}
                    className="absolute inset-0 rounded-xl bg-white shadow-[0_8px_22px_-6px_rgba(255,255,255,0.65)]"
                  />
                )}
                <Icon size={17} strokeWidth={active ? 2.2 : 1.8} className="relative z-10" />
              </motion.button>
            )
          })}
        </nav>
      </LayoutGroup>

      {/* Separador + botón "+" para crear/importar instancia */}
      <div className="my-2.5 h-px w-7 shrink-0 bg-white/[0.1]" />

      <motion.button
        type="button"
        whileHover={reduced ? undefined : { scale: 1.12 }}
        whileTap={reduced ? undefined : { scale: 0.94 }}
        transition={spring}
        onClick={onOpenNewInstance}
        onMouseEnter={(e) =>
          showPill(e.currentTarget, {
            title: t('Nueva instancia', 'New instance'),
            subtitle: t('Crear o importar modpack', 'Create or import modpack'),
          })
        }
        onMouseLeave={clearPill}
        aria-label={t('Crear nueva instancia', 'Create new instance')}
        className="mb-2 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-dashed border-white/20 bg-white/[0.05] text-zinc-200 transition-colors hover:border-white/45 hover:bg-white/[0.14] hover:text-white active:scale-95"
      >
        <Plus size={16} strokeWidth={2.2} />
      </motion.button>

      {/* Lista vertical de íconos de instancias con magnificación macOS + glow ambiental */}
      <div
        onScroll={clearPill}
        className="orbyn-no-scrollbar flex min-h-0 w-full flex-1 flex-col items-center gap-2 overflow-y-auto px-1 py-1"
      >
        {sortedInstances.map((inst) => {
          const isSelected = inst.id === selectedInstanceId
          const instRunning = runningIds.includes(inst.id)
          const instProg = installs[inst.id]
          const instBusy =
            instProg?.status === 'queued' || instProg?.status === 'installing'
          const accentColor = getInstanceAccentColor(inst)
          const isHovered = hoveredInstId === inst.id

          return (
            <motion.button
              key={inst.id}
              type="button"
              whileHover={reduced ? undefined : { scale: 1.12 }}
              whileTap={reduced ? undefined : { scale: 0.94 }}
              transition={spring}
              onClick={() => {
                onSelectInstance(inst.id)
                if (activeTab !== 'dashboard') setActiveTab('dashboard')
              }}
              onMouseEnter={(e) => {
                setHoveredInstId(inst.id)
                showPill(e.currentTarget, {
                  title: inst.name,
                  subtitle: `MC ${inst.version} • ${inst.loader.toUpperCase()}`,
                  loader: inst.loader,
                  accent: accentColor,
                })
              }}
              onMouseLeave={clearPill}
              aria-label={`${inst.name} (${inst.version} ${inst.loader})`}
              className="relative flex h-10 w-10 shrink-0 items-center justify-center rounded-xl"
            >
              {/* Resplandor ambiental del color del ícono al hacer hover o estar activa */}
              <span
                aria-hidden="true"
                className="pointer-events-none absolute -inset-1 rounded-2xl transition-opacity duration-200"
                style={{
                  background: `radial-gradient(circle, ${accentColor}55 0%, transparent 72%)`,
                  opacity: isHovered ? 0.95 : isSelected ? 0.48 : 0,
                }}
              />

              {/* Indicador lateral blanco estilo macOS para la instancia activa */}
              {isSelected && (
                <motion.span
                  layoutId="orbynActiveInstanceDot"
                  transition={spring}
                  className="absolute -left-[9px] h-5 w-[3px] rounded-r-full bg-white shadow-[0_0_10px_rgba(255,255,255,0.85)]"
                />
              )}

              <span
                className={`relative z-10 flex h-10 w-10 items-center justify-center overflow-hidden rounded-xl border bg-[#0E121B]/90 transition-all ${
                  instRunning
                    ? 'border-emerald-400/80 shadow-[0_0_16px_-4px_rgba(16,185,129,0.75)]'
                    : isSelected
                      ? 'border-white/60 shadow-[0_6px_18px_-6px_rgba(255,255,255,0.4)]'
                      : 'border-white/15 hover:border-white/35'
                }`}
              >
                <InstanceIcon
                  icon={inst.icon}
                  iconDataUrl={inst.iconDataUrl}
                  name={inst.name}
                  size={inst.iconDataUrl ? 40 : 26}
                />
              </span>

              {/* Punto de estado en ejecución o descarga */}
              {instRunning && (
                <span className="orbit-status-dot absolute -bottom-0.5 -right-0.5 z-20 h-2.5 w-2.5 rounded-full border-2 border-[#090B0E] animate-pulse" />
              )}
              {!instRunning && instBusy && (
                <span className="absolute -bottom-0.5 -right-0.5 z-20 flex h-3.5 w-3.5 items-center justify-center rounded-full border border-white/20 bg-[#090B0E]">
                  <Loader2 size={9} className="animate-spin text-sky-400" />
                </span>
              )}
            </motion.button>
          )
        })}
      </div>

      {/* Utilidades inferiores: Amigos, Consola y Ajustes */}
      <div className="mt-2 flex shrink-0 flex-col items-center gap-1 border-t border-white/[0.1] pt-2.5">
        <motion.button
          type="button"
          whileHover={reduced ? undefined : { scale: 1.12 }}
          whileTap={reduced ? undefined : { scale: 0.94 }}
          transition={spring}
          onClick={onOpenFriends}
          onMouseEnter={(e) => showPill(e.currentTarget, { title: t('Amigos', 'Friends') })}
          onMouseLeave={clearPill}
          aria-label={t('Amigos', 'Friends')}
          className="flex h-9 w-9 items-center justify-center rounded-xl text-zinc-400 transition-colors hover:bg-white/[0.08] hover:text-white"
        >
          <Users size={16} strokeWidth={1.8} />
        </motion.button>

        <motion.button
          type="button"
          whileHover={reduced ? undefined : { scale: 1.12 }}
          whileTap={reduced ? undefined : { scale: 0.94 }}
          transition={spring}
          onClick={onOpenConsole}
          onMouseEnter={(e) =>
            showPill(e.currentTarget, { title: t('Consola / Logs', 'Console / Logs') })
          }
          onMouseLeave={clearPill}
          aria-label={t('Consola / Logs', 'Console / Logs')}
          className="relative flex h-9 w-9 items-center justify-center rounded-xl text-zinc-400 transition-colors hover:bg-white/[0.08] hover:text-white"
        >
          <Terminal size={16} strokeWidth={1.8} />
          {consoleTone && (
            <span className={`absolute right-1.5 top-1.5 h-1.5 w-1.5 rounded-full ${consoleTone}`} />
          )}
        </motion.button>

        <motion.button
          type="button"
          whileHover={reduced ? undefined : { scale: 1.12 }}
          whileTap={reduced ? undefined : { scale: 0.94 }}
          transition={spring}
          onClick={onOpenSettings}
          onMouseEnter={(e) => showPill(e.currentTarget, { title: t('Ajustes', 'Settings') })}
          onMouseLeave={clearPill}
          aria-label={t('Ajustes', 'Settings')}
          className={`flex h-9 w-9 items-center justify-center rounded-xl transition-colors ${
            settingsOpen
              ? 'bg-white text-[#090B0E] shadow-[0_6px_18px_-6px_rgba(255,255,255,0.6)]'
              : 'text-zinc-400 hover:bg-white/[0.08] hover:text-white'
          }`}
        >
          <Settings size={16} strokeWidth={1.8} />
        </motion.button>
      </div>

      {/* Píldora flotante animada a la derecha (nunca recortada por el scroll del dock) */}
      <AnimatePresence>
        {hoveredPill && (
          <div
            key={`${hoveredPill.title}-${hoveredPill.subtitle ?? ''}`}
            style={{ top: hoveredPill.top }}
            className="pointer-events-none absolute left-[76px] z-50 -translate-y-1/2"
          >
            <motion.div
              variants={reduced ? undefined : dockPillVariants}
              initial={reduced ? { opacity: 0 } : 'hidden'}
              animate={reduced ? { opacity: 1 } : 'visible'}
              exit={reduced ? { opacity: 0 } : 'exit'}
              className="whitespace-nowrap rounded-xl border border-white/[0.14] bg-[#0B0E15]/92 px-3 py-2 shadow-[0_18px_42px_-12px_rgba(0,0,0,0.9)] backdrop-blur-2xl"
            >
              <div className="flex items-center gap-2">
                {hoveredPill.accent && (
                  <span
                    className="h-2 w-2 shrink-0 rounded-full"
                    style={{
                      backgroundColor: hoveredPill.accent,
                      boxShadow: `0 0 10px ${hoveredPill.accent}`,
                    }}
                  />
                )}
                <span className="text-[12.5px] font-semibold tracking-tight text-white">
                  {hoveredPill.title}
                </span>
              </div>
              {hoveredPill.subtitle && (
                <div className="mt-0.5 flex items-center gap-1.5 font-mono text-[10px] font-medium tracking-wider text-zinc-400">
                  {hoveredPill.loader && <LoaderBadgeIcon loader={hoveredPill.loader} size={10} />}
                  <span>{hoveredPill.subtitle}</span>
                </div>
              )}
            </motion.div>
          </div>
        )}
      </AnimatePresence>
    </aside>
  )
}
