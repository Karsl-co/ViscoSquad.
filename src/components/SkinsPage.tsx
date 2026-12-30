import { useEffect, useRef, useState } from 'react'
import { AnimatePresence, motion } from 'framer-motion'
import {
  SkinViewer,
  createOrbitControls,
  IdleAnimation,
  WalkingAnimation,
  RunningAnimation,
  RotatingAnimation,
} from 'skinview3d'
import { open } from '@tauri-apps/plugin-dialog'
import { openUrl } from '@tauri-apps/plugin-opener'
import {
  Check,
  ChevronDown,
  ExternalLink,
  Layers,
  Loader2,
  Plus,
  RefreshCw,
  RotateCcw,
  RotateCw,
  Search,
  Shuffle,
  Sparkles,
  Trash2,
  Zap,
} from 'lucide-react'
import { appleSpring } from '../utils/animations'
import { useMotionPreference } from './Motion'
import { useI18n } from '../lib/i18n'
import {
  formatError,
  isTauriRuntime,
  tauriApi,
  type Account,
  type SavedSkin,
} from '../lib/tauri'

interface DefaultSkinDef {
  id: string
  name: string
  model: 'classic' | 'slim'
  textureUrl: string
}

const DEFAULT_SKINS: DefaultSkinDef[] = [
  {
    id: 'default-steve',
    name: 'Steve',
    model: 'classic',
    textureUrl:
      'https://raw.githubusercontent.com/InventivetalentDev/minecraft-assets/1.21.4/assets/minecraft/textures/entity/player/wide/steve.png',
  },
  {
    id: 'default-alex',
    name: 'Alex',
    model: 'slim',
    textureUrl:
      'https://raw.githubusercontent.com/InventivetalentDev/minecraft-assets/1.21.4/assets/minecraft/textures/entity/player/slim/alex.png',
  },
  {
    id: 'default-zuri',
    name: 'Zuri',
    model: 'classic',
    textureUrl:
      'https://raw.githubusercontent.com/InventivetalentDev/minecraft-assets/1.21.4/assets/minecraft/textures/entity/player/wide/zuri.png',
  },
  {
    id: 'default-sunny',
    name: 'Sunny',
    model: 'classic',
    textureUrl:
      'https://raw.githubusercontent.com/InventivetalentDev/minecraft-assets/1.21.4/assets/minecraft/textures/entity/player/wide/sunny.png',
  },
  {
    id: 'default-noor',
    name: 'Noor',
    model: 'slim',
    textureUrl:
      'https://raw.githubusercontent.com/InventivetalentDev/minecraft-assets/1.21.4/assets/minecraft/textures/entity/player/slim/noor.png',
  },
  {
    id: 'default-makena',
    name: 'Makena',
    model: 'slim',
    textureUrl:
      'https://raw.githubusercontent.com/InventivetalentDev/minecraft-assets/1.21.4/assets/minecraft/textures/entity/player/slim/makena.png',
  },
  {
    id: 'default-kai',
    name: 'Kai',
    model: 'classic',
    textureUrl:
      'https://raw.githubusercontent.com/InventivetalentDev/minecraft-assets/1.21.4/assets/minecraft/textures/entity/player/wide/kai.png',
  },
  {
    id: 'default-efe',
    name: 'Efe',
    model: 'slim',
    textureUrl:
      'https://raw.githubusercontent.com/InventivetalentDev/minecraft-assets/1.21.4/assets/minecraft/textures/entity/player/slim/efe.png',
  },
]

const NAMEMC_SKINS_URL = 'https://es.namemc.com/minecraft-skins'
const NAMEMC_TRENDING_URL = 'https://es.namemc.com/minecraft-skins/trending'

// ── Cola ligera con 1 único contexto WebGL temporal para generar miniaturas 3D 3/4 nítidas
const thumb3DCache = new Map<string, string>()

interface ThumbJob {
  key: string
  src: string
  model: 'classic' | 'slim'
  resolve: (dataUrl: string | null) => void
}

const thumbQueue: ThumbJob[] = []
let thumbRunning = false
let offscreenViewer: SkinViewer | null = null
let offscreenCleanupTimer: number | null = null
let thumbnailGeneration = 0
window.addEventListener('orbyn-release-graphics', () => {
  thumbnailGeneration += 1
  thumb3DCache.clear()
  thumbQueue.splice(0).forEach((job) => job.resolve(null))
  disposeOffscreenViewer()
})

function disposeOffscreenViewer() {
  if (offscreenCleanupTimer !== null) {
    window.clearTimeout(offscreenCleanupTimer)
    offscreenCleanupTimer = null
  }
  if (offscreenViewer) {
    try {
      offscreenViewer.renderer.forceContextLoss()
    } catch {
      // ignorar
    }
    try {
      offscreenViewer.dispose()
    } catch {
      // ignorar
    }
    offscreenViewer = null
  }
}

function loadImageCrossOrigin(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.crossOrigin = 'anonymous'
    img.onload = () => resolve(img)
    img.onerror = () => reject(new Error('image_load_failed'))
    img.src = src
  })
}

async function processThumbQueue() {
  if (thumbRunning) return
  thumbRunning = true
  if (offscreenCleanupTimer !== null) {
    window.clearTimeout(offscreenCleanupTimer)
    offscreenCleanupTimer = null
  }

  try {
    while (thumbQueue.length > 0) {
      const job = thumbQueue.shift()!
      const cached = thumb3DCache.get(job.key)
      if (cached) {
        job.resolve(cached)
        continue
      }

      try {
        const generation = thumbnailGeneration
        const img = await loadImageCrossOrigin(job.src)
        if (generation !== thumbnailGeneration) { job.resolve(null); continue }
        if (!offscreenViewer || offscreenViewer.disposed) {
          const canvas = document.createElement('canvas')
          const viewer = new SkinViewer({
            canvas,
            width: 156,
            height: 220,
            fov: 36,
            zoom: 0.8,
            alpha: true,
            preserveDrawingBuffer: true,
            renderPaused: true,
          })
          viewer.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2))
          viewer.globalLight.intensity = 0.68
          viewer.cameraLight.intensity = 0.34
          viewer.cameraLight.position.set(16, 26, 22)
          viewer.camera.position.set(-20, 8, 52)
          viewer.zoom = 0.8
          viewer.camera.lookAt(0, 0, 0)
          offscreenViewer = viewer
        }

        offscreenViewer.loadSkin(img, job.model === 'slim' ? 'slim' : 'default')
        offscreenViewer.playerObject.skin.setOuterLayerVisible(true)
        // Pose sutil de pie con ligera inclinación natural estilo NameMC / Xyrios
        offscreenViewer.playerObject.skin.leftArm.rotation.x = 0.14
        offscreenViewer.playerObject.skin.rightArm.rotation.x = -0.14
        offscreenViewer.playerObject.skin.leftLeg.rotation.x = -0.09
        offscreenViewer.playerObject.skin.rightLeg.rotation.x = 0.09
        offscreenViewer.playerObject.skin.head.rotation.y = 0.14
        offscreenViewer.render()

        const dataUrl = offscreenViewer.canvas.toDataURL('image/png')
        if (thumb3DCache.size >= 60) thumb3DCache.delete(thumb3DCache.keys().next().value!)
        thumb3DCache.set(job.key, dataUrl)
        job.resolve(dataUrl)
      } catch {
        job.resolve(null)
      }
    }
  } finally {
    thumbRunning = false
    offscreenCleanupTimer = window.setTimeout(disposeOffscreenViewer, 2500)
  }
}

function requestSkin3DThumbnail(src: string, model: 'classic' | 'slim'): Promise<string | null> {
  const key = `${model}|${src}`
  const existing = thumb3DCache.get(key)
  if (existing) return Promise.resolve(existing)
  return new Promise((resolve) => {
    thumbQueue.push({ key, src, model, resolve })
    void processThumbQueue()
  })
}

function SkinBodyFallback({
  src,
  model,
  alt,
}: {
  src: string
  model: 'classic' | 'slim'
  alt: string
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null)

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return

    let live = true
    const img = new Image()
    img.crossOrigin = 'anonymous'
    img.onload = () => {
      if (!live) return
      const s = 4
      ctx.clearRect(0, 0, canvas.width, canvas.height)
      ctx.imageSmoothingEnabled = false
      const is64 = img.height >= 64
      const armW = model === 'slim' ? 3 : 4
      const leftArmX = model === 'slim' ? 1 : 0
      const rightArmX = 12

      ctx.drawImage(img, 8, 8, 8, 8, 4 * s, 0, 8 * s, 8 * s)
      ctx.drawImage(img, 40, 8, 8, 8, 4 * s, 0, 8 * s, 8 * s)
      ctx.drawImage(img, 20, 20, 8, 12, 4 * s, 8 * s, 8 * s, 12 * s)
      if (is64) ctx.drawImage(img, 20, 36, 8, 12, 4 * s, 8 * s, 8 * s, 12 * s)
      ctx.drawImage(img, 44, 20, armW, 12, leftArmX * s, 8 * s, armW * s, 12 * s)
      if (is64) ctx.drawImage(img, 44, 36, armW, 12, leftArmX * s, 8 * s, armW * s, 12 * s)
      if (is64) {
        ctx.drawImage(img, 36, 52, armW, 12, rightArmX * s, 8 * s, armW * s, 12 * s)
        ctx.drawImage(img, 52, 52, armW, 12, rightArmX * s, 8 * s, armW * s, 12 * s)
      } else {
        ctx.drawImage(img, 44, 20, armW, 12, rightArmX * s, 8 * s, armW * s, 12 * s)
      }
      ctx.drawImage(img, 4, 20, 4, 12, 4 * s, 20 * s, 4 * s, 12 * s)
      if (is64) ctx.drawImage(img, 4, 36, 4, 12, 4 * s, 20 * s, 4 * s, 12 * s)
      if (is64) {
        ctx.drawImage(img, 20, 52, 4, 12, 8 * s, 20 * s, 4 * s, 12 * s)
        ctx.drawImage(img, 4, 52, 4, 12, 8 * s, 20 * s, 4 * s, 12 * s)
      } else {
        ctx.drawImage(img, 4, 20, 4, 12, 8 * s, 20 * s, 4 * s, 12 * s)
      }
    }
    img.src = src
    return () => {
      live = false
      img.onload = null
    }
  }, [src, model])

  return (
    <canvas
      ref={canvasRef}
      width={64}
      height={128}
      aria-label={alt}
      className="pixelated h-24 w-12 object-contain drop-shadow-[0_8px_14px_rgba(0,0,0,0.55)]"
    />
  )
}

function Skin3DCardThumb({
  src,
  model,
  alt,
}: {
  src: string
  model: 'classic' | 'slim'
  alt: string
}) {
  const key = `${model}|${src}`
  const [thumbUrl, setThumbUrl] = useState<string | null>(() => thumb3DCache.get(key) ?? null)

  useEffect(() => {
    let live = true
    const cached = thumb3DCache.get(key)
    if (cached) {
      setThumbUrl(cached)
      return
    }
    void requestSkin3DThumbnail(src, model).then((res) => {
      if (live && res) setThumbUrl(res)
    })
    return () => {
      live = false
    }
  }, [key, src, model])

  if (thumbUrl) {
    return (
      <img
        src={thumbUrl}
        alt={alt}
        draggable={false}
        className="h-[108px] w-[78px] object-contain drop-shadow-[0_10px_18px_rgba(0,0,0,0.65)] transition-transform duration-200 group-hover:scale-[1.04]"
      />
    )
  }

  return <SkinBodyFallback src={src} model={model} alt={alt} />
}

import { publishAccountSkin, refreshAccountSkin, useAccountSkin } from '../lib/skins'
import { MinecraftHead } from './AccountSwitcher'
import { usePowerSaveMode } from '../lib/powerSave'

interface SkinsPageProps {
  account: Account | null
  onNotify(message: string): void
}

type PostureMode = 'idle' | 'walk' | 'run'

function isValidMinecraftName(value: string): boolean {
  return /^[a-zA-Z0-9_]{3,16}$/.test(value.trim())
}

export default function SkinsPage({ account, onNotify }: SkinsPageProps) {
  const accountSkin = useAccountSkin(account?.id)
  const power = usePowerSaveMode()
  const containerRef = useRef<HTMLDivElement>(null)
  const viewerRef = useRef<SkinViewer | null>(null)
  const controlsRef = useRef<ReturnType<typeof createOrbitControls> | null>(null)
  const spinHandleRef = useRef<{ resetAndRemove(): void } | null>(null)
  const spinTimerRef = useRef<number | null>(null)
  const mountedRef = useRef(true)
  const reduced = useMotionPreference()
  const { isEn, t } = useI18n()

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const [savedSkins, setSavedSkins] = useState<SavedSkin[]>([])
  const [defaultsExpanded, setDefaultsExpanded] = useState(true)
  const [selectedId, setSelectedId] = useState<string>(DEFAULT_SKINS[0].id)
  const [selectedSavedId, setSelectedSavedId] = useState<string | null>(null)
  const [selectedDefaultName, setSelectedDefaultName] = useState<string | null>(
    DEFAULT_SKINS[0].name,
  )
  const [selectedDisplayName, setSelectedDisplayName] = useState<string>(DEFAULT_SKINS[0].name)
  const [activeTexture, setActiveTexture] = useState<string>(DEFAULT_SKINS[0].textureUrl)
  const [modelType, setModelType] = useState<'classic' | 'slim'>('classic')
  const [posture, setPosture] = useState<PostureMode>('idle')
  const [showOuterLayer, setShowOuterLayer] = useState(true)
  const [autoRotate, setAutoRotate] = useState(false)
  const [lookupName, setLookupName] = useState('')
  const [importingUser, setImportingUser] = useState(false)
  const [busy, setBusy] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const [webglError, setWebglError] = useState('')
  const [appliedSkinId, setAppliedSkinId] = useState<string | null>(null)
  const [applyLocalPack, setApplyLocalPack] = useState(false)
  const [loadingSkins, setLoadingSkins] = useState(true)
  const [skinQuery, setSkinQuery] = useState('')
  const [modelFilter, setModelFilter] = useState<'all' | 'classic' | 'slim'>('all')

  const openExternal = async (url: string) => {
    if (isTauriRuntime()) {
      try {
        await openUrl(url)
      } catch (err) {
        onNotify(formatError(err))
      }
    } else {
      window.open(url, '_blank', 'noopener,noreferrer')
    }
  }

  const resetCamera = () => {
    const viewer = viewerRef.current
    const controls = controlsRef.current
    if (!viewer || viewer.disposed) return
    viewer.playerWrapper.rotation.set(0, 0, 0)
    viewer.camera.position.set(-24, 9, 58)
    viewer.zoom = 0.76
    viewer.camera.lookAt(0, 0, 0)
    if (controls) {
      controls.target.set(0, 0, 0)
      controls.update()
    }
  }

  const loadSkins = async () => {
    if (!isTauriRuntime()) {
      setLoadingSkins(false)
      return
    }
    setRefreshing(true)
    try {
      const list = await tauriApi.skins.list()
      if (!mountedRef.current) return
      setSavedSkins(list)
    } catch (err) {
      if (mountedRef.current) onNotify(formatError(err))
    } finally {
      if (mountedRef.current) {
        setRefreshing(false)
        setLoadingSkins(false)
      }
    }
  }

  useEffect(() => {
    void loadSkins()
  }, [])

  // Cargar skin actualmente aplicada a la cuenta activa (Offline o Microsoft)
  useEffect(() => {
    const binding = accountSkin.binding
        if (binding) {
          setAppliedSkinId(binding.skin.id)
          setApplyLocalPack(binding.applyLocalPack ?? false)
          setSelectedId(binding.skin.id)
          setSelectedSavedId(binding.skin.id)
          setSelectedDefaultName(null)
          setSelectedDisplayName(binding.skin.name)
          setActiveTexture(binding.skin.dataUrl)
          setModelType(binding.skin.model)
        } else {
          setAppliedSkinId(null)
          setApplyLocalPack(false)
        }
  }, [accountSkin.binding])

  // Inicializar visor 3D Studio de alta definición (FOV 38, encuadre completo cuerpo entero 3/4)
  useEffect(() => {
    const container = containerRef.current
    if (!container || power.running) return
    // A fresh canvas per mount: reusing one whose context was force-lost makes
    // Chromium refuse a new WebGL context and breaks the viewer permanently.
    const canvas = document.createElement('canvas')
    canvas.className = 'relative z-10 cursor-grab touch-none active:cursor-grabbing'
    container.appendChild(canvas)
    try {
      const viewer = new SkinViewer({
        canvas,
        width: 340,
        height: 390,
        fov: 38,
        zoom: 0.76,
        alpha: true,
      })
      viewer.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2))
      viewer.globalLight.intensity = 0.64
      viewer.cameraLight.intensity = 0.34
      viewer.cameraLight.position.set(16, 26, 22)

      viewerRef.current = viewer
      const controls = createOrbitControls(viewer)
      controls.enablePan = false
      controls.enableZoom = true
      controls.enableDamping = true
      controls.dampingFactor = 0.08
      controls.minDistance = 38
      controls.maxDistance = 120
      controls.target.set(0, 0, 0)
      controlsRef.current = controls

      viewer.camera.position.set(-24, 9, 58)
      viewer.zoom = 0.76
      viewer.camera.lookAt(0, 0, 0)
      controls.update()

      const observer = new ResizeObserver((entries) => {
        const entry = entries[0]
        if (!entry || viewer.disposed) return
        const width = Math.max(240, Math.floor(entry.contentRect.width))
        viewer.setSize(width, 390)
      })
      observer.observe(container)
      setWebglError('')

      return () => {
        observer.disconnect()
        controls.dispose()
        controlsRef.current = null
        if (spinTimerRef.current !== null) {
          window.clearTimeout(spinTimerRef.current)
          spinTimerRef.current = null
        }
        spinHandleRef.current = null
        try {
          viewer.renderer.forceContextLoss()
        } catch {
          // ignorar si el contexto WebGL ya fue liberado
        }
        viewer.dispose()
        viewerRef.current = null
        canvas.remove()
      }
    } catch (error) {
      console.error('[Orbyn] No se pudo inicializar el visor 3D', error)
      canvas.remove()
      setWebglError(
        t('No se pudo inicializar el visor 3D WebGL.', 'Could not initialize WebGL 3D viewer.'),
      )
    }
  }, [t, power.running])

  useEffect(() => {
    const viewer = viewerRef.current
    if (!viewer) return
    viewer.renderPaused = power.paused
    if (power.paused) return
    let frame = 0
    const update = () => {
      controlsRef.current?.update()
      frame = requestAnimationFrame(update)
    }
    frame = requestAnimationFrame(update)
    return () => cancelAnimationFrame(frame)
  }, [power.paused, power.running, t])

  useEffect(() => {
    const viewer = viewerRef.current
    if (!viewer || viewer.disposed || !activeTexture) return
    let live = true
    const image = new Image()
    image.crossOrigin = 'anonymous'
    image.onload = () => {
      if (live && !viewer.disposed) {
        viewer.loadSkin(image, modelType === 'slim' ? 'slim' : 'default')
        viewer.playerObject.skin.setOuterLayerVisible(showOuterLayer)
      }
    }
    image.onerror = () => {
      if (live && mountedRef.current) {
        onNotify(
          t(
            'No se pudo cargar la textura de la skin seleccionada.',
            'Could not load texture for selected skin.',
          ),
        )
      }
    }
    image.src = activeTexture
    return () => {
      live = false
      image.onload = null
      image.onerror = null
    }
  }, [activeTexture, modelType, showOuterLayer, onNotify, t, power.running])

  useEffect(() => {
    const viewer = viewerRef.current
    if (!viewer || viewer.disposed) return
    viewer.playerObject.skin.setOuterLayerVisible(showOuterLayer)
  }, [showOuterLayer])

  useEffect(() => {
    const viewer = viewerRef.current
    if (!viewer || viewer.disposed) return
    const anim =
      posture === 'run'
        ? RunningAnimation
        : posture === 'walk'
          ? WalkingAnimation
          : IdleAnimation
    const handle = viewer.animations.add(anim)
    handle.speed = posture === 'walk' ? 0.82 : posture === 'run' ? 0.92 : 0.75
    return () => {
      if (!viewer.disposed) {
        handle.resetAndRemove()
      }
    }
  }, [posture, t, power.running])

  useEffect(() => {
    const viewer = viewerRef.current
    if (!viewer || viewer.disposed || !autoRotate) return
    const handle = viewer.animations.add(RotatingAnimation)
    handle.speed = 0.42
    return () => {
      if (!viewer.disposed) {
        handle.resetAndRemove()
      }
    }
  }, [autoRotate, t, power.running])

  const handleSpin360 = () => {
    const viewer = viewerRef.current
    if (!viewer || viewer.disposed) return
    if (spinTimerRef.current !== null) window.clearTimeout(spinTimerRef.current)
    try {
      spinHandleRef.current?.resetAndRemove()
    } catch {
      // el manejador anterior ya no existe
    }
    const handle = viewer.animations.add(RotatingAnimation)
    handle.speed = 2.6
    spinHandleRef.current = handle
    spinTimerRef.current = window.setTimeout(() => {
      spinTimerRef.current = null
      if (spinHandleRef.current === handle) {
        spinHandleRef.current = null
        if (!viewer.disposed) handle.resetAndRemove()
      }
    }, 1500)
  }

  const handleRandomSkin = () => {
    const pool: Array<
      { kind: 'saved'; skin: SavedSkin } | { kind: 'default'; skin: DefaultSkinDef }
    > = [
      ...savedSkins.map((skin) => ({ kind: 'saved' as const, skin })),
      ...DEFAULT_SKINS.map((skin) => ({ kind: 'default' as const, skin })),
    ]
    if (pool.length === 0) return
    const candidates = pool.filter((entry) => entry.skin.id !== selectedId)
    const from = candidates.length > 0 ? candidates : pool
    const pick = from[Math.floor(Math.random() * from.length)]
    if (!pick) return
    setSelectedId(pick.skin.id)
    setSelectedSavedId(pick.kind === 'saved' ? pick.skin.id : null)
    setSelectedDefaultName(pick.kind === 'default' ? pick.skin.name : null)
    setSelectedDisplayName(pick.skin.name)
    setActiveTexture(pick.kind === 'saved' ? pick.skin.dataUrl : pick.skin.textureUrl)
    setModelType(pick.skin.model)
  }

  const filteredSavedSkins = savedSkins.filter((skin) => {
    const q = skinQuery.trim().toLowerCase()
    const matchesQuery = !q || skin.name.toLowerCase().includes(q)
    const matchesModel = modelFilter === 'all' || skin.model === modelFilter
    return matchesQuery && matchesModel
  })

  const filteredDefaultSkins = DEFAULT_SKINS.filter(
    (skin) =>
      (modelFilter === 'all' || skin.model === modelFilter) &&
      (!skinQuery.trim() || skin.name.toLowerCase().includes(skinQuery.trim().toLowerCase())),
  )

  const handleImportLocal = async () => {
    if (!isTauriRuntime() || busy) return
    setBusy(true)
    try {
      const selected = await open({
        multiple: false,
        title: t('Importar skin PNG (64x64 o 64x32)', 'Import PNG skin (64x64 or 64x32)'),
        filters: [{ name: 'Skin PNG', extensions: ['png'] }],
      })
      if (!selected || typeof selected !== 'string') return

      const imported = await tauriApi.skins.importLocal(selected, '', modelType)
      setSavedSkins((prev) => [imported, ...prev])
      setSelectedId(imported.id)
      setSelectedSavedId(imported.id)
      setSelectedDefaultName(null)
      setSelectedDisplayName(imported.name)
      setActiveTexture(imported.dataUrl)
      setModelType(imported.model)
      onNotify(
        t(
          `Skin «${imported.name}» añadida a tu colección.`,
          `Skin "${imported.name}" added to your collection.`,
        ),
      )
    } catch (err) {
      onNotify(formatError(err))
    } finally {
      setBusy(false)
    }
  }

  const handleImportByUsername = async (e: React.FormEvent) => {
    e.preventDefault()
    const clean = lookupName.trim()
    if (!clean || importingUser || busy) return
    if (!isTauriRuntime()) {
      onNotify(
        t(
          'Ejecuta Orbyn Launcher para importar skins por usuario de Minecraft.',
          'Run Orbyn Launcher to import skins by Minecraft username.',
        ),
      )
      return
    }
    setImportingUser(true)
    try {
      const imported = await tauriApi.skins.importByUsername(clean)
      setSavedSkins((prev) => [imported, ...prev])
      setSelectedId(imported.id)
      setSelectedSavedId(imported.id)
      setSelectedDefaultName(null)
      setSelectedDisplayName(imported.name)
      setActiveTexture(imported.dataUrl)
      setModelType(imported.model)
      setLookupName('')
      onNotify(
        t(
          `Skin de «${imported.name}» importada (${imported.model === 'slim' ? 'Delgado' : 'Clásico'}).`,
          `Skin from "${imported.name}" imported (${imported.model === 'slim' ? 'Slim' : 'Classic'}).`,
        ),
      )
    } catch (err) {
      onNotify(formatError(err))
    } finally {
      setImportingUser(false)
    }
  }

  const handleDeleteSkin = async (skin: SavedSkin) => {
    if (busy) return
    setBusy(true)
    try {
      await tauriApi.skins.remove(skin.id)
      setSavedSkins((prev) => prev.filter((item) => item.id !== skin.id))
      if (selectedSavedId === skin.id) {
        setSelectedId(DEFAULT_SKINS[0].id)
        setSelectedSavedId(null)
        setSelectedDefaultName(DEFAULT_SKINS[0].name)
        setSelectedDisplayName(DEFAULT_SKINS[0].name)
        setActiveTexture(DEFAULT_SKINS[0].textureUrl)
        setModelType(DEFAULT_SKINS[0].model)
      }
      onNotify(t(`Skin «${skin.name}» eliminada.`, `Skin "${skin.name}" deleted.`))
    } catch (err) {
      onNotify(formatError(err))
    } finally {
      setBusy(false)
    }
  }

  const handleApplySkin = async () => {
    if (!account) {
      onNotify(
        t(
          'Crea o selecciona una cuenta antes de aplicar una skin.',
          'Create or select an account before applying a skin.',
        ),
      )
      return
    }
    if (!isTauriRuntime() || busy) return
    setBusy(true)
    try {
      let skinIdToApply = selectedSavedId
      if (!skinIdToApply && selectedDefaultName) {
        const downloaded = await tauriApi.skins.downloadDefault(selectedDefaultName, modelType)
        setSavedSkins((prev) => [downloaded, ...prev])
        setSelectedId(downloaded.id)
        setSelectedSavedId(downloaded.id)
        setSelectedDefaultName(null)
        setSelectedDisplayName(downloaded.name)
        setActiveTexture(downloaded.dataUrl)
        skinIdToApply = downloaded.id
      }
      if (!skinIdToApply) return

      const result = await tauriApi.skins.apply({
        skinId: skinIdToApply,
        accountId: account.id,
        model: modelType,
        applyLocalPack: account.kind === 'microsoft' ? applyLocalPack : true,
      })
      publishAccountSkin(account.id, result.binding)
      if (!mountedRef.current) return
      setAppliedSkinId(skinIdToApply)
      onNotify(result.message)
    } catch (err) {
      onNotify(formatError(err))
    } finally {
      setBusy(false)
    }
  }

  const profileTargetName =
    selectedSavedId && isValidMinecraftName(selectedDisplayName)
      ? selectedDisplayName
      : account?.username && isValidMinecraftName(account.username)
        ? account.username
        : null

  const nameMcProfileUrl = profileTargetName
    ? `https://es.namemc.com/profile/${encodeURIComponent(profileTargetName)}`
    : NAMEMC_TRENDING_URL

  return (
    <div className="orbit-canvas sk-workspace h-full overflow-y-auto overflow-x-hidden px-5 py-6 text-zinc-100 select-none sm:px-6">
      <div className="mx-auto w-full max-w-[1220px] min-w-0 space-y-5">
        {/* Cabecera */}
        <header className="flex flex-wrap items-center justify-between gap-4">
          <div className="min-w-0">
            <div className="flex items-center gap-2.5">
              <div className="h-9 w-9 overflow-hidden rounded-lg" title={account?.username}>
                <MinecraftHead
                  skinUrl={accountSkin.binding?.skin.dataUrl}
                  fallbackLetter={account?.username?.[0]?.toUpperCase() ?? '?'}
                />
              </div>
              <h1 className="text-[26px] font-bold tracking-tight text-white">
                {t('Personalización', 'Skins')}
              </h1>
              <span className="rounded-md border border-white/[0.1] bg-[#181D27] px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-zinc-300">
                3D Studio
              </span>
            </div>
            <p className="mt-0.5 text-xs text-zinc-400">
              {t(
                'Personaliza tu apariencia en Minecraft · compatible con skins PNG y jugadores de NameMC',
                'Customize your Minecraft look · supports PNG skins and NameMC player imports',
              )}
            </p>
          </div>

          <div className="flex items-center gap-2">
            <motion.button
              type="button"
              whileHover={reduced ? undefined : { y: -1 }}
              whileTap={reduced ? undefined : { scale: 0.96 }}
              transition={appleSpring}
              onClick={handleRandomSkin}
              title={t('Elegir una skin al azar', 'Pick a random skin')}
              className="sk-btn-secondary"
            >
              <Shuffle size={13} />
              <span>{t('Aleatoria', 'Random')}</span>
            </motion.button>
            <button
              type="button"
              disabled={refreshing || busy || accountSkin.loading}
              onClick={() => {
                void loadSkins()
                if (account) void refreshAccountSkin(account.id)
              }}
              className="sk-btn-secondary"
            >
              <RefreshCw size={13} className={refreshing ? 'animate-spin' : ''} />
              <span>{t('Actualizar', 'Refresh')}</span>
            </button>
          </div>
        </header>

        <div className="grid min-w-0 grid-cols-1 gap-6 lg:grid-cols-12">
          {/* Columna izquierda: Banner NameMC + Visor 3D */}
          <div className="min-w-0 space-y-3.5 lg:col-span-5">
            <button
              type="button"
              onClick={() => void openExternal(NAMEMC_SKINS_URL)}
              className="group flex w-full items-center justify-between gap-3 rounded-2xl border border-white/[0.09] bg-[#12161F]/90 px-4 py-3 text-left transition hover:border-white/[0.2] hover:bg-[#181D27]"
            >
              <span className="flex items-center gap-3">
                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-white/[0.12] bg-[#0B0D11] text-white transition group-hover:bg-white group-hover:text-[#090B0E]">
                  <Sparkles size={14} />
                </span>
                <span>
                  <span className="block text-[13px] font-semibold text-white">
                    {t('Descubre más skins en NameMC', 'Discover more skins on NameMC')}
                  </span>
                  <span className="block text-[11px] text-zinc-500">
                    namemc.com/minecraft-skins
                  </span>
                </span>
              </span>
              <ExternalLink
                size={15}
                className="shrink-0 text-zinc-500 transition group-hover:translate-x-0.5 group-hover:-translate-y-0.5 group-hover:text-white"
              />
            </button>

            {/* Tarjeta de escenario 3D */}
            <div className="orbit-card flex flex-col overflow-hidden rounded-2xl p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="inline-flex rounded-xl border border-white/[0.08] bg-[#0B0D11] p-0.5">
                  {(
                    [
                      ['idle', 'Quieto', 'Idle'],
                      ['walk', 'Caminar', 'Walk'],
                      ['run', 'Correr', 'Run'],
                    ] as const
                  ).map(([id, esLabel, enLabel]) => {
                    const active = posture === id
                    return (
                      <motion.button
                        key={id}
                        type="button"
                        whileTap={reduced ? undefined : { scale: 0.94 }}
                        onClick={() => setPosture(id)}
                        aria-pressed={active}
                        className={`relative rounded-lg px-2.5 py-1 text-[11px] font-semibold transition-colors ${
                          active ? 'text-[#090B0E]' : 'text-zinc-400 hover:text-white'
                        }`}
                      >
                        {active && (
                          <motion.span
                            layoutId="skinPosturePill"
                            transition={reduced ? { duration: 0 } : appleSpring}
                            className="absolute inset-0 rounded-lg bg-white"
                          />
                        )}
                        <span className="relative z-10">{t(esLabel, enLabel)}</span>
                      </motion.button>
                    )
                  })}
                </div>

                <div className="flex items-center gap-1.5">
                  <div className="inline-flex rounded-xl border border-white/[0.08] bg-[#0B0D11] p-0.5">
                    <button
                      type="button"
                      onClick={() => setModelType('classic')}
                      className={`rounded-lg px-2.5 py-1 text-[11px] font-semibold transition ${
                        modelType === 'classic'
                          ? 'bg-[#181D27] text-white'
                          : 'text-zinc-500 hover:text-white'
                      }`}
                    >
                      {t('Clásico', 'Classic')}
                    </button>
                    <button
                      type="button"
                      onClick={() => setModelType('slim')}
                      className={`rounded-lg px-2.5 py-1 text-[11px] font-semibold transition ${
                        modelType === 'slim'
                          ? 'bg-[#181D27] text-white'
                          : 'text-zinc-500 hover:text-white'
                      }`}
                    >
                      {t('Delgado', 'Slim')}
                    </button>
                  </div>

                  <button
                    type="button"
                    title={
                      showOuterLayer
                        ? t('Ocultar 2ª capa (sombrero/chaqueta)', 'Hide outer layer (hat/jacket)')
                        : t('Mostrar 2ª capa', 'Show outer layer')
                    }
                    onClick={() => setShowOuterLayer((prev) => !prev)}
                    className={`rounded-xl border p-1.5 transition ${
                      showOuterLayer
                        ? 'border-white/[0.16] bg-[#181D27] text-white'
                        : 'border-white/[0.08] bg-[#0B0D11] text-zinc-500 hover:text-white'
                    }`}
                  >
                    <Layers size={13} />
                  </button>
                  <button
                    type="button"
                    title={
                      autoRotate
                        ? t('Detener rotación automática', 'Stop auto-rotation')
                        : t('Rotación 360° automática', 'Auto-rotate 360°')
                    }
                    onClick={() => setAutoRotate((prev) => !prev)}
                    className={`rounded-xl border p-1.5 transition ${
                      autoRotate
                        ? 'border-white bg-white text-[#090B0E]'
                        : 'border-white/[0.08] bg-[#0B0D11] text-zinc-500 hover:text-white'
                    }`}
                  >
                    <RotateCw size={13} />
                  </button>
                  <motion.button
                    type="button"
                    whileTap={reduced ? undefined : { scale: 0.9 }}
                    title={t('Giro 360° rápido', 'Quick 360° spin')}
                    onClick={handleSpin360}
                    className="rounded-xl border border-white/[0.08] bg-[#0B0D11] p-1.5 text-zinc-500 transition hover:border-white/25 hover:text-white active:text-white"
                  >
                    <Zap size={13} />
                  </motion.button>
                  <button
                    type="button"
                    title={t('Restablecer vista 3/4', 'Reset 3/4 camera')}
                    onClick={resetCamera}
                    className="rounded-xl border border-white/[0.08] bg-[#0B0D11] p-1.5 text-zinc-500 transition hover:text-white"
                  >
                    <RotateCcw size={13} />
                  </button>
                </div>
              </div>

              <div
                ref={containerRef}
                className="group/stage relative my-3 flex min-h-[390px] w-full flex-col items-center justify-center overflow-hidden rounded-2xl border border-white/[0.06] bg-[radial-gradient(ellipse_62%_56%_at_50%_46%,rgba(255,255,255,0.055),transparent_70%),#0B0D11]"
              >
                {/* Aura animada reactiva al modo de postura */}
                {!reduced && (
                  <>
                    <motion.div
                      aria-hidden="true"
                      className="pointer-events-none absolute left-1/2 top-1/2 h-56 w-56 -translate-x-1/2 -translate-y-1/2 rounded-full blur-3xl"
                      style={{
                        background:
                          'radial-gradient(circle, rgba(var(--orbit-accent-rgb), 0.28) 0%, transparent 68%)',
                      }}
                      animate={{
                        scale: posture === 'run' ? [1, 1.25, 1] : posture === 'walk' ? [1, 1.12, 1] : [1, 1.06, 1],
                        opacity: posture === 'run' ? [0.7, 1, 0.7] : [0.55, 0.8, 0.55],
                      }}
                      transition={{
                        duration: posture === 'run' ? 0.9 : posture === 'walk' ? 1.8 : 4,
                        repeat: Infinity,
                        ease: 'easeInOut',
                      }}
                    />
                    <motion.div
                      aria-hidden="true"
                      className="pointer-events-none absolute -left-10 top-6 h-32 w-32 rounded-full bg-sky-500/10 blur-2xl"
                      animate={{ x: [0, 18, 0], y: [0, 10, 0] }}
                      transition={{ duration: 9, repeat: Infinity, ease: 'easeInOut' }}
                    />
                    <motion.div
                      aria-hidden="true"
                      className="pointer-events-none absolute -right-8 bottom-4 h-36 w-36 rounded-full bg-fuchsia-500/10 blur-2xl"
                      animate={{ x: [0, -16, 0], y: [0, -8, 0] }}
                      transition={{ duration: 11, repeat: Infinity, ease: 'easeInOut' }}
                    />
                  </>
                )}

                <motion.div
                  aria-hidden="true"
                  className="pointer-events-none absolute bottom-9 h-7 rounded-full bg-black/75 blur-md"
                  animate={
                    reduced
                      ? undefined
                      : {
                          width: posture === 'run' ? [128, 148, 128] : [144, 152, 144],
                          opacity: posture === 'idle' ? [0.85, 0.65, 0.85] : [0.75, 0.55, 0.75],
                        }
                  }
                  transition={{ duration: posture === 'run' ? 0.9 : 2.4, repeat: Infinity, ease: 'easeInOut' }}
                />

                {webglError ? (
                  <p className="relative z-20 px-4 text-center text-xs text-rose-300">{webglError}</p>
                ) : null}

                {/* Chip informativo de la skin en escena */}
                <div className="pointer-events-none absolute left-3 top-3 z-20 flex flex-col items-start gap-1.5">
                  <AnimatePresence mode="wait">
                    <motion.span
                      key={`${selectedId}-${selectedDisplayName}`}
                      initial={reduced ? false : { opacity: 0, y: -6, scale: 0.96 }}
                      animate={{ opacity: 1, y: 0, scale: 1 }}
                      exit={reduced ? undefined : { opacity: 0, y: -4, scale: 0.96 }}
                      transition={appleSpring}
                      className="rounded-lg border border-white/[0.1] bg-black/45 px-2.5 py-1 text-[11px] font-semibold text-white backdrop-blur-md"
                    >
                      {selectedDisplayName}
                    </motion.span>
                  </AnimatePresence>
                  <span className="flex items-center gap-1.5 rounded-lg border border-white/[0.08] bg-black/35 px-2 py-0.5 font-mono text-[9.5px] uppercase tracking-wider text-zinc-400 backdrop-blur-md">
                    <span
                      className={`h-1.5 w-1.5 rounded-full ${
                        posture === 'run'
                          ? 'bg-rose-400'
                          : posture === 'walk'
                            ? 'bg-amber-400'
                            : 'bg-emerald-400'
                      }`}
                    />
                    {modelType === 'slim' ? t('Delgado', 'Slim') : t('Clásico', 'Classic')} ·{' '}
                    {posture === 'run'
                      ? t('Corriendo', 'Running')
                      : posture === 'walk'
                        ? t('Caminando', 'Walking')
                        : t('En reposo', 'Idle')}
                  </span>
                </div>

                <AnimatePresence>
                  {busy && (
                    <motion.div
                      initial={{ opacity: 0 }}
                      animate={{ opacity: 1 }}
                      exit={{ opacity: 0 }}
                      className="absolute inset-0 z-30 flex items-center justify-center rounded-2xl bg-black/35 backdrop-blur-[2px]"
                    >
                      <span className="flex items-center gap-2 rounded-xl border border-white/15 bg-black/65 px-3 py-2 text-[11px] font-semibold text-white">
                        <Loader2 size={13} className="animate-spin" />
                        {t('Aplicando skin…', 'Applying skin…')}
                      </span>
                    </motion.div>
                  )}
                </AnimatePresence>

                <button
                  type="button"
                  onClick={() => void openExternal(nameMcProfileUrl)}
                  className="relative z-20 mb-3 inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-[11.5px] font-medium text-zinc-400 transition hover:bg-white/[0.05] hover:text-white"
                >
                  <ExternalLink size={12} />
                  <span>
                    {profileTargetName
                      ? t(
                          `Ver perfil de ${profileTargetName} en NameMC`,
                          `View ${profileTargetName}'s profile on NameMC`,
                        )
                      : t('Ver skins en tendencia en NameMC', 'Browse trending skins on NameMC')}
                  </span>
                </button>
              </div>

              {/* Modo de aplicación en el juego */}
              {account?.kind === 'microsoft' ? (
                <label className="mb-3 flex cursor-pointer items-start gap-2.5 rounded-xl border border-white/[0.08] bg-[#0B0D11] px-3 py-2.5 transition hover:border-white/[0.16]">
                  <input
                    type="checkbox"
                    checked={applyLocalPack}
                    onChange={(e) => setApplyLocalPack(e.target.checked)}
                    className="mt-0.5 h-3.5 w-3.5 shrink-0 accent-emerald-500"
                  />
                  <span className="min-w-0 text-[11px] leading-relaxed text-zinc-300">
                    <span className="block font-semibold text-white">
                      {t(
                        'Usar también la textura local offline',
                        'Also use the local offline texture',
                      )}
                    </span>
                    <span className="block text-[10.5px] text-zinc-500">
                      {t(
                        'Activa OrbynSkin.zip: cambia las texturas predeterminadas solo en tu cliente. CustomSkinLoader permite respetar el modelo elegido.',
                        'Enables OrbynSkin.zip: replaces default textures on your client only. CustomSkinLoader supports the selected arm model.',
                      )}
                    </span>
                  </span>
                </label>
              ) : (
                <p className="mb-3 rounded-xl border border-white/[0.07] bg-[#0B0D11] px-3 py-2 text-[11px] leading-relaxed text-zinc-400">
                  {isEn ? (
                    <>
                      Local default-texture replacement (
                      <span className="font-mono text-zinc-300">OrbynSkin.zip</span>) on launch or by
                      pressing <span className="font-mono text-zinc-200">F3+T</span> while in-game.
                      {' '}For the exact arm model and per-player skin, install CustomSkinLoader
                      for your Minecraft version and loader; Orbyn configures it automatically.
                    </>
                  ) : (
                    <>
                      Reemplaza las texturas predeterminadas localmente (
                      <span className="font-mono text-zinc-300">OrbynSkin.zip</span>) al iniciar o
                      pulsando <span className="font-mono text-zinc-200">F3+T</span> si ya está
                      abierto. Para respetar el modelo de brazos y asignar la skin por jugador,
                      instala CustomSkinLoader para tu versión y loader; Orbyn lo configura automáticamente.
                    </>
                  )}
                </p>
              )}

              <button
                type="button"
                disabled={busy || !account || accountSkin.loading}
                onClick={() => void handleApplySkin()}
                className="orbit-btn-play flex h-11 w-full items-center justify-center gap-2 rounded-xl text-xs font-bold transition disabled:cursor-not-allowed disabled:opacity-45"
              >
                {busy ? (
                  <Loader2 size={14} className="animate-spin" />
                ) : (
                  <Sparkles size={14} />
                )}
                <span>
                  {account?.kind === 'microsoft'
                    ? t('Aplicar skin en cuenta Microsoft', 'Apply skin to Microsoft account')
                    : t('Aplicar skin al juego (No-Premium)', 'Apply skin in-game (Offline)')}
                </span>
                <Check size={14} />
              </button>
            </div>
          </div>

          {/* Columna derecha */}
          <div className="space-y-6 lg:col-span-7">
            <form
              onSubmit={(e) => void handleImportByUsername(e)}
              className="orbit-card flex flex-wrap items-center gap-2 rounded-2xl p-2.5"
            >
              <div className="relative min-w-[200px] flex-1">
                <Search
                  size={14}
                  className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-zinc-500"
                />
                <input
                  value={lookupName}
                  onChange={(e) => setLookupName(e.target.value)}
                  maxLength={16}
                  placeholder={t(
                    'Importar por usuario de NameMC / Minecraft (ej. Dream)...',
                    'Import by NameMC / Minecraft username (e.g. Dream)...',
                  )}
                  className="w-full rounded-xl border border-white/[0.08] bg-[#0B0D11] py-2 pl-9 pr-3 text-xs text-white placeholder:text-zinc-500 focus:border-white/30 focus:outline-none"
                />
              </div>
              <button
                type="submit"
                disabled={importingUser || !lookupName.trim()}
                className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-white px-4 text-xs font-bold text-[#090B0E] transition hover:bg-zinc-200 disabled:opacity-40"
              >
                {importingUser ? (
                  <Loader2 size={13} className="animate-spin" />
                ) : (
                  <Plus size={13} />
                )}
                <span>{t('Importar', 'Import')}</span>
              </button>
            </form>

            {/* Skins guardadas */}
            <section className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="flex items-center gap-2 text-[14px] font-bold text-white">
                  <span>{t('Skins guardadas', 'Saved skins')}</span>
                  <motion.span
                    key={savedSkins.length}
                    initial={reduced ? false : { scale: 1.35, color: 'var(--orbit-accent-text)' }}
                    animate={{ scale: 1, color: '#71717a' }}
                    transition={appleSpring}
                    className="font-mono text-xs font-medium text-zinc-500"
                  >
                    {savedSkins.length}
                  </motion.span>
                </h2>
                <span className="text-[11px] text-zinc-500">
                  {t('Arrastra el visor 3D para rotar 360°', 'Drag 3D viewer to rotate 360°')}
                </span>
              </div>

              {(savedSkins.length > 0 || skinQuery.trim() !== '' || modelFilter !== 'all') && (
                <div className="flex flex-wrap items-center gap-2">
                  <div className="relative min-w-[150px] flex-1">
                    <Search
                      size={12}
                      className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-zinc-500"
                    />
                    <input
                      value={skinQuery}
                      onChange={(e) => setSkinQuery(e.target.value)}
                      placeholder={t('Buscar en tu colección…', 'Search your collection…')}
                      className="w-full rounded-xl border border-white/[0.08] bg-[#0B0D11] py-1.5 pl-7 pr-2.5 text-[11.5px] text-white placeholder:text-zinc-500 focus:border-white/30 focus:outline-none"
                    />
                  </div>
                  <div className="inline-flex rounded-xl border border-white/[0.08] bg-[#0B0D11] p-0.5">
                    {(
                      [
                        ['all', 'Todas', 'All'],
                        ['classic', 'Clásicas', 'Classic'],
                        ['slim', 'Delgadas', 'Slim'],
                      ] as const
                    ).map(([id, esLabel, enLabel]) => {
                      const active = modelFilter === id
                      return (
                        <button
                          key={id}
                          type="button"
                          onClick={() => setModelFilter(id)}
                          className={`relative rounded-lg px-2.5 py-1 text-[10.5px] font-semibold transition-colors ${
                            active ? 'text-[#090B0E]' : 'text-zinc-400 hover:text-white'
                          }`}
                        >
                          {active && (
                            <motion.span
                              layoutId="skinFilterPill"
                              transition={reduced ? { duration: 0 } : appleSpring}
                              className="absolute inset-0 rounded-lg bg-white"
                            />
                          )}
                          <span className="relative z-10">{t(esLabel, enLabel)}</span>
                        </button>
                      )
                    })}
                  </div>
                </div>
              )}

              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                <motion.button
                  type="button"
                  disabled={busy}
                  whileHover={reduced ? undefined : { y: -3, scale: 1.015 }}
                  whileTap={reduced ? undefined : { scale: 0.98 }}
                  transition={appleSpring}
                  onClick={() => void handleImportLocal()}
                  className="flex h-[164px] flex-col items-center justify-center gap-2 rounded-2xl border border-dashed border-white/[0.14] bg-[#0D1117]/75 px-3 text-center text-zinc-400 transition-colors hover:border-white/40 hover:bg-[#181D27]/70 hover:text-white disabled:opacity-40"
                >
                  <Plus size={20} className="text-zinc-300" />
                  <span className="text-xs font-medium leading-snug">
                    {t('Añadir una skin', 'Add a skin')}
                  </span>
                  <span className="text-[10px] text-zinc-500">{t('Archivo .PNG', '.PNG File')}</span>
                </motion.button>

                {loadingSkins &&
                  Array.from({ length: 3 }).map((_, index) => (
                    <div
                      key={`skin-skeleton-${index}`}
                      className="flex h-[164px] flex-col items-center justify-between rounded-2xl border border-white/[0.06] bg-[#12161F]/70 p-3"
                    >
                      <div className="h-[108px] w-[62px] animate-pulse rounded-xl bg-white/[0.06]" />
                      <div className="h-3 w-2/3 animate-pulse rounded-full bg-white/[0.07]" />
                    </div>
                  ))}

                {!loadingSkins &&
                  filteredSavedSkins.map((skin) => {
                    const active = selectedId === skin.id
                    const isApplied = appliedSkinId === skin.id
                    return (
                      <motion.div
                        key={skin.id}
                        layout={!reduced}
                        initial={reduced ? false : { opacity: 0, y: 10, scale: 0.96 }}
                        animate={{ opacity: 1, y: 0, scale: 1 }}
                        exit={reduced ? undefined : { opacity: 0, scale: 0.94 }}
                        whileHover={reduced ? undefined : { y: -4, scale: 1.02 }}
                        whileTap={reduced ? undefined : { scale: 0.98 }}
                        transition={appleSpring}
                        className={`group relative flex h-[164px] flex-col items-center justify-between rounded-2xl border p-3 transition-colors ${
                          active
                            ? 'border-white bg-[#181D27] shadow-[0_0_0_1px_rgba(255,255,255,0.2),0_18px_40px_-22px_rgba(var(--orbit-accent-rgb),0.9)]'
                            : isApplied
                              ? 'border-emerald-500/40 bg-[#12161F]/90 hover:border-emerald-400/70'
                              : 'border-white/[0.08] bg-[#12161F]/90 hover:border-white/[0.2] hover:bg-[#161B26]'
                        }`}
                      >
                        {isApplied ? (
                          <span className="absolute left-2 top-2 z-10 rounded-md border border-emerald-500/35 bg-emerald-500/15 px-1.5 py-0.5 text-[9.5px] font-bold uppercase tracking-wide text-emerald-300">
                            {t('Activa', 'Active')}
                          </span>
                        ) : active ? (
                          <motion.span
                            layoutId="skinSelectedDotSaved"
                            className="absolute left-2.5 top-2.5 z-10 h-2.5 w-2.5 rounded-full bg-white shadow-[0_0_8px_rgba(255,255,255,0.8)]"
                          />
                        ) : null}
                        <button
                          type="button"
                          onClick={() => {
                            setSelectedId(skin.id)
                            setSelectedSavedId(skin.id)
                            setSelectedDefaultName(null)
                            setSelectedDisplayName(skin.name)
                            setActiveTexture(skin.dataUrl)
                            setModelType(skin.model)
                          }}
                          className="flex h-full w-full flex-col items-center justify-between pt-1"
                        >
                          <Skin3DCardThumb
                            src={skin.dataUrl}
                            model={skin.model}
                            alt={skin.name}
                          />
                          <span className="flex w-full items-center justify-center gap-1.5">
                            <span className="min-w-0 truncate text-center text-[11.5px] font-medium text-zinc-200">
                              {skin.name}
                            </span>
                            <span className="shrink-0 rounded border border-white/[0.1] px-1 font-mono text-[8.5px] uppercase text-zinc-500">
                              {skin.model === 'slim' ? 'Slim' : 'Classic'}
                            </span>
                          </span>
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleDeleteSkin(skin)}
                          title={`${t('Eliminar', 'Delete')} ${skin.name}`}
                          className="absolute right-2 top-2 rounded-lg p-1 text-zinc-500 opacity-0 transition hover:bg-rose-500/15 hover:text-rose-400 focus:opacity-100 group-hover:opacity-100"
                        >
                          <Trash2 size={12} />
                        </button>
                      </motion.div>
                    )
                  })}

                {!loadingSkins &&
                  savedSkins.length > 0 &&
                  filteredSavedSkins.length === 0 && (
                    <div className="col-span-full flex items-center justify-between gap-3 rounded-2xl border border-dashed border-white/[0.1] px-4 py-3 text-[11.5px] text-zinc-400">
                      <span>
                        {t(
                          'Ninguna skin guardada coincide con el filtro.',
                          'No saved skins match the current filter.',
                        )}
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          setSkinQuery('')
                          setModelFilter('all')
                        }}
                        className="rounded-lg border border-white/10 bg-white/5 px-2.5 py-1 text-[11px] font-semibold text-white hover:border-white/25"
                      >
                        {t('Limpiar filtros', 'Clear filters')}
                      </button>
                    </div>
                  )}
              </div>
            </section>

            {/* Skins por defecto */}
            <section className="space-y-3">
              <button
                type="button"
                onClick={() => setDefaultsExpanded((prev) => !prev)}
                className="flex items-center gap-2 text-[14px] font-bold text-white transition hover:text-zinc-200"
              >
                <ChevronDown
                  size={15}
                  className={`text-zinc-400 transition-transform duration-200 ${
                    defaultsExpanded ? 'rotate-0' : '-rotate-90'
                  }`}
                />
                <span>{t('Skins por defecto', 'Default skins')}</span>
                <span className="font-mono text-xs font-medium text-zinc-500">
                  {DEFAULT_SKINS.length}
                </span>
              </button>

              <AnimatePresence initial={false}>
                {defaultsExpanded && (
                  <motion.div
                    initial={reduced ? undefined : { opacity: 0, y: 6 }}
                    animate={reduced ? undefined : { opacity: 1, y: 0 }}
                    exit={reduced ? undefined : { opacity: 0, y: -4 }}
                    transition={appleSpring}
                    className="grid grid-cols-2 gap-3 sm:grid-cols-4"
                  >
                    {filteredDefaultSkins.map((skin, index) => {
                      const active = selectedId === skin.id
                      return (
                        <motion.button
                          key={skin.id}
                          layout={!reduced}
                          initial={reduced ? false : { opacity: 0, y: 8 }}
                          animate={{ opacity: 1, y: 0 }}
                          transition={{ ...appleSpring, delay: reduced ? 0 : index * 0.03 }}
                          whileHover={reduced ? undefined : { y: -4, scale: 1.02 }}
                          whileTap={reduced ? undefined : { scale: 0.98 }}
                          type="button"
                          onClick={() => {
                            setSelectedId(skin.id)
                            setSelectedSavedId(null)
                            setSelectedDefaultName(skin.name)
                            setSelectedDisplayName(skin.name)
                            setActiveTexture(skin.textureUrl)
                            setModelType(skin.model)
                          }}
                          className={`group relative flex h-[164px] flex-col items-center justify-between rounded-2xl border p-3 transition-colors ${
                            active
                              ? 'border-white bg-[#181D27] shadow-[0_0_0_1px_rgba(255,255,255,0.2),0_18px_40px_-22px_rgba(var(--orbit-accent-rgb),0.9)]'
                              : 'border-white/[0.08] bg-[#12161F]/90 hover:border-white/[0.2] hover:bg-[#161B26]'
                          }`}
                        >
                          {active && (
                            <span className="absolute left-2.5 top-2.5 h-2.5 w-2.5 rounded-full bg-white shadow-[0_0_8px_rgba(255,255,255,0.8)]" />
                          )}
                          <Skin3DCardThumb
                            src={skin.textureUrl}
                            model={skin.model}
                            alt={skin.name}
                          />
                          <span className="flex items-center gap-1.5 text-[11.5px] font-medium text-zinc-300 group-hover:text-white">
                            {skin.name}
                            <span className="rounded border border-white/[0.1] px-1 font-mono text-[8.5px] uppercase text-zinc-500">
                              {skin.model === 'slim' ? 'Slim' : 'Classic'}
                            </span>
                          </span>
                        </motion.button>
                      )
                    })}
                    {filteredDefaultSkins.length === 0 && (
                      <div className="col-span-full rounded-2xl border border-dashed border-white/[0.1] px-4 py-3 text-center text-[11.5px] text-zinc-500">
                        {t(
                          'No hay skins por defecto con este filtro.',
                          'No default skins match this filter.',
                        )}
                      </div>
                    )}
                  </motion.div>
                )}
              </AnimatePresence>
            </section>
          </div>
        </div>
      </div>
    </div>
  )
}
