import { motion } from 'framer-motion'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { Copy, Download, Loader2, Minus, Square, X } from 'lucide-react'
import AccountSwitcher from './AccountSwitcher'
import { appleSpring } from '../utils/animations'
import { useMotionPreference } from './Motion'
import { useI18n } from '../lib/i18n'
import { isTauriRuntime, type Account } from '../lib/tauri'

interface TitleBarProps {
  home?: boolean
  maximized: boolean
  accounts: Account[]
  account: Account | null
  activeSkinUrl?: string | null
  availableUpdateVersion?: string | null
  updatingLauncher?: boolean
  onInstallUpdate?(): void
  onSelectAccount(accountId: string): void
  onRemoveAccount(accountId: string): void
  onOpenAccountModal(): void
}

/**
 * Barra superior invisible arrastrable (frameless) que nunca tapa la portada Hero,
 * con píldora flotante de perfil y controles de ventana minimalistas en la esquina superior derecha.
 */
export default function TitleBar({
  home,
  maximized,
  accounts,
  account,
  activeSkinUrl,
  availableUpdateVersion = null,
  updatingLauncher = false,
  onInstallUpdate,
  onSelectAccount,
  onRemoveAccount,
  onOpenAccountModal,
}: TitleBarProps) {
  const { t } = useI18n()
  const reduced = useMotionPreference()

  const runWindowAction = (action: 'minimize' | 'toggleMaximize' | 'close') => {
    if (!isTauriRuntime()) return
    void getCurrentWindow()
      [action]()
      .catch(() => {})
  }

  return (
    <header className="orbyn-hero-overlay pointer-events-none absolute inset-x-0 top-0 z-40 flex h-16 select-none items-start justify-between">
      {/* Zona invisible arrastrable (no obstruye el arte Hero ni el dock izquierdo) */}
      <div
        data-tauri-drag-region
        onDoubleClick={() => runWindowAction('toggleMaximize')}
        className="pointer-events-auto h-11 flex-1 cursor-default"
      />

      {/* Clúster superior derecho flotante: actualización + píldora de perfil + controles de ventana */}
      <div
        className={home ? 'pointer-events-auto flex items-center gap-2 pr-7 pt-10' : 'pointer-events-auto flex items-center gap-2 pr-3.5 pt-3'}
        onDoubleClick={(e) => e.stopPropagation()}
      >
        {availableUpdateVersion && onInstallUpdate && (
          <motion.button
            type="button"
            disabled={updatingLauncher}
            whileHover={reduced ? undefined : { scale: 1.03 }}
            whileTap={reduced ? undefined : { scale: 0.95 }}
            transition={appleSpring}
            onClick={onInstallUpdate}
            title={t(
              `Actualizar automáticamente a v${availableUpdateVersion}`,
              `Auto-update to v${availableUpdateVersion}`,
            )}
            className="inline-flex h-10 items-center gap-1.5 rounded-2xl border border-emerald-400/40 bg-emerald-500/20 px-3 font-mono text-[11px] font-semibold text-emerald-200 shadow-xl backdrop-blur-xl transition hover:border-emerald-300/70 hover:bg-emerald-500/30 hover:text-white disabled:opacity-60"
          >
            {updatingLauncher ? (
              <Loader2 size={12} className="animate-spin" />
            ) : (
              <Download size={12} />
            )}
            <span>
              {updatingLauncher
                ? t('Actualizando...', 'Updating...')
                : `${t('Actualizar', 'Update')} v${availableUpdateVersion}`}
            </span>
          </motion.button>
        )}

        {/* Píldora flotante de perfil (Skin head + usuario + Microsoft / Local Offline) */}
        <AccountSwitcher
          heroPill
          accounts={accounts}
          account={account}
          activeSkinUrl={activeSkinUrl}
          onSelectAccount={onSelectAccount}
          onRemoveAccount={onRemoveAccount}
          onOpenAccountModal={onOpenAccountModal}
        />

        {/* Controles minimalistas flotantes de ventana (Minimizar, Maximizar/Restaurar, Cerrar) */}
        <div className={home ? 'absolute right-2 top-0 flex gap-0.5 drop-shadow-lg' : 'orbyn-hero-glass flex h-10 items-center gap-0.5 rounded-2xl p-1'}>
          <motion.button
            type="button"
            whileHover={reduced ? undefined : { scale: 1.08 }}
            whileTap={reduced ? undefined : { scale: 0.92 }}
            transition={appleSpring}
            onClick={() => runWindowAction('minimize')}
            aria-label={t('Minimizar', 'Minimize')}
            className="flex h-8 w-8 items-center justify-center rounded-xl text-zinc-300 transition-colors hover:bg-white/[0.12] hover:text-white"
          >
            <Minus size={13} strokeWidth={1.9} />
          </motion.button>
          <motion.button
            type="button"
            whileHover={reduced ? undefined : { scale: 1.08 }}
            whileTap={reduced ? undefined : { scale: 0.92 }}
            transition={appleSpring}
            onClick={() => runWindowAction('toggleMaximize')}
            aria-label={maximized ? t('Restaurar', 'Restore') : t('Maximizar', 'Maximize')}
            className="flex h-8 w-8 items-center justify-center rounded-xl text-zinc-300 transition-colors hover:bg-white/[0.12] hover:text-white"
          >
            {maximized ? (
              <Copy size={11} strokeWidth={1.9} />
            ) : (
              <Square size={11} strokeWidth={1.9} />
            )}
          </motion.button>
          <motion.button
            type="button"
            whileHover={reduced ? undefined : { scale: 1.08 }}
            whileTap={reduced ? undefined : { scale: 0.92 }}
            transition={appleSpring}
            onClick={() => runWindowAction('close')}
            aria-label={t('Cerrar', 'Close')}
            className="flex h-8 w-8 items-center justify-center rounded-xl text-zinc-300 transition-colors hover:bg-rose-500/90 hover:text-white"
          >
            <X size={14} strokeWidth={1.9} />
          </motion.button>
        </div>
      </div>
    </header>
  )
}
