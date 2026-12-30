import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { motion } from 'framer-motion'
import { openUrl } from '@tauri-apps/plugin-opener'
import {
  Check,
  Copy,
  ExternalLink,
  Loader2,
  Pencil,
  Play,
  RefreshCw,
  Search,
  Server,
  Settings,
  Share2,
  Shirt,
  Trash2,
  UserCheck,
  UserPlus,
  Users,
  X,
} from 'lucide-react'
import { reducedVariants, sheetVariants } from '../utils/animations'
import { useMotionPreference } from './Motion'
import { useI18n } from '../lib/i18n'
import {
  formatError,
  isTauriRuntime,
  tauriApi,
  type Account,
  type ServerStatus,
} from '../lib/tauri'
import type { FriendItem, SavedServer } from '../lib/state'

interface FriendsDrawerProps {
  friends: FriendItem[]
  activeAccount?: Account | null
  savedServers?: SavedServer[]
  onChangeFriends(next: FriendItem[]): void
  onJoinServer?(address: string, name: string): void
  onNotify?(message: string): void
  onOpenSettings(): void
  onClose(): void
}

function normalizeServerAddr(addr: string): string {
  return addr.trim().toLowerCase()
}

function parseFriendInput(rawInput: string, rawServer: string): {
  username: string
  serverAddress: string
} {
  const trimmed = rawInput.trim()
  // Soporta códigos rápidos de invitación: "orbyn:Nick@ip.servidor.net" o "Nick@ip"
  const cleanCode = trimmed.replace(/^orbyn:/i, '').trim()
  if (cleanCode.includes('@')) {
    const [nickPart, srvPart] = cleanCode.split('@', 2)
    return {
      username: nickPart.trim(),
      serverAddress: rawServer.trim() || (srvPart ?? '').trim(),
    }
  }
  return {
    username: cleanCode,
    serverAddress: rawServer.trim(),
  }
}

export default function FriendsDrawer({
  friends,
  activeAccount = null,
  savedServers = [],
  onChangeFriends,
  onJoinServer,
  onNotify,
  onOpenSettings,
  onClose,
}: FriendsDrawerProps) {
  const [adding, setAdding] = useState(false)
  const [username, setUsername] = useState('')
  const [serverInput, setServerInput] = useState('')
  const [noteInput, setNoteInput] = useState('')
  const [searchQuery, setSearchQuery] = useState('')
  const [addingBusy, setAddingBusy] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const [importingSkinId, setImportingSkinId] = useState<string | null>(null)
  const [copiedKey, setCopiedKey] = useState<string | null>(null)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [editServer, setEditServer] = useState('')
  const [editNote, setEditNote] = useState('')
  const [serverStatuses, setServerStatuses] = useState<Record<string, ServerStatus>>({})
  const [localError, setLocalError] = useState('')
  const reduced = useMotionPreference()
  const { t } = useI18n()

  const mountedRef = useRef(true)
  const friendsRef = useRef(friends)
  friendsRef.current = friends
  const onChangeRef = useRef(onChangeFriends)
  onChangeRef.current = onChangeFriends

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const notify = useCallback(
    (msg: string) => {
      onNotify?.(msg)
    },
    [onNotify],
  )

  const copyText = async (key: string, value: string, label: string) => {
    try {
      await navigator.clipboard.writeText(value)
      setCopiedKey(key)
      window.setTimeout(() => {
        setCopiedKey((cur) => (cur === key ? null : cur))
      }, 1800)
      notify(label)
    } catch {
      notify(t('No se pudo acceder al portapapeles.', 'Could not access clipboard.'))
    }
  }

  const refreshAll = useCallback(async (forceProfiles = false) => {
    if (!isTauriRuntime()) return
    setRefreshing(true)
    try {
      const current = friendsRef.current
      // 1. Ping en vivo a los servidores asignados a cada amigo
      const uniqueServers = Array.from(
        new Set(
          current
            .map((f) => f.serverAddress?.trim())
            .filter((s): s is string => !!s)
            .map(normalizeServerAddr),
        ),
      )

      if (uniqueServers.length > 0) {
        const pingResults = await Promise.all(
          uniqueServers.map(async (addr) => {
            try {
              const st = await tauriApi.servers.ping(addr)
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
        if (mountedRef.current) {
          setServerStatuses((prev) => ({ ...prev, ...Object.fromEntries(pingResults) }))
        }
      }

      // 2. Actualizar perfiles/avatares oficiales de Mojang (para los que no tienen avatar o al pulsar Actualizar)
      const targets = current.filter((f) => forceProfiles || f.official === undefined)
      if (targets.length > 0) {
        const lookups = await Promise.all(
          targets.map(async (friend) => {
            try {
              const profile = await tauriApi.friends.lookupPlayer(friend.username)
              return [friend.id, profile] as const
            } catch {
              return null
            }
          }),
        )
        if (!mountedRef.current) return
        const lookupMap = new Map(
          lookups
            .filter((entry): entry is NonNullable<typeof entry> => entry !== null)
            .map(([id, profile]) => [id, profile]),
        )
        if (lookupMap.size > 0) {
          let changed = false
          const next = friendsRef.current.map((f) => {
            const prof = lookupMap.get(f.id)
            if (!prof) return f
            if (
              f.username !== prof.username ||
              f.uuid !== prof.uuid ||
              f.official !== prof.official ||
              f.avatarDataUrl !== prof.avatarDataUrl
            ) {
              changed = true
              return {
                ...f,
                username: prof.username,
                uuid: prof.uuid,
                official: prof.official,
                avatarDataUrl: prof.avatarDataUrl,
              }
            }
            return f
          })
          if (changed) {
            onChangeRef.current(next)
          }
        }
      }
    } finally {
      if (mountedRef.current) setRefreshing(false)
    }
  }, [])

  const friendsSyncKey = friends
    .map((f) => `${f.id}:${normalizeServerAddr(f.serverAddress ?? '')}`)
    .join('|')

  useEffect(() => {
    void refreshAll(false)
  }, [friendsSyncKey, refreshAll])

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault()
    if (addingBusy) return
    setLocalError('')

    const parsed = parseFriendInput(username, serverInput)
    const cleanName = parsed.username
    const cleanServer = parsed.serverAddress
    const cleanNote = noteInput.trim()

    if (!/^[A-Za-z0-9_]{3,16}$/.test(cleanName)) {
      setLocalError(
        t(
          'Usa un nick válido de 3 a 16 caracteres (o código orbyn:Nick@servidor).',
          'Enter a valid 3–16 character username (or orbyn:Nick@server code).',
        ),
      )
      return
    }
    if (friends.some((f) => f.username.toLowerCase() === cleanName.toLowerCase())) {
      setLocalError(
        t(
          `«${cleanName}» ya está en tu lista de amigos.`,
          `"${cleanName}" is already in your friends list.`,
        ),
      )
      return
    }

    setAddingBusy(true)
    try {
      let official = false
      let uuid: string | null = null
      let avatarDataUrl: string | null = null
      let finalName = cleanName

      if (isTauriRuntime()) {
        try {
          const profile = await tauriApi.friends.lookupPlayer(cleanName)
          finalName = profile.username
          uuid = profile.uuid
          official = profile.official
          avatarDataUrl = profile.avatarDataUrl
        } catch {
          // Mantener como jugador local si Mojang no responde
        }
      }

      const created: FriendItem = {
        id: crypto.randomUUID(),
        username: finalName,
        addedAt: Date.now(),
        uuid,
        official,
        avatarDataUrl,
        serverAddress: cleanServer || undefined,
        note: cleanNote || undefined,
      }

      onChangeFriends([created, ...friends])
      setUsername('')
      setServerInput('')
      setNoteInput('')
      setAdding(false)
      notify(
        official
          ? t(
              `Amigo «${finalName}» añadido (perfil oficial de Mojang verificado).`,
              `Friend "${finalName}" added (official Mojang profile verified).`,
            )
          : t(
              `Amigo «${finalName}» añadido como jugador local.`,
              `Friend "${finalName}" added as a local player.`,
            ),
      )
    } finally {
      if (mountedRef.current) setAddingBusy(false)
    }
  }

  const handleSaveEdit = (friendId: string) => {
    const cleanServer = editServer.trim()
    const cleanNote = editNote.trim()
    onChangeFriends(
      friends.map((f) =>
        f.id === friendId
          ? {
              ...f,
              serverAddress: cleanServer || undefined,
              note: cleanNote || undefined,
            }
          : f,
      ),
    )
    setEditingId(null)
    notify(t('Datos del amigo actualizados.', 'Friend details updated.'))
  }

  const handleImportFriendSkin = async (friend: FriendItem) => {
    if (!isTauriRuntime() || importingSkinId) return
    setImportingSkinId(friend.id)
    try {
      const imported = await tauriApi.skins.importByUsername(friend.username)
      notify(
        t(
          `Skin de «${imported.name}» importada a tu galería de Personalización.`,
          `Skin from "${imported.name}" imported to your Skins gallery.`,
        ),
      )
    } catch (err) {
      notify(formatError(err))
    } finally {
      if (mountedRef.current) setImportingSkinId(null)
    }
  }

  const handleOpenNameMc = async (nick: string) => {
    const url = `https://es.namemc.com/profile/${encodeURIComponent(nick)}`
    if (isTauriRuntime()) {
      try {
        await openUrl(url)
      } catch (err) {
        notify(formatError(err))
      }
    } else {
      window.open(url, '_blank', 'noopener,noreferrer')
    }
  }

  const handleShareMyTag = async () => {
    const nick = activeAccount?.username?.trim()
    if (!nick) {
      notify(
        t(
          'Selecciona o crea una cuenta para compartir tu código de amigo.',
          'Select or create an account to share your friend code.',
        ),
      )
      return
    }
    const primarySrv = savedServers[0]?.address?.trim()
    const code = primarySrv ? `orbyn:${nick}@${primarySrv}` : `orbyn:${nick}`
    await copyText(
      'share-self',
      code,
      t(
        `Código copiado (${code}). Compártelo en Discord para que te añadan en 1 clic.`,
        `Code copied (${code}). Share it on Discord so friends can add you in 1 click.`,
      ),
    )
  }

  const filteredFriends = useMemo(() => {
    const q = searchQuery.trim().toLowerCase()
    if (!q) return friends
    return friends.filter(
      (f) =>
        f.username.toLowerCase().includes(q) ||
        (f.serverAddress ?? '').toLowerCase().includes(q) ||
        (f.note ?? '').toLowerCase().includes(q),
    )
  }, [friends, searchQuery])

  const activeServersCount = useMemo(() => {
    return friends.filter((f) => {
      const addr = f.serverAddress?.trim()
      return addr && serverStatuses[normalizeServerAddr(addr)]?.online
    }).length
  }, [friends, serverStatuses])

  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
      className="fixed inset-0 top-[var(--orbit-topbar-h,2rem)] z-40 flex justify-end bg-black/55 p-3 backdrop-blur-sm select-none"
    >
      <motion.aside
        variants={reduced ? reducedVariants : sheetVariants}
        initial="hidden"
        animate="visible"
        exit="exit"
        className="flex h-full w-[352px] max-w-[92vw] flex-col overflow-hidden rounded-2xl border border-white/[0.09] bg-[#11151E]/95 shadow-2xl backdrop-blur-2xl"
      >
        {/* Cabecera */}
        <header className="flex items-center justify-between gap-2 border-b border-white/[0.07] px-4 py-3.5">
          <div className="flex min-w-0 items-center gap-2">
            <Users size={15} className="shrink-0 text-zinc-200" />
            <h2 className="text-sm font-bold text-white">{t('Amigos', 'Friends')}</h2>
            <span className="rounded-md border border-white/[0.08] bg-[#0B0D11] px-1.5 py-0.5 font-mono text-[10px] font-semibold text-zinc-400">
              {friends.length}
            </span>
            {activeServersCount > 0 && (
              <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-[10px] font-semibold text-emerald-400">
                <span className="orbit-status-dot h-1.5 w-1.5 rounded-full" />
                {activeServersCount}
              </span>
            )}
          </div>

          <div className="flex shrink-0 items-center gap-1 text-zinc-400">
            <button
              type="button"
              onClick={() => {
                setLocalError('')
                setAdding((prev) => !prev)
              }}
              title={t('Añadir amigo', 'Add friend')}
              className={`rounded-lg p-1.5 transition ${
                adding
                  ? 'bg-white text-[#090B0E]'
                  : 'hover:bg-[#1E2330] hover:text-white'
              }`}
            >
              {adding ? <X size={14} /> : <UserPlus size={14} />}
            </button>
            <button
              type="button"
              disabled={refreshing}
              onClick={() => void refreshAll(true)}
              title={t('Actualizar avatares y estado de servidores', 'Refresh avatars & server status')}
              className="rounded-lg p-1.5 transition hover:bg-[#1E2330] hover:text-white disabled:opacity-45"
            >
              <RefreshCw size={13} className={refreshing ? 'animate-spin' : ''} />
            </button>
            <button
              type="button"
              onClick={() => void handleShareMyTag()}
              title={t('Copiar mi código de amigo para compartir', 'Copy my shareable friend code')}
              className="rounded-lg p-1.5 transition hover:bg-[#1E2330] hover:text-white"
            >
              {copiedKey === 'share-self' ? (
                <Check size={13} className="text-emerald-400" />
              ) : (
                <Share2 size={13} />
              )}
            </button>
            <button
              type="button"
              onClick={() => {
                onClose()
                onOpenSettings()
              }}
              title={t('Ajustes de amigos', 'Friends settings')}
              className="rounded-lg p-1.5 transition hover:bg-[#1E2330] hover:text-white"
            >
              <Settings size={14} />
            </button>
          </div>
        </header>

        <div className="flex-1 space-y-3 overflow-y-auto p-4">
          {/* Formulario añadir amigo (verifica skin real en Mojang + servidor opcional) */}
          {adding && (
            <form
              onSubmit={(e) => void handleAdd(e)}
              className="space-y-2.5 rounded-xl border border-white/[0.1] bg-[#0B0D11] p-3"
            >
              <div>
                <label className="mb-1 block text-[10.5px] font-semibold text-zinc-300">
                  {t('Usuario de Minecraft o código', 'Minecraft username or code')}{' '}
                  <span className="font-mono text-zinc-500">orbyn:Nick@IP</span>
                </label>
                <input
                  autoFocus
                  required
                  maxLength={270}
                  value={username}
                  onChange={(e) => {
                    setUsername(e.target.value)
                    setLocalError('')
                  }}
                  placeholder={t('Ej. Dream o orbyn:Steve@play.server.net', 'e.g. Dream or orbyn:Steve@play.server.net')}
                  className="sk-input py-1.5 text-xs"
                />
              </div>

              <div>
                <label className="mb-1 block text-[10.5px] font-semibold text-zinc-400">
                  {t('Servidor habitual (opcional)', 'Usual server (optional)')}
                </label>
                <input
                  maxLength={253}
                  value={serverInput}
                  onChange={(e) => setServerInput(e.target.value)}
                  placeholder={t('Ej. DMTP123.aternos.me', 'e.g. DMTP123.aternos.me')}
                  className="sk-input py-1.5 font-mono text-[11px]"
                />
              </div>

              <div>
                <label className="mb-1 block text-[10.5px] font-semibold text-zinc-400">
                  {t('Nota / apodo (opcional)', 'Note / nickname (optional)')}
                </label>
                <input
                  maxLength={40}
                  value={noteInput}
                  onChange={(e) => setNoteInput(e.target.value)}
                  placeholder={t('Ej. Survival SMP, Bedwars...', 'e.g. Survival SMP, Bedwars...')}
                  className="sk-input py-1.5 text-xs"
                />
              </div>

              {localError && <p className="text-[11px] text-rose-400">{localError}</p>}

              <div className="flex justify-end gap-1.5 pt-0.5">
                <button
                  type="button"
                  onClick={() => setAdding(false)}
                  className="sk-btn-secondary px-2.5 py-1.5 text-[11px]"
                >
                  {t('Cancelar', 'Cancel')}
                </button>
                <button
                  type="submit"
                  disabled={addingBusy || !username.trim()}
                  className="sk-btn-primary px-3 py-1.5 text-[11px]"
                >
                  {addingBusy ? (
                    <Loader2 size={12} className="animate-spin" />
                  ) : (
                    <Check size={12} />
                  )}
                  <span>{t('Añadir', 'Add')}</span>
                </button>
              </div>
            </form>
          )}

          {/* Búsqueda rápida */}
          {friends.length >= 4 && (
            <div className="relative">
              <Search
                size={13}
                className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-zinc-500"
              />
              <input
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder={t('Buscar amigo o servidor...', 'Search friend or server...')}
                className="sk-input py-1.5 pl-8 text-xs"
              />
            </div>
          )}

          {/* Lista de amigos */}
          {friends.length === 0 ? (
            <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-white/[0.09] bg-[#0B0D11]/70 px-4 py-10 text-center">
              <span className="mb-3 flex h-11 w-11 items-center justify-center rounded-2xl border border-white/[0.08] bg-[#141821] text-zinc-400">
                <Users size={20} />
              </span>
              <p className="text-xs font-bold text-white">
                {t('Aún no tienes amigos guardados', 'No friends saved yet')}
              </p>
              <p className="mt-1 text-[11px] leading-relaxed text-zinc-500">
                {t(
                  'Añade jugadores por su nick de Minecraft para cargar su cabeza 3D real, ver si su servidor está en línea y unirte en 1 clic.',
                  'Add players by their Minecraft username to load their real 3D head, see if their server is online, and join in 1 click.',
                )}
              </p>
              <button
                type="button"
                onClick={() => setAdding(true)}
                className="sk-btn-primary mt-4 py-1.5 text-[11.5px]"
              >
                <UserPlus size={13} />
                <span>{t('Añadir primer amigo', 'Add first friend')}</span>
              </button>
            </div>
          ) : filteredFriends.length === 0 ? (
            <p className="py-6 text-center text-xs text-zinc-500">
              {t(
                `No hay amigos que coincidan con «${searchQuery}».`,
                `No friends matching "${searchQuery}".`,
              )}
            </p>
          ) : (
            <div className="space-y-2.5">
              {filteredFriends.map((friend) => {
                const srvAddr = friend.serverAddress?.trim()
                const srvStatus = srvAddr ? serverStatuses[normalizeServerAddr(srvAddr)] : undefined
                const isEditing = editingId === friend.id

                return (
                  <div
                    key={friend.id}
                    className="group rounded-2xl border border-white/[0.07] bg-[#0D1017] p-3 transition hover:border-white/[0.15]"
                  >
                    <div className="flex items-start gap-2.5">
                      {/* Avatar real 64x64 de cabeza Minecraft (cara + 2ª capa) */}
                      {friend.avatarDataUrl ? (
                        <img
                          src={friend.avatarDataUrl}
                          alt={friend.username}
                          className="pixelated h-10 w-10 shrink-0 rounded-xl border border-white/[0.12] bg-[#181C25] shadow-md"
                        />
                      ) : (
                        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-white/[0.09] bg-[#161B26] text-sm font-bold text-zinc-200">
                          {friend.username[0]?.toUpperCase()}
                        </span>
                      )}

                      <div className="min-w-0 flex-1">
                        <div className="flex items-center justify-between gap-1.5">
                          <div className="flex min-w-0 items-center gap-1.5">
                            <p className="truncate text-xs font-bold text-white">
                              {friend.username}
                            </p>
                            {friend.official && (
                              <span
                                title={t('Cuenta oficial de Minecraft verificada en Mojang', 'Official Minecraft account verified on Mojang')}
                                className="inline-flex shrink-0 items-center text-emerald-400"
                              >
                                <UserCheck size={12} />
                              </span>
                            )}
                          </div>

                          <button
                            type="button"
                            onClick={() => {
                              onChangeFriends(friends.filter((item) => item.id !== friend.id))
                              notify(
                                t(
                                  `«${friend.username}» eliminado de Amigos.`,
                                  `"${friend.username}" removed from Friends.`,
                                ),
                              )
                            }}
                            title={t('Eliminar amigo', 'Remove friend')}
                            className="shrink-0 rounded-lg p-1 text-zinc-600 transition hover:bg-rose-500/15 hover:text-rose-400"
                          >
                            <Trash2 size={12} />
                          </button>
                        </div>

                        <p className="truncate text-[10.5px] text-zinc-500">
                          {friend.note
                            ? friend.note
                            : friend.official
                              ? t('Jugador oficial de Mojang', 'Official Mojang player')
                              : t('Jugador local / No-Premium', 'Local / Offline player')}
                        </p>
                      </div>
                    </div>

                    {/* Edición rápida inline de servidor / nota */}
                    {isEditing ? (
                      <div className="mt-2.5 space-y-2 rounded-xl border border-white/[0.08] bg-[#141821] p-2.5">
                        <input
                          value={editServer}
                          onChange={(e) => setEditServer(e.target.value)}
                          placeholder={t('IP del servidor (ej. play.ejemplo.net)', 'Server IP (e.g. play.example.net)')}
                          className="sk-input py-1 font-mono text-[11px]"
                        />
                        <input
                          value={editNote}
                          onChange={(e) => setEditNote(e.target.value)}
                          maxLength={40}
                          placeholder={t('Nota opcional (ej. Survival)', 'Optional note (e.g. Survival)')}
                          className="sk-input py-1 text-[11px]"
                        />
                        <div className="flex justify-end gap-1.5">
                          <button
                            type="button"
                            onClick={() => setEditingId(null)}
                            className="rounded-lg border border-white/[0.1] px-2 py-1 text-[10.5px] text-zinc-400 hover:text-white"
                          >
                            {t('Cancelar', 'Cancel')}
                          </button>
                          <button
                            type="button"
                            onClick={() => handleSaveEdit(friend.id)}
                            className="rounded-lg bg-white px-2.5 py-1 text-[10.5px] font-bold text-[#090B0E] hover:bg-zinc-200"
                          >
                            {t('Guardar', 'Save')}
                          </button>
                        </div>
                      </div>
                    ) : srvAddr ? (
                      /* Tarjeta en vivo del servidor del amigo + botón Unirse directo */
                      <div className="mt-2.5 flex items-center justify-between gap-2 rounded-xl border border-white/[0.07] bg-[#141821] px-2.5 py-2">
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5">
                            <span
                              className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                                srvStatus?.online
                                  ? 'orbit-status-dot'
                                  : srvStatus
                                    ? 'bg-zinc-600'
                                    : 'animate-pulse bg-zinc-500'
                              }`}
                            />
                            <span className="truncate font-mono text-[10.5px] font-semibold text-zinc-200">
                              {srvAddr}
                            </span>
                          </div>
                          <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[10px] text-zinc-500">
                            <span>
                              {!srvStatus
                                ? t('Consultando...', 'Pinging...')
                                : srvStatus.online
                                  ? `${srvStatus.players ?? 0}/${srvStatus.maxPlayers ?? 0} ${t('en línea', 'online')}`
                                  : t('Fuera de línea', 'Offline')}
                            </span>
                            {srvStatus?.versionName && (
                              <span className="truncate font-mono text-zinc-400">
                                · {srvStatus.versionName}
                              </span>
                            )}
                          </div>
                        </div>

                        {onJoinServer && (
                          <button
                            type="button"
                            onClick={() => {
                              onJoinServer(
                                srvAddr,
                                t(`Servidor de ${friend.username}`, `${friend.username}'s server`),
                              )
                              onClose()
                            }}
                            className="inline-flex h-7 shrink-0 items-center gap-1 rounded-lg bg-white px-2.5 text-[11px] font-bold text-[#090B0E] transition hover:bg-zinc-200"
                          >
                            <Play size={10} fill="currentColor" />
                            <span>{t('Unirse', 'Join')}</span>
                          </button>
                        )}
                      </div>
                    ) : null}

                    {/* Barra de acciones rápidas del amigo */}
                    <div className="mt-2.5 flex items-center gap-1 border-t border-white/[0.05] pt-2">
                      <button
                        type="button"
                        onClick={() =>
                          void copyText(
                            `nick-${friend.id}`,
                            friend.username,
                            t(`Nick copiado: ${friend.username}`, `Username copied: ${friend.username}`),
                          )
                        }
                        title={t('Copiar nombre de usuario', 'Copy username')}
                        className="inline-flex flex-1 items-center justify-center gap-1 rounded-lg border border-white/[0.06] bg-[#141821] py-1 text-[10.5px] font-medium text-zinc-300 transition hover:border-white/[0.16] hover:text-white"
                      >
                        {copiedKey === `nick-${friend.id}` ? (
                          <Check size={11} className="text-emerald-400" />
                        ) : (
                          <Copy size={11} />
                        )}
                        <span>{t('Nick', 'Name')}</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => {
                          setEditingId(friend.id)
                          setEditServer(friend.serverAddress ?? '')
                          setEditNote(friend.note ?? '')
                        }}
                        title={
                          srvAddr
                            ? t('Editar servidor o nota', 'Edit server or note')
                            : t('Asignar servidor habitual', 'Assign usual server')
                        }
                        className="inline-flex flex-1 items-center justify-center gap-1 rounded-lg border border-white/[0.06] bg-[#141821] py-1 text-[10.5px] font-medium text-zinc-300 transition hover:border-white/[0.16] hover:text-white"
                      >
                        {srvAddr ? <Pencil size={11} /> : <Server size={11} />}
                        <span>{srvAddr ? t('Editar', 'Edit') : t('Servidor', 'Server')}</span>
                      </button>

                      {friend.official && (
                        <button
                          type="button"
                          disabled={importingSkinId === friend.id}
                          onClick={() => void handleImportFriendSkin(friend)}
                          title={t('Importar su skin a tu colección 3D', 'Import their skin to your 3D gallery')}
                          className="inline-flex items-center justify-center rounded-lg border border-white/[0.06] bg-[#141821] px-2 py-1 text-zinc-300 transition hover:border-white/[0.16] hover:text-white disabled:opacity-45"
                        >
                          {importingSkinId === friend.id ? (
                            <Loader2 size={11} className="animate-spin" />
                          ) : (
                            <Shirt size={11} />
                          )}
                        </button>
                      )}

                      <button
                        type="button"
                        onClick={() => void handleOpenNameMc(friend.username)}
                        title={t(`Ver perfil de ${friend.username} en NameMC`, `View ${friend.username} on NameMC`)}
                        className="inline-flex items-center justify-center rounded-lg border border-white/[0.06] bg-[#141821] px-2 py-1 text-zinc-400 transition hover:border-white/[0.16] hover:text-white"
                      >
                        <ExternalLink size={11} />
                      </button>
                    </div>
                  </div>
                )
              })}
            </div>
          )}
        </div>
      </motion.aside>
    </motion.div>
  )
}
