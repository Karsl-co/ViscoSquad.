import type { Transition, Variants } from 'framer-motion'

/** Física de resorte estilo Apple (60/120 FPS) para dock, pestañas, tarjetas y modales */
export const appleSpring: Transition = {
  type: 'spring',
  stiffness: 380,
  damping: 30,
  mass: 0.9,
}

/** Curva cúbica Apple decelerada para entradas de ventana y crossfade */
export const appleEase = [0.16, 1, 0.3, 1] as const

/** Entrada sutil al abrir la ventana principal frameless (opacity 0->1, scale 0.97->1) */
export const windowEntranceVariants: Variants = {
  hidden: { opacity: 0, scale: 0.97 },
  visible: {
    opacity: 1,
    scale: 1,
    transition: { duration: 0.38, ease: appleEase },
  },
}

/** Fundido cruzado de 400ms para portadas Hero al cambiar entre instancias */
export const heroCrossfadeVariants: Variants = {
  hidden: { opacity: 0, scale: 1.02 },
  visible: {
    opacity: 1,
    scale: 1,
    transition: { duration: 0.4, ease: appleEase },
  },
  exit: {
    opacity: 0,
    transition: { duration: 0.4, ease: appleEase },
  },
}

/** Píldora flotante elástica que emerge desde el dock lateral tipo macOS */
export const dockPillVariants: Variants = {
  hidden: { opacity: 0, x: -8, scale: 0.94 },
  visible: {
    opacity: 1,
    x: 0,
    scale: 1,
    transition: appleSpring,
  },
  exit: {
    opacity: 0,
    x: -6,
    scale: 0.96,
    transition: { duration: 0.14, ease: appleEase },
  },
}

/** Modales y paneles de cristal desde el centro con escala elástica */
export const modalVariants: Variants = {
  hidden: { opacity: 0, scale: 0.94, y: 10 },
  visible: {
    opacity: 1,
    scale: 1,
    y: 0,
    transition: appleSpring,
  },
  exit: {
    opacity: 0,
    scale: 0.95,
    y: 6,
    transition: { duration: 0.16, ease: appleEase },
  },
}

export const sheetVariants: Variants = {
  hidden: { x: '100%', opacity: 0.5 },
  visible: {
    x: 0,
    opacity: 1,
    transition: appleSpring,
  },
  exit: {
    x: '100%',
    opacity: 0.4,
    transition: { duration: 0.2, ease: appleEase },
  },
}

export const staggerContainer: Variants = {
  hidden: { opacity: 0 },
  visible: {
    opacity: 1,
    transition: {
      staggerChildren: 0.04,
      delayChildren: 0.02,
    },
  },
}

export const cardItem: Variants = {
  hidden: { opacity: 0, y: 12 },
  visible: {
    opacity: 1,
    y: 0,
    transition: appleSpring,
  },
}

/** Entrada vertical ligera (y: 12 -> 0) y desvanecimiento (opacity: 0 -> 1) entre vistas */
export const viewVariants: Variants = {
  hidden: { opacity: 0, y: 12 },
  visible: {
    opacity: 1,
    y: 0,
    transition: appleSpring,
  },
  exit: {
    opacity: 0,
    y: -4,
    transition: { duration: 0.09, ease: appleEase },
  },
}

export const reducedVariants: Variants = {
  hidden: { opacity: 0 },
  visible: { opacity: 1, transition: { duration: 0 } },
  exit: { opacity: 0, transition: { duration: 0 } },
}

export const tactile = {
  whileHover: { y: -2, scale: 1.01 },
  whileTap: { scale: 0.95 },
  transition: appleSpring,
}
