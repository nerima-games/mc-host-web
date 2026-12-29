import { BrowserClockLayer } from '../clock'
import { createDebugOverlayRuntime, type DebugOverlayRuntime } from '../debug-overlay-runtime'
import type { DebugTarget } from './host-debug-target'
import type { GpuFrameTimer } from './host-frame-metrics'
import type { OwnerBackedPlayer } from '../owner-backed-services'
import {
  BIOME_PROPERTY_DEFAULTS,
  blockPositionOfPosition,
  ChunkAxis,
  chunkCoord,
  chunkCoordOfBlock,
  isBiomeType,
  LocalAxis,
  localCoordOfBlock,
  position as worldPosition,
  PositionAxis,
  propertiesOfBiome,
  RenderDistanceChunks,
  type BiomeType,
  type ChunkCoord,
  type MonotonicTimeSecs,
  type Position as Vec3,
} from '@nerima-games/mc-kernel'
import { makeTimeService, type WeatherState } from '@nerima-games/mc-sim'
import {
  attachChunkStoreRenderer,
  LOD2_DISTANCE_CHUNKS,
  makeChunkStoreLightColor,
  type DrawPort,
  type QualityPreset,
  type WorldRenderer,
} from '@nerima-games/mc-render'
import { AudioEventId, AudioVolume } from '@nerima-games/mc-audio'
import { biomeAt, CHUNK_SIZE_XZ, type ChunkStoreApi, type Dimension } from '@nerima-games/mc-worldgen'
import { EYE_LEVEL_OFFSET, type GeneratedWorld, type MobBehaviour } from '@nerima-games/mx-gameplay'
import { Effect, Result } from 'effect'

import { budgetedRendererStore, type DimensionChunkContext } from '../chunk-streaming'
import { renderDaylight } from '../entity-lighting'
import type { PlatformAdapters } from '../platform-adapters'
import { trackChunkLightColor } from '../render-lighting'
import { makeScreenshotRuntime, type ScreenshotRuntime } from '../screenshot'
import type { H5cTickContext } from '../tick/h5c-context'
import { lightningSequenceAt } from '../tick/weather-input'

type TimeService = Effect.Success<ReturnType<typeof makeTimeService>>

export const MAX_CHUNK_UPDATES_PER_FRAME = 4

export type HostLevelOfDetail = {
  /** The player's chosen distance, or `undefined` when it is automatic. */
  readonly renderDistance: () => number | undefined
  readonly cameraChunk: () => ChunkCoord
}

// mc-render simplifies from half this distance, and a simplified edge is visibly off when it is near.
// The floor keeps the first tier at 4 chunks or more, however short the render distance is.
const levelOfDetailDistance = (renderDistance: number | undefined): RenderDistanceChunks =>
  RenderDistanceChunks(Math.max(LOD2_DISTANCE_CHUNKS, renderDistance ?? 0))

// One mc-render attachment per dimension ChunkStore; the host keeps each
// context once, so no store is attached twice.
export const makeDimensionChunkContext = (
  worldRenderer: WorldRenderer,
  dimension: Dimension,
  dimensionWorld: Pick<GeneratedWorld<MobBehaviour>, 'chunkStore' | 'worldgenChunkStore'>,
  observeUploads: boolean,
  levelOfDetail: HostLevelOfDetail,
): Effect.Effect<
  DimensionChunkContext,
  Effect.Error<ReturnType<typeof budgetedRendererStore>> | Effect.Error<ReturnType<typeof attachChunkStoreRenderer>>
> => {
  const lighting = trackChunkLightColor((chunk, quads) =>
    makeChunkStoreLightColor(dimensionWorld.worldgenChunkStore, chunk, quads),
  )
  return Effect.gen(function* () {
    const budgeted = yield* budgetedRendererStore(dimensionWorld.worldgenChunkStore, MAX_CHUNK_UPDATES_PER_FRAME)
    const renderAttachment = yield* attachChunkStoreRenderer(
      worldRenderer,
      budgeted.store,
      {
        colorForChunk: lighting.colorForChunk,
        observeUploads,
        partialRemesh: true,
        renderDistance: levelOfDetailDistance(levelOfDetail.renderDistance()),
        cameraChunk: levelOfDetail.cameraChunk,
      },
    )
    const context: DimensionChunkContext = {
      dimension,
      chunkStore: dimensionWorld.chunkStore,
      worldgenChunkStore: dimensionWorld.worldgenChunkStore,
      renderAttachment,
      enqueueRenderUpdate: budgeted.enqueue,
      lightingSnapshot: lighting.snapshot,
      streamLoaded: new Set<string>(),
    }
    return context
  })
}

export type HostScreenshots = {
  readonly runtime: ScreenshotRuntime
  readonly dispose: () => void
}

// Starting the download is all the browser lets the page observe; it cannot
// confirm the file reached the disk.
export const downloadBlob = (blob: Blob, filename: string): void => {
  const objectUrl = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = objectUrl
  link.download = filename
  link.hidden = true
  document.body.append(link)
  try {
    link.click()
  } finally {
    link.remove()
    // Revoking in the click's own task can cancel the download it started.
    window.setTimeout(() => URL.revokeObjectURL(objectUrl), 0)
  }
}

/** F1 hides and restores the HUD; the stylesheet decides what counts as HUD. */
export const installHostHudToggle = (canvas: HTMLCanvasElement): (() => void) => {
  const handleHudKey = (event: KeyboardEvent): void => {
    if (event.code !== 'F1' || event.repeat || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
    event.preventDefault()
    document.body.toggleAttribute('data-hud-hidden')
  }
  canvas.addEventListener('keydown', handleHudKey)
  return () => canvas.removeEventListener('keydown', handleHudKey)
}

export const installHostScreenshots = (canvas: HTMLCanvasElement): HostScreenshots => {
  // A throw from the download becomes the capture's ScreenshotSaveFailure.
  const screenshots = makeScreenshotRuntime({ canvas, save: downloadBlob })
  const handleScreenshotKey = (event: KeyboardEvent): void => {
    if (event.code !== 'F2' || event.repeat || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
    event.preventDefault()
    const requested = screenshots.request(new Date())
    if (Result.isFailure(requested)) console.error('Screenshot request rejected', requested.failure)
  }
  canvas.addEventListener('keydown', handleScreenshotKey)
  return {
    runtime: screenshots,
    dispose: () => canvas.removeEventListener('keydown', handleScreenshotKey),
  }
}

// toBlob must start in the draw's own continuation, before the browser may
// discard the WebGL drawing buffer. The save promise settles outside the
// frame, so the draw never waits for it.
export const makeScreenshotDrawPort = (
  worldRenderer: Pick<WorldRenderer, 'draw' | 'resize' | 'setPostProcessingChain'>,
  screenshots: Pick<ScreenshotRuntime, 'captureAfterRender'>,
): DrawPort => ({
  draw: (camera) => worldRenderer.draw(camera).pipe(
    Effect.andThen(Effect.sync(() => {
      void screenshots.captureAfterRender().then((captured) => {
        if (Result.isFailure(captured)) console.error('Screenshot capture failed', captured.failure)
      })
    })),
  ),
  resize: (width, height) => worldRenderer.resize(width, height),
  setPostProcessingChain: (chain) => worldRenderer.setPostProcessingChain(chain),
})

/** The climate temperature of the column `feet` stands in; outside loaded chunks, or in an old save's biome, it is temperate. */
export const temperatureAt = (
  store: Pick<DimensionChunkContext['worldgenChunkStore'], 'peek'>,
  feet: Vec3,
): Effect.Effect<number> =>
  Effect.gen(function* () {
    const block = blockPositionOfPosition(feet)
    if (Result.isFailure(block)) return BIOME_PROPERTY_DEFAULTS.temperature
    const chunk = yield* store.peek(chunkCoordOfBlock(block.success))
    if (chunk === undefined) return BIOME_PROPERTY_DEFAULTS.temperature
    const { lx, lz } = localCoordOfBlock(block.success)
    return Result.match(propertiesOfBiome(biomeAt(chunk, lx, lz)), {
      onFailure: () => BIOME_PROPERTY_DEFAULTS.temperature,
      onSuccess: ({ temperature }) => temperature,
    })
  })

export type HostWeatherPresentationContext = {
  readonly canvas: HTMLCanvasElement
  readonly time: Pick<TimeService, 'snapshot' | 'timeOfDay' | 'moonPhase'>
  readonly worldRenderer: Pick<WorldRenderer, 'weather'>
  readonly weatherAudio: PlatformAdapters['weatherAudio']
  readonly adapters: Pick<PlatformAdapters, 'advanceRenderFrame' | 'getReadAudioListenerForward'>
  readonly activeSeed: number
  readonly getAuthoritativeLightning: () => Readonly<{ sequence: number; at: Vec3; expiresAtSecs: number }> | undefined
  readonly getChunkContext: () => Pick<DimensionChunkContext, 'dimension' | 'worldgenChunkStore'>
}

export type HostWeatherPresentation = {
  readonly presentWeather: (state: WeatherState) => void
  readonly presentWeatherRuntime: H5cTickContext['services']['presentWeatherRuntime']
}

export const createHostWeatherPresentation = (
  context: HostWeatherPresentationContext,
): HostWeatherPresentation => {
  const { canvas, time, worldRenderer, weatherAudio, adapters, activeSeed } = context
  const presentWeather = (state: WeatherState): void => {
    canvas.setAttribute('data-weather', state.weather)
    canvas.setAttribute('data-weather-remaining-secs', String(state.remainingSecs))
  }

  // The eye-level and thunder-fallback offsets are arithmetic on PositionAxis
  // values; the brand check rejects a non-finite sum, and that failure reaches
  // the frame-failure path through runTickPostFrameGameplay.
  const presentWeatherRuntime = (
    state: WeatherState,
    pose: { readonly feetPosition: Vec3 },
    nowSecs: MonotonicTimeSecs,
  ) => Effect.gen(function* () {
    const timeState = yield* time.snapshot
    const { dimension, worldgenChunkStore } = context.getChunkContext()
    const authoritativeLightning = context.getAuthoritativeLightning()
    const receivedLightning = authoritativeLightning !== undefined && authoritativeLightning.expiresAtSecs >= nowSecs
      ? authoritativeLightning
      : undefined
    const lightningSequence = receivedLightning?.sequence ?? (state.weather === 'thunder'
      ? lightningSequenceAt(timeState.ticks)
      : undefined)
    const intensity = state.weather === 'clear' ? AudioVolume(0) : AudioVolume(1)
    const camera = worldPosition(
      pose.feetPosition.x,
      yield* Effect.fromResult(PositionAxis.result(pose.feetPosition.y + EYE_LEVEL_OFFSET)),
      pose.feetPosition.z,
    )
    const timeOfDay = yield* time.timeOfDay
    // Runs before the entity sync, so entity animation reads this frame's clock.
    yield* adapters.advanceRenderFrame({
      nowSecs,
      camera,
      timeOfDay,
      moonPhase: yield* time.moonPhase,
      dimension,
    })
    const renderPlan = yield* worldRenderer.weather.frame({
      mode: state.weather,
      intensity,
      daylight: renderDaylight(timeOfDay),
      temperature: yield* temperatureAt(worldgenChunkStore, pose.feetPosition),
      seed: activeSeed,
      // The renderer plans sky, sun and fog from this every frame — see
      // application/world-renderer.ts's setEnvironment. The dimension is the
      // same per-frame source the host keeps current for chunk streaming and
      // entity rosters; this is that value read for render, not a second
      // notion of where the player is.
      dimension,
      ...(lightningSequence === undefined ? {} : { lightningSequence }),
    }, camera)
    const thunder = lightningSequence === undefined
      ? undefined
      : {
          id: yield* Effect.fromResult(AudioEventId.result(`weather-thunder-${String(lightningSequence)}`)),
          occurredAtSecs: nowSecs,
          position: receivedLightning?.at ?? worldPosition(
            yield* Effect.fromResult(PositionAxis.result(camera.x + 24)),
            yield* Effect.fromResult(PositionAxis.result(camera.y + 12)),
            yield* Effect.fromResult(PositionAxis.result(camera.z + 12)),
          ),
        }
    weatherAudio.update({
      mode: state.weather,
      intensity,
      listener: camera,
      listenerForward: adapters.getReadAudioListenerForward(),
      occlusion: AudioVolume(0),
      ...(thunder === undefined ? {} : { thunder }),
    })
    canvas.setAttribute('data-weather-particles', String(renderPlan.particles.length))
    canvas.setAttribute('data-weather-precipitation', renderPlan.precipitation ?? 'none')
    canvas.setAttribute('data-weather-lightning', String(renderPlan.lightningFlash > 0))
    canvas.setAttribute('data-weather-audio-mode', weatherAudio.state().mode)
  })

  return { presentWeather, presentWeatherRuntime }
}

// mc-worldgen fills the other two dimensions with one id each, outside the vanilla registry the overlay accepts.
const vanillaBiome = (biome: ReturnType<typeof biomeAt>): BiomeType | undefined => {
  if (biome === 'NETHER') return 'nether_wastes'
  if (biome === 'END') return 'the_end'
  return isBiomeType(biome) ? biome : undefined
}

export const biomeOfColumn = (
  store: Pick<ChunkStoreApi, 'peek'>,
  at: { readonly x: number; readonly z: number },
): Effect.Effect<BiomeType | undefined> => {
  const [x, z] = [Math.floor(at.x), Math.floor(at.z)]
  const [cx, cz] = [Math.floor(x / CHUNK_SIZE_XZ), Math.floor(z / CHUNK_SIZE_XZ)]
  return Effect.map(store.peek(chunkCoord(ChunkAxis(cx), ChunkAxis(cz))), (chunk) =>
    chunk === undefined ? undefined : vanillaBiome(biomeAt(chunk, LocalAxis(x - cx * CHUNK_SIZE_XZ), LocalAxis(z - cz * CHUNK_SIZE_XZ))))
}

export const createHostDebugOverlay = (context: {
  readonly gameShell: HTMLElement
  readonly player: OwnerBackedPlayer
  readonly time: Effect.Success<ReturnType<typeof makeTimeService>>
  readonly worldRenderer: Parameters<typeof makeDimensionChunkContext>[0]
  readonly bindToggle: PlatformAdapters['bindDebugOverlayToggle']
  readonly readTarget: Effect.Effect<DebugTarget | undefined, unknown>
  readonly chunkStore: () => Pick<ChunkStoreApi, 'peek'>
  readonly gpu: Pick<GpuFrameTimer, 'observe'>
  readonly quality: () => QualityPreset
}): {
  readonly debugOverlay: DebugOverlayRuntime<unknown, never>
  readonly dispose: () => void
} => {
  const debugMount = document.createElement('div')
  // The shell is filled by the canvas, so a mount left in the flow would lie below the screen.
  // index.html stacks #hud-root at 10 and #session-onboarding at 27; the debug text has to stay readable above both.
  Object.assign(debugMount.style, { position: 'absolute', top: '0', left: '0', right: '0', zIndex: '28', pointerEvents: 'none' })
  context.gameShell.appendChild(debugMount)
  const debugOverlay = createDebugOverlayRuntime(document, debugMount, Effect.gen(function* () {
    const { feetPosition } = (yield* context.player.snapshot).state.pose
    const gpu = context.gpu.observe()
    return {
      cameraPose: yield* context.player.cameraPose.pipe(Effect.provide(BrowserClockLayer)),
      dimension: feetPosition.dimension,
      worldTime: yield* context.time.snapshot,
      loadedChunkCount: (yield* context.worldRenderer.chunkKeys).length,
      gpuTimingSupported: gpu.timerAvailable,
      latestGpuTimeMs: gpu.gpuMs ?? undefined,
      qualityPreset: context.quality(),
      biome: yield* biomeOfColumn(context.chunkStore(), feetPosition),
      faultCount: undefined,
      target: yield* context.readTarget,
    }
  }))
  const unbindDebugOverlayKey = context.bindToggle(() => { debugOverlay.toggle() })
  return {
    debugOverlay,
    dispose: () => {
      unbindDebugOverlayKey()
      debugOverlay.dispose()
      debugMount.remove()
    },
  }
}

export const configureHostWorldCanvas = (
  canvas: HTMLCanvasElement,
  activeSeed: number,
  restored: boolean,
  softwareRenderer: boolean,
): number => {
  canvas.setAttribute('data-world-source', !restored ? 'generated' : 'persisted')
  canvas.setAttribute('data-world-seed', String(activeSeed))

  // STREAMING, keyed to where the player is — not a one-shot load at boot.
  //
  // A fixed radius bounds memory while still exercising both add and removal.
  //
  // Software-rasterizer-conditional, using the same `softwareRenderer` signal
  // as the render-quality fallback above.
  //
  // mc-worldgen 0.2.0 added a deepslate layer at depth, absent from the
  // pre-0.2.0 terrain this budget was originally calibrated against. Verified
  // by isolating mc-worldgen alone (pnpm-workspace.yaml override, everything
  // else held at the current pins): the same 25-chunk sample has nearly
  // identical exposed-face and air-pocket counts either version, but 0.2.0
  // splits the underground surface across two solid block ids (stone +
  // deepslate) plus more ore variety — 20 distinct block ids in the sample
  // versus 11 pre-0.2.0 — instead of one. Greedy meshing only merges runs of
  // the SAME block id, so the same exposed surface now meshes into roughly
  // 4x the indices at an unchanged face count — this is a merge-key
  // diversity problem, not a "SwiftShader draws more chunks" problem.
  //
  // Measured (real SwiftShader, unthrottled, this 25-chunk scene):
  //   radius 2: 153,426 indices/frame (25 chunks)
  //   radius 1:  70,842 indices/frame (9 chunks) — a 2.17x cut, not a full
  //     return to the pre-0.2.0 terrain's ~38,826 at radius 2; a residual
  //     gap remains and is not explained by this fix.
  // The software-rasterizer perf floor is 8 FPS
  // (e2e/performance-budget.e2e.ts's MINIMUM_AVERAGE_FPS). Real
  // hardware-accelerated players keep radius 2.
  const radius = softwareRenderer ? 1 : 2
  canvas.setAttribute('data-stream-radius', String(radius))
  return radius
}
