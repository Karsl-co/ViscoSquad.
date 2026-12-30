import { useEffect, useMemo, useRef, useState } from 'react'
import { useIsPresent } from 'framer-motion'
import { toAssetUrl, type CoverMediaType, type Instance, type ModLoader } from '../lib/tauri'
import { usePowerSaveMode } from '../lib/powerSave'

const WALLPAPERS = [
  'snow-pine-forest', 'snow-mountain-range', 'snow-hills-sunset',
  'snow-plains-evening', 'snow-night-moon', 'snow-desert-sunset',
]

export function wallpaperForName(name: string) {
  let hash = 2166136261
  for (const char of name) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619)
  return `/wallpapers/${WALLPAPERS[(hash >>> 0) % WALLPAPERS.length]}.jpg`
}

export function getInstanceAccentColor(inst: Pick<Instance, 'icon' | 'loader' | 'name'>): string {
  return { Vanilla: '#22c55e', Fabric: '#eab308', Forge: '#38bdf8', NeoForge: '#f97316', Quilt: '#a855f7' }[inst.loader] ?? '#38bdf8'
}

export function inferMediaTypeFromPath(path: string | null | undefined): CoverMediaType {
  const lower = (path ?? '').toLowerCase().split(/[?#]/)[0]
  if (lower.endsWith('.mp4') || lower.endsWith('.webm')) return 'video'
  if (lower.endsWith('.gif')) return 'gif'
  return 'image'
}

// Compatibility with content cards: icons are never promoted to backgrounds.
export function AtmosphericShaderFallback({ name = 'Orbyn' }: {
  icon?: string; iconDataUrl?: string | null; iconUrl?: string | null
  loader?: ModLoader; name?: string; paused?: boolean; compact?: boolean
}) {
  return <img src={wallpaperForName(name)} alt="" className="h-full w-full object-cover" />
}

interface CoverMediaProps {
  instance?: Instance | null
  globalBackgroundPath?: string | null
  globalBackgroundType?: CoverMediaType | null
  paused?: boolean
  muted?: boolean
  kenBurns?: boolean
  compact?: boolean
  className?: string
}
type Candidate = { src: string; type: CoverMediaType; remote?: boolean }

function snapshot(media: HTMLVideoElement | HTMLImageElement): string | null {
  try {
    const canvas = document.createElement('canvas')
    const width = media instanceof HTMLVideoElement ? media.videoWidth : media.naturalWidth
    const height = media instanceof HTMLVideoElement ? media.videoHeight : media.naturalHeight
    if (!width || !height) return null
    const scale = Math.min(1, 1920 / width, 1080 / height)
    canvas.width = Math.round(width * scale)
    canvas.height = Math.round(height * scale)
    canvas.getContext('2d')?.drawImage(media, 0, 0, canvas.width, canvas.height)
    const data = canvas.toDataURL('image/webp', 0.88)
    canvas.width = canvas.height = 0
    return data
  } catch { return null }
}

function MediaLayer({ candidate, paused, staticMode, release, fallback, kenBurns, muted, fail }: {
  candidate: Candidate; paused: boolean; staticMode: boolean; release: boolean
  fallback: string; kenBurns: boolean; muted: boolean; fail(): void
}) {
  const videoRef = useRef<HTMLVideoElement>(null)
  const [poster, setPoster] = useState<string | null>(null)
  const animated = candidate.type !== 'image'
  const freezeGif = candidate.type === 'gif' && (staticMode || release || paused)
  const freezeVideo = candidate.type === 'video' && (staticMode || release)
  const showStatic = (freezeGif || freezeVideo) && !!poster
  const stopVideo = paused || freezeVideo
  useEffect(() => {
    const video = videoRef.current
    if (!video) return
    if (stopVideo) {
      video.pause()
      setPoster(snapshot(video))
    } else {
      void video.play().catch(() => {})
    }
    return () => {
      video.pause()
    }
  }, [stopVideo, showStatic])
  useEffect(() => {
    const video = videoRef.current
    if (video && !video.hasAttribute('src')) video.src = candidate.src
    return () => {
      // Release the decoder immediately on unmount, including exited hero layers.
      if (video) { video.pause(); video.removeAttribute('src'); video.load() }
    }
  }, [showStatic, candidate.src])

  if (showStatic) return <img src={poster ?? fallback} alt="" className="h-full w-full object-cover" />
  if (candidate.type === 'video') {
    return <video
      ref={videoRef} src={candidate.src} poster={poster ?? fallback}
      autoPlay={!stopVideo} loop muted={muted} playsInline preload={stopVideo ? 'auto' : 'metadata'}
      onLoadedData={(event) => setPoster(snapshot(event.currentTarget))}
      onError={fail} className="h-full w-full object-cover"
    />
  }
  return <img
    src={candidate.src} alt="" referrerPolicy="no-referrer" decoding="async"
    onError={fail}
    onLoad={(event) => {
      const image = event.currentTarget
      if (candidate.remote && (image.naturalWidth < 640 || image.naturalHeight < 360)) {
        fail()
      } else if (candidate.type === 'gif') setPoster(snapshot(image))
    }}
    className={`h-full w-full object-cover ${kenBurns && !paused && !staticMode && !animated ? 'orbyn-ken-burns' : ''}`}
  />
}

function Waterfall({ candidates, ...props }: {
  candidates: Candidate[]; paused: boolean; staticMode: boolean; release: boolean
  fallback: string; kenBurns: boolean; muted: boolean
}) {
  const [index, setIndex] = useState(0)
  const candidate = candidates[index]
  return candidate ? <MediaLayer
    key={candidate.src} candidate={candidate} {...props}
    fail={() => setIndex((value) => value + 1)}
  /> : <AtmosphericShaderFallback />
}

export default function CoverMedia({
  instance, globalBackgroundPath, globalBackgroundType,
  paused = false, muted = true, kenBurns = true, compact = false, className = '',
}: CoverMediaProps) {
  const power = usePowerSaveMode()
  const present = useIsPresent()
  const fallback = wallpaperForName(instance?.name ?? 'Orbyn')
  const candidates = useMemo(() => {
    const list: Candidate[] = []
    const addLocal = (path?: string | null, type?: CoverMediaType | null) => {
      if (!path) return
      const src = toAssetUrl(path)
      if (src) list.push({ src: `${src}?v=${instance?.coverRevision ?? 0}`, type: type ?? inferMediaTypeFromPath(path) })
    }
    addLocal(globalBackgroundPath, globalBackgroundType)
    addLocal(instance?.coverPath, instance?.coverMediaType)
    addLocal(instance?.galleryCoverPath, 'image')
    for (const url of [instance?.coverUrl, ...(instance?.galleryUrls ?? [])]) {
      if (url?.startsWith('https://') && !list.some((c) => c.src === url)) {
        list.push({ src: url, type: inferMediaTypeFromPath(url), remote: true })
      }
    }
    list.push({ src: fallback, type: 'image' })
    return list
  }, [instance?.coverPath, instance?.coverMediaType, instance?.galleryCoverPath,
    instance?.coverUrl, instance?.galleryUrls, instance?.coverRevision, globalBackgroundPath, globalBackgroundType, fallback])
  return <div className={`relative h-full w-full overflow-hidden bg-[#080A0F] ${className}`}>
    <Waterfall
      key={candidates.map((c) => c.src).join('|')} candidates={candidates}
      paused={paused || power.paused || !present}
      staticMode={power.staticBackground || compact}
      release={power.running}
      muted={muted}
      fallback={fallback} kenBurns={kenBurns && !compact}
    />
  </div>
}
