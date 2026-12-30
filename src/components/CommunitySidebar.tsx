import { useState } from 'react'
import { ChevronRight, Home, Library, Compass, Gauge, Palette, Shirt, Image, Globe, Plus, Settings, Terminal, Users } from 'lucide-react'
import InstanceIcon from './InstanceIcon'
import { useI18n } from '../lib/i18n'
import type { SidebarProps } from './Sidebar'
import type { TabId } from '../lib/state'
import OrbynLogo from './OrbynLogo'

const navigation = [
  ['dashboard', Home, 'Inicio'],
  ['library', Library, 'Mis instancias'],
  ['content', Compass, 'Explorar contenido'],
  ['performance', Gauge, 'Rendimiento'],
  ['appearance', Palette, 'Apariencia'],
  ['skins', Shirt, 'Personalización'],
  ['screenshots', Image, 'Capturas'],
  ['servers', Globe, 'Servidores'],
] as const

function HomeDock(props: SidebarProps) {
  const [expanded, setExpanded] = useState(false)
  const { t } = useI18n()
  const links = [
    [Home, t('Inicio', 'Home'), () => document.getElementById('visco-home')?.scrollTo({top: 0})],
    [Library, t('Mis instancias', 'Library'), () => props.setActiveTab('library')],
    [Compass, t('Explorar contenido', 'Browse content'), () => props.setActiveTab('content')],
    [Shirt, t('Personalización', 'Skins'), () => props.setActiveTab('skins')],
    [Palette, t('Apariencia', 'Appearance'), () => props.setActiveTab('appearance')],
    [Terminal, t('Consola', 'Console'), props.onOpenConsole],
  ] as const
  if (expanded) return <div onKeyDown={e => { if (e.key === 'Escape') setExpanded(false) }}>
    <button autoFocus className="absolute inset-0 z-[44] bg-black/30" aria-label={t('Cerrar menú','Close menu')} onClick={() => setExpanded(false)} />
    <CommunitySidebar {...props} home={false} setActiveTab={tab => { setExpanded(false); props.setActiveTab(tab) }} />
  </div>
  return <aside className="visco-dock orbyn-hero-glass" aria-label={t('Navegación principal','Main navigation')}>
    <button onClick={() => setExpanded(true)} title={t('Abrir menú','Open menu')} aria-label={t('Abrir menú','Open menu')}><ChevronRight size={15}/></button>
    {links.map(([Icon, label, action], index) => (
      <button key={label} title={label} aria-label={label} aria-current={index === 0 ? 'page' : undefined} onClick={action}>
        <Icon size={17} className={Icon === Terminal && props.hasConsoleError ? 'text-rose-400' : ''}/>
      </button>
    ))}
    <hr className="my-1 w-7 border-white/15"/>
    <button title={t('Nueva instancia','New instance')} aria-label={t('Nueva instancia','New instance')} className="border border-white/15" onClick={props.onOpenNewInstance}><Plus size={16}/></button>
    <div className="orbyn-no-scrollbar flex min-h-0 w-full flex-1 flex-col items-center gap-1 overflow-y-auto py-1">
      {props.instances.map(inst => (
        <button key={inst.id} title={`${inst.name} · ${inst.version}`} aria-label={inst.name}
          aria-pressed={props.selectedInstanceId === inst.id}
          onClick={() => {
            props.onSelectInstance(inst.id)
            document.getElementById('visco-home')?.scrollTo({ top: 0 })
          }}>
          <InstanceIcon icon={inst.icon} iconDataUrl={inst.iconDataUrl} size={33}/>
          {props.runningIds.includes(inst.id) && <span className="absolute right-0 top-0 h-2 w-2 rounded-full bg-emerald-400 ring-2 ring-black"/>}
        </button>
      ))}
    </div>
    <button onClick={props.onOpenSettings} title={t('Ajustes','Settings')} aria-label={t('Ajustes','Settings')}><Settings size={18}/></button>
  </aside>
}

export default function CommunitySidebar(props: SidebarProps & { home?: boolean }) {
  if (props.home) return <HomeDock {...props}/>
  return <aside className="community-sidebar">
    <button className="community-brand" onClick={() => props.setActiveTab('dashboard')}>
      <OrbynLogo size={32} /><span>ViscoSquad<small>COMMUNITY / WINDOWS</small></span>
    </button>
    <p className="community-eyebrow">TU ESPACIO</p>
    <nav aria-label="Navegación principal">
      {navigation.map(([id, Icon, label]) => <button key={id}
        aria-current={props.activeTab === id ? 'page' : undefined}
        onClick={() => props.setActiveTab(id as TabId)}>
        <Icon size={18} /><span>{label}</span>
      </button>)}
    </nav>
    <button className="community-create" onClick={props.onOpenNewInstance}><Plus size={17} /> Nueva instancia local</button>
    <p className="community-eyebrow">ACCESO RÁPIDO</p>
    <div className="community-quick">
      {props.instances.length === 0 && <p>Tus mundos empiezan aquí.</p>}
      {props.instances.map(instance => <button key={instance.id} onClick={() => {
        props.onSelectInstance(instance.id)
        if (props.onOpenInstance) props.onOpenInstance(instance.id)
        else props.setActiveTab('dashboard')
      }} aria-pressed={instance.id === props.selectedInstanceId}>
        <span className={props.runningIds.includes(instance.id) ? 'community-dot live' : 'community-dot'} />
        <span>{instance.name}</span>
      </button>)}
    </div>
    <footer>
      <button onClick={props.onOpenFriends}><Users size={17} /> Amigos</button>
      <button onClick={props.onOpenConsole}><Terminal size={17} /> Consola {props.hasConsoleError && '•'}</button>
      <button onClick={props.onOpenSettings}><Settings size={17} /> Ajustes</button>
    </footer>
  </aside>
}
