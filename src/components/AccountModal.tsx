import { useState } from 'react'
import { ShieldCheck, User, Loader2 } from 'lucide-react'
import Modal from './Modal'
import { useI18n } from '../lib/i18n'
import {
  formatError,
  isTauriRuntime,
  tauriApi,
  type AccountsStore,
} from '../lib/tauri'

interface AccountModalProps {
  onClose(): void
  onAccountsUpdated(store: AccountsStore, message: string): void
}

export default function AccountModal({
  onClose,
  onAccountsUpdated,
}: AccountModalProps) {
  const [mode, setMode] = useState<'offline' | 'microsoft'>('microsoft')
  const [username, setUsername] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const { t } = useI18n()

  const handleClose = () => {
    if (busy && isTauriRuntime()) {
      void tauriApi.auth.cancelMicrosoftDeviceLogin().catch(() => {})
    }
    onClose()
  }

  const handleCreateOffline = async (event: React.FormEvent) => {
    event.preventDefault()
    if (!username.trim() || busy) return
    setBusy(true)
    setError('')
    try {
      const updated = await tauriApi.auth.createOfflineAccount(username.trim())
      onAccountsUpdated(
        updated,
        t(
          `Cuenta local «${username.trim()}» creada.`,
          `Local account "${username.trim()}" created.`,
        ),
      )
      onClose()
    } catch (err) {
      setError(formatError(err))
    } finally {
      setBusy(false)
    }
  }

  const handleMicrosoftLogin = async () => {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      const updated = await tauriApi.auth.loginMicrosoftWebview()
      onAccountsUpdated(
        updated,
        t(
          'Cuenta Premium Microsoft conectada y cifrada en el llavero del sistema.',
          'Microsoft Premium account signed in and encrypted in system keychain.',
        ),
      )
      onClose()
    } catch (err) {
      const msg = formatError(err)
      if (!msg.toLowerCase().includes('cancelado') && !msg.toLowerCase().includes('cancel')) {
        setError(msg)
      }
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal
      title={t('Añadir cuenta', 'Add account')}
      subtitle={t('Cuenta Premium de Microsoft o perfil local', 'Microsoft Premium account or local profile')}
      onClose={handleClose}
    >
      <div className="space-y-5 p-5">
        <div className="grid grid-cols-2 gap-1.5 rounded-xl border border-white/[0.08] bg-[#0F1218] p-1">
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              setMode('microsoft')
              setError('')
            }}
            className={`flex items-center justify-center gap-1.5 rounded-lg py-2 text-xs font-semibold transition ${
              mode === 'microsoft'
                ? 'orbit-accent-bg text-white'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <ShieldCheck size={14} />
            <span>Premium · Microsoft</span>
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              setMode('offline')
              setError('')
            }}
            className={`flex items-center justify-center gap-1.5 rounded-lg py-2 text-xs font-semibold transition ${
              mode === 'offline'
                ? 'orbit-accent-bg text-white'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <User size={14} />
            <span>{t('Cuenta Local', 'Local Account')}</span>
          </button>
        </div>

        {mode === 'offline' ? (
          <form onSubmit={handleCreateOffline} className="space-y-4">
            <div>
              <label className="mb-1.5 block text-xs font-semibold text-zinc-300">
                {t('Nombre de jugador', 'Player username')}
              </label>
              <input
                autoFocus
                required
                minLength={3}
                maxLength={16}
                pattern="[A-Za-z0-9_]{3,16}"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder="Steve"
                className="sk-input"
              />
              <p className="mt-1.5 text-[11px] text-zinc-500">
                {t(
                  'Entre 3 y 16 caracteres (letras, números o guion bajo). Se genera un UUID local único para juego Offline/LAN.',
                  'Between 3 and 16 characters (letters, numbers, or underscore). Generates a unique local UUID for Offline/LAN play.',
                )}
              </p>
            </div>

            {error && (
              <div
                role="alert"
                className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-300"
              >
                {error}
              </div>
            )}

            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={handleClose} className="sk-btn-secondary">
                {t('Cancelar', 'Cancel')}
              </button>
              <button
                type="submit"
                disabled={busy || username.trim().length < 3}
                className="sk-btn-primary"
              >
                {busy && <Loader2 size={14} className="animate-spin" />}
                <span>{t('Crear perfil local', 'Create local profile')}</span>
              </button>
            </div>
          </form>
        ) : (
          <div className="space-y-4">
            <div className="rounded-xl border border-white/[0.08] bg-[#0F1218] p-4">
              <div className="flex items-center gap-3">
                <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-emerald-500/15">
                  <svg width="20" height="20" viewBox="0 0 21 21" aria-hidden="true">
                    <rect x="1" y="1" width="9" height="9" fill="#F25022" />
                    <rect x="11" y="1" width="9" height="9" fill="#7FBA00" />
                    <rect x="1" y="11" width="9" height="9" fill="#00A4EF" />
                    <rect x="11" y="11" width="9" height="9" fill="#FFB900" />
                  </svg>
                </span>
                <div>
                  <p className="text-xs font-bold text-white">
                    {t('Cuenta oficial de Minecraft', 'Official Minecraft account')}
                  </p>
                  <p className="mt-0.5 text-[11px] leading-4 text-zinc-400">
                    {t(
                      'Se abrirá la ventana oficial de Microsoft para iniciar sesión directamente. Tu sesión queda cifrada en el llavero del sistema.',
                      'The official Microsoft sign-in window will open directly. Your session is encrypted in your OS keychain.',
                    )}
                  </p>
                </div>
              </div>
            </div>

            <button
              type="button"
              disabled={busy}
              onClick={() => void handleMicrosoftLogin()}
              className="sk-btn-primary w-full py-2.5"
            >
              {busy ? (
                <>
                  <Loader2 size={14} className="animate-spin" />
                  <span>
                    {t('Esperando inicio de sesión en Microsoft...', 'Waiting for Microsoft sign-in...')}
                  </span>
                </>
              ) : (
                <>
                  <svg width="14" height="14" viewBox="0 0 21 21" aria-hidden="true">
                    <rect x="1" y="1" width="9" height="9" fill="#F25022" />
                    <rect x="11" y="1" width="9" height="9" fill="#7FBA00" />
                    <rect x="1" y="11" width="9" height="9" fill="#00A4EF" />
                    <rect x="11" y="11" width="9" height="9" fill="#FFB900" />
                  </svg>
                  <span>{t('Iniciar sesión con Microsoft', 'Sign in with Microsoft')}</span>
                </>
              )}
            </button>

            {busy && (
              <button
                type="button"
                onClick={handleClose}
                className="sk-btn-secondary w-full py-2"
              >
                {t('Cancelar', 'Cancel')}
              </button>
            )}

            {error && (
              <div
                role="alert"
                className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-xs leading-5 text-rose-300"
              >
                {error}
              </div>
            )}
          </div>
        )}
      </div>
    </Modal>
  )
}
