import { useEffect, useRef, useState } from 'react'
import { AnimatePresence, motion } from 'framer-motion'
import { Check, ChevronDown, ShieldCheck, Trash2, User, UserPlus } from 'lucide-react'
import { appleSpring } from '../utils/animations'
import { useMotionPreference } from './Motion'
import { useI18n } from '../lib/i18n'
import type { Account } from '../lib/tauri'

const STEVE_TEXTURE =
  'https://raw.githubusercontent.com/InventivetalentDev/minecraft-assets/1.21.4/assets/minecraft/textures/entity/player/wide/steve.png'

/** Cabeza cuadrada de Minecraft (cara + capa del sombrero) dibujada desde la textura de skin. */
export function MinecraftHead({
  skinUrl,
  fallbackLetter,
}: {
  skinUrl?: string | null
  fallbackLetter: string
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const [loaded, setLoaded] = useState(false)

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    let live = true
    setLoaded(false)
    const img = new Image()
    img.crossOrigin = 'anonymous'
    img.onload = () => {
      if (!live) return
      ctx.clearRect(0, 0, 32, 32)
      ctx.imageSmoothingEnabled = false
      ctx.drawImage(img, 8, 8, 8, 8, 0, 0, 32, 32)
      ctx.drawImage(img, 40, 8, 8, 8, 0, 0, 32, 32)
      setLoaded(true)
    }
    img.onerror = () => {
      if (live) setLoaded(false)
    }
    img.src = skinUrl || STEVE_TEXTURE
    return () => {
      live = false
      img.onload = null
      img.onerror = null
    }
  }, [skinUrl])

  return (
    <div className="relative flex h-full w-full items-center justify-center bg-[#181D27]">
      <canvas
        ref={canvasRef}
        width={32}
        height={32}
        className={`pixelated h-full w-full ${loaded ? 'opacity-100' : 'opacity-0'}`}
      />
      {!loaded && (
        <span className="absolute text-[11px] font-bold text-zinc-300">{fallbackLetter}</span>
      )}
    </div>
  )
}

interface AccountSwitcherProps {
  accounts: Account[]
  account: Account | null
  activeSkinUrl?: string | null
  compact?: boolean
  heroPill?: boolean
  onSelectAccount(accountId: string): void
  onRemoveAccount(accountId: string): void
  onOpenAccountModal(): void
}

export default function AccountSwitcher({
  accounts,
  account,
  activeSkinUrl,
  compact = false,
  heroPill = false,
  onSelectAccount,
  onRemoveAccount,
  onOpenAccountModal,
}: AccountSwitcherProps) {
  const [open, setOpen] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)
  const reduced = useMotionPreference()
  const { t } = useI18n()

  useEffect(() => {
    if (!open) return
    const onOutside = (e: PointerEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false)
    }
    document.addEventListener('pointerdown', onOutside)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('pointerdown', onOutside)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  const isMicrosoft = account?.kind === 'microsoft'

  return (
    <div ref={rootRef} className="relative">
      {heroPill ? (
        <motion.button
          type="button"
          whileHover={reduced ? undefined : { scale: 1.02 }}
          whileTap={reduced ? undefined : { scale: 0.96 }}
          transition={appleSpring}
          onClick={() => setOpen((prev) => !prev)}
          aria-label={t('Selector de cuenta', 'Account switcher')}
          aria-expanded={open}
          className="orbyn-hero-glass flex items-center gap-2.5 rounded-2xl py-1.5 pl-1.5 pr-3 text-left transition hover:border-white/25"
        >
          <span className="h-8 w-8 shrink-0 overflow-hidden rounded-xl border border-white/15 bg-black/50 shadow-inner">
            <MinecraftHead
              skinUrl={activeSkinUrl}
              fallbackLetter={(account?.username?.[0] ?? '?').toUpperCase()}
            />
          </span>
          <span className="min-w-0 leading-tight">
            <span className="flex items-center gap-1 text-[12.5px] font-semibold text-white">
              <span className="max-w-[116px] truncate">
                {account?.username ?? t('Iniciar sesión', 'Sign in')}
              </span>
              <ChevronDown
                size={12}
                className={`shrink-0 text-zinc-400 transition-transform duration-200 ${
                  open ? 'rotate-180' : ''
                }`}
              />
            </span>
            <span className="mt-0.5 flex items-center gap-1.5 text-[10px] font-medium text-zinc-300/85">
              <span
                className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                  !account
                    ? 'bg-amber-400'
                    : isMicrosoft
                      ? 'bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.9)]'
                      : 'bg-sky-400 shadow-[0_0_8px_rgba(56,189,248,0.85)]'
                }`}
              />
              <span className="truncate">
                {!account
                  ? t('Sin cuenta', 'No account')
                  : isMicrosoft
                    ? 'Microsoft'
                    : t('Local / Offline', 'Local / Offline')}
              </span>
            </span>
          </span>
        </motion.button>
      ) : (
        <button
          type="button"
          onClick={() => setOpen((prev) => !prev)}
          aria-label={t('Selector de cuenta', 'Account switcher')}
          aria-expanded={open}
          className={`orbit-card flex items-center gap-2 transition active:scale-95 hover:border-white/[0.16] ${
            compact ? 'rounded-full py-1 pl-1 pr-2.5' : 'rounded-xl py-1.5 pl-1.5 pr-2.5'
          }`}
        >
          <span
            className={`shrink-0 overflow-hidden ${
              compact ? 'h-6 w-6 rounded-full' : 'h-7 w-7 rounded-md'
            }`}
          >
            <MinecraftHead
              skinUrl={activeSkinUrl}
              fallbackLetter={(account?.username?.[0] ?? '?').toUpperCase()}
            />
          </span>
          <span
            className={`truncate font-semibold text-white ${
              compact ? 'max-w-[100px] text-[12px]' : 'max-w-[120px] text-[13px]'
            }`}
          >
            {account?.username ?? t('Iniciar sesión', 'Sign in')}
          </span>
          <ChevronDown
            size={14}
            className={`text-zinc-400 transition-transform ${open ? 'rotate-180' : ''}`}
          />
        </button>
      )}

      <AnimatePresence>
        {open && (
          <motion.div
            initial={reduced ? { opacity: 0 } : { opacity: 0, y: -6, scale: 0.95 }}
            animate={reduced ? { opacity: 1 } : { opacity: 1, y: 0, scale: 1 }}
            exit={reduced ? { opacity: 0 } : { opacity: 0, y: -6, scale: 0.95 }}
            transition={reduced ? { duration: 0 } : appleSpring}
            className="absolute right-0 top-[calc(100%+8px)] z-50 w-72 rounded-2xl border border-white/[0.12] bg-[#0B0E15]/95 p-1.5 shadow-[0_24px_60px_-16px_rgba(0,0,0,0.92)] backdrop-blur-2xl"
          >
            <p className="px-2.5 pb-1 pt-1.5 text-[10px] font-semibold uppercase tracking-[0.2em] text-zinc-500">
              {t('Cuentas', 'Accounts')}
            </p>
            <div className="max-h-56 space-y-0.5 overflow-y-auto">
              {accounts.length === 0 && (
                <p className="px-2.5 py-3 text-xs text-zinc-500">
                  {t('Aún no tienes cuentas guardadas.', 'No saved accounts yet.')}
                </p>
              )}
              {accounts.map((acc) => {
                const selected = acc.id === account?.id
                return (
                  <div
                    key={acc.id}
                    className={`group flex items-center gap-1 rounded-xl px-1.5 py-1.5 transition ${
                      selected ? 'bg-white/[0.09]' : 'hover:bg-white/[0.05]'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => {
                        onSelectAccount(acc.id)
                        setOpen(false)
                      }}
                      className="flex min-w-0 flex-1 items-center gap-2.5 text-left"
                    >
                      <span className="h-8 w-8 shrink-0 overflow-hidden rounded-lg border border-white/10">
                        <MinecraftHead
                          skinUrl={selected ? activeSkinUrl : null}
                          fallbackLetter={acc.username[0]?.toUpperCase() ?? '?'}
                        />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-xs font-semibold text-white">
                          {acc.username}
                        </span>
                        <span className="flex items-center gap-1 text-[10.5px] text-zinc-400">
                          {acc.kind === 'microsoft' ? (
                            <>
                              <ShieldCheck size={10} className="text-emerald-400" />
                              {t('Microsoft Oficial', 'Official Microsoft')}
                            </>
                          ) : (
                            <>
                              <User size={10} className="text-sky-400" />
                              {t('Local / Offline', 'Local / Offline')}
                            </>
                          )}
                        </span>
                      </span>
                      {selected && <Check size={14} className="shrink-0 text-white" />}
                    </button>
                    <button
                      type="button"
                      onClick={() => onRemoveAccount(acc.id)}
                      title={`${t('Quitar', 'Remove')} ${acc.username}`}
                      className="rounded-lg p-1 text-zinc-500 opacity-0 transition hover:bg-rose-500/15 hover:text-rose-400 group-hover:opacity-100"
                    >
                      <Trash2 size={12} />
                    </button>
                  </div>
                )
              })}
            </div>
            <div className="my-1.5 h-px bg-white/[0.08]" />
            <button
              type="button"
              onClick={() => {
                setOpen(false)
                onOpenAccountModal()
              }}
              className="flex w-full items-center gap-2 rounded-xl px-2.5 py-2 text-xs font-medium text-zinc-300 transition active:scale-[0.98] hover:bg-white/[0.06] hover:text-white"
            >
              <UserPlus size={14} />
              <span>{t('Añadir cuenta Microsoft u Offline', 'Add Microsoft or Offline account')}</span>
            </button>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  )
}
