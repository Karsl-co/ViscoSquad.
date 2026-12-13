import BlockIcon from './BlockIcon'

interface InstanceIconProps {
  icon: string
  iconDataUrl?: string | null
  name?: string
  size?: number
  className?: string
}

/**
 * Muestra la foto del modpack o PNG personalizado si la instancia tiene uno guardado,
 * o el bloque isométrico 3D de Minecraft si no tiene imagen personalizada.
 */
export default function InstanceIcon({
  icon,
  iconDataUrl,
  name = '',
  size = 36,
  className = '',
}: InstanceIconProps) {
  if (iconDataUrl) {
    return (
      <img
        src={iconDataUrl}
        alt={name}
        width={size}
        height={size}
        style={{ width: size, height: size }}
        className={`rounded-lg object-cover ${className}`}
      />
    )
  }

  return <BlockIcon icon={icon} size={size} />
}
