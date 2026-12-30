/**
 * Logotipo minimalista original de Orbyn (orblrch.lat):
 * Anillo geométrico de trazo fino (1.75) en blanco puro con apertura sutil en diagonal
 * y núcleo circular sólido en el centro.
 */
export interface OrbynLogoProps {
  size?: number
  className?: string
  color?: string
}

export default function OrbynLogo({
  size = 28,
  className = '',
  color = '#FFFFFF',
}: OrbynLogoProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 32 32"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      aria-hidden="true"
    >
      {/* Anillo geométrico minimalista con apertura sutil en diagonal */}
      <path
        d="M 5 7 L 16 27 L 27 7 M 11 7 L 16 16 L 21 7"
        stroke={color}
        strokeWidth="2.5"
        strokeLinecap="round"
      />
      {/* Núcleo circular sólido */}
    </svg>
  )
}
