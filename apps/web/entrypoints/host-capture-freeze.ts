import type { InputServiceApi } from '@nerima-games/mc-render'
import { Effect } from 'effect'
import type { MutableState } from '../mutable-state'
import { EMPTY_NATIVE_INPUT_QUEUE, type NativeInputQueueState } from '../native-input-queue'
import { consumeTouchLook, type TouchLookControllerState } from '../touch-input'

type FreezableClock = {
  readonly isFrozen: () => boolean
  readonly freeze: () => Effect.Effect<void>
  readonly unfreeze: () => Effect.Effect<void>
}

type PausableAnimation = Pick<Animation, 'playState' | 'pause' | 'play'>

export type FrozenInput = {
  readonly input: Pick<InputServiceApi, 'endFrame'>
  readonly nativeInputQueue: MutableState<NativeInputQueueState>
  readonly touchLook: MutableState<TouchLookControllerState>
}

/**
 * Drops what the input listeners collected while no frame read it: pointer
 * movement, edges, wheel travel, native clicks and touch look deltas. Held
 * keys stay, and so does the touch drag in progress, so a finger that never
 * lifted keeps looking. Gamepad state is not touched: it is only polled inside
 * a frame, so nothing piles up there.
 */
export const discardFrozenInput = ({ input, nativeInputQueue, touchLook }: FrozenInput): void => {
  Effect.runSync(input.endFrame())
  nativeInputQueue.set(EMPTY_NATIVE_INPUT_QUEUE)
  touchLook.set(consumeTouchLook(touchLook.get()).state)
}

/** The gate for a view that must not redraw while frozen; `undefined` without a screens clock. */
export const renderWhileNotFrozen = (clock: Pick<FreezableClock, 'isFrozen'> | undefined): (() => boolean) | undefined =>
  clock === undefined ? undefined : () => !clock.isFrozen()

export type CaptureFreezeContext = {
  readonly clock: FreezableClock | undefined
  readonly getAnimations: () => ReadonlyArray<PausableAnimation>
  readonly frozenInput: () => FrozenInput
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
      discardFrozenInput(context.frozenInput())
      context.refreshSettingsPersistence()
    },
  }
}

/**
 * Everything the host derives from the screens clock, built in one call so no
 * consumer can be left unwired: the freeze pair, the frame loop's `isFrozen`,
 * and the redraw gate the save indicator and settings view share. All of it is
 * `undefined` or inert without a clock, which only a non-debug build lacks.
 */
export const createHostCaptureFreeze = (context: CaptureFreezeContext): {
  readonly freeze: () => void
  readonly unfreeze: () => void
  readonly isFrozen: (() => boolean) | undefined
  readonly shouldRender: (() => boolean) | undefined
} => {
  const { clock } = context
  return {
    ...createCaptureFreeze(context),
    isFrozen: clock === undefined ? undefined : () => clock.isFrozen(),
    shouldRender: renderWhileNotFrozen(clock),
  }
}
