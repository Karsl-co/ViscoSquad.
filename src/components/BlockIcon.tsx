import { useId } from 'react'
import planks from '../assets/blocks/oak_planks.png'
import grassTop from '../assets/blocks/grass_block_top.png'
import grassSide from '../assets/blocks/grass_block_side.png'
import dirt from '../assets/blocks/dirt.png'
import craftingTop from '../assets/blocks/crafting_table_top.png'
import craftingSide from '../assets/blocks/crafting_table_side.png'
import diamond from '../assets/blocks/diamond_block.png'
import obsidian from '../assets/blocks/obsidian.png'
import stone from '../assets/blocks/stone.png'
import bricks from '../assets/blocks/bricks.png'

export const blockIcons = [
  ['block:oak_planks', 'Tablones de roble'],
  ['block:grass', 'Bloque de césped'],
  ['block:crafting_table', 'Mesa de crafteo'],
  ['block:diamond', 'Bloque de diamante'],
  ['block:obsidian', 'Obsidiana'],
  ['block:stone', 'Piedra'],
  ['block:dirt', 'Tierra'],
  ['block:bricks', 'Ladrillos'],
] as const

// Existing profiles keep their saved icon; render legacy emoji as blocks.
const legacy: Record<string, string> = {
  '🪵': 'block:oak_planks', '🌿': 'block:grass', '🧱': 'block:bricks',
  '💎': 'block:diamond', '🌑': 'block:obsidian', '⛏️': 'block:stone',
  '🌋': 'block:obsidian', '🪐': 'block:obsidian', '🍄': 'block:grass', '🏰': 'block:bricks',
}
const textures: Record<string, { top: string; side: string }> = {
  'block:oak_planks': { top: planks, side: planks },
  'block:grass': { top: grassTop, side: grassSide },
  'block:crafting_table': { top: craftingTop, side: craftingSide },
  'block:diamond': { top: diamond, side: diamond },
  'block:obsidian': { top: obsidian, side: obsidian },
  'block:stone': { top: stone, side: stone },
  'block:dirt': { top: dirt, side: dirt },
  'block:bricks': { top: bricks, side: bricks },
}

export default function BlockIcon({ icon, size = 40 }: { icon: string; size?: number }) {
  const tint = useId().replace(/:/g, '')
  const key = legacy[icon] ?? icon
  const texture = textures[key] ?? textures['block:oak_planks']
  return <svg width={size} height={size} viewBox="0 0 64 68" aria-hidden="true" focusable="false" className="block-icon">
    <defs>
      <filter id={tint} colorInterpolationFilters="sRGB">
        <feColorMatrix type="matrix" values=".48 0 0 0 0  0 .77 0 0 0  0 0 .26 0 0  0 0 0 1 0" />
      </filter>
    </defs>
    <ellipse cx="32" cy="62" rx="25" ry="4" fill="#000" opacity=".25" />
    <image href={texture.top} width="16" height="16" transform="matrix(1.875 .9375 -1.875 .9375 32 2)" filter={key === 'block:grass' ? `url(#${tint})` : undefined} />
    <image href={texture.side} width="16" height="16" transform="matrix(1.875 .9375 0 1.875 2 17)" />
    <path d="M2 17 32 32 32 62 2 47Z" fill="#000" opacity=".12" />
    <image href={texture.side} width="16" height="16" transform="matrix(1.875 -.9375 0 1.875 32 32)" />
    <path d="M32 32 62 17 62 47 32 62Z" fill="#000" opacity=".3" />
    <path d="M2 17 32 2 62 17 62 47 32 62 2 47Z" fill="none" stroke="#000" strokeOpacity=".18" strokeWidth=".6" />
  </svg>
}
