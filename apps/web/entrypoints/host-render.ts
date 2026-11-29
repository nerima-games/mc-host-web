import { type MonotonicTimeSecs, type Position as Vec3, position as worldPosition, PositionAxis } from '@nerima-games/mc-kernel'
import { makeTimeService, type WeatherState } from '@nerima-games/mc-sim'
import {
  attachChunkStoreRenderer,
  makeChunkStoreLightColor,
  type DrawPort,
  type WorldRenderer,
} from '@nerima-games/mc-render'
import { AudioEventId, AudioVolume } from '@nerima-games/mc-audio'
import type { Dimension } from '@nerima-games/mc-worldgen'
import { EYE_LEVEL_OFFSET, type GeneratedWorld, type MobBehaviour } from '@nerima-games/mx-gameplay'
import { Effect, Result } from 'effect'

import { budgetedRendererStore, type DimensionChunkContext } from '../chunk-streaming'
import type { PlatformAdapters } from '../platform-adapters'
import { trackChunkLightColor } from '../render-lighting'
import { makeScreenshotRuntime, type ScreenshotRuntime } from '../screenshot'
import type { H5cTickContext } from '../tick/h5c-context'

type TimeService = Effect.Success<ReturnType<typeof makeTimeService>>

const MAX_CHUNK_UPDATES_PER_FRAME = 4

// One mc-render attachment per dimension ChunkStore; the host keeps each
// context once, so no store is attached twice.
export const makeDimensionChunkContext = (
  worldRenderer: WorldRenderer,
  dimension: Dimension,
  dimensionWorld: Pick<GeneratedWorld<MobBehaviour>, 'chunkStore' | 'worldgenChunkStore'>,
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
      { colorForChunk: lighting.colorForChunk },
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
  readonly removeKeyListener: () => void
}

export const installHostScreenshots = (canvas: HTMLCanvasElement): HostScreenshots => {
  // Starting the download is all the browser lets the page observe; it cannot
  // confirm the file reached the disk. A throw here becomes the capture's
  // ScreenshotSaveFailure.
  const screenshots = makeScreenshotRuntime({
    canvas,
    save: (blob, filename) => {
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
    },
  })
  const handleScreenshotKey = (event: KeyboardEvent): void => {
    if (event.code !== 'F2' || event.repeat || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
    event.preventDefault()
    const requested = screenshots.request(new Date())
    if (Result.isFailure(requested)) console.error('Screenshot request rejected', requested.failure)
  }
  canvas.addEventListener('keydown', handleScreenshotKey)
  return {
    runtime: screenshots,
    removeKeyListener: () => canvas.removeEventListener('keydown', handleScreenshotKey),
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

export type HostWeatherPresentationContext = {
  readonly canvas: HTMLCanvasElement
  readonly time: Pick<TimeService, 'snapshot' | 'timeOfDay'>
  readonly worldRenderer: Pick<WorldRenderer, 'weather'>
  readonly weatherAudio: PlatformAdapters['weatherAudio']
  readonly adapters: Pick<PlatformAdapters, 'getReadAudioListenerForward'>
  readonly activeSeed: number
  readonly getAuthoritativeLightning: () => Readonly<{ sequence: number; at: Vec3; expiresAtSecs: number }> | undefined
  readonly getDimension: () => Dimension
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

  const weatherDaylight = (timeOfDay: number): number =>
    Math.max(0.08, Math.sin(Math.PI * 2 * (timeOfDay - 0.25)))

  // The eye-level and thunder-fallback offsets are arithmetic on PositionAxis
  // values; the brand check rejects a non-finite sum, and that failure reaches
  // the frame-failure path through runTickPostFrameGameplay.
  const presentWeatherRuntime = (
    state: WeatherState,
    pose: { readonly feetPosition: Vec3 },
    nowSecs: MonotonicTimeSecs,
  ) => Effect.gen(function* () {
    const timeState = yield* time.snapshot
    const authoritativeLightning = context.getAuthoritativeLightning()
    const receivedLightning = authoritativeLightning !== undefined && authoritativeLightning.expiresAtSecs >= nowSecs
      ? authoritativeLightning
      : undefined
    const lightningSequence = receivedLightning?.sequence ?? (state.weather === 'thunder'
      ? Math.floor(timeState.ticks / (60 * 8))
      : undefined)
    const intensity = state.weather === 'clear' ? AudioVolume(0) : AudioVolume(1)
    const camera = worldPosition(
      pose.feetPosition.x,
      yield* Effect.fromResult(PositionAxis.result(pose.feetPosition.y + EYE_LEVEL_OFFSET)),
      pose.feetPosition.z,
    )
    const renderPlan = yield* worldRenderer.weather.frame({
      mode: state.weather,
      intensity,
      daylight: weatherDaylight(yield* time.timeOfDay),
      temperature: 1,
      seed: activeSeed,
      // The renderer plans sky, sun and fog from this every frame — see
      // application/world-renderer.ts's setEnvironment. The dimension is the
      // same per-frame source the host keeps current for chunk streaming and
      // entity rosters; this is that value read for render, not a second
      // notion of where the player is.
      dimension: context.getDimension(),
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
    canvas.setAttribute('data-weather-lightning', String(renderPlan.lightningFlash > 0))
    canvas.setAttribute('data-weather-audio-mode', weatherAudio.state().mode)
  })

  return { presentWeather, presentWeatherRuntime }
}
