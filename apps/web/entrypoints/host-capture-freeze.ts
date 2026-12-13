import { Effect } from 'effect'

type FreezableClock = {
  readonly isFrozen: () => boolean
  readonly freeze: () => Effect.Effect<void>
  readonly unfreeze: () => Effect.Effect<void>
}

type PausableAnimation = Pick<Animation, 'playState' | 'pause' | 'play'>

export type CaptureFreezeContext = {
  readonly clock: FreezableClock | undefined
  readonly getAnimations: () => ReadonlyArray<PausableAnimation>
  /** Drops input that arrived while the frame loop was stopped. */
  readonly discardInput: () => void
  readonly refreshSettingsPersistence: () => void
}

/**
 * The host side of the `screens.debug` freeze. The frame loop stops through
 * `clock.isFrozen()`; this pauses the animations that already run and, on
 * resume, catches up what the frozen frames skipped. The next frame redraws
 * the save indicator, so unfreeze does not render it. The contract for what
 * stays running is in qa-screens-debug.ts.
 */
export const createCaptureFreeze = (context: CaptureFreezeContext): {
  readonly freeze: () => void
  readonly unfreeze: () => void
} => {
  let paused: ReadonlyArray<PausableAnimation> = []
  return {
    freeze: () => {
      if (context.clock?.isFrozen()) return
      if (context.clock !== undefined) Effect.runSync(context.clock.freeze())
      paused = context.getAnimations().filter((animation) => animation.playState === 'running')
      for (const animation of paused) animation.pause()
    },
    unfreeze: () => {
      if (!context.clock?.isFrozen()) return
      Effect.runSync(context.clock.unfreeze())
      for (const animation of paused) animation.play()
      paused = []
      context.discardInput()
      context.refreshSettingsPersistence()
    },
  }
}
