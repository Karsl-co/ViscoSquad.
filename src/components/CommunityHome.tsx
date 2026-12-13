import { ArrowUpRight, Play, Square, Settings, Download, Plus, Box } from 'lucide-react'
import type { HeroHomeViewProps } from './HeroHomeView'
import CoverMedia from './CoverMedia'
import CommunityCatalog from './CommunityCatalog'

export default function CommunityHome(props: HeroHomeViewProps & { onRefreshInstances(): Promise<void> }) {
  const selected = props.instances.find(i => i.id === props.selectedInstanceId) ?? props.instances[0]
  const running = selected && props.runningIds.includes(selected.id)
  const progress = selected && props.installs[selected.id]
  const busy = selected && (props.launchingIds.includes(selected.id) || progress?.status === 'installing' || progress?.status === 'queued')
  return <div className="community-home">
    <div className="community-page-heading">
      <div><p className="community-eyebrow">UN LUGAR. TODOS TUS MUNDOS.</p><h1>Vamos a jugar<span>.</span></h1></div>
      <span className="community-platform"><span className="community-dot live" /> Windows edition</span>
    </div>
    <section className="community-feature">
      <div className="community-feature-art"><CoverMedia instance={selected} paused={props.animationsPaused} /></div>
      <div className="community-feature-content">
        <span className="community-tag">{selected ? 'CONTINÚA TU AVENTURA' : 'TU PRÓXIMA AVENTURA'}</span>
        <h2>{selected?.name ?? 'Un mundo por descubrir.'}</h2>
        <p>{selected ? `Minecraft ${selected.version} / ${selected.loader} / ${(selected.memoryMb ?? props.globalMemoryGb * 1024) / 1024} GB RAM` : 'Elige una instancia de la comunidad o crea tu propio universo.'}</p>
        <div className="community-actions">
          {selected ? <>
            <button className="community-primary" disabled={!!busy}
              onClick={() => running ? props.onStop(selected.id) : selected.installed ? props.onPlay(selected) : props.onInstall(selected)}>
              {running ? <Square size={18} /> : selected.installed ? <Play size={18} /> : <Download size={18} />}
              {busy ? 'Preparando…' : running ? 'Detener juego' : selected.installed ? 'Jugar ahora' : 'Instalar Minecraft'}
            </button>
            <button className="community-secondary" aria-label="Configurar instancia" onClick={() => props.onOpenInstanceSettings(selected, 'general')}><Settings size={18} /></button>
          </> : <button className="community-primary" onClick={props.onOpenNewInstance}><Plus size={18} /> Crear instancia</button>}
        </div>
        {progress && <p role="status">{progress.phase} · {progress.percent}%{progress.error ? ` · ${progress.error}` : ''}</p>}
      </div>
      <span className="community-feature-number">01 / PLAY</span>
    </section>
    <CommunityCatalog instances={props.instances} onRefreshInstances={props.onRefreshInstances} onNotify={props.onNotify} />
    <section className="community-local">
      <div className="community-section-heading"><div><p className="community-eyebrow">HECHAS A TU MEDIDA</p><h2>Tu biblioteca</h2></div>
        <button onClick={() => props.onNavigate('library')}>Ver todas <ArrowUpRight size={17} /></button></div>
      <div className="community-local-grid">
        {props.instances.slice(0, 3).map(instance => <button key={instance.id} onClick={() => props.onOpenInstanceSettings(instance, 'general')}>
          <Box size={24} /><span><strong>{instance.name}</strong><small>{instance.version} · {instance.loader}</small></span><ArrowUpRight size={17} />
        </button>)}
        <button onClick={props.onOpenNewInstance}><Plus size={24} /><span><strong>Algo nuevo</strong><small>Crea tu propia instancia</small></span></button>
      </div>
    </section>
  </div>
}
