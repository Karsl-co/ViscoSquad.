import { Home, Library, Compass, Gauge, Shirt, Image, Globe, Plus, Settings, Terminal, Users } from 'lucide-react'
import type { SidebarProps } from './Sidebar'
import type { TabId } from '../lib/state'
import OrbynLogo from './OrbynLogo'

const navigation = [
  ['dashboard', Home, 'Inicio'],
  ['library', Library, 'Mis instancias'],
  ['content', Compass, 'Explorar contenido'],
  ['performance', Gauge, 'Rendimiento'],
  ['skins', Shirt, 'Personalización'],
  ['screenshots', Image, 'Capturas'],
  ['servers', Globe, 'Servidores'],
] as const

export default function CommunitySidebar(props: SidebarProps) {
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
        props.onSelectInstance(instance.id); props.setActiveTab('dashboard')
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
