import { convertFileSrc, invoke } from '@tauri-apps/api/core'
import { listen, type UnlistenFn } from '@tauri-apps/api/event'

export type AccountKind = 'offline' | 'microsoft'

export interface Account {
  id: string
  username: string
  kind: AccountKind
  createdAt: number
}

export interface AccountsStore {
  activeAccountId: string | null
  accounts: Account[]
}

export interface DeviceCodeResponse {
  deviceCode: string
  userCode: string
  verificationUri: string
  expiresIn: number
  interval: number
  message: string
}

export const MOD_LOADERS = ['Vanilla', 'Fabric', 'Forge', 'NeoForge', 'Quilt'] as const
export type ModLoader = (typeof MOD_LOADERS)[number]

export type PerformanceProfile = 'light' | 'competitive' | 'ultra'

export type CoverMediaType = 'video' | 'gif' | 'image'

export interface Instance {
  id: string
  name: string
  icon: string
  iconDataUrl: string | null
  coverPath?: string | null
  coverMediaType?: CoverMediaType | null
  coverUrl?: string | null
  galleryUrls?: string[]
  galleryCoverPath?: string | null
  coverRevision?: number
  version: string
  loader: ModLoader
  loaderVersion: string | null
  createdAt: number
  lastPlayed: number | null
  memoryMb: number | null
  javaPath: string | null
  jvmArgs: string | null
  performanceProfile?: PerformanceProfile | null
  installed: boolean
}

export interface HomeBackgroundItem {
  id: string
  name: string
  fileName: string
  filePath: string
  mediaType: CoverMediaType
  sizeBytes: number
  createdAt: number
}

export function toAssetUrl(localPath: string | null | undefined): string | null {
  if (!localPath) return null
  if (localPath.startsWith('https://') || localPath.startsWith('data:') || localPath.startsWith('blob:')) {
    return localPath
  }
  if (!isTauriRuntime()) return null
  try {
    return convertFileSrc(localPath)
  } catch {
    return null
  }
}

export interface CreateInstancePayload {
  name: string
  icon?: string
  customIconPath?: string | null
  version: string
  loader: ModLoader
  loaderVersion?: string | null
  memoryMb?: number | null
  javaPath?: string | null
  jvmArgs?: string | null
  performanceProfile?: PerformanceProfile | null
}

export interface UpdateInstancePayload {
  id: string
  name?: string
  icon?: string
  version?: string
  loader?: ModLoader
  loaderVersion?: string | null
  memoryMb?: number | null
  clearMemoryMb?: boolean
  javaPath?: string | null
  clearJavaPath?: boolean
  jvmArgs?: string | null
  clearJvmArgs?: boolean
  performanceProfile?: PerformanceProfile | null
  clearPerformanceProfile?: boolean
}

export interface LauncherUpdateInfo {
  available: boolean
  currentVersion: string
  version: string | null
  notes: string | null
  date: string | null
  canAutoInstall: boolean
  releaseUrl: string | null
  error: string | null
}

export interface UpdaterProgressEvent {
  stage: 'checking' | 'downloading' | 'installing' | 'restarting' | 'error' | string
  downloadedBytes: number
  totalBytes: number | null
  percent: number
  version: string | null
  error: string | null
}

export interface InstalledModItem {
  fileName: string
  enabled: boolean
  modId: string | null
  name: string
  version: string | null
  authors: string[]
  description: string | null
  loaderHint: string | null
  sizeBytes: number
  modifiedAt: number | null
}

export interface ImportModsResult {
  imported: InstalledModItem[]
  skipped: string[]
}

export type InstanceContentKind = 'mod' | 'resourcepack' | 'shader' | 'datapack'

export interface InstalledContentItem {
  fileName: string
  kind: InstanceContentKind
  enabled: boolean
  modId: string | null
  name: string
  version: string | null
  authors: string[]
  description: string | null
  loaderHint: string | null
  sizeBytes: number
  modifiedAt: number | null
}

export interface HardwareRamInfo {
  totalMb: number
  availableMb: number
  minSafeMb: number
  maxSafeMb: number
  totalGb: number
  availableGb: number
}

export interface PerformanceProfilePreset {
  id: PerformanceProfile
  name: string
  subtitle: string
  description: string
  recommendedRamMb: number
  gcEngine: string
  zgcActive: boolean
  flagsPreview: string[]
}

export interface PerformanceOverview {
  hardware: HardwareRamInfo
  presets: PerformanceProfilePreset[]
  activeProfile: PerformanceProfile | null
  currentMemoryMb: number | null
  estimatedJavaMajor: number
  fpsBoostSupported: boolean
  loader: ModLoader | null
  mcVersion: string | null
}

export interface FpsBoostModStatus {
  slug: string
  name: string
  fileName: string | null
  versionNumber: string | null
  installed: boolean
  message: string
}

export interface FpsBoostResult {
  installed: FpsBoostModStatus[]
  skipped: FpsBoostModStatus[]
  totalInstalled: number
}

export interface MinecraftVersionEntry {
  id: string
  type: 'release' | 'snapshot' | 'old_beta' | 'old_alpha' | string
  releaseTime: string
}

export interface LoaderVersionEntry {
  version: string
  recommended: boolean
  latest: boolean
}

export interface RemoteAppearance {
  version: number
  updatedAt: string | null
  updatedBy: string | null
  settings: Record<string, unknown>
}

export interface InstallProgressEvent {
  instanceId: string
  status: 'queued' | 'installing' | 'installed' | 'error' | string
  phase: string
  percent: number
  currentFile: string
  error: string | null
}

export interface GameLogEvent {
  instanceId: string
  level: 'INFO' | 'WARN' | 'ERROR' | string
  line: string
}

export interface CrashDiagnostic {
  instanceId: string
  errorType: string
  title: string
  solution: string
  missingMod: string | null
}

export interface GameExitEvent {
  instanceId: string
  exitCode: number
  durationSeconds: number
}

export interface SavedSkin {
  id: string
  name: string
  model: 'classic' | 'slim'
  dataUrl: string
}

export interface ApplySkinResult {
  message: string
  javaArguments: string[]
  binding: AccountLocalSkin
}

export interface AccountLocalSkin {
  skin: SavedSkin
  provider: string
  javaArguments: string[]
  applyLocalPack?: boolean
}

export interface ModrinthHit {
  versions?: string[]
  project_id: string
  title: string
  description: string
  icon_url: string | null
  downloads: number
  author: string
  project_type: string
  featured_gallery?: string | null
  gallery?: string[]
}

export interface ModrinthSearchResult {
  hits: ModrinthHit[]
  total_hits: number
}

export interface ProjectVersionOption {
  id: string
  name: string
  versionNumber: string
  gameVersions: string[]
  loaders: string[]
  channel: 'release' | 'beta' | 'alpha' | string
  publishedAt: string
}

export interface ModrinthProjectCompatibility {
  projectId: string
  title: string
  projectType: string
  supportedLoaders: ModLoader[]
  gameVersions: string[]
  recommendedLoader: ModLoader | null
  recommendedGameVersion: string | null
  latestVersionId: string | null
}

export interface InstallContentResult {
  message: string
  filesInstalled: number
}

export interface ModpackInstallResult {
  instance: Instance
  filesInstalled: number
  message: string
}

export interface PackStatus {
  community?: boolean
  owner?: boolean
  revision?: number
  source: string | null
  publisher: string | null
  auto: boolean
  updated: number | null
}
export type PackAction = 'viscoland' | 'sync' | 'tick' | 'unlink' | 'stop' | 'toggle' | 'publish' | 'mrpack' | 'zip'

export interface ServerStatus {
  online: boolean
  players: number | null
  maxPlayers: number | null
  latency: number | null
  versionName?: string | null
  motd?: string | null
  favicon?: string | null
}

export interface DetectedJava {
  path: string
  majorVersion: number
  managed: boolean
  label: string
}

export interface JavaStatusReport {
  hasAnyJava: boolean
  hasJava8: boolean
  hasJava17: boolean
  hasJava21: boolean
  hasJava25: boolean
  recommendedMissingMajor: number | null
  installations: DetectedJava[]
}

export interface JavaInstallProgressEvent {
  majorVersion: number
  status: 'installing' | 'installed' | 'error' | string
  phase: string
  percent: number
  javaPath: string | null
  error: string | null
}

export interface ScreenshotItem {
  id: string
  instanceId: string
  instanceName: string
  fileName: string
  modifiedAt: number
  sizeBytes: number
  width: number
  height: number
  thumbDataUrl: string
}

export interface StorageItem {
  id: string
  kind: 'instance' | 'shared' | string
  name: string
  subtitle: string | null
  path: string
  sizeBytes: number
  fileCount: number
  removable: boolean
  running: boolean
}

export interface StorageOverview {
  dataDir: string
  diskTotalBytes: number
  diskFreeBytes: number
  instancesBytes: number
  sharedBytes: number
  totalOrbynBytes: number
  items: StorageItem[]
}

export interface DeleteStorageResult {
  removedCount: number
  freedBytes: number
  skipped: string[]
}

export interface MinecraftPlayerProfile {
  username: string
  uuid: string | null
  official: boolean
  skinModel: 'classic' | 'slim' | string
  avatarDataUrl: string | null
}

export function isTauriRuntime(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window
}

export function formatError(err: unknown): string {
  if (typeof err === 'string') return err
  if (err instanceof Error) return err.message
  return String(err)
}

export type ContentProjectType =
  | 'modpack'
  | 'mod'
  | 'resourcepack'
  | 'shader'
  | 'datapack'
  | 'world'

export const tauriApi = {
  appVersion: () => invoke<string>('get_app_version'),
  systemMemoryGb: () => invoke<number>('get_system_memory_gb'),

  auth: {
    listAccounts: () => invoke<AccountsStore>('list_accounts'),
    getActiveAccount: () => invoke<Account | null>('get_active_account'),
    setActiveAccount: (accountId: string) =>
      invoke<AccountsStore>('set_active_account', { accountId }),
    createOfflineAccount: (username: string) =>
      invoke<AccountsStore>('create_offline_account', { username }),
    removeAccount: (accountId: string) =>
      invoke<AccountsStore>('remove_account', { accountId }),
    loginMicrosoftWebview: () => invoke<AccountsStore>('login_microsoft_webview'),
    startMicrosoftDeviceLogin: (clientId?: string) =>
      invoke<DeviceCodeResponse>('start_microsoft_device_login', {
        clientId: clientId?.trim() ? clientId.trim() : null,
      }),
    completeMicrosoftDeviceLogin: (params: {
      deviceCode: string
      interval: number
      expiresIn: number
      clientId?: string
    }) =>
      invoke<AccountsStore>('complete_microsoft_device_login', {
        deviceCode: params.deviceCode,
        interval: params.interval,
        expiresIn: params.expiresIn,
        clientId: params.clientId?.trim() ? params.clientId.trim() : null,
      }),
    cancelMicrosoftDeviceLogin: () => invoke<void>('cancel_microsoft_device_login'),
    refreshAccountSession: (accountId: string) =>
      invoke<boolean>('refresh_account_session', { accountId }),
  },

  instances: {
    list: () => invoke<Instance[]>('list_instances'),
    get: (id: string) => invoke<Instance>('get_instance', { id }),
    create: (payload: CreateInstancePayload) =>
      invoke<Instance>('create_instance', { payload }),
    setCustomIcon: (id: string, sourcePath: string) =>
      invoke<Instance>('set_instance_custom_icon', { id, sourcePath }),
    setCustomCover: (id: string, sourcePath: string) =>
      invoke<Instance>('set_instance_custom_cover', { id, sourcePath }),
    clearCustomCover: (id: string) =>
      invoke<Instance>('clear_instance_custom_cover', { id }),
    update: (payload: UpdateInstancePayload) =>
      invoke<Instance>('update_instance', { payload }),
    delete: (id: string, deleteFiles = false) =>
      invoke<Instance[]>('delete_instance', { id, deleteFiles }),
    openFolder: (id: string) => invoke<void>('open_instance_folder', { id }),
  },

  backgrounds: {
    list: () => invoke<HomeBackgroundItem[]>('list_home_backgrounds'),
    add: (sourcePath: string) =>
      invoke<HomeBackgroundItem>('add_home_background', { sourcePath }),
    delete: (fileName: string) =>
      invoke<HomeBackgroundItem[]>('delete_home_background', { fileName }),
  },

  minecraft: {
    versions: () => invoke<MinecraftVersionEntry[]>('fetch_minecraft_versions'),
    loaderVersions: (mcVersion: string, loader: ModLoader) =>
      invoke<LoaderVersionEntry[]>('fetch_loader_versions', { mcVersion, loader }),
    install: (params: {
      instanceId: string
      mcVersion: string
      loader: ModLoader
      loaderVersion?: string | null
      javaPath?: string | null
    }) =>
      invoke<string>('install_minecraft_instance', {
        instanceId: params.instanceId,
        mcVersion: params.mcVersion,
        loader: params.loader,
        loaderVersion: params.loaderVersion ?? null,
        javaPath: params.javaPath?.trim() ? params.javaPath.trim() : null,
      }),
    launch: (config: {
      instanceId: string
      accountId: string
      ramMb: number
      javaPath?: string | null
      serverAddress?: string | null
      serverName?: string | null
    }) =>
      invoke<void>('launch_minecraft_instance', {
        config: {
          instanceId: config.instanceId,
          accountId: config.accountId,
          ramMb: config.ramMb,
          javaPath: config.javaPath?.trim() ? config.javaPath.trim() : null,
          serverAddress: config.serverAddress?.trim() ? config.serverAddress.trim() : null,
          serverName: config.serverName?.trim() ? config.serverName.trim() : null,
        },
      }),
    stop: (instanceId: string) =>
      invoke<boolean>('stop_minecraft_instance', { instanceId }),
    runningInstances: () => invoke<string[]>('get_running_instances'),
  },

  skins: {
    list: () => invoke<SavedSkin[]>('list_saved_skins'),
    importLocal: (sourcePath: string, name: string, model: 'classic' | 'slim') =>
      invoke<SavedSkin>('import_local_skin', { sourcePath, name, model }),
    importByUsername: (username: string) =>
      invoke<SavedSkin>('import_skin_by_username', { username }),
    downloadDefault: (name: string, model: 'classic' | 'slim') =>
      invoke<SavedSkin>('download_default_skin', { name, model }),
    remove: (skinId: string) => invoke<void>('delete_saved_skin', { skinId }),
    apply: (params: {
      skinId: string
      accountId: string
      model: 'classic' | 'slim'
      offlineProvider?: string
      applyLocalPack?: boolean
    }) =>
      invoke<ApplySkinResult>('apply_skin', {
        skinId: params.skinId,
        accountId: params.accountId,
        model: params.model,
        offlineProvider: params.offlineProvider ?? null,
        applyLocalPack: params.applyLocalPack ?? null,
      }),
    getLocalSkin: (accountId: string) =>
      invoke<AccountLocalSkin | null>('get_account_local_skin', { accountId }),
    getCurrentSkin: (accountId: string) =>
      invoke<AccountLocalSkin | null>('get_account_skin', { accountId }),
  },

  content: {
    packStatus: (instanceId: string) =>
      invoke<PackStatus>('pack_action', { instanceId, action: 'status' }),
    packAction: (instanceId: string, action: PackAction, destination?: string) =>
      invoke<boolean | null>('pack_action', { instanceId, action, destination }),
    hydrateCovers: () => invoke<Instance[]>('hydrate_instance_covers'),
    search: (query: {
      anyVersions?: string[]
      query: string
      projectType: ContentProjectType
      version: string
      loader: string
      offset: number
      limit?: number
    }) => invoke<ModrinthSearchResult>('search_modrinth', { query }),
    versions: (projectId: string) =>
      invoke<ProjectVersionOption[]>('list_modrinth_versions', { projectId }),
    inspect: (projectId: string) =>
      invoke<ModrinthProjectCompatibility>('inspect_modrinth_project', { projectId }),
    installModpack: (params: {
      projectId: string
      versionId?: string | null
      javaPath?: string | null
    }) =>
      invoke<ModpackInstallResult>('install_modrinth_modpack', {
        projectId: params.projectId,
        versionId: params.versionId ?? null,
        javaPath: params.javaPath?.trim() ? params.javaPath.trim() : null,
      }),
    importLocalMrpack: (mrpackPath: string, javaPath?: string | null) =>
      invoke<ModpackInstallResult>('import_local_mrpack', {
        mrpackPath,
        javaPath: javaPath?.trim() ? javaPath.trim() : null,
      }),
    importEmspModpack: (emspLink: string, javaPath?: string | null) =>
      invoke<ModpackInstallResult>('import_emsp_modpack', {
        emspLink,
        javaPath: javaPath?.trim() ? javaPath.trim() : null,
      }),
    upgradeLoaderAndInstallMod: (params: {
      instanceId: string
      projectId: string
      targetLoader: ModLoader
      javaPath?: string | null
    }) =>
      invoke<InstallContentResult>('install_mod_with_loader_upgrade', {
        instanceId: params.instanceId,
        projectId: params.projectId,
        targetLoader: params.targetLoader,
        javaPath: params.javaPath?.trim() ? params.javaPath.trim() : null,
      }),
    createCompatibleInstanceAndInstallMod: (params: {
      projectId: string
      mcVersion: string
      loader: ModLoader
      javaPath?: string | null
    }) =>
      invoke<ModpackInstallResult>('create_compatible_instance_and_install_mod', {
        projectId: params.projectId,
        mcVersion: params.mcVersion,
        loader: params.loader,
        javaPath: params.javaPath?.trim() ? params.javaPath.trim() : null,
      }),
    install: (request: {
      projectId: string
      instanceId: string
      version: string
      loader: string
    }) => invoke<InstallContentResult>('install_modrinth_content', { request }),
    listInstalled: (instanceId: string) =>
      invoke<InstalledContentItem[]>('list_instance_content', { instanceId }),
    toggleInstalled: (
      instanceId: string,
      kind: InstanceContentKind,
      fileName: string,
      enabled: boolean,
    ) =>
      invoke<InstalledContentItem>('toggle_instance_content', {
        instanceId,
        kind,
        fileName,
        enabled,
      }),
    removeInstalled: (instanceId: string, kind: InstanceContentKind, fileName: string) =>
      invoke<void>('delete_instance_content', { instanceId, kind, fileName }),
  },

  curseforge: {
    hasApiKey: () => invoke<boolean>('has_curseforge_api_key'),
    saveApiKey: (apiKey: string) => invoke<boolean>('save_curseforge_api_key', { apiKey }),
    deleteApiKey: () => invoke<boolean>('delete_curseforge_api_key'),
    search: (query: {
      query: string
      projectType: ContentProjectType
      version: string
      loader: string
      offset: number
      limit?: number
    }) => invoke<ModrinthSearchResult>('search_curseforge', { query }),
    versions: (projectId: number) =>
      invoke<ProjectVersionOption[]>('list_curseforge_versions', { projectId }),
    inspect: (projectId: number) =>
      invoke<ModrinthProjectCompatibility>('inspect_curseforge_project', { projectId }),
    installModpack: (params: {
      projectId: number
      fileId?: number | null
      javaPath?: string | null
    }) =>
      invoke<ModpackInstallResult>('install_curseforge_modpack', {
        projectId: params.projectId,
        fileId: params.fileId ?? null,
        javaPath: params.javaPath?.trim() ? params.javaPath.trim() : null,
      }),
    install: (params: {
      projectId: number
      instanceId: string
      version: string
      loader: string
    }) =>
      invoke<InstallContentResult>('install_curseforge_content', {
        projectId: params.projectId,
        instanceId: params.instanceId,
        version: params.version,
        loader: params.loader,
      }),
    upgradeLoaderAndInstallMod: (params: {
      instanceId: string
      projectId: number
      targetLoader: ModLoader
      javaPath?: string | null
    }) =>
      invoke<InstallContentResult>('install_cf_mod_with_loader_upgrade', {
        instanceId: params.instanceId,
        projectId: params.projectId,
        targetLoader: params.targetLoader,
        javaPath: params.javaPath?.trim() ? params.javaPath.trim() : null,
      }),
    createCompatibleInstanceAndInstallMod: (params: {
      projectId: number
      mcVersion: string
      loader: ModLoader
      javaPath?: string | null
    }) =>
      invoke<ModpackInstallResult>('create_compatible_instance_and_install_cf_mod', {
        projectId: params.projectId,
        mcVersion: params.mcVersion,
        loader: params.loader,
        javaPath: params.javaPath?.trim() ? params.javaPath.trim() : null,
      }),
  },

  servers: {
    ping: (address: string) => invoke<ServerStatus>('ping_minecraft_server', { address }),
    addToInstance: (instanceId: string, name: string, address: string) =>
      invoke<void>('add_server_to_instance', { instanceId, name, address }),
  },

  java: {
    detect: () => invoke<JavaStatusReport>('detect_java_installations'),
    install: (majorVersion: 8 | 17 | 21 | 25) =>
      invoke<DetectedJava>('install_managed_java', { majorVersion }),
  },

  updater: {
    check: (manual = false) =>
      invoke<LauncherUpdateInfo>('check_launcher_update', { manual }),
    downloadAndInstall: (version: string) => invoke<void>('download_and_install_update', { version }),
  },

  discord: {
    setEnabled: (enabled: boolean) =>
      invoke<void>('set_discord_presence_enabled', { enabled }),
    getEnabled: () => invoke<boolean>('get_discord_presence_enabled'),
  },

  mods: {
    list: (instanceId: string) =>
      invoke<InstalledModItem[]>('list_instance_mods', { instanceId }),
    toggle: (instanceId: string, fileName: string, enabled: boolean) =>
      invoke<InstalledModItem>('toggle_instance_mod', { instanceId, fileName, enabled }),
    remove: (instanceId: string, fileName: string) =>
      invoke<void>('delete_instance_mod', { instanceId, fileName }),
    importLocal: (instanceId: string, paths: string[]) =>
      invoke<ImportModsResult>('import_local_mods', { instanceId, paths }),
    openFolder: (instanceId: string) =>
      invoke<void>('open_instance_mods_folder', { instanceId }),
  },

  performance: {
    overview: (instanceId?: string | null) =>
      invoke<PerformanceOverview>('get_performance_overview', {
        instanceId: instanceId ?? null,
      }),
    applyProfile: (instanceId: string, profile: PerformanceProfile) =>
      invoke<Instance>('apply_performance_profile', { instanceId, profile }),
    clearProfile: (instanceId: string) =>
      invoke<Instance>('clear_performance_profile', { instanceId }),
    installFpsBoost: (instanceId: string) =>
      invoke<FpsBoostResult>('install_fps_boost_pack', { instanceId }),
  },

  screenshots: {
    list: () => invoke<ScreenshotItem[]>('list_screenshots'),
    getFull: (instanceId: string, fileName: string) =>
      invoke<string>('get_screenshot_full', { instanceId, fileName }),
    delete: (instanceId: string, fileName: string) =>
      invoke<boolean>('delete_screenshot', { instanceId, fileName }),
    openFolder: (instanceId: string) =>
      invoke<void>('open_screenshot_folder', { instanceId }),
    openFile: (instanceId: string, fileName: string) =>
      invoke<void>('open_screenshot_file', { instanceId, fileName }),
    exportFile: (instanceId: string, fileName: string, destPath: string) =>
      invoke<void>('export_screenshot', { instanceId, fileName, destPath }),
  },

  storage: {
    overview: () => invoke<StorageOverview>('get_storage_overview'),
    openFolder: (itemId?: string | null) =>
      invoke<void>('open_storage_folder', { itemId: itemId ?? null }),
    deleteItems: (itemIds: string[]) =>
      invoke<DeleteStorageResult>('delete_storage_items', { itemIds }),
  },

  friends: {
    lookupPlayer: (username: string) =>
      invoke<MinecraftPlayerProfile>('lookup_minecraft_player', { username }),
  },

  appearance: {
    fetchRemote: () => invoke<RemoteAppearance | null>('fetch_remote_appearance'),
    publishRemote: (settings: Record<string, unknown>, updatedBy?: string | null) =>
      invoke<RemoteAppearance>('publish_remote_appearance', {
        settings,
        updatedBy: updatedBy?.trim() ? updatedBy.trim() : null,
      }),
    hasSyncToken: () => invoke<boolean>('has_appearance_sync_token'),
    saveSyncToken: (token: string) =>
      invoke<boolean>('save_appearance_sync_token', { token }),
    deleteSyncToken: () => invoke<boolean>('delete_appearance_sync_token'),
  },

  events: {
    onUpdaterProgress: (cb: (event: UpdaterProgressEvent) => void): Promise<UnlistenFn> =>
      listen<UpdaterProgressEvent>('updater-progress', (ev) => cb(ev.payload)),
    onInstallProgress: (cb: (event: InstallProgressEvent) => void): Promise<UnlistenFn> =>
      listen<InstallProgressEvent>('install-progress', (ev) => cb(ev.payload)),
    onInstancesChanged: (cb: () => void): Promise<UnlistenFn> =>
      listen('instances-changed', () => cb()),
    onJavaInstallProgress: (
      cb: (event: JavaInstallProgressEvent) => void,
    ): Promise<UnlistenFn> =>
      listen<JavaInstallProgressEvent>('java-install-progress', (ev) => cb(ev.payload)),
    onGameLog: (cb: (event: GameLogEvent) => void): Promise<UnlistenFn> =>
      listen<GameLogEvent>('game-log', (ev) => cb(ev.payload)),
    onGameCrash: (cb: (event: CrashDiagnostic) => void): Promise<UnlistenFn> =>
      listen<CrashDiagnostic>('game-crash', (ev) => cb(ev.payload)),
    onGameExit: (cb: (event: GameExitEvent) => void): Promise<UnlistenFn> =>
      listen<GameExitEvent>('game-exit', (ev) => cb(ev.payload)),
  },
}
