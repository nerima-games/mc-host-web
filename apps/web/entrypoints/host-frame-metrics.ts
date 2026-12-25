import type { DrawPort } from '@nerima-games/mc-render'
import { makeGpuTimerService, type GpuTimerServiceApi } from '@nerima-games/mc-render/browser'
import { Effect, Result } from 'effect'

type UserTiming = {
  readonly now: () => number
  readonly measure: (name: string, span: { readonly start: number; readonly end: number }) => unknown
  readonly clearMeasures: (name: string) => void
}

export type StageTimings = {
  /** Drops the previous frame's entries, so the timeline holds one frame at most. */
  readonly beginFrame: () => void
  /** Records one User Timing measure, named by the stage id, for each run. */
  readonly timed: <E, R>(stageId: string, run: Effect.Effect<void, E, R>) => Effect.Effect<void, E, R>
}

export const makeStageTimings = (performance: UserTiming): StageTimings => {
  const recorded = new Set<string>()
  return {
    beginFrame: () => {
      for (const stageId of recorded) performance.clearMeasures(stageId)
      recorded.clear()
    },
    timed: (stageId, run) => Effect.suspend(() => {
      const start = performance.now()
      return Effect.ensuring(run, Effect.sync(() => {
        performance.measure(stageId, { start, end: performance.now() })
        recorded.add(stageId)
      }))
    }),
  }
}

export type GpuObservation = {
  readonly timerAvailable: boolean
  /** `null` until a measurement arrives, and always when the timer is unavailable. */
  readonly gpuMs: number | null
  readonly renderer: string | null
  readonly software: boolean
}

export type GpuFrameTimer = {
  readonly observe: () => GpuObservation
  readonly timeDraws: (port: DrawPort) => DrawPort
}

const rendererName = (context: WebGL2RenderingContext | null): string | null => {
  const info = context?.getExtension('WEBGL_debug_renderer_info')
  return context === null || !info ? null : String(context.getParameter(info.UNMASKED_RENDERER_WEBGL))
}

export const makeGpuFrameTimer = (
  context: WebGL2RenderingContext | null,
  software: boolean,
): GpuFrameTimer => {
  const renderer = rendererName(context)
  let service: GpuTimerServiceApi | undefined
  let latestMs: number | undefined
  const withdraw = (failure: unknown): void => {
    service = undefined
    latestMs = undefined
    console.warn('GPU timing stopped', failure)
  }
  if (context !== null) {
    const made = Effect.runSync(Effect.result(makeGpuTimerService(context)))
    if (Result.isFailure(made)) withdraw(made.failure)
    else if (made.success.supported) service = made.success
  }
  // A timer failure ends the measurement, never the frame.
  const attempt = (operation: Effect.Effect<void, unknown>): Effect.Effect<void> =>
    Effect.catch(operation, (failure) => Effect.sync(() => { withdraw(failure) }))

  return {
    observe: () => ({ timerAvailable: service !== undefined, gpuMs: latestMs ?? null, renderer, software }),
    timeDraws: (port) => ({
      ...port,
      draw: (camera) => Effect.suspend(() => {
        const timer = service
        if (timer === undefined) return port.draw(camera)
        const begin = attempt(Effect.flatMap(timer.poll, (sample) => {
          latestMs = sample ?? latestMs
          return timer.begin
        }))
        return Effect.andThen(begin, Effect.ensuring(port.draw(camera), attempt(timer.end)))
      }),
    }),
  }
}
