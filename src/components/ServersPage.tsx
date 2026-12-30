import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { AnimatePresence, motion } from 'framer-motion'
import { openUrl } from '@tauri-apps/plugin-opener'
import {
  ArrowUpDown,
  Check,
  Copy,
  ExternalLink,
  Heart,
  Play,
  Plus,
  RefreshCw,
  Search,
  Server,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react'
import { appleSpring } from '../utils/animations'
import { useMotionPreference } from './Motion'
import { useI18n } from '../lib/i18n'
import {
  formatError,
  isTauriRuntime,
  tauriApi,
  type Instance,
  type ServerStatus,
} from '../lib/tauri'
import type { SavedServer } from '../lib/state'

interface RecommendedServer {
  id: string
  rank: number
  name: string
  address: string
  versions: string
  tags: string[]
  accent: string
  access: 'No Premium' | 'Premium'
}

const RECOMMENDED_SERVERS: RecommendedServer[] = [
  {
    id: 'rec-universocraft',
    rank: 1,
    name: 'UniversoCraft',
    address: 'mc.universocraft.com',
    versions: '1.8.9 - 1.21.4',
    tags: ['Bedwars', 'SkyWars', 'Survival', 'Practice'],
    accent: 'from-sky-500/20 via-indigo-500/10 to-transparent',
    access: 'No Premium',
  },
  {
    id: 'rec-minelatino',
    rank: 2,
    name: 'MineLatino Network',
    address: 'jugar.minelatino.net',
    versions: '1.8 - 26.3',
    tags: ['Survival', 'Bedwars', 'Skyblock', 'Practice'],
    accent: 'from-amber-500/20 via-orange-500/10 to-transparent',
    access: 'No Premium',
  },
  {
    id: 'rec-supercraft',
    rank: 3,
    name: 'Supercraft',
    address: '40s.supercraft.es',
    versions: '1.8 - 26.3',
    tags: ['Survival', 'Skyblock', 'BoxPvP', 'Anarquía'],
    accent: 'from-emerald-500/20 via-teal-500/10 to-transparent',
    access: 'No Premium',
  },
  {
    id: 'rec-hylexmc',
    rank: 4,
    name: 'HylexMC',
    address: 'play.hylexmc.net',
    versions: '1.8 - 1.21.4',
    tags: ['Bedwars', 'SkyWars', 'Practice', 'Survival'],
    accent: 'from-indigo-500/20 via-sky-500/10 to-transparent',
    access: 'No Premium',
  },
  {
    id: 'rec-hycraft',
    rank: 5,
    name: 'HyCraft Network',
    address: 'mc.hycraft.us',
    versions: '1.8.9 - 1.21.4',
    tags: ['Bedwars', 'Practice', 'Skyblock', 'Survival'],
    accent: 'from-violet-500/20 via-fuchsia-500/10 to-transparent',
    access: 'No Premium',
  },
  {
    id: 'rec-nauticmc',
    rank: 6,
    name: 'NauticMC',
    address: 'play.nauticmc.net',
    versions: '1.8 - 1.21.4',
    tags: ['Survival', 'BoxPvP', 'Skyblock', 'OneBlock'],
    accent: 'from-cyan-500/20 via-teal-500/10 to-transparent',
    access: 'No Premium',
  },
  {
    id: 'rec-srolemine',
    rank: 7,
    name: 'SurvivalRolemine',
    address: 'mc.srolemine.com',
    versions: '1.8 - 26.3',
    tags: ['Survival', 'Bedwars', 'BoxPvP', 'Prison'],
    accent: 'from-rose-500/20 via-amber-500/10 to-transparent',
    access: 'No Premium',
  },
  {
    id: 'rec-zonecraft',
    rank: 8,
    name: 'ZoneCraft',
    address: 'play.zonecraft.es',
    versions: '1.8 - 1.21.4',
    tags: ['Survival', 'Skyblock', 'BoxPvP', 'Creativo'],
    accent: 'from-blue-500/20 via-sky-500/10 to-transparent',
    access: 'No Premium',
  },
  {
    id: 'rec-librecraft',
    rank: 9,
    name: 'LibreCraft',
    address: 'mc.librecraft.com',
    versions: '1.8 - 1.21.4',
    tags: ['Bedwars', 'SkyWars', 'Survival', 'Prison'],
    accent: 'from-cyan-500/20 via-blue-500/10 to-transparent',
    access: 'No Premium',
  },
  {
    id: 'rec-volatik',
    rank: 10,
    name: 'Volatik',
    address: 'volatik.net',
    versions: '1.8 - 1.21.4',
    tags: ['BoxPvP', 'Survival', 'Skyblock', 'Practice'],
    accent: 'from-purple-500/20 via-violet-500/10 to-transparent',
    access: 'No Premium',
  },
  {
    id: 'rec-ederus',
    rank: 11,
    name: 'Ederus Network',
    address: 'mc.ederus.com',
    versions: '1.8 - 26.2',
    tags: ['OneBlock', 'Survival', 'RPG', 'Practice'],
    accent: 'from-lime-500/20 via-emerald-500/10 to-transparent',
    access: 'No Premium',
  },
  {
    id: 'rec-survivaldub',
    rank: 12,
    name: 'SurvivalDub',
    address: 'mc.survivaldub.com',
    versions: '1.8 - 1.21.4',
    tags: ['Survival', 'SkyWars', 'Bedwars', 'Prison'],
    accent: 'from-orange-500/20 via-amber-500/10 to-transparent',
    access: 'No Premium',
  },
  {
    id: 'rec-magmamc',
    rank: 13,
    name: 'MagmaMC',
    address: 'magmamc.us',
    versions: '1.8 - 1.21.4',
    tags: ['BoxPvP', 'Survival', 'Bedwars', 'Skyblock'],
    accent: 'from-red-500/20 via-orange-500/10 to-transparent',
    access: 'No Premium',
  },
  {
    id: 'rec-minemora',
    rank: 14,
    name: 'MineMora',
    address: 'mc.minemora.net',
    versions: '1.8 - 1.21.4',
    tags: ['Bedwars', 'SkyWars', 'Survival', 'Practice'],
    accent: 'from-pink-500/20 via-rose-500/10 to-transparent',
    access: 'No Premium',
  },
  {
    id: 'rec-minelandia',
    rank: 15,
    name: 'Minelandia',
    address: 'minelandia.es',
    versions: '1.8 - 1.21.4',
    tags: ['Survival', 'OneBlock', 'Skyblock', 'BoxPvP'],
    accent: 'from-emerald-500/20 via-lime-500/10 to-transparent',
    access: 'No Premium',
  },
  {
    id: 'rec-latingamers',
    rank: 16,
    name: 'LatinGamers',
    address: 'mc.latingamers.mx',
    versions: '1.8 - 1.21.4',
    tags: ['Survival', 'Bedwars', 'SkyWars', 'Practice'],
    accent: 'from-green-500/20 via-emerald-500/10 to-transparent',
    access: 'No Premium',
  },
  {
    id: 'rec-tiamat',
    rank: 17,
    name: 'Tiamat Network',
    address: 'play.tiamatmc.net',
    versions: '1.8 - 26.3',
    tags: ['Skyblock', 'Survival', 'RPG'],
    accent: 'from-teal-500/20 via-cyan-500/10 to-transparent',
    access: 'No Premium',
  },
  {
    id: 'rec-mushmc',
    rank: 18,
    name: 'MushMC',
    address: 'jogar.mush.com.br',
    versions: '1.8 - 1.21.4',
    tags: ['Bedwars', 'SkyWars', 'Practice'],
    accent: 'from-rose-500/20 via-pink-500/10 to-transparent',
    access: 'No Premium',
  },
  {
    id: 'rec-pikanetwork',
    rank: 19,
    name: 'PikaNetwork',
    address: 'play.pika-network.net',
    versions: '1.8 - 1.21.4',
    tags: ['Bedwars', 'Skyblock', 'Practice', 'Prison'],
    accent: 'from-yellow-500/20 via-amber-500/10 to-transparent',
    access: 'No Premium',
  },
  {
    id: 'rec-jartex',
    rank: 20,
    name: 'JartexNetwork',
    address: 'play.jartexnetwork.com',
    versions: '1.8 - 1.21.4',
    tags: ['Bedwars', 'Skyblock', 'Prison', 'Practice'],
    accent: 'from-amber-500/20 via-red-500/10 to-transparent',
    access: 'No Premium',
  },
  {
    id: 'rec-mineberry',
    rank: 21,
    name: 'MineBerry',
    address: 'mc.mineberry.org',
    versions: '1.8 - 1.21.4',
    tags: ['Bedwars', 'Survival', 'Skyblock', 'BoxPvP'],
    accent: 'from-fuchsia-500/20 via-purple-500/10 to-transparent',
    access: 'No Premium',
  },
  {
    id: 'rec-dexland',
    rank: 22,
    name: 'Dexland',
    address: 'mc.dexland.org',
    versions: '1.8 - 1.21.4',
    tags: ['Bedwars', 'Survival', 'SkyWars', 'Practice'],
    accent: 'from-sky-500/20 via-cyan-500/10 to-transparent',
    access: 'No Premium',
  },
  {
    id: 'rec-extremecraft',
    rank: 23,
    name: 'ExtremeCraft',
    address: 'play.extremecraft.net',
    versions: '1.8 - 1.21.4',
    tags: ['Survival', 'Skyblock', 'Prison', 'Bedwars'],
    accent: 'from-orange-500/20 via-rose-500/10 to-transparent',
    access: 'No Premium',
  },
  {
    id: 'rec-applemc',
    rank: 24,
    name: 'AppleMC',
    address: 'play.applemc.fun',
    versions: '1.16 - 1.21.4',
    tags: ['Survival', 'OneBlock', 'Skyblock', 'BoxPvP'],
    accent: 'from-red-500/20 via-rose-500/10 to-transparent',
    access: 'No Premium',
  },
  {
    id: 'rec-fakepixel',
    rank: 25,
    name: 'Fakepixel',
    address: 'mc.fakepixel.fun',
    versions: '1.8 - 1.21.4',
    tags: ['Skyblock', 'Bedwars', 'RPG', 'Practice'],
    accent: 'from-amber-500/20 via-yellow-500/10 to-transparent',
    access: 'No Premium',
  },
  {
    id: 'rec-gamster',
    rank: 26,
    name: 'Gamster',
    address: 'mc.gamster.org',
    versions: '1.8 - 1.21.4',
    tags: ['Bedwars', 'Survival', 'Skyblock', 'Practice'],
    accent: 'from-indigo-500/20 via-violet-500/10 to-transparent',
    access: 'No Premium',
  },
  {
    id: 'rec-twerion',
    rank: 27,
    name: 'Twerion',
    address: 'twerion.net',
    versions: '1.8.9 - 26.3',
    tags: ['Bedwars', 'Skyblock', 'Survival', 'BoxPvP'],
    accent: 'from-amber-500/20 via-orange-500/10 to-transparent',
    access: 'No Premium',
  },
  {
    id: 'rec-coralmc',
    rank: 28,
    name: 'CoralMC',
    address: 'play.coralmc.it',
    versions: '1.8 - 1.21.4',
    tags: ['Bedwars', 'Practice', 'Survival', 'Prison'],
    accent: 'from-cyan-500/20 via-sky-500/10 to-transparent',
    access: 'No Premium',
  },
  {
    id: 'rec-mineland',
    rank: 29,
    name: 'Mineland Network',
    address: 'play.mineland.net',
    versions: '1.8 - 1.21.4',
    tags: ['Survival', 'Bedwars', 'Creativo', 'Skyblock'],
    accent: 'from-emerald-500/20 via-green-500/10 to-transparent',
    access: 'No Premium',
  },
  {
    id: 'rec-megaplanet',
    rank: 30,
    name: 'MegaPlanet',
    address: 'mc.megaplanet.net',
    versions: '1.8 - 1.21.4',
    tags: ['Survival', 'SkyWars', 'Skyblock', 'Creativo'],
    accent: 'from-blue-500/20 via-indigo-500/10 to-transparent',
    access: 'No Premium',
  },
  {
    id: 'rec-hypixel',
    rank: 31,
    name: 'Hypixel Network',
    address: 'mc.hypixel.net',
    versions: '1.8.9 - 1.21.4',
    tags: ['Bedwars', 'Skyblock', 'Practice', 'SkyWars'],
    accent: 'from-yellow-500/20 via-amber-500/10 to-transparent',
    access: 'Premium',
  },
  {
    id: 'rec-minehut',
    rank: 32,
    name: 'Minehut',
    address: 'mc.minehut.com',
    versions: '1.16 - 1.21.4',
    tags: ['Survival', 'BoxPvP', 'OneBlock', 'RPG'],
    accent: 'from-sky-500/20 via-blue-500/10 to-transparent',
    access: 'Premium',
  },
  {
    id: 'rec-opblocks',
    rank: 33,
    name: 'OPBlocks',
    address: 'hub.opblocks.com',
    versions: '1.16 - 1.21.4',
    tags: ['Prison', 'Skyblock', 'Survival'],
    accent: 'from-pink-500/20 via-fuchsia-500/10 to-transparent',
    access: 'Premium',
  },
  {
    id: 'rec-complex',
    rank: 34,
    name: 'Complex Gaming',
    address: 'hub.mc-complex.com',
    versions: '1.16 - 1.21.4',
    tags: ['Survival', 'Skyblock', 'Prison', 'RPG'],
    accent: 'from-violet-500/20 via-purple-500/10 to-transparent',
    access: 'Premium',
  },
  {
    id: 'rec-minemen',
    rank: 35,
    name: 'Minemen Club',
    address: 'na.minemen.club',
    versions: '1.8.9 - 1.21.4',
    tags: ['Practice', 'Bedwars', 'SkyWars'],
    accent: 'from-red-500/20 via-rose-500/10 to-transparent',
    access: 'Premium',
  },
  {
    id: 'rec-manacube',
    rank: 36,
    name: 'ManaCube',
    address: 'play.manacube.com',
    versions: '1.16 - 1.21.4',
    tags: ['Survival', 'Skyblock', 'OneBlock', 'Prison'],
    accent: 'from-cyan-500/20 via-indigo-500/10 to-transparent',
    access: 'Premium',
  },
  {
    id: 'rec-wynncraft',
    rank: 37,
    name: 'Wynncraft RPG',
    address: 'play.wynncraft.com',
    versions: '1.20 - 1.21.4',
    tags: ['RPG', 'Survival'],
    accent: 'from-emerald-500/20 via-amber-500/10 to-transparent',
    access: 'Premium',
  },
  {
    id: 'rec-hoplite',
    rank: 38,
    name: 'Hoplite Battle Royale',
    address: 'play.hoplite.gg',
    versions: '1.20 - 1.21.4',
    tags: ['Practice', 'Survival'],
    accent: 'from-amber-500/20 via-red-500/10 to-transparent',
    access: 'Premium',
  },
  {
    id: 'rec-cubecraft',
    rank: 39,
    name: 'CubeCraft Games',
    address: 'play.cubecraft.net',
    versions: '1.19 - 1.21.4',
    tags: ['Bedwars', 'SkyWars', 'Skyblock', 'Practice'],
    accent: 'from-blue-500/20 via-cyan-500/10 to-transparent',
    access: 'Premium',
  },
  {
    id: 'rec-mccisland',
    rank: 40,
    name: 'MCC Island',
    address: 'play.mccisland.net',
    versions: '1.20 - 1.21.4',
    tags: ['Practice', 'SkyWars', 'RPG'],
    accent: 'from-fuchsia-500/20 via-pink-500/10 to-transparent',
    access: 'Premium',
  },
]

const MODE_FILTERS = [
  'Todos',
  'Survival',
  'Bedwars',
  'Skyblock',
  'BoxPvP',
  'Practice',
  'OneBlock',
  'Prison',
  'RPG',
] as const
const SERVERS_TOP_URL = 'https://www.40servidoresmc.es/'

type SortKey = 'rank' | 'players' | 'latency'
type AccessFilter = 'all' | 'No Premium' | 'Premium'

function normalizeAddr(addr: string): string {
  return addr.trim().toLowerCase()
}

function formatPlayers(count: number): string {
  return Intl.NumberFormat('es').format(count)
}

function ServerIconTile({
  name,
  favicon,
  accent,
}: {
  name: string
  favicon?: string | null
  accent?: string
}) {
  const [broken, setBroken] = useState(false)
  const initials = name
    .split(/\s+/)
    .slice(0, 2)
    .map((w) => w[0] ?? '')
    .join('')
    .toUpperCase()

  if (favicon && !broken) {
    return (
      <img
        src={favicon}
        alt={name}
        onError={() => setBroken(true)}
        className="pixelated h-12 w-12 shrink-0 rounded-xl border border-white/[0.12] bg-[#0B0D11] object-cover shadow-md"
      />
    )
  }

  return (
    <div
      className={`flex h-12 w-12 shrink-0 items-center justify-center rounded-xl border border-white/[0.1] bg-gradient-to-br ${accent ?? 'from-white/[0.08] to-transparent'} bg-[#0B0D11] font-mono text-sm font-bold text-white`}
    >
      {initials || 'MC'}
    </div>
  )
}

interface ServersPageProps {
  servers: SavedServer[]
  instances?: Instance[]
  selectedInstanceId?: string | null
  runningIds?: string[]
  onSelectInstance?(instanceId: string): void
  onChange(servers: SavedServer[]): void
  onJoinServer?(address: string, name: string, instanceId?: string): void
  onNotify(message: string): void
}

export default function ServersPage({
  servers,
  instances = [],
  selectedInstanceId = null,
  runningIds = [],
  onSelectInstance,
  onChange,
  onJoinServer,
  onNotify,
}: ServersPageProps) {
  const reduced = useMotionPreference()
  const { isEn, t } = useI18n()
  const [name, setName] = useState('')
  const [address, setAddress] = useState('')
  const [modeInput, setModeInput] = useState('')
  const [versionInput, setVersionInput] = useState('')
  const [addOpen, setAddOpen] = useState(false)
  const [searchQuery, setSearchQuery] = useState('')
  const [selectedTag, setSelectedTag] = useState<(typeof MODE_FILTERS)[number]>('Todos')
  const [accessFilter, setAccessFilter] = useState<AccessFilter>('all')
  const [sortBy, setSortBy] = useState<SortKey>('rank')
  const [mobilePane, setMobilePane] = useState<'recommended' | 'yours'>('recommended')
  const [copiedAddr, setCopiedAddr] = useState<string | null>(null)
  const [statuses, setStatuses] = useState<Record<string, ServerStatus>>({})
  const [refreshing, setRefreshing] = useState(false)

  const installedInstances = useMemo(
    () => instances.filter((inst) => inst.installed),
    [instances],
  )
  const activeJoinInstance = useMemo(() => {
    if (installedInstances.length === 0) return null
    return (
      installedInstances.find((i) => i.id === selectedInstanceId) ?? installedInstances[0]
    )
  }, [installedInstances, selectedInstanceId])

  const mountedRef = useRef(true)
  const pingSeqRef = useRef(0)
  const serversRef = useRef(servers)
  serversRef.current = servers
  const onChangeRef = useRef(onChange)
  onChangeRef.current = onChange

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const pingAll = useCallback(async () => {
    if (!isTauriRuntime()) return
    const seq = ++pingSeqRef.current
    setRefreshing(true)
    const detectedVersions = new Map<string, string>()
    try {
      const uniqueAddrs = Array.from(
        new Set([
          ...serversRef.current.map((s) => normalizeAddr(s.address)),
          ...RECOMMENDED_SERVERS.map((s) => normalizeAddr(s.address)),
        ]),
      )

      const batchSize = 10
      for (let i = 0; i < uniqueAddrs.length; i += batchSize) {
        const batch = uniqueAddrs.slice(i, i + batchSize)
        const results = await Promise.all(
          batch.map(async (addr) => {
            try {
              const st = await tauriApi.servers.ping(addr)
              if (st.versionName?.trim()) {
                detectedVersions.set(addr, st.versionName.trim())
              }
              return [addr, st] as const
            } catch {
              return [
                addr,
                {
                  online: false,
                  players: null,
                  maxPlayers: null,
                  latency: null,
                  versionName: null,
                  motd: null,
                  favicon: null,
                },
              ] as const
            }
          }),
        )
        if (!mountedRef.current || pingSeqRef.current !== seq) return
        setStatuses((prev) => ({ ...prev, ...Object.fromEntries(results) }))
      }

      if (mountedRef.current && pingSeqRef.current === seq && detectedVersions.size > 0) {
        let changed = false
        const updated = serversRef.current.map((srv) => {
          const detected = detectedVersions.get(normalizeAddr(srv.address))
          if (detected && detected !== srv.version) {
            changed = true
            return { ...srv, version: detected }
          }
          return srv
        })
        if (changed) {
          onChangeRef.current(updated)
        }
      }
    } finally {
      if (mountedRef.current && pingSeqRef.current === seq) {
        setRefreshing(false)
      }
    }
  }, [])

  const userServersKey = servers.map((s) => normalizeAddr(s.address)).join('|')

  useEffect(() => {
    void pingAll()
  }, [userServersKey, pingAll])

  const savedAddrSet = useMemo(
    () => new Set(servers.map((s) => normalizeAddr(s.address))),
    [servers],
  )

  const handleAdd = (event: React.FormEvent) => {
    event.preventDefault()
    const cleanName = name.trim()
    const cleanAddr = address.trim()
    if (!cleanName || !cleanAddr) return
    if (savedAddrSet.has(normalizeAddr(cleanAddr))) {
      onNotify(
        t(
          `El servidor «${cleanAddr}» ya está en Tuyos.`,
          `Server "${cleanAddr}" is already in Yours.`,
        ),
      )
      return
    }
    const next: SavedServer = {
      id: crypto.randomUUID(),
      name: cleanName,
      address: cleanAddr,
      mode: modeInput.trim() || undefined,
      version: versionInput.trim() || undefined,
    }
    onChange([next, ...servers])
    setName('')
    setAddress('')
    setModeInput('')
    setVersionInput('')
    setAddOpen(false)
    onNotify(
      t(`Servidor «${next.name}» añadido a Tuyos.`, `Server "${next.name}" added to Yours.`),
    )
  }

  const toggleSaveRecommended = (rec: RecommendedServer) => {
    const key = normalizeAddr(rec.address)
    if (savedAddrSet.has(key)) {
      onChange(servers.filter((s) => normalizeAddr(s.address) !== key))
      onNotify(t(`«${rec.name}» quitado de Tuyos.`, `"${rec.name}" removed from Yours.`))
    } else {
      const liveSt = statuses[key]
      const added: SavedServer = {
        id: crypto.randomUUID(),
        name: rec.name,
        address: rec.address,
        mode: rec.tags[0],
        version: liveSt?.versionName?.trim() || rec.versions,
      }
      onChange([added, ...servers])
      onNotify(t(`«${rec.name}» guardado en Tuyos.`, `"${rec.name}" saved to Yours.`))
    }
  }

  const handleCopy = async (addr: string) => {
    try {
      await navigator.clipboard.writeText(addr)
      setCopiedAddr(addr)
      window.setTimeout(() => {
        setCopiedAddr((cur) => (cur === addr ? null : cur))
      }, 1800)
      onNotify(`${t('IP copiada:', 'IP copied:')} ${addr}`)
    } catch {
      onNotify(t('No se pudo acceder al portapapeles.', 'Could not access clipboard.'))
    }
  }

  const handleJoin = async (addr: string, serverName: string) => {
    try {
      await navigator.clipboard.writeText(addr)
    } catch {
      // ignorar si no hay permiso
    }
    if (onJoinServer) {
      onJoinServer(addr, serverName, activeJoinInstance?.id)
    } else {
      onNotify(
        t(
          `IP copiada (${addr}). Pégala en Multijugador dentro de Minecraft.`,
          `IP copied (${addr}). Paste it into Multiplayer inside Minecraft.`,
        ),
      )
    }
  }

  const openDirectory = async () => {
    if (isTauriRuntime()) {
      try {
        await openUrl(SERVERS_TOP_URL)
      } catch (err) {
        onNotify(formatError(err))
      }
    } else {
      window.open(SERVERS_TOP_URL, '_blank', 'noopener,noreferrer')
    }
  }

  const filteredRecommended = useMemo(() => {
    const q = searchQuery.trim().toLowerCase()
    const list = RECOMMENDED_SERVERS.filter((srv) => {
      if (accessFilter !== 'all' && srv.access !== accessFilter) {
        return false
      }
      if (selectedTag !== 'Todos' && !srv.tags.some((tag) => tag.toLowerCase() === selectedTag.toLowerCase())) {
        return false
      }
      if (!q) return true
      return (
        srv.name.toLowerCase().includes(q) ||
        srv.address.toLowerCase().includes(q) ||
        srv.tags.some((tag) => tag.toLowerCase().includes(q))
      )
    })

    return [...list].sort((a, b) => {
      const stA = statuses[normalizeAddr(a.address)]
      const stB = statuses[normalizeAddr(b.address)]
      if (sortBy === 'players') {
        return (stB?.players ?? -1) - (stA?.players ?? -1) || a.rank - b.rank
      }
      if (sortBy === 'latency') {
        const latA = stA?.online && stA.latency != null ? stA.latency : 99999
        const latB = stB?.online && stB.latency != null ? stB.latency : 99999
        return latA - latB || a.rank - b.rank
      }
      return a.rank - b.rank
    })
  }, [searchQuery, selectedTag, accessFilter, sortBy, statuses])

  const totalOnlinePlayers = useMemo(() => {
    return RECOMMENDED_SERVERS.reduce((sum, srv) => {
      const st = statuses[normalizeAddr(srv.address)]
      return sum + (st?.online && st.players ? st.players : 0)
    }, 0)
  }, [statuses])

  const onlineServerCount = useMemo(() => {
    return RECOMMENDED_SERVERS.filter((srv) => statuses[normalizeAddr(srv.address)]?.online).length
  }, [statuses])

  const fmtPlayers = (n: number) => Intl.NumberFormat(isEn ? 'en' : 'es').format(n)

  return (
    <div className="orbit-canvas sk-workspace h-full overflow-y-auto overflow-x-hidden px-5 py-6 text-zinc-100 select-none sm:px-6">
      <div className="mx-auto w-full max-w-[1320px] min-w-0 space-y-5">
        {/* Cabecera superior */}
        <header className="flex flex-wrap items-center justify-between gap-4">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2.5">
              <h1 className="text-[24px] font-bold tracking-tight text-white">
                {t('Servidores', 'Servers')}
              </h1>
              <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/25 bg-emerald-500/10 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-400">
                <span className="orbit-status-dot h-1.5 w-1.5 rounded-full" />
                <span>
                  {totalOnlinePlayers > 0
                    ? isEn
                      ? `${fmtPlayers(totalOnlinePlayers)} players on ${onlineServerCount} servers`
                      : `${formatPlayers(totalOnlinePlayers)} jugadores en ${onlineServerCount} servidores`
                    : isEn
                      ? `${RECOMMENDED_SERVERS.length} recommended servers`
                      : `${RECOMMENDED_SERVERS.length} servidores recomendados`}
                </span>
              </span>
            </div>
            <p className="mt-0.5 text-xs text-zinc-400">
              {t(
                'Top 40 servidores activos a la izquierda · pulsa Unirse para entrar directo en Minecraft',
                'Top 40 active servers on the left · click Join to launch directly into Minecraft',
              )}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {installedInstances.length > 0 && (
              <div className="flex items-center gap-2 rounded-xl border border-white/[0.08] bg-[#12161F] px-3 py-1.5 text-xs">
                <span className="text-[11px] text-zinc-400">{t('Entrar con:', 'Join with:')}</span>
                <select
                  value={activeJoinInstance?.id ?? ''}
                  onChange={(e) => onSelectInstance?.(e.target.value)}
                  aria-label={t('Instancia para entrar al servidor', 'Instance to join server')}
                  className="max-w-[180px] cursor-pointer truncate bg-transparent text-xs font-semibold text-white focus:outline-none"
                >
                  {installedInstances.map((inst) => (
                    <option key={inst.id} value={inst.id} className="bg-[#12161F]">
                      {inst.name} ({inst.version})
                      {runningIds.includes(inst.id) ? t(' · Abierto', ' · Running') : ''}
                    </option>
                  ))}
                </select>
              </div>
            )}
            <button
              type="button"
              onClick={() => void openDirectory()}
              className="sk-btn-secondary"
            >
              <Sparkles size={13} className="text-zinc-300" />
              <span>40ServidoresMC</span>
              <ExternalLink size={12} className="text-zinc-500" />
            </button>
            <button
              type="button"
              disabled={refreshing}
              onClick={() => void pingAll()}
              className="sk-btn-secondary"
            >
              <RefreshCw size={13} className={refreshing ? 'animate-spin' : ''} />
              <span>{t('Actualizar', 'Refresh')}</span>
            </button>
          </div>
        </header>

        {/* Selector móvil/tablet */}
        <div className="flex items-center gap-1 rounded-xl border border-white/[0.08] bg-[#0B0D11] p-1 xl:hidden">
          <button
            type="button"
            onClick={() => setMobilePane('recommended')}
            className={`flex-1 rounded-lg py-2 text-xs font-semibold transition ${
              mobilePane === 'recommended'
                ? 'bg-white text-[#090B0E]'
                : 'text-zinc-400 hover:text-white'
            }`}
          >
            {t('Recomendados', 'Recommended')} ({filteredRecommended.length})
          </button>
          <button
            type="button"
            onClick={() => setMobilePane('yours')}
            className={`flex-1 rounded-lg py-2 text-xs font-semibold transition ${
              mobilePane === 'yours'
                ? 'bg-white text-[#090B0E]'
                : 'text-zinc-400 hover:text-white'
            }`}
          >
            {t('Tuyos', 'Yours')} ({servers.length})
          </button>
        </div>

        {/* Distribución principal dividida */}
        <div className="grid min-w-0 grid-cols-1 gap-6 xl:grid-cols-[minmax(0,7fr)_minmax(0,5fr)]">
          {/* ═══════════════ IZQUIERDA: RECOMENDADOS ═══════════════ */}
          <section
            className={`min-w-0 space-y-3.5 ${
              mobilePane === 'yours' ? 'hidden xl:block' : 'block'
            }`}
          >
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <h2 className="text-[15px] font-bold tracking-tight text-white">
                  {t('Recomendados', 'Recommended')}
                </h2>
                <span className="rounded-md border border-white/[0.08] bg-[#12161F] px-2 py-0.5 font-mono text-[10.5px] font-semibold text-zinc-400">
                  TOP {filteredRecommended.length}
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <div className="relative">
                  <Search
                    size={13}
                    className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-zinc-500"
                  />
                  <input
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder={t('Buscar servidor o modalidad...', 'Search server or mode...')}
                    className="h-8 w-44 rounded-lg border border-white/[0.08] bg-[#0B0D11] pl-8 pr-2.5 text-xs text-white placeholder:text-zinc-500 focus:border-white/25 focus:outline-none sm:w-52"
                  />
                </div>

                <div className="flex rounded-lg border border-white/[0.08] bg-[#0B0D11] p-0.5 text-[11px]">
                  {(
                    [
                      ['all', 'Todos', 'All'],
                      ['No Premium', 'No Premium', 'Cracked'],
                      ['Premium', 'Premium', 'Premium'],
                    ] as const
                  ).map(([id, esLabel, enLabel]) => (
                    <button
                      key={id}
                      type="button"
                      onClick={() => setAccessFilter(id)}
                      className={`rounded-md px-2 py-1 font-medium transition ${
                        accessFilter === id
                          ? 'bg-white text-[#090B0E] font-semibold'
                          : 'text-zinc-400 hover:text-white'
                      }`}
                    >
                      {t(esLabel, enLabel)}
                    </button>
                  ))}
                </div>

                <div className="relative flex items-center">
                  <ArrowUpDown
                    size={12}
                    className="pointer-events-none absolute left-2.5 text-zinc-500"
                  />
                  <select
                    value={sortBy}
                    onChange={(e) => setSortBy(e.target.value as SortKey)}
                    aria-label={t('Ordenar servidores recomendados', 'Sort recommended servers')}
                    className="h-8 cursor-pointer appearance-none rounded-lg border border-white/[0.08] bg-[#0B0D11] pl-7 pr-6 text-xs font-medium text-zinc-200 focus:border-white/25 focus:outline-none"
                  >
                    <option value="rank">{t('Clasificación', 'Ranking')}</option>
                    <option value="players">{t('Más jugadores', 'Most players')}</option>
                    <option value="latency">{t('Menor ping', 'Lowest ping')}</option>
                  </select>
                </div>
              </div>
            </div>

            {/* Filtros de modalidad */}
            <div className="flex flex-wrap items-center gap-1.5">
              {MODE_FILTERS.map((tag) => {
                const active = selectedTag === tag
                return (
                  <button
                    key={tag}
                    type="button"
                    onClick={() => setSelectedTag(tag)}
                    className={`rounded-lg border px-2.5 py-1 text-[11px] font-semibold transition ${
                      active
                        ? 'border-white bg-white text-[#090B0E]'
                        : 'border-white/[0.08] bg-[#12161F]/80 text-zinc-400 hover:border-white/[0.16] hover:text-white'
                    }`}
                  >
                    {tag === 'Todos' ? t('Todos', 'All') : tag}
                  </button>
                )
              })}
            </div>

            {/* Lista de servidores recomendados */}
            <div className="space-y-2.5">
              {filteredRecommended.map((srv) => {
                const key = normalizeAddr(srv.address)
                const st = statuses[key]
                const isSaved = savedAddrSet.has(key)
                const isCopied = copiedAddr === srv.address

                return (
                  <motion.article
                    key={srv.id}
                    layout={!reduced}
                    transition={appleSpring}
                    className="group relative overflow-hidden rounded-2xl border border-white/[0.08] bg-[#12161F]/90 p-3.5 transition hover:border-white/[0.18] hover:bg-[#151B26]"
                  >
                    <div
                      aria-hidden="true"
                      className={`pointer-events-none absolute inset-y-0 right-0 w-44 bg-gradient-to-l ${srv.accent} opacity-60 transition group-hover:opacity-100`}
                    />

                    <div className="relative z-10 flex flex-wrap items-center justify-between gap-3">
                      <div className="flex min-w-0 flex-1 items-center gap-3.5">
                        <ServerIconTile
                          name={srv.name}
                          favicon={st?.favicon}
                          accent={srv.accent}
                        />

                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span
                              className={`inline-flex h-5 min-w-[22px] items-center justify-center rounded-md border px-1.5 font-mono text-[10px] font-bold ${
                                srv.rank <= 3
                                  ? 'border-amber-400/40 bg-amber-400/15 text-amber-300'
                                  : 'border-white/[0.1] bg-[#0B0D11] text-zinc-400'
                              }`}
                            >
                              {srv.rank}
                            </span>
                            <h3 className="truncate text-[13.5px] font-bold tracking-tight text-white">
                              {srv.name}
                            </h3>
                            <span className="truncate font-mono text-[11px] font-medium text-zinc-400">
                              {srv.address.toUpperCase()}
                            </span>
                          </div>

                          <div className="mt-1 flex flex-wrap items-center gap-2 text-[11px]">
                            <span className="inline-flex items-center gap-1.5 font-medium text-zinc-300">
                              <span
                                className={`h-1.5 w-1.5 rounded-full ${
                                  st?.online
                                    ? 'orbit-status-dot'
                                    : st
                                      ? 'bg-zinc-600'
                                      : 'animate-pulse bg-zinc-500'
                                }`}
                              />
                              {!st
                                ? t('Consultando...', 'Pinging...')
                                : st.online
                                  ? `${fmtPlayers(st.players ?? 0)} ${t('en línea', 'online')}`
                                  : t('Sin respuesta', 'No response')}
                            </span>

                            <span className="rounded-md border border-white/[0.08] bg-[#0B0D11] px-1.5 py-0.5 font-mono text-[10px] text-zinc-400">
                              {srv.versions}
                            </span>

                            {st?.online && st.latency != null && (
                              <span className="font-mono text-[10px] text-emerald-400">
                                {st.latency} ms
                              </span>
                            )}

                            <span className="rounded-md border border-white/[0.06] bg-white/[0.03] px-1.5 py-0.5 text-[10px] text-zinc-500">
                              {srv.access === 'No Premium' ? t('No Premium', 'Cracked') : 'Premium'}
                            </span>
                          </div>

                          <div className="mt-2 flex flex-wrap items-center gap-1.5">
                            {srv.tags.map((tag) => (
                              <span
                                key={tag}
                                className="rounded-md border border-white/[0.06] bg-[#0B0D11]/90 px-2 py-0.5 text-[10px] font-medium text-zinc-400"
                              >
                                {tag}
                              </span>
                            ))}
                          </div>
                        </div>
                      </div>

                      <div className="flex shrink-0 items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => toggleSaveRecommended(srv)}
                          title={
                            isSaved
                              ? t('Quitar de Tuyos', 'Remove from Yours')
                              : t('Guardar en Tuyos', 'Save to Yours')
                          }
                          className={`flex h-9 w-9 items-center justify-center rounded-xl border transition ${
                            isSaved
                              ? 'border-rose-500/40 bg-rose-500/15 text-rose-400'
                              : 'border-white/[0.09] bg-[#0B0D11]/90 text-zinc-400 hover:border-white/[0.2] hover:text-white'
                          }`}
                        >
                          <Heart size={14} fill={isSaved ? 'currentColor' : 'none'} />
                        </button>

                        <button
                          type="button"
                          onClick={() => void handleCopy(srv.address)}
                          className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-white/[0.09] bg-[#0B0D11]/90 px-3 text-xs font-semibold text-zinc-200 transition hover:border-white/[0.22] hover:bg-[#181D27] hover:text-white"
                        >
                          {isCopied ? (
                            <Check size={13} className="text-emerald-400" />
                          ) : (
                            <Copy size={13} className="text-zinc-400" />
                          )}
                          <span>{isCopied ? t('Copiada', 'Copied') : t('Copiar IP', 'Copy IP')}</span>
                        </button>

                        <button
                          type="button"
                          onClick={() => void handleJoin(srv.address, srv.name)}
                          className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-white px-3.5 text-xs font-bold text-[#090B0E] transition hover:bg-zinc-200"
                        >
                          <Play size={12} fill="currentColor" />
                          <span>{t('Unirse', 'Join')}</span>
                        </button>
                      </div>
                    </div>
                  </motion.article>
                )
              })}

              {filteredRecommended.length === 0 && (
                <div className="orbit-card flex flex-col items-center justify-center rounded-2xl py-12 text-center">
                  <Search size={26} className="mb-2 text-zinc-600" />
                  <p className="text-xs font-semibold text-zinc-300">
                    {t(
                      'No hay servidores recomendados con ese filtro',
                      'No recommended servers match that filter',
                    )}
                  </p>
                  <button
                    type="button"
                    onClick={() => {
                      setSearchQuery('')
                      setSelectedTag('Todos')
                      setAccessFilter('all')
                    }}
                    className="mt-3 text-xs font-semibold text-white underline underline-offset-4"
                  >
                    {t('Mostrar todos', 'Show all')}
                  </button>
                </div>
              )}
            </div>
          </section>

          {/* ═══════════════ DERECHA: TUYOS ═══════════════ */}
          <section
            className={`min-w-0 space-y-3.5 xl:border-l xl:border-white/[0.08] xl:pl-6 ${
              mobilePane === 'recommended' ? 'hidden xl:block' : 'block'
            }`}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-2">
                <h2 className="text-[15px] font-bold tracking-tight text-white">
                  {t('Tuyos', 'Yours')}
                </h2>
                <span className="rounded-md border border-white/[0.08] bg-[#12161F] px-2 py-0.5 font-mono text-[10.5px] font-semibold text-zinc-400">
                  {servers.length}
                </span>
              </div>

              <button
                type="button"
                onClick={() => setAddOpen((prev) => !prev)}
                className="inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl bg-white px-3 text-xs font-bold text-[#090B0E] transition hover:bg-zinc-200"
              >
                {addOpen ? <X size={13} /> : <Plus size={13} />}
                <span>{addOpen ? t('Cerrar', 'Close') : t('Añadir servidor', 'Add server')}</span>
              </button>
            </div>

            {/* Formulario añadir servidor propio */}
            <AnimatePresence initial={false}>
              {addOpen && (
                <motion.form
                  onSubmit={handleAdd}
                  initial={reduced ? undefined : { opacity: 0, y: -6 }}
                  animate={reduced ? undefined : { opacity: 1, y: 0 }}
                  exit={reduced ? undefined : { opacity: 0, y: -6 }}
                  transition={appleSpring}
                  className="orbit-card space-y-3 rounded-2xl p-4"
                >
                  <div>
                    <label className="mb-1 block text-[11px] font-semibold text-zinc-300">
                      {t('Nombre del servidor', 'Server name')}
                    </label>
                    <input
                      required
                      maxLength={60}
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      placeholder={t('Mi Survival con amigos', 'My Survival with friends')}
                      className="sk-input"
                    />
                  </div>

                  <div>
                    <label className="mb-1 block text-[11px] font-semibold text-zinc-300">
                      {t('Dirección IP', 'IP Address')}
                    </label>
                    <input
                      required
                      maxLength={253}
                      pattern="[a-zA-Z0-9.:\-\[\]]+"
                      value={address}
                      onChange={(e) => setAddress(e.target.value)}
                      placeholder={t(
                        'play.ejemplo.net o mi-server.aternos.me',
                        'play.example.net or my-server.aternos.me',
                      )}
                      className="sk-input font-mono text-xs"
                    />
                  </div>

                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                    <div>
                      <label className="mb-1 block text-[11px] font-semibold text-zinc-300">
                        {t('Versión (opcional)', 'Version (optional)')}
                      </label>
                      <input
                        maxLength={32}
                        value={versionInput}
                        onChange={(e) => setVersionInput(e.target.value)}
                        placeholder={t('Auto · ej. 1.21.4 o 26.3', 'Auto · e.g. 1.21.4 or 26.3')}
                        className="sk-input font-mono text-xs"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-[11px] font-semibold text-zinc-300">
                        {t('Modalidad (opcional)', 'Gamemode (optional)')}
                      </label>
                      <input
                        maxLength={24}
                        value={modeInput}
                        onChange={(e) => setModeInput(e.target.value)}
                        placeholder="Survival, SMP..."
                        className="sk-input"
                      />
                    </div>
                  </div>

                  <div className="flex justify-end gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => setAddOpen(false)}
                      className="sk-btn-secondary py-1.5"
                    >
                      {t('Cancelar', 'Cancel')}
                    </button>
                    <button type="submit" className="sk-btn-primary py-1.5">
                      <Plus size={13} />
                      <span>{t('Guardar en Tuyos', 'Save to Yours')}</span>
                    </button>
                  </div>
                </motion.form>
              )}
            </AnimatePresence>

            {/* Lista de servidores propios del usuario */}
            {servers.length > 0 ? (
              <div className="space-y-3">
                {servers.map((srv) => {
                  const st = statuses[normalizeAddr(srv.address)]
                  const isCopied = copiedAddr === srv.address
                  const resolvedVersion = st?.versionName?.trim() || srv.version?.trim() || null

                  return (
                    <motion.article
                      key={srv.id}
                      layout={!reduced}
                      transition={appleSpring}
                      className="group min-w-0 overflow-hidden rounded-2xl border border-white/[0.09] bg-[#12161F]/95 p-4 transition hover:border-white/[0.2] hover:bg-[#151B26]"
                    >
                      <div className="flex min-w-0 items-start gap-3">
                        <ServerIconTile name={srv.name} favicon={st?.favicon} />

                        <div className="min-w-0 flex-1">
                          <div className="flex min-w-0 items-center justify-between gap-2">
                            <div className="flex min-w-0 items-center gap-2">
                              <h3 className="truncate text-[14px] font-bold tracking-tight text-white">
                                {srv.name}
                              </h3>
                              <span
                                className={`inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2 py-0.5 text-[10px] font-semibold ${
                                  !st
                                    ? 'border-white/[0.08] bg-[#0B0D11] text-zinc-400'
                                    : st.online
                                      ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-400'
                                      : 'border-white/[0.08] bg-[#0B0D11] text-zinc-500'
                                }`}
                              >
                                <span
                                  className={`h-1.5 w-1.5 rounded-full ${
                                    st?.online
                                      ? 'orbit-status-dot'
                                      : st
                                        ? 'bg-zinc-600'
                                        : 'animate-pulse bg-zinc-500'
                                  }`}
                                />
                                {!st
                                  ? t('Consultando', 'Pinging')
                                  : st.online
                                    ? t('En línea', 'Online')
                                    : t('Fuera de línea', 'Offline')}
                              </span>
                            </div>

                            <button
                              type="button"
                              onClick={() => {
                                onChange(servers.filter((s) => s.id !== srv.id))
                                onNotify(
                                  t(
                                    `Servidor «${srv.name}» eliminado de Tuyos.`,
                                    `Server "${srv.name}" removed from Yours.`,
                                  ),
                                )
                              }}
                              title={t('Eliminar servidor', 'Remove server')}
                              className="shrink-0 rounded-lg p-1.5 text-zinc-500 transition hover:bg-rose-500/15 hover:text-rose-400"
                            >
                              <Trash2 size={13} />
                            </button>
                          </div>

                          <p className="mt-0.5 truncate font-mono text-[11.5px] text-zinc-400">
                            {srv.address}
                          </p>

                          <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[10.5px]">
                            <span
                              title={
                                resolvedVersion
                                  ? `${t('Versión del servidor:', 'Server version:')} ${resolvedVersion}`
                                  : t(
                                      'La versión se detectará automáticamente cuando el servidor esté en línea',
                                      'Version will be auto-detected once the server is online',
                                    )
                              }
                              className={`inline-flex max-w-full items-center gap-1 rounded-md border px-2 py-0.5 font-mono ${
                                resolvedVersion
                                  ? 'border-white/[0.14] bg-[#0B0D11] text-zinc-200'
                                  : 'border-white/[0.07] bg-[#0B0D11]/70 text-zinc-500'
                              }`}
                            >
                              <span className="font-sans text-[10px] font-medium text-zinc-500">
                                {t('Versión:', 'Version:')}
                              </span>
                              <span className="truncate font-semibold">
                                {resolvedVersion ?? t('Sin detectar', 'Unknown')}
                              </span>
                            </span>

                            {st?.online && (
                              <span className="inline-flex items-center rounded-md border border-emerald-500/20 bg-emerald-500/[0.08] px-2 py-0.5 font-mono text-emerald-300">
                                {fmtPlayers(st.players ?? 0)}/{fmtPlayers(st.maxPlayers ?? 0)}
                              </span>
                            )}

                            {st?.online && st.latency != null && (
                              <span className="rounded-md border border-white/[0.07] bg-[#0B0D11] px-1.5 py-0.5 font-mono text-emerald-400">
                                {st.latency} ms
                              </span>
                            )}

                            {srv.mode && (
                              <span className="rounded-md border border-white/[0.07] bg-[#0B0D11] px-2 py-0.5 text-zinc-400">
                                {srv.mode}
                              </span>
                            )}
                          </div>
                        </div>
                      </div>

                      {st?.motd && (
                        <p
                          title={st.motd}
                          className="mt-2.5 truncate rounded-lg border border-white/[0.06] bg-[#0B0D11]/75 px-2.5 py-1.5 text-[11px] text-zinc-400"
                        >
                          {st.motd}
                        </p>
                      )}

                      <div className="mt-3 grid grid-cols-2 gap-2 border-t border-white/[0.07] pt-3">
                        <button
                          type="button"
                          onClick={() => void handleCopy(srv.address)}
                          className="inline-flex h-9 min-w-0 items-center justify-center gap-1.5 rounded-xl border border-white/[0.09] bg-[#0B0D11] px-3 text-xs font-semibold text-zinc-200 transition hover:border-white/[0.22] hover:bg-[#171C27] hover:text-white"
                        >
                          {isCopied ? (
                            <Check size={13} className="shrink-0 text-emerald-400" />
                          ) : (
                            <Copy size={13} className="shrink-0 text-zinc-400" />
                          )}
                          <span className="truncate">
                            {isCopied ? t('IP copiada', 'IP copied') : t('Copiar IP', 'Copy IP')}
                          </span>
                        </button>

                        <button
                          type="button"
                          onClick={() => void handleJoin(srv.address, srv.name)}
                          className="inline-flex h-9 min-w-0 items-center justify-center gap-1.5 rounded-xl bg-white px-3 text-xs font-bold text-[#090B0E] transition hover:bg-zinc-200"
                        >
                          <Play size={12} fill="currentColor" className="shrink-0" />
                          <span className="truncate">{t('Unirse', 'Join')}</span>
                        </button>
                      </div>
                    </motion.article>
                  )
                })}
              </div>
            ) : (
              <div className="orbit-card flex flex-col items-center justify-center rounded-2xl border-dashed px-6 py-14 text-center">
                <span className="mb-3 flex h-12 w-12 items-center justify-center rounded-2xl border border-white/[0.08] bg-[#0B0D11] text-zinc-500">
                  <Server size={22} />
                </span>
                <h3 className="text-sm font-bold text-white">
                  {t('Tu lista está vacía', 'Your list is empty')}
                </h3>
                <p className="mt-1 max-w-[260px] text-xs leading-relaxed text-zinc-400">
                  {isEn ? (
                    <>
                      Add your own server or click the heart{' '}
                      <Heart size={11} className="inline text-rose-400" /> on any recommended server
                      on the left to save it here.
                    </>
                  ) : (
                    <>
                      Añade tu propio servidor o pulsa el corazón{' '}
                      <Heart size={11} className="inline text-rose-400" /> en cualquier servidor
                      recomendado de la izquierda para guardarlo aquí.
                    </>
                  )}
                </p>
                <button
                  type="button"
                  onClick={() => setAddOpen(true)}
                  className="sk-btn-primary mt-4"
                >
                  <Plus size={14} />
                  <span>{t('Añadir primer servidor', 'Add first server')}</span>
                </button>
              </div>
            )}
          </section>
        </div>
      </div>
    </div>
  )
}
