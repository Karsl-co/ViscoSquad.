import { invoke } from '@tauri-apps/api/core'
import { isTauriRuntime, type ModLoader } from './tauri'

export interface CatalogEntry {
  id: string
  revision: number
  name: string
  description: string
  version: string
  loader: ModLoader
  loaderVersion?: string
  memoryMb: number
  modrinthProjectId?: string
  modrinthVersionId?: string
  communityPack?: boolean
  iconUrl?: string
}
export interface CommunityCatalogData {
  schemaVersion: 1
  title: string
  instances: CatalogEntry[]
}

export function parseCatalog(value: unknown): CommunityCatalogData {
  if (!value || typeof value !== 'object') throw new Error('Catálogo inválido.')
  const source = value as { schemaVersion?: number; modpacks?: unknown[] }
  if (source.schemaVersion === 1 && Array.isArray(source.modpacks)) {
    const loaders: Record<string, ModLoader> = { vanilla: 'Vanilla', forge: 'Forge', fabric: 'Fabric', neoforge: 'NeoForge', quilt: 'Quilt' }
    value = {
      schemaVersion: 1, title: 'Comunidad de la ViscoSquad',
      instances: source.modpacks.filter((item: any) => item && !item.retired).map((item: any) => ({
        id: item.id, name: item.name, description: item.summary ?? '',
        revision: Date.parse(item.updatedAt ?? item.latest?.updatedAt),
        version: item.latest?.minecraft, loader: loaders[item.latest?.loader],
        loaderVersion: item.latest?.loaderVersion, memoryMb: 4096, communityPack: true,
        iconUrl: typeof item.icon === 'string' && /^assets\/[a-zA-Z0-9/_.-]+$/.test(item.icon)
          ? `https://raw.githubusercontent.com/Posho07208/RustCraft-Catalog/main/catalog/${item.icon}` : undefined,
      })),
    }
  }
  const data = value as CommunityCatalogData
  if (data.schemaVersion !== 1 || typeof data.title !== 'string' || data.title.length > 100 ||
    !Array.isArray(data.instances) || data.instances.length > 200) throw new Error('Formato de catálogo no compatible.')
  const ids = new Set<string>()
  for (const entry of data.instances) {
    if (!entry || typeof entry !== 'object' ||
      typeof entry.id !== 'string' || !/^[a-z0-9-]{1,64}$/.test(entry.id) || ids.has(entry.id) ||
      !Number.isSafeInteger(entry.revision) || entry.revision < 1 ||
      typeof entry.name !== 'string' || !entry.name.trim() || entry.name.length > 80 ||
      typeof entry.description !== 'string' || entry.description.length > 1000 ||
      typeof entry.version !== 'string' || !/^[a-zA-Z0-9._-]{1,40}$/.test(entry.version) ||
      !['Vanilla', 'Fabric', 'Forge', 'NeoForge', 'Quilt'].includes(entry.loader) ||
      !Number.isInteger(entry.memoryMb) || entry.memoryMb < 1024 || entry.memoryMb > 32768) {
      throw new Error('Hay una instancia inválida en el catálogo.')
    }
    for (const field of [entry.loaderVersion, entry.modrinthProjectId, entry.modrinthVersionId]) {
      if (field !== undefined && (typeof field !== 'string' || !/^[a-zA-Z0-9._+-]{1,100}$/.test(field)))
        throw new Error('Versión o identificador del catálogo inválido.')
    }
    if (!!entry.modrinthProjectId !== !!entry.modrinthVersionId)
      throw new Error('Los modpacks requieren un proyecto y una versión fija.')
    ids.add(entry.id)
  }
  return data
}

export async function fetchCatalog(): Promise<CommunityCatalogData | null> {
  if (!isTauriRuntime()) {
    const response = await fetch('https://raw.githubusercontent.com/Posho07208/RustCraft-Catalog/main/catalog/index.json', { signal: AbortSignal.timeout(15_000) })
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    return parseCatalog(await response.json())
  }
  const value = await invoke<unknown>('fetch_community_catalog')
  return value === null ? null : parseCatalog(value)
}
