import { EMPTY_NATIVE_INPUT_QUEUE, type NativeInputQueueState } from '../native-input-queue'
import { TOUCH_LOOK_CONTROLLER_IDLE, type TouchLookControllerState } from '../touch-input'
import type { MutableState } from '../tick/h5a-context'
import type { InputServiceApi } from '@nerima-games/mc-render'
import { Effect } from 'effect'
import type { makeHostGamepadInput } from '../gamepad-input'
import type { MusicRuntime } from '../music-runtime'

export const setHostPaused = (next: boolean, setPaused: (paused: boolean) => void, music: MusicRuntime): void => {
  setPaused(next)
  // A paused frame returns before the music update, so the current track
  // and ambient loop are stopped here; the first frame after resuming
  // starts them again through music.update.
  if (next) Effect.runSync(music.stop)
}

export const clearHostPauseInput = (
  input: Pick<InputServiceApi, 'clearHeld'>,
  gamepad: Pick<ReturnType<typeof makeHostGamepadInput>, 'inputCleared'>,
  nativeInputQueue: MutableState<NativeInputQueueState>,
  touchLookState: MutableState<TouchLookControllerState>,
): void => {
  Effect.runSync(input.clearHeld)
  Effect.runSync(gamepad.inputCleared)
  nativeInputQueue.set(EMPTY_NATIVE_INPUT_QUEUE)
  touchLookState.set(TOUCH_LOOK_CONTROLLER_IDLE)
}
