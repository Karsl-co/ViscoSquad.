export { default as OrbynLogo } from './OrbynLogo'

export function ModrinthLogo({
  size = 15,
  className = '',
}: {
  size?: number
  className?: string
}) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      className={className}
      aria-hidden="true"
    >
      <path
        d="M12 2.25a9.75 9.75 0 1 0 9.65 11.17l-2.07-.56A7.63 7.63 0 1 1 18.8 8.4l1.94-.82A9.75 9.75 0 0 0 12 2.25Z"
        fill="currentColor"
      />
      <path
        d="M16.82 10.7a5 5 0 1 0-1.6 5.13l1.36 1.54a7.05 7.05 0 1 1 2.22-7.18l-1.98.51Z"
        fill="currentColor"
      />
      <path
        d="M12 9.45a2.55 2.55 0 1 0 2.42 3.35l-2.42-.65V9.45Z"
        fill="currentColor"
      />
    </svg>
  )
}

export function CurseForgeLogo({
  size = 15,
  className = '',
}: {
  size?: number
  className?: string
}) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="currentColor"
      className={className}
      aria-hidden="true"
    >
      <path d="M18.3 6.5H7.6l.6-2H3.1c.4 2.5 2.1 4.2 4.9 4.5-.1 1.6-.6 3.1-1.9 4.5l-.8.9h11.1l-.7-.8c-1.1-1.2-1.6-2.2-1.7-3.6 2.5-.2 4.3-1.4 4.8-3.5h-.5ZM7.2 16.2l-1.7 3.3h12.8l-1.6-3.3H7.2Z" />
    </svg>
  )
}

export function LoaderBadgeIcon({
  loader,
  size = 14,
  className,
}: {
  loader: string
  size?: number
  className?: string
}) {
  switch (loader.toLowerCase()) {
    case 'fabric':
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" className={className ?? 'text-[#E5C787]'} aria-hidden="true">
          <path
            d="M7 4.5h9.5a2.5 2.5 0 0 1 2.5 2.5v1.5h-2.5V7H8.5v10a2.5 2.5 0 0 1-5 0v-1.5h2V17a.5.5 0 0 0 1 0V6.5A2 2 0 0 1 8.5 4.5H7Z"
            fill="currentColor"
          />
          <path
            d="M8.5 7h8v10.5A2.5 2.5 0 0 1 14 20H6.5a2.5 2.5 0 0 0 2-2.5V7Z"
            fill="currentColor"
            fillOpacity="0.82"
          />
        </svg>
      )
    case 'forge':
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" className={className ?? 'text-sky-400'} aria-hidden="true">
          <path d="M4 6h16v3.2c0 1.8-1.5 3.3-3.3 3.3H15l1.6 3.5H19v2H5v-2h2.4L9 12.5H7.3C5.5 12.5 4 11 4 9.2V6Z" />
        </svg>
      )
    case 'neoforge':
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" className={className ?? 'text-orange-400'} aria-hidden="true">
          <path
            d="M4.5 5.5 9.5 9h5l5-3.5L18.5 14 12 19.5 5.5 14l-1-8.5Z"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinejoin="round"
            fill="currentColor"
            fillOpacity="0.2"
          />
          <circle cx="9.5" cy="12.5" r="1.2" fill="currentColor" />
          <circle cx="14.5" cy="12.5" r="1.2" fill="currentColor" />
        </svg>
      )
    case 'quilt':
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" className={className ?? 'text-indigo-300'} aria-hidden="true">
          <rect x="4" y="4" width="7" height="7" rx="1.8" />
          <rect x="13" y="4" width="7" height="7" rx="1.8" fillOpacity="0.65" />
          <rect x="4" y="13" width="7" height="7" rx="1.8" fillOpacity="0.65" />
          <rect x="13" y="13" width="7" height="7" rx="1.8" />
        </svg>
      )
    default:
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" className={className ?? 'text-zinc-300'} aria-hidden="true">
          <path
            d="M12 3.2 4.5 7.5v9L12 20.8l7.5-4.3v-9L12 3.2Z"
            stroke="currentColor"
            strokeWidth="1.9"
            strokeLinejoin="round"
          />
          <path d="M12 12 4.5 7.5M12 12l7.5-4.5M12 12v8.8" stroke="currentColor" strokeWidth="1.7" />
        </svg>
      )
  }
}
