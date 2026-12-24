import * as THREE from 'three'
import { Context, Effect, Layer, Option, Result, Schema, Scope } from 'effect'
import {
  AudioEventId,
  AudioFrequencyHz,
  createOriginalSampleManifest,
  makeEndAudioController,
  makeWeatherAudioController,
  type EndAudioController,
  type EndAudioEvent,
  type OriginalSampleBankFailure,
  type WeatherAudioController,
  type WebAudioBackend,
} from '@nerima-games/mc-audio'
import {
  AngleRadians,
  DeltaTimeSecs,
  PositionAxis,
  type MonotonicTimeSecs,
  type Position as Vec3,
} from '@nerima-games/mc-kernel'
import { IndexedDbDatabaseName, StoragePort } from '@nerima-games/mc-save'
import {
  AnimationClockInputSchema,
  browserInputLayer,
  CAMERA_FOV_DEGREES,
  CHUNK_SHADER_UNIFORMS,
  createHeldToolRenderer,
  generateTerrainAtlas,
  InputService,
  makeProductionWorldRenderer as makeProductionRendererWithOptions,
  makeWorldRenderer as makeRendererWithOptions,
  QUALITY_PRESETS,
  type AtlasCoordinateError,
  type GraphicsQuality,
  type HeldToolViewEncoded,
  type TouchControlTarget,
  type ThreeBufferGeometry,
  type ThreeInstancedBufferGeometry,
  type ThreeMaterial,
  type WorldRenderer,
} from '@nerima-games/mc-render'
import {
  createInteractionRenderer,
  InteractionFrameInputSchema,
  type InteractionRendererError,
} from '@nerima-games/mc-render/browser'
import {
  RedstoneWorldRuntime,
  RedstoneWorldRuntimeLayer,
  type RedstoneWorldRuntimeService,
} from '@nerima-games/mx-redstone'
import { atlasMipLevels } from './atlas-mipmaps'
import {
  horizontalListenerForward,
  makePlacementAudioLatch,
  type AudioRuntime,
  type PlacementAudioLatch,
} from './audio-runtime'
import { makeHostAudioRuntime } from './entrypoints/host-audio-runtime'
import {
  AMBIENT_LOOP_DURATION_SECS,
  CENTERED_PAN,
  makeWeatherAudioPort,
  withBundledRainSample,
} from './entrypoints/host-weather-audio'
import { ITEM_ICON_ATLAS_HREF } from './item-icons'
import {
  loadPlayerSettingsForSession,
  type PlayerSettingsPersistenceError,
  type PlayerSettingsV1,
} from './settings'
import { createHostSky, drawAfterSky, type SkyTime } from './host-sky'
import { hostStorageLayer, type HostStorage } from './host-storage'
import { createCanvasPointerLockClick } from './canvas-pointer-lock'
import type { PointerStateController } from './pointer-state'
import { readMultiplayerQuery } from './multiplayer-client'
import { openSession, type SessionHead, type SessionMetadata, type SessionState } from './session-persistence'
import { sessionLoadErrorOf, sessionOpenNotice, type SessionLoadError } from './session-restoration'
import { createSessionHref, sessionHref, type SessionRoute } from './session-navigation'
import { openedLiveRevision } from './session-publisher'
import { STORAGE_NAMESPACE } from './storage-namespace'

type HeldToolDrawing = Readonly<{ view: HeldToolViewEncoded; spinRadians: number; firstPerson: boolean }>

/**
 * The boot-level constants the browser host and the platform-adapters factory
 * both need. They live here rather than in `main.ts` so that `main.ts` can
 * import the factory without the factory importing `main.ts` back (a cycle).
 */
export const DATABASE_NAME: IndexedDbDatabaseName = IndexedDbDatabaseName(STORAGE_NAMESPACE)
export const MISSING_SESSION_ERROR = 'The requested saved world could not be found.'
export class RequestedSessionNotFoundError extends Error {}

/**
 * The requested session exists but could not be opened. The boot catch sends the
 * player to the title screen with `loadError`, which names the failure class.
 */
export class RequestedSessionUnavailableError extends Error {
  readonly loadError: SessionLoadError

  constructor(loadError: SessionLoadError, cause: unknown) {
    super(loadError, { cause })
    this.loadError = loadError
  }
}

/**
 * A dependency rejected its own built-in data while the adapters were being
 * built. `makePlatformAdapters` throws it, and the boot catch in `main.ts`
 * reports it through `failBoot` like any other boot failure.
 */
export class PlatformAdapterBootFailure extends Error {
  readonly _tag: 'PlatformAdapterBootFailure' = 'PlatformAdapterBootFailure'
  readonly failure: OriginalSampleBankFailure | AtlasCoordinateError | InteractionRendererError

  constructor(failure: OriginalSampleBankFailure | AtlasCoordinateError | InteractionRendererError) {
    super(`Platform adapter construction failed: ${failure._tag}`)
    this.failure = failure
  }
}

// Tone parameters for the procedural End ambience. Each literal satisfies
// its mc-audio brand's check (finite; positive frequency, non-negative
// duration, pan within [-1, 1]), so the constructors cannot throw here.
const END_AMBIENCE_FREQUENCY = AudioFrequencyHz(42)

export type SettingsWriteQueue = {
  tail: Promise<void>
  failure: { readonly error: unknown } | undefined
}

export const makeSettingsWriteQueue = (): SettingsWriteQueue => ({
  tail: Promise.resolve(),
  failure: undefined,
})

/**
 * Everything the browser host constructs to talk to a platform (storage, audio,
 * input, redstone, renderer), built once and owned by the host for the page
 * lifetime.
 *
 * The listener setters exist because the audio listener reads the player pose,
 * which is only known after the world exists. `makeAudioRuntime` is built
 * against a closure that reads the *current* binding, so the host reassigns the
 * binding later through the setters without rebuilding the runtime.
 */
export type PlatformAdapters = {
  readonly storageContext: Context.Context<StoragePort>
  readonly runStorage: <A, E>(effect: Effect.Effect<A, E, never>) => Promise<A>
  readonly playerSettings: PlayerSettingsV1
  // Set when the stored settings could not be read; `playerSettings` then holds
  // the defaults, and the host must warn the player before a change replaces
  // the stored record.
  readonly playerSettingsLoadFailure: PlayerSettingsPersistenceError | undefined
  readonly settingsWrites: SettingsWriteQueue
  readonly setReadAudioListener: (listener: () => Vec3) => void
  readonly setReadFovScale: (read: () => number) => void
  readonly setReadHeldTool: (read: () => HeldToolDrawing) => void
  readonly setReadAudioListenerForward: (listener: () => Vec3) => void
  readonly getReadAudioListenerForward: () => Vec3
  readonly audio: AudioRuntime
  readonly audioBackend: WebAudioBackend
  readonly endAudio: EndAudioController
  readonly weatherAudio: WeatherAudioController
  readonly drainEndAudioEvents: () => EndAudioEvent[]
  readonly clearPendingThunder: () => void
  readonly queueEndAudio: (kind: EndAudioEvent['kind'], position: Vec3) => void
  readonly placementAudio: PlacementAudioLatch
  readonly loadedSession: Option.Option<SessionHead>
  /** `openedLiveRevision` of that session. */
  readonly liveRevision: string | undefined
  // Set when the session opened from its checkpoint; the host shows it at boot.
  readonly sessionOpenNotice: Option.Option<string>
  readonly sessionMetadata: SessionMetadata
  readonly isCreativeMode: boolean
  readonly initialDimension: SessionState['dimension']
  readonly inputContext: Context.Context<InputService>
  readonly redstoneRuntime: RedstoneWorldRuntimeService
  readonly redstoneContext: Context.Context<RedstoneWorldRuntime>
  readonly atlasTexture: THREE.DataTexture
  readonly softwareRenderer: boolean
  readonly renderQuality: GraphicsQuality | undefined
  readonly worldRenderer: WorldRenderer
  readonly advanceRenderFrame: (frame: RenderFrameInput) => Effect.Effect<void>
  readonly bindDebugOverlayToggle: (toggle: () => void) => () => void
  readonly bindPerspectiveToggle: (toggle: () => void) => () => void
}

type RenderFrameInput = Readonly<{
  nowSecs: MonotonicTimeSecs
  camera: Vec3
}> & Pick<SkyTime, 'timeOfDay' | 'moonPhase' | 'dimension'>

const RENDER_TICKS_PER_SEC = 20
const DAY_LENGTH_TICKS = 24_000
const ARM_RENDER_ORDER = 1_000

const loadItemIconAtlas = async (): Promise<THREE.Texture | undefined> => {
  try {
    const texture = await new THREE.TextureLoader().loadAsync(ITEM_ICON_ATLAS_HREF)
    texture.colorSpace = THREE.SRGBColorSpace
    texture.magFilter = THREE.NearestFilter
    texture.minFilter = THREE.NearestMipmapLinearFilter
    return texture
  } catch (error) {
    console.error('[mc-compose] item icon atlas could not be loaded', error)
    return undefined
  }
}

export const makePlatformAdapters = async (deps: {
  readonly route: SessionRoute
  readonly canvas: HTMLCanvasElement
  readonly touchControls: ReadonlyArray<TouchControlTarget>
  readonly allowsPointerLock: () => boolean
  readonly uiModalOpen: () => boolean
  readonly pointer: Pick<PointerStateController, 'send'>
  readonly storage: HostStorage
}): Promise<PlatformAdapters> => {
  const { route, canvas, touchControls, allowsPointerLock, uiModalOpen, pointer } = deps
  const { sessionId } = route
  const creationMetadata = route.kind === 'create' ? route.metadata : undefined

  // The scope stays open for the life of the page ON PURPOSE. `browserInputLayer`
  // is `Layer.scoped` and removes its listeners when the scope closes; closing
  // it here would install the listeners and immediately take them away.
  const scope = Effect.runSync(Scope.make())
  const storageContext = await Effect.runPromise(
    Effect.provideService(
      Layer.build(hostStorageLayer(deps.storage, DATABASE_NAME)),
      Scope.Scope,
      scope,
    ),
  )
  const runStorage = <A, E>(effect: Effect.Effect<A, E, never>): Promise<A> =>
    Effect.runPromise(effect)
  const { settings: playerSettings, failure: playerSettingsLoadFailure } = await runStorage(
    Effect.provide(loadPlayerSettingsForSession(), storageContext),
  )
  const settingsWrites = makeSettingsWriteQueue()
  let readAudioListener = (): Vec3 => ({ x: PositionAxis(0), y: PositionAxis(0), z: PositionAxis(0) })
  let readFovScale = (): number => 1
  let readAudioListenerForward = (): Vec3 => horizontalListenerForward(AngleRadians(0))
  const sampleManifestResult = createOriginalSampleManifest()
  if (Result.isFailure(sampleManifestResult)) {
    throw new PlatformAdapterBootFailure(sampleManifestResult.failure)
  }
  const sampleManifest = withBundledRainSample(sampleManifestResult.success)
  const { audioBackend, audio } = makeHostAudioRuntime({
    settings: playerSettings,
    sampleManifest,
    listener: () => readAudioListener(),
    listenerForward: () => readAudioListenerForward(),
  })
  canvas.setAttribute('data-audio-samples', String(sampleManifest.size))
  const endAudio = makeEndAudioController({
    createLoop: (_kind, initialGain) => Effect.runSync(audioBackend.playTone({
      durationSecs: AMBIENT_LOOP_DURATION_SECS,
      frequency: END_AMBIENCE_FREQUENCY,
      gain: initialGain,
      loop: true,
      pan: CENTERED_PAN,
      wave: 'sine',
    })),
    setLoopGain: () => {},
    stopLoop: (handle) => Effect.runSync(audioBackend.stopTone(handle)),
    playEvent: () => null,
    playFallback: (request) => Effect.runSync(audioBackend.playTone({ ...request, loop: false })),
    release: () => {},
  })
  const { port: weatherPort, clearPendingThunder } = makeWeatherAudioPort(audioBackend)
  const weatherAudio = makeWeatherAudioController(weatherPort)
  let nextEndAudioEventId = 0
  const pendingEndAudioEvents: EndAudioEvent[] = []
  const queueEndAudio = (kind: EndAudioEvent['kind'], position: Vec3): void => {
    pendingEndAudioEvents.push({
      // A non-empty template literal: AudioEventId's only check is non-emptiness.
      id: AudioEventId(`end-${String(nextEndAudioEventId++)}`),
      kind,
      position,
    })
  }
  const placementAudio = makePlacementAudioLatch(audio)
  // Read from the URL because the session opens before the server is joined.
  const multiplayer = readMultiplayerQuery(window.location.search) !== undefined
  const opened = await runStorage(
    Effect.provide(openSession(sessionId, { multiplayer }).pipe(Effect.result), storageContext),
  )
  if (Result.isFailure(opened)) {
    throw new RequestedSessionUnavailableError(sessionLoadErrorOf(opened.failure), opened.failure)
  }
  const loadedSession = Option.map(opened.success, ({ head }) => head)
  const liveRevision = openedLiveRevision(opened.success)
  if (route.kind === 'load' && Option.isNone(loadedSession)) {
    throw new RequestedSessionNotFoundError(MISSING_SESSION_ERROR)
  }
  // Until a first save exists, the URL is the only record of how to create this world.
  if (route.kind === 'create') {
    window.history.replaceState(null, '', Option.isSome(loadedSession)
      ? sessionHref(sessionId)
      : createSessionHref(sessionId, route.metadata, route.bonusChest))
  }
  const sessionMetadata = Option.isSome(loadedSession)
    ? loadedSession.value.metadata
    : creationMetadata ?? { name: sessionId, mode: 'survival', difficulty: 'normal' }
  const isCreativeMode = sessionMetadata.mode === 'creative'

  // Computed here, ahead of renderer construction below, so the renderer's
  // initial sky matches a restored session's dimension on the very first
  // frame instead of only from the second frame onward (once the per-frame
  // weather snapshot has run once).
  const initialDimension: SessionState['dimension'] = Option.isSome(loadedSession)
    ? loadedSession.value.state.dimension
    : 'overworld'

  // POINTER LOCK IS THE HOST'S TO ASK FOR. mc-render's `InputService` treats a
  // click as a GAME action only while the pointer is locked, and as a UI click
  // otherwise. Without this, `attack` never fires and no block can be broken.
  const inputLayer = browserInputLayer({
    targets: { window, document },
    runSync: Effect.runSync,
    canvas,
    bindings: playerSettings.bindings,
    allowsPointerLock,
    touchControls,
  })

  canvas.addEventListener('click', createCanvasPointerLockClick({
    canvas,
    document,
    pointer,
    uiModalOpen,
    unlockAudio: () => audio.unlock(),
  }))
  canvas.addEventListener('keydown', (event) => {
    if (event.isTrusted) audio.unlock()
  })
  // F3 uses the canvas keyboard target that F2 uses and leaves pointer lock as it is.
  const bindDebugOverlayToggle = (toggle: () => void): (() => void) => {
    const handleKey = (event: KeyboardEvent): void => {
      if (event.code !== 'F3' || event.repeat || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
      event.preventDefault()
      toggle()
    }
    canvas.addEventListener('keydown', handleKey)
    return () => canvas.removeEventListener('keydown', handleKey)
  }

  // F5 reloads the page, so it is only taken over while the game holds the input.
  // It is read on the window because closing a screen leaves the focus off the
  // canvas, and Shift or Control may be held to sneak or sprint.
  const bindPerspectiveToggle = (toggle: () => void): (() => void) => {
    const handleKey = (event: KeyboardEvent): void => {
      if (event.code !== 'F5' || event.altKey || event.metaKey) return
      if (!allowsPointerLock()) return
      // A held key repeats, and a repeat would reload the page too.
      event.preventDefault()
      if (!event.repeat) toggle()
    }
    window.addEventListener('keydown', handleKey)
    return () => window.removeEventListener('keydown', handleKey)
  }

  // Built ONCE, into a Context, and then provided as a Context rather than as a
  // Layer. `mx-multiplayer/stages/registration.ts` records why this matters:
  // "providing `Layer.effect` twice builds two services" — and two
  // `InputService`s means the stage clears the edges on one of them while the
  // DOM listeners write to the other, so every key would appear stuck down.
  const inputContext = await Effect.runPromise(
    Effect.provideService(Layer.build(inputLayer), Scope.Scope, scope),
  )
  const redstoneContext = await Effect.runPromise(
    Effect.provideService(Layer.build(RedstoneWorldRuntimeLayer), Scope.Scope, scope),
  )
  const redstoneRuntime = Context.get(redstoneContext, RedstoneWorldRuntime)

  // The renderer. mc-render builds it; this file supplies only the two things
  // it cannot reach — the `three` namespace and the element to draw on.
  //
  // `clientWidth`/`clientHeight` and not `width`/`height`: the canvas has the
  // host's CSS 100vw/100vh rule on it and no width attribute, so the attribute
  // pair is three's default 300x150 and the layout pair is the viewport. That
  // distinction is also why mc-render passes `updateStyle: false` to `setSize`.
  //
  // THE THREE TYPE ARGUMENTS ARE NOT OPTIONAL, and mc-render's
  // `application/three-surface.ts` records why at length: `typeof
  // THREE.BufferGeometry` is itself generic and defaults to
  // `BufferGeometry<NormalOrGLBufferAttributes>`, while `typeof THREE.Mesh`
  // wants the narrower `BufferGeometry<NormalBufferAttributes>` — so inference
  // draws incompatible conclusions from the same namespace and fails four
  // levels down, naming `GLBufferAttribute`. mc-render cannot pin either from
  // its side without naming a `three` type, which is the one thing that seam
  // exists not to do. The host has `three` in scope and pins them here.
  const terrainAtlasResult = generateTerrainAtlas()
  if (Result.isFailure(terrainAtlasResult)) {
    throw new PlatformAdapterBootFailure(terrainAtlasResult.failure)
  }
  const terrainAtlas = terrainAtlasResult.success
  const atlasData = new Uint8Array(new ArrayBuffer(terrainAtlas.data.byteLength))
  atlasData.set(terrainAtlas.data)
  const atlasTexture = new THREE.DataTexture(
    atlasData,
    terrainAtlas.width,
    terrainAtlas.height,
    THREE.RGBAFormat,
  )
  atlasTexture.magFilter = THREE.NearestFilter
  atlasTexture.minFilter = THREE.NearestMipmapLinearFilter
  atlasTexture.mipmaps = atlasMipLevels({ data: atlasData, width: terrainAtlas.width, height: terrainAtlas.height })
  atlasTexture.generateMipmaps = false
  atlasTexture.needsUpdate = true
  canvas.setAttribute(
    'data-atlas-filtering',
    atlasTexture.minFilter === THREE.NearestMipmapLinearFilter && atlasTexture.mipmaps.length > 1
      ? 'nearest-mipmap-linear'
      : 'nearest',
  )
  canvas.setAttribute('data-atlas-size', `${String(terrainAtlas.width)}x${String(terrainAtlas.height)}`)
  // The first getContext call fixes the context attributes, so they are passed here.
  const glContextAttributes: WebGLContextAttributes = { antialias: false }
  const glContext = canvas.getContext('webgl2', glContextAttributes) ?? canvas.getContext('webgl', glContextAttributes)
  const webGlAvailable = glContext !== null
  // mc-render 0.3.0's post-processing chain (GTAO/SSAO, bloom via the
  // composite pass, SMAA) is newly wired into `makeProductionWorldRenderer`,
  // which defaults to `QUALITY_PRESETS.high` whenever the caller does not pass
  // a `quality`. Those passes are calibrated for a hardware rasterizer; on
  // SwiftShader (this repository's headless CI target), measured with
  // `QUALITY_PRESETS.low` instead, per-frame GPU command-processing time drops
  // by roughly 15% at an identical chunk/geometry count. That is a real but
  // PARTIAL fix for the SwiftShader sub-8-FPS failures — so this is necessary
  // but not sufficient. `WEBGL_debug_renderer_info` is the standard way to tell
  // a software rasterizer from a real GPU; fall back to `QUALITY_PRESETS.low`
  // there, and leave real hardware-accelerated players on the default `high`
  // preset untouched.
  const isSoftwareRenderer = (context: WebGL2RenderingContext | WebGLRenderingContext | null): boolean => {
    if (context === null) return false
    const info = context.getExtension('WEBGL_debug_renderer_info')
    if (info === null) return false
    const renderer = String(context.getParameter(info.UNMASKED_RENDERER_WEBGL))
    return /swiftshader|software|llvmpipe|softpipe/iu.test(renderer)
  }
  // Read once and reused below for the streamed chunk radius: both fall back
  // together on the same software-rasterizer signal.
  const softwareRenderer = isSoftwareRenderer(glContext)
  const renderQuality = softwareRenderer ? QUALITY_PRESETS.low : undefined
  canvas.setAttribute('data-render-quality', renderQuality === undefined ? 'high' : 'low')
  // Pinned for the reason the world renderer's type arguments are, above.
  const heldTool = createHeldToolRenderer<
    THREE.Texture,
    THREE.BufferGeometry,
    THREE.MeshBasicMaterial,
    THREE.LineBasicMaterial,
    THREE.PointsMaterial
  >(THREE)
  const firstPerson = createInteractionRenderer<
    THREE.Texture,
    THREE.BufferGeometry,
    THREE.MeshBasicMaterial,
    THREE.LineBasicMaterial,
    THREE.PointsMaterial
  >(THREE)
  // One idle frame puts the arm in its resting pose.
  const armPose = firstPerson.update(Schema.decodeUnknownSync(InteractionFrameInputSchema)({
    action: 'idle',
    actionProgress: 0,
    damageDirection: { x: 0, y: 0 },
    damageIntensity: 0,
    gaitPhaseRadians: 0,
    miningProgress: 0,
    movementIntensity: 0,
    reducedMotion: false,
  }))
  if (Result.isFailure(armPose)) {
    throw new PlatformAdapterBootFailure(armPose.failure)
  }
  // mc-render depth-tests the arm, so a wall closer than the arm would cut it off.
  // Draw it over the world as the held tool is drawn.
  if (firstPerson.cameraObject instanceof THREE.Object3D) {
    firstPerson.cameraObject.children[0]?.traverse((object) => {
      if (!(object instanceof THREE.Mesh) || !(object.material instanceof THREE.MeshBasicMaterial)) return
      object.material.depthTest = false
      object.material.depthWrite = false
      object.material.transparent = true
      object.renderOrder = ARM_RENDER_ORDER
    })
  }
  let readHeldTool: () => HeldToolDrawing = () => ({ view: { kind: 'none' }, spinRadians: 0, firstPerson: true })
  const drawHeldTool = () => Effect.suspend(() => {
    const { clientWidth, clientHeight } = canvas
    const { firstPerson: isFirstPerson, ...held } = readHeldTool()
    const showsArm = isFirstPerson && held.view.kind === 'none'
    firstPerson.cameraObject.visible = showsArm
    const hand = !isFirstPerson ? 'hidden' : showsArm ? 'arm' : held.view.kind
    if (canvas.getAttribute('data-first-person-hand') !== hand) canvas.setAttribute('data-first-person-hand', hand)
    return Effect.fromResult(heldTool.update({
      ...held,
      effectiveFov: CAMERA_FOV_DEGREES * readFovScale(),
      // The renderer keeps drawing a collapsed canvas with a square aspect, so the tool does too.
      aspect: clientWidth > 0 && clientHeight > 0 ? clientWidth / clientHeight : 1,
    }))
  })
  const sky = createHostSky()
  // The spyglass mask is opaque.
  drawAfterSky(heldTool.object)
  const beforeDraw = (camera: Parameters<WorldRenderer['draw']>[0]) => drawHeldTool().pipe(Effect.andThen(sky.follow(camera)))
  const itemIconAtlas = webGlAvailable ? await loadItemIconAtlas() : undefined
  canvas.setAttribute('data-item-icon-atlas', itemIconAtlas === undefined ? 'unavailable' : 'loaded')
  // Resizing clears the drawing buffer, and a frozen capture draws no next frame to fill it.
  let redraw: ReturnType<WorldRenderer['draw']> = Effect.void
  const withHeldTool = <R extends WorldRenderer, E>(build: Effect.Effect<R, E>) => build.pipe(
    Effect.tap((renderer) => renderer.attachCameraObject(heldTool.object)),
    Effect.tap((renderer) => renderer.attachCameraObject(firstPerson.cameraObject)),
    Effect.tap((renderer) => renderer.attachSceneObject(sky.sceneObject)),
    Effect.map((renderer) => ({
      ...renderer,
      draw: (camera: Parameters<WorldRenderer['draw']>[0]): ReturnType<WorldRenderer['draw']> => renderer.draw(camera).pipe(
        Effect.tap(() => Effect.sync(() => { redraw = renderer.draw(camera) })),
      ),
      resize: (width: number, height: number): ReturnType<WorldRenderer['resize']> => renderer.resize(width, height).pipe(
        Effect.andThen(Effect.suspend(() => Effect.orDie(redraw))),
      ),
      dispose: Effect.sync(() => { redraw = Effect.void }).pipe(Effect.andThen(renderer.dispose), Effect.andThen(Effect.sync(() => {
        heldTool.dispose()
        firstPerson.dispose()
        sky.dispose()
        itemIconAtlas?.dispose()
      }))),
    })),
  )
  const makeProductionWorldRenderer = <C, G extends ThreeBufferGeometry, _M extends THREE.MeshBasicMaterial, I extends ThreeInstancedBufferGeometry, S extends ThreeMaterial>(
    ...args: Parameters<typeof makeProductionRendererWithOptions<C, G, THREE.MeshBasicMaterial, I, S>>
  ) => withHeldTool(makeProductionRendererWithOptions<C, G, THREE.MeshBasicMaterial, I, S>(args[0], args[1], args[2], args[3], {
    ...args[4],
    ...(itemIconAtlas === undefined ? {} : { itemIconAtlasTexture: itemIconAtlas }),
    readFovScale: () => readFovScale(),
    beforeDraw,
  }))
  const makeWorldRenderer = <C, G extends ThreeBufferGeometry, M extends ThreeMaterial>(
    ...args: Parameters<typeof makeRendererWithOptions<C, G, M>>
  ) => withHeldTool(makeRendererWithOptions<C, G, M>(args[0], args[1], args[2], { ...args[3], readFovScale: () => readFovScale(), beforeDraw }))
  const productionRenderer = webGlAvailable
    ? await Effect.runPromise(makeProductionWorldRenderer<
      HTMLCanvasElement,
      THREE.BufferGeometry,
      THREE.MeshBasicMaterial,
      THREE.InstancedBufferGeometry,
      THREE.ShaderMaterial
    >(
      THREE,
      canvas,
      { width: canvas.clientWidth, height: canvas.clientHeight },
      atlasTexture,
      { dimension: initialDimension },
    ))
    : undefined
  const worldRenderer: WorldRenderer = productionRenderer ?? await Effect.runPromise(
    makeWorldRenderer<HTMLCanvasElement, THREE.BufferGeometry, THREE.MeshBasicMaterial>(
      THREE,
      canvas,
      { width: canvas.clientWidth, height: canvas.clientHeight },
      { dimension: initialDimension },
    ),
  )

  let previousFrameSecs: number | undefined
  const advanceRenderFrame = ({ nowSecs, camera, timeOfDay, moonPhase, dimension }: RenderFrameInput): Effect.Effect<void> =>
    Effect.suspend(() => {
      if (productionRenderer === undefined) return Effect.void
      const deltaSecs = previousFrameSecs === undefined ? 0 : Math.max(0, nowSecs - previousFrameSecs)
      previousFrameSecs = nowSecs
      const ticks = Math.max(0, nowSecs * RENDER_TICKS_PER_SEC)
      const clock = Schema.decodeUnknownSync(AnimationClockInputSchema)({
        simulationTick: Math.floor(ticks),
        partialTick: ticks - Math.floor(ticks),
        timeOfDayTicks: Math.floor(timeOfDay * DAY_LENGTH_TICKS) % DAY_LENGTH_TICKS,
      })
      sky.setTime({ clock, timeOfDay, moonPhase, dimension })
      return productionRenderer.advanceFrame({
        ...clock,
        deltaSecs: DeltaTimeSecs(deltaSecs),
        cameraPosition: { worldX: camera.x, worldY: camera.y, worldZ: camera.z },
      }).pipe(
        // Every input is built above, so a rejection is a host defect.
        Effect.orDie,
        Effect.andThen(Effect.sync(() => {
          canvas.setAttribute(
            'data-texture-animation-secs',
            String(productionRenderer.chunkMaterial.uniforms[CHUNK_SHADER_UNIFORMS.time]?.value),
          )
        })),
      )
    })

  // The canvas is the host's element and its SIZE is the host's business, so
  // the resize listener is here rather than in mc-render — mc-render ships no
  // `lib.DOM` and could not add one.
  window.addEventListener('resize', () => {
    Effect.runSync(worldRenderer.resize(canvas.clientWidth, canvas.clientHeight))
  })

  return {
    storageContext,
    runStorage,
    playerSettings,
    playerSettingsLoadFailure,
    settingsWrites,
    setReadAudioListener: (listener: () => Vec3): void => { readAudioListener = listener },
    setReadFovScale: (read: () => number): void => { readFovScale = read },
    setReadHeldTool: (read: () => HeldToolDrawing): void => { readHeldTool = read },
    setReadAudioListenerForward: (listener: () => Vec3): void => { readAudioListenerForward = listener },
    getReadAudioListenerForward: (): Vec3 => readAudioListenerForward(),
    audio,
    audioBackend,
    endAudio,
    weatherAudio,
    drainEndAudioEvents: (): EndAudioEvent[] => pendingEndAudioEvents.splice(0),
    clearPendingThunder,
    queueEndAudio,
    placementAudio,
    loadedSession,
    liveRevision,
    sessionOpenNotice: Option.flatMap(opened.success, sessionOpenNotice),
    sessionMetadata,
    isCreativeMode,
    initialDimension,
    inputContext,
    redstoneRuntime,
    redstoneContext,
    atlasTexture,
    softwareRenderer,
    renderQuality,
    worldRenderer,
    advanceRenderFrame,
    bindDebugOverlayToggle,
    bindPerspectiveToggle,
  }
}
