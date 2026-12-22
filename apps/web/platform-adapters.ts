import * as THREE from 'three'
import { Context, Effect, Layer, Option, Result, Scope } from 'effect'
import {
  AudioDurationSecs,
  AudioEventId,
  AudioFrequencyHz,
  AudioGain,
  AudioHandleId,
  AudioPan,
  AudioSampleId,
  AudioSampleUrl,
  createOriginalSampleManifest,
  CUE_DEFINITIONS,
  makeEndAudioController,
  makeWeatherAudioController,
  type AudioSampleSource,
  type EndAudioController,
  type EndAudioEvent,
  type OriginalSampleBankFailure,
  type WeatherAudioController,
  type ToneHandle,
  type WeatherAudioHandle,
  type WeatherAudioPort,
  type WebAudioBackend,
} from '@nerima-games/mc-audio'
import rainAmbientUrl from '../../node_modules/@nerima-games/mc-audio/audio/effects/generated/rainAmbient.ogg?url&no-inline'
import { AngleRadians, PositionAxis, type Position as Vec3 } from '@nerima-games/mc-kernel'
import { IndexedDbDatabaseName, indexedDbStorageLayer, StoragePort } from '@nerima-games/mc-save'
import {
  browserInputLayer,
  CAMERA_FOV_DEGREES,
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
  RedstoneWorldRuntime,
  RedstoneWorldRuntimeLayer,
  type RedstoneWorldRuntimeService,
} from '@nerima-games/mx-redstone'
import {
  horizontalListenerForward,
  makePlacementAudioLatch,
  type AudioRuntime,
  type PlacementAudioLatch,
} from './audio-runtime'
import { makeHostAudioRuntime } from './entrypoints/host-audio-runtime'
import {
  loadPlayerSettingsForSession,
  type PlayerSettingsPersistenceError,
  type PlayerSettingsV1,
} from './settings'
import { createCanvasPointerLockClick } from './canvas-pointer-lock'
import type { PointerStateController } from './pointer-state'
import { openSession, type SessionHead, type SessionMetadata, type SessionState } from './session-persistence'
import { sessionLoadErrorOf, sessionOpenNotice, type SessionLoadError } from './session-restoration'
import type { SessionRoute } from './session-navigation'
import { STORAGE_NAMESPACE } from './storage-namespace'

type HeldToolDrawing = Readonly<{ view: HeldToolViewEncoded; spinRadians: number }>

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

  constructor(loadError: SessionLoadError) {
    super(loadError)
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
  readonly failure: OriginalSampleBankFailure | AtlasCoordinateError

  constructor(failure: OriginalSampleBankFailure | AtlasCoordinateError) {
    super(`Platform adapter construction failed: ${failure._tag}`)
    this.failure = failure
  }
}

// Tone parameters for the procedural loops and thunder. Each literal satisfies
// its mc-audio brand's check (finite; positive frequency, non-negative
// duration, pan within [-1, 1]), so the constructors cannot throw here.
const AMBIENT_LOOP_DURATION_SECS = AudioDurationSecs(3600)
const CENTERED_PAN = AudioPan(0)
const END_AMBIENCE_FREQUENCY = AudioFrequencyHz(42)
const THUNDER_CLAP_DURATION_SECS = AudioDurationSecs(1.8)
const THUNDER_CLAP_FREQUENCY = AudioFrequencyHz(46)

export type SettingsWriteQueue = {
  tail: Promise<void>
  failure: { readonly error: unknown } | undefined
}

export const makeSettingsWriteQueue = (): SettingsWriteQueue => ({
  tail: Promise.resolve(),
  failure: undefined,
})

/** The procedural `rainAmbient` sample is a short one-shot; the loop needs the bundled recording. */
export const withBundledRainSample = (
  manifest: ReadonlyMap<AudioSampleId, AudioSampleSource>,
): ReadonlyMap<AudioSampleId, AudioSampleSource> =>
  new Map(manifest).set(AudioSampleId('rainAmbient'), { kind: 'url', url: AudioSampleUrl(rainAmbientUrl) })

type RainLoop = { gain: AudioGain; tone: ToneHandle | undefined }

/** Plays mc-audio's weather plan at each cue's base gain, which the plan does not include. */
export const makeWeatherAudioPort = (
  backend: Pick<WebAudioBackend, 'playTone' | 'stopTone' | 'setToneGain'>,
): { readonly port: WeatherAudioPort; readonly clearPendingThunder: () => void } => {
  const rain = CUE_DEFINITIONS.rainAmbient
  const rainToneGain = (gain: AudioGain): AudioGain => AudioGain(gain * rain.baseGain)
  // Handles are keyed by object identity, not by id: the controller passes both
  // loop and thunder handles to `release`, and an id lookup would let releasing
  // a loop cancel an unrelated pending thunder clap.
  let nextHandleId = 0
  const loops = new Map<WeatherAudioHandle, RainLoop>()
  const pendingThunder = new Map<WeatherAudioHandle, number>()
  // The counter starts at 0 and only increments, so AudioHandleId's check cannot fail.
  const makeHandle = (): WeatherAudioHandle => ({ id: AudioHandleId(nextHandleId++) })
  const port: WeatherAudioPort = {
    // mc-audio's WeatherLoopKind has the single member 'rain', so every loop is rain.
    createLoop: (_kind, initialGain) => {
      const handle = makeHandle()
      const loop: RainLoop = { gain: initialGain, tone: undefined }
      loops.set(handle, loop)
      // Not runSync: the backend fetches and decodes an uncached sample first.
      // The controller may stop or retune the loop before that finishes.
      void Effect.runPromise(backend.playTone({
        soundId: AudioSampleId('rainAmbient'),
        durationSecs: AMBIENT_LOOP_DURATION_SECS,
        frequency: rain.frequency,
        gain: rainToneGain(initialGain),
        loop: true,
        pan: CENTERED_PAN,
        wave: rain.wave,
      })).then((tone) => {
        if (!loops.has(handle)) return Effect.runPromise(backend.stopTone(tone))
        loop.tone = tone
        if (loop.gain === initialGain) return undefined
        return Effect.runPromise(backend.setToneGain(tone, rainToneGain(loop.gain)))
      }).catch(() => undefined)
      return handle
    },
    // Called every frame, so an unchanged gain must not cut the attack ramp short.
    setLoopGain: (handle, gain) => {
      const loop = loops.get(handle)
      if (loop === undefined || loop.gain === gain) return
      loop.gain = gain
      if (loop.tone !== undefined) Effect.runSync(backend.setToneGain(loop.tone, rainToneGain(gain)))
    },
    stopLoop: (handle) => {
      const tone = loops.get(handle)?.tone
      loops.delete(handle)
      if (tone !== undefined) Effect.runSync(backend.stopTone(tone))
    },
    playThunder: ({ delaySecs, gain, pan }) => {
      const handle = makeHandle()
      const timeout = window.setTimeout(() => {
        pendingThunder.delete(handle)
        Effect.runSync(backend.playTone({
          durationSecs: THUNDER_CLAP_DURATION_SECS,
          frequency: THUNDER_CLAP_FREQUENCY,
          gain: AudioGain(gain * CUE_DEFINITIONS.thunderClap.baseGain),
          loop: false,
          pan,
          wave: 'sawtooth',
        }))
      }, delaySecs * 1_000)
      pendingThunder.set(handle, timeout)
      return handle
    },
    release: (handle) => {
      const timeout = pendingThunder.get(handle)
      if (timeout !== undefined) {
        window.clearTimeout(timeout)
        pendingThunder.delete(handle)
      }
    },
  }
  return {
    port,
    clearPendingThunder: () => {
      for (const timeout of pendingThunder.values()) window.clearTimeout(timeout)
      pendingThunder.clear()
    },
  }
}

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
  readonly bindDebugOverlayToggle: (toggle: () => void) => () => void
}

export const makePlatformAdapters = async (deps: {
  readonly route: SessionRoute
  readonly canvas: HTMLCanvasElement
  readonly touchControls: ReadonlyArray<TouchControlTarget>
  readonly allowsPointerLock: () => boolean
  readonly uiModalOpen: () => boolean
  readonly pointer: Pick<PointerStateController, 'send'>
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
      Layer.build(indexedDbStorageLayer({ factory: indexedDB, databaseName: DATABASE_NAME })),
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
  const opened = await runStorage(
    Effect.provide(openSession(sessionId).pipe(Effect.result), storageContext),
  )
  if (Result.isFailure(opened)) throw new RequestedSessionUnavailableError(sessionLoadErrorOf(opened.failure))
  const loadedSession = Option.map(opened.success, ({ head }) => head)
  if (route.kind === 'load' && Option.isNone(loadedSession)) {
    throw new RequestedSessionNotFoundError(MISSING_SESSION_ERROR)
  }
  if (route.kind === 'create') {
    const canonicalUrl = new URL(window.location.href)
    canonicalUrl.search = new URLSearchParams({ session: sessionId }).toString()
    window.history.replaceState(null, '', canonicalUrl)
  }
  const sessionMetadata = Option.isSome(loadedSession)
    ? loadedSession.value.metadata
    : creationMetadata ?? { name: sessionId, mode: 'survival' }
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
  atlasTexture.minFilter = THREE.NearestFilter
  atlasTexture.needsUpdate = true
  canvas.setAttribute('data-atlas-size', `${String(terrainAtlas.width)}x${String(terrainAtlas.height)}`)
  const glContext = canvas.getContext('webgl2') ?? canvas.getContext('webgl')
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
  let readHeldTool: () => HeldToolDrawing = () => ({ view: { kind: 'none' }, spinRadians: 0 })
  const drawHeldTool = () => Effect.suspend(() => {
    const { clientWidth, clientHeight } = canvas
    return Effect.fromResult(heldTool.update({
      ...readHeldTool(),
      effectiveFov: CAMERA_FOV_DEGREES * readFovScale(),
      // The renderer keeps drawing a collapsed canvas with a square aspect, so the tool does too.
      aspect: clientWidth > 0 && clientHeight > 0 ? clientWidth / clientHeight : 1,
    }))
  })
  const withHeldTool = <R extends WorldRenderer, E>(build: Effect.Effect<R, E>) => build.pipe(
    Effect.tap((renderer) => renderer.attachCameraObject(heldTool.object)),
    Effect.map((renderer) => ({ ...renderer, dispose: renderer.dispose.pipe(Effect.andThen(Effect.sync(heldTool.dispose))) })),
  )
  const makeProductionWorldRenderer = <C, G extends ThreeBufferGeometry, M extends ThreeMaterial, I extends ThreeInstancedBufferGeometry, S extends ThreeMaterial>(
    ...args: Parameters<typeof makeProductionRendererWithOptions<C, G, M, I, S>>
  ) => withHeldTool(makeProductionRendererWithOptions<C, G, M, I, S>(args[0], args[1], args[2], args[3], { ...args[4], readFovScale: () => readFovScale(), beforeDraw: drawHeldTool }))
  const makeWorldRenderer = <C, G extends ThreeBufferGeometry, M extends ThreeMaterial>(
    ...args: Parameters<typeof makeRendererWithOptions<C, G, M>>
  ) => withHeldTool(makeRendererWithOptions<C, G, M>(args[0], args[1], args[2], { ...args[3], readFovScale: () => readFovScale(), beforeDraw: drawHeldTool }))
  const worldRenderer = webGlAvailable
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
    : await Effect.runPromise(
        makeWorldRenderer<HTMLCanvasElement, THREE.BufferGeometry, THREE.MeshBasicMaterial>(
          THREE,
          canvas,
          { width: canvas.clientWidth, height: canvas.clientHeight },
          { dimension: initialDimension },
        ),
      )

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
    bindDebugOverlayToggle,
  }
}
