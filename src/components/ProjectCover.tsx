import { useEffect, useState } from 'react'
import { Package } from 'lucide-react'
import { CurseForgeLogo, ModrinthLogo } from './BrandIcons'
import { AtmosphericShaderFallback } from './CoverMedia'
import type { ModLoader, ModrinthHit } from '../lib/tauri'

function collectCovers(hit: ModrinthHit): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const url of [hit.featured_gallery, ...(hit.gallery ?? [])]) {
    if (url && url.startsWith('https://') && !seen.has(url)) {
      seen.add(url)
      out.push(url)
    }
  }
  return out
}

function pickIcon(hit: ModrinthHit): string | null {
  return hit.icon_url && hit.icon_url.startsWith('https://') ? hit.icon_url : null
}

function pickFallbackLoader(hit: ModrinthHit): ModLoader {
  const hay = `${hit.title} ${hit.description}`.toLowerCase()
  if (hay.includes('neoforge')) return 'NeoForge'
  if (hay.includes('quilt')) return 'Quilt'
  if (hay.includes('forge')) return 'Forge'
  if (hay.includes('fabric')) return 'Fabric'
  return 'Vanilla'
}

export default function ProjectCover({
  project,
  source = 'modrinth',
  heightClass = 'h-32',
  showSourceBadge = true,
  paused = false,
}: {
  project: ModrinthHit
  source?: 'modrinth' | 'curseforge'
  heightClass?: string
  showSourceBadge?: boolean
  paused?: boolean
}) {
  const covers = collectCovers(project)
  const coversKey = covers.join('|')
  const [coverIdx, setCoverIdx] = useState(0)
  const [iconBroken, setIconBroken] = useState(false)
  const rawIconUrl = pickIcon(project)

  useEffect(() => {
    setCoverIdx(0)
    setIconBroken(false)
  }, [project.project_id, coversKey, rawIconUrl])

  const coverUrl = coverIdx < covers.length ? covers[coverIdx] : null
  const iconUrl = !iconBroken ? rawIconUrl : null

  return (
    <div
      className={`relative ${heightClass} w-full overflow-hidden border-b border-white/[0.08] bg-[#0B0D11]`}
    >
      {coverUrl ? (
        <img
          src={coverUrl}
          alt=""
          loading="lazy"
          referrerPolicy="no-referrer"
          onError={() => setCoverIdx((idx) => idx + 1)}
          className="h-full w-full object-cover opacity-90 transition duration-500 ease-out will-change-transform group-hover:scale-105 group-hover:opacity-100"
        />
      ) : (
        <div className="h-full w-full transition duration-500 ease-out group-hover:scale-105">
          <AtmosphericShaderFallback
            iconUrl={iconUrl}
            loader={pickFallbackLoader(project)}
            name={project.title}
            paused={paused}
            compact
          />
        </div>
      )}

      <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-[#12161F] via-[#12161F]/25 to-transparent" />

      {showSourceBadge && (
        <span
          title={source === 'curseforge' ? 'CurseForge' : 'Modrinth'}
          className={`absolute right-2.5 top-2.5 flex h-7 w-7 items-center justify-center rounded-lg border border-white/15 bg-black/60 backdrop-blur-md ${
            source === 'curseforge' ? 'text-[#F16436]' : 'text-sky-300'
          }`}
        >
          {source === 'curseforge' ? <CurseForgeLogo size={14} /> : <ModrinthLogo size={15} />}
        </span>
      )}

      <div className="absolute bottom-2.5 left-3 flex h-11 w-11 items-center justify-center overflow-hidden rounded-xl border border-white/15 bg-[#0B0D11] shadow-lg shadow-black/60">
        {iconUrl ? (
          <img
            src={iconUrl}
            alt={project.title}
            loading="lazy"
            referrerPolicy="no-referrer"
            onError={() => setIconBroken(true)}
            className="h-full w-full object-cover"
          />
        ) : (
          <Package size={20} className="text-sky-400" />
        )}
      </div>
    </div>
  )
}
