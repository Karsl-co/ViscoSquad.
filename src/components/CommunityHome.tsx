import { useEffect, useRef, useState } from 'react'
import { ArrowUp, ArrowUpRight, Box, ChevronDown, ChevronRight, Download, ImagePlus, Loader2, Play, Plus, Square, Volume2, VolumeX } from 'lucide-react'
import type { HeroHomeViewProps } from './HeroHomeView'
import CoverMedia from './CoverMedia'
import InstanceIcon from './InstanceIcon'
import { useCommunityCatalog } from './CommunityCatalog'
import { useI18n } from '../lib/i18n'
import { useMotionPreference } from './Motion'

type HomeProps = HeroHomeViewProps & {
  onRefreshInstances(): Promise<void>
  onChangeBackground(): void
}

export default function CommunityHome(props: HomeProps) {
  const { t } = useI18n()
  const reduced = useMotionPreference()
  const { card, fullCatalog } = useCommunityCatalog(props)
  const hero = useRef<HTMLElement>(null)
  const community = useRef<HTMLDivElement>(null)
  const [muted, setMuted] = useState(true)
  const [visible, setVisible] = useState(true)
  const selected = props.instances.find(i => i.id === props.selectedInstanceId) ?? props.instances[0]
  const running = selected && props.runningIds.includes(selected.id)
  const progress = selected && props.installs[selected.id]
  const launching = selected && props.launchingIds.includes(selected.id)
  const installing = progress?.status === 'installing' || progress?.status === 'queued'
  const background = props.activeHomeBackground
  const hasVideo = (background?.mediaType ?? selected?.coverMediaType) === 'video'
  const action = !selected ? t('Crear instancia', 'Create instance')
    : running ? t('Detener', 'Stop') : selected.installed ? t('Jugar', 'Play') : t('Instalar', 'Install')
  const scroll = (target: HTMLElement | null) => target?.scrollIntoView({behavior: reduced ? 'instant' : 'smooth', block: 'start'})

  useEffect(() => {
    const observer = new IntersectionObserver(([entry]) => setVisible(entry.isIntersecting))
    if (hero.current) observer.observe(hero.current)
    return () => observer.disconnect()
  }, [])
  useEffect(() => { setMuted(true) }, [background?.fileName, selected?.id])

  return <div id="visco-home" className="orbyn-no-scrollbar h-full overflow-y-auto">
    <section ref={hero} className="relative h-full w-full overflow-hidden bg-black" aria-label={t('Inicio','Home')}>
      <CoverMedia instance={selected} globalBackgroundPath={background?.filePath}
        globalBackgroundType={background?.mediaType} paused={props.animationsPaused || !visible}
        muted={muted} kenBurns={false}/>
      <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/55 via-transparent to-black/30"/>
      <div className="visco-bottom absolute bottom-6 left-[100px] right-7 flex items-end justify-between gap-4">
        <div className="flex flex-col items-start gap-2">
        <div className="flex items-center gap-2">
          {hasVideo && <button className="visco-mini" onClick={() => setMuted(v => !v)}
            title={muted ? t('Activar sonido','Unmute') : t('Silenciar','Mute')}
            aria-label={muted ? t('Activar sonido','Unmute') : t('Silenciar','Mute')}>
            {muted ? <VolumeX size={16}/> : <Volume2 size={16}/>}
          </button>}
          <button className="visco-mini" onClick={props.onChangeBackground}
            aria-label={t('Cambiar imagen de inicio','Change home background')}
            title={t('Cambiar imagen de inicio','Change home background')}><ImagePlus size={16}/></button>
          <button className="visco-mini" onClick={() => scroll(community.current)} title={t('Comunidad de la ViscoSquad','ViscoSquad Community')} aria-label={t('Comunidad de la ViscoSquad','ViscoSquad Community')}>
            <span>{t('Ver catálogo', 'View catalog')}</span><ChevronDown size={15}/>
          </button>
        </div>
        {card}
        </div>
        <div className="flex min-w-0 flex-col items-end gap-2">
          {progress && (installing || progress.status === 'error') &&
            <div role="status" className="orbyn-hero-glass max-w-md rounded-xl px-4 py-2 text-xs text-white">
              {progress.error || `${progress.phase} · ${progress.percent}%`}
            </div>}
          <div className="flex w-full min-w-0 items-stretch gap-3">
            {selected && <button className="visco-instance orbyn-hero-glass" onClick={() => props.onOpenInstance(selected)}
              title={t('Abrir instancia y gestionar mods', 'Open instance and manage mods')}>
              <InstanceIcon icon={selected.icon} iconDataUrl={selected.iconDataUrl} size={34} />
              <span className="min-w-0 flex-1">
                <strong className="block truncate text-sm">{selected.name}</strong>
                <span className="block truncate text-[10.5px] font-medium uppercase tracking-wide opacity-70">
                  MC {selected.version} · {selected.loader} · {Number(((selected.memoryMb ?? props.globalMemoryGb * 1024) / 1024).toFixed(1))} GB RAM
                </span>
              </span>
              <ChevronRight size={15} className="shrink-0 opacity-60"/>
            </button>}
            <button className="visco-play" title={action} aria-label={action} disabled={!!launching || installing}
              onClick={() => !selected ? props.onOpenNewInstance() : running ? props.onStop(selected.id)
                : selected.installed ? props.onPlay(selected) : props.onInstall(selected)}>
              {launching || installing ? <><Loader2 className="animate-spin" size={21}/>{installing && `${progress?.percent}%`}</>
                : !selected ? <><Plus size={18}/>{action}</>
                : running ? <Square size={19} fill="currentColor"/> : selected.installed ? <Play size={24} fill="currentColor"/>
                : <><Download size={18}/>{action}</>}
            </button>
          </div>
        </div>
      </div>
    </section>
    <div ref={community} className="visco-community">
      {fullCatalog}
      <section className="community-local">
        <div className="community-section-heading"><h2>{t('Tu biblioteca','Your library')}</h2>
          <button onClick={() => props.onNavigate('library')}>{t('Ver todas','View all')} <ArrowUpRight size={17} /></button></div>
        <div className="community-local-grid">
          {props.instances.slice(0, 3).map(instance => <button key={instance.id} onClick={() => props.onOpenInstance(instance)}>
            <Box size={24} /><span><strong>{instance.name}</strong><small>{instance.version} · {instance.loader}</small></span><ArrowUpRight size={17} />
          </button>)}
          <button onClick={props.onOpenNewInstance}><Plus size={24} /><span><strong>{t('Nueva instancia','New instance')}</strong></span></button>
        </div>
      </section>
      <button className="mt-8 flex items-center gap-2 text-xs" onClick={() => scroll(hero.current)}><ArrowUp size={15}/>{t('Volver al inicio','Back to top')}</button>
    </div>
  </div>
}
