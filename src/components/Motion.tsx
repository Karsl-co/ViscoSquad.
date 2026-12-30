import { createContext, useContext, type ReactNode } from 'react'
import { motion, MotionConfig, useReducedMotion, type HTMLMotionProps } from 'framer-motion'
import { appleSpring, tactile } from '../utils/animations'

const MotionPreference = createContext(false)

export function MotionProvider({ enabled, children }: { enabled: boolean; children: ReactNode }) {
  const systemReduced = useReducedMotion()
  const reduced = !enabled || !!systemReduced
  return (
    <MotionPreference.Provider value={reduced}>
      <MotionConfig transition={appleSpring} reducedMotion={reduced ? 'always' : 'never'}>
        {children}
      </MotionConfig>
    </MotionPreference.Provider>
  )
}

export function useMotionPreference() {
  return useContext(MotionPreference)
}

export function MotionButton({ children, ...props }: HTMLMotionProps<'button'>) {
  const reduced = useMotionPreference()
  return (
    <motion.button
      type="button"
      {...(!reduced && !props.disabled ? tactile : {})}
      {...props}
    >
      {children}
    </motion.button>
  )
}

export function MacSwitch({
  checked,
  onChange,
  label,
  disabled = false,
}: {
  checked: boolean
  onChange(value: boolean): void
  label: string
  disabled?: boolean
}) {
  const reduced = useMotionPreference()
  return (
    <button
      type="button"
      role="switch"
      aria-label={label}
      aria-checked={checked}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={`relative h-5 w-9 shrink-0 rounded-full transition-colors ${
        checked ? 'orbit-accent-bg' : 'bg-white/[0.14]'
      } ${disabled ? 'opacity-40 cursor-not-allowed' : 'cursor-pointer'}`}
    >
      <motion.span
        className="absolute left-0.5 top-0.5 block h-4 w-4 rounded-full bg-white shadow"
        animate={{ x: checked ? 16 : 0 }}
        transition={reduced ? { duration: 0 } : appleSpring}
      />
    </button>
  )
}
