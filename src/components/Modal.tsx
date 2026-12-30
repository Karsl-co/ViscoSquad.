import { useEffect, type ReactNode } from 'react'
import { motion } from 'framer-motion'
import { X } from 'lucide-react'
import { modalVariants, reducedVariants } from '../utils/animations'
import { useMotionPreference } from './Motion'
import OrbynLogo from './OrbynLogo'

interface ModalProps {
  title: string
  subtitle?: string
  wide?: boolean
  extraWide?: boolean
  onClose(): void
  children: ReactNode
}

export default function Modal({
  title,
  subtitle,
  wide,
  extraWide,
  onClose,
  children,
}: ModalProps) {
  const reduced = useMotionPreference()

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        onClose()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [onClose])

  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: reduced ? 0 : 0.2, ease: [0.16, 1, 0.3, 1] }}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4 backdrop-blur-md select-none"
      role="dialog"
      aria-modal="true"
      aria-label={title}
    >
      <motion.div
        variants={reduced ? reducedVariants : modalVariants}
        initial="hidden"
        animate="visible"
        exit="exit"
        className={`w-full ${
          extraWide ? 'max-w-3xl' : wide ? 'max-w-2xl' : 'max-w-md'
        } overflow-hidden rounded-2xl border border-white/[0.12] bg-[#0F131B]/92 text-slate-100 shadow-[0_28px_80px_-18px_rgba(0,0,0,0.9)] backdrop-blur-2xl`}
        style={{ boxShadow: 'inset 0 1px 0 rgba(255,255,255,0.08), 0 28px 80px -18px rgba(0,0,0,0.9)' }}
      >
        <header className="flex items-center justify-between gap-3 border-b border-white/[0.07] px-5 py-4">
          <div className="flex min-w-0 items-center gap-2.5">
            <OrbynLogo size={18} className="shrink-0 opacity-90" />
            <div className="min-w-0">
              <h2 className="truncate text-[15px] font-semibold text-white">{title}</h2>
              {subtitle && <p className="mt-0.5 truncate text-xs text-slate-400">{subtitle}</p>}
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Cerrar"
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-white/[0.08] bg-[#181C25] text-slate-400 transition hover:border-white/[0.18] hover:text-white"
          >
            <X size={15} />
          </button>
        </header>
        {children}
      </motion.div>
    </motion.div>
  )
}
