import type { InputServiceApi, InputSnapshot } from '@nerima-games/mc-render'
import type { DeltaTimeSecs, MonotonicTimeSecs } from '@nerima-games/mc-kernel'
import type { FixedStepFailure } from '@nerima-games/mc-sim'

import { Effect } from 'effect'

import type { FixedStepFrame, FixedStepFrameLoop, FixedStepTick } from './fixed-step-frame'
import { readFrameTiming, type FrameTiming } from './frame-input'
import type { MutableState } from '../mutable-state'
import type { NativeInputQueueState } from '../native-input-queue'

/** `halt` ends the frame's ticks and skips its presentation. */
export type HostFrameTickOutcome = 'continue' | 'halt'

export type HostPresentedFrame = FixedStepFrame & {
  /** `raw` is the unclamped wall-clock delta; `deltaSecs` is what stages integrate. */
  readonly timing: FrameTiming
  readonly nowSecs: MonotonicTimeSecs
}

export type HostFrameContext<TickError, PresentError> = {
  readonly input: Pick<InputServiceApi, 'endFrame'> & { readonly snapshot: () => InputSnapshot }
  readonly fixedStep: Pick<FixedStepFrameLoop, 'runFrame'>
  readonly nativeInputQueue?: MutableState<NativeInputQueueState> & { readonly generation?: () => number }
  /** The previous frame's instant; the frame reads and advances it once. */
  readonly previousFrameSecs: MutableState<MonotonicTimeSecs | undefined>
  readonly firstFrameSecs: number
  readonly clampDelta: (raw: number) => DeltaTimeSecs
  readonly look: (input: InputSnapshot, frameDeltaSecs: DeltaTimeSecs) => void
  readonly tick: (tick: FixedStepTick, nativeInputQueue: MutableState<NativeInputQueueState> | undefined) => Effect.Effect<HostFrameTickOutcome, TickError>
  /** False while the game is paused: a paused frame draws nothing. */
  readonly presents: () => boolean
  readonly present: (frame: HostPresentedFrame) => Effect.Effect<void, PresentError>
}

/**
 * One render frame, F2 to F7 of the render/tick split: read the input once,
 * turn the view once, run zero to ten fixed ticks from that reading, present
 * once at the frame delta, and end that same reading once. The view turns and
 * the reading ends even on a frame that runs no tick or fails.
 */
export const runHostFrame = <TickError, PresentError>(
  context: HostFrameContext<TickError, PresentError>,
  nowSecs: MonotonicTimeSecs,
): Effect.Effect<void, TickError | PresentError | FixedStepFailure> => Effect.gen(function* () {
  const { frameInput, nativeInputQueue } = yield* Effect.sync(() => {
    // Keep the service reading and native cutoff in the same synchronous turn.
    const frameInput = context.input.snapshot()
    const live = context.nativeInputQueue
    if (live === undefined) return { frameInput, nativeInputQueue: undefined }
    let remaining = live.get()
    let generation = live.generation?.()
    const nativeInputQueue: MutableState<NativeInputQueueState> = {
      get: () => {
        const current = live.get()
        if (generation !== live.generation?.()) remaining = { attack: 0, use: 0 }
        return { attack: Math.min(current.attack, remaining.attack), use: Math.min(current.use, remaining.use) }
      },
      set: (next) => {
        const current = live.get()
        const available = nativeInputQueue.get()
        live.set({ attack: current.attack - (available.attack - next.attack), use: current.use - (available.use - next.use) })
        remaining = next
        generation = live.generation?.()
      },
    }
    return { frameInput, nativeInputQueue }
  })
  yield* Effect.gen(function* () {
    const timing = readFrameTiming(
      nowSecs,
      context.previousFrameSecs.get(),
      context.firstFrameSecs,
      context.previousFrameSecs.set,
      context.clampDelta,
    )
    context.look(frameInput, timing.deltaSecs)
    let halted = false
    const stepped = yield* context.fixedStep.runFrame({ nowSecs, input: frameInput }, (tick) => Effect.gen(function* () {
      if (halted) return
      halted = (yield* context.tick(tick, nativeInputQueue)) === 'halt'
    }))
    if (halted || !context.presents()) return
    yield* context.present({ ...stepped, timing, nowSecs })
  }).pipe(Effect.ensuring(context.input.endFrame(frameInput)))
})
