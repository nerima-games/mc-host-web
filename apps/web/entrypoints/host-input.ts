import type { MiningProgressState } from '@nerima-games/mx-gameplay'
import { createMutableState, type MutableState } from '../mutable-state'
import type { InputServiceApi } from '@nerima-games/mc-render'
import { Effect } from 'effect'
import type { makeHostGamepadInput } from '../gamepad-input'
import { EMPTY_NATIVE_INPUT_QUEUE, enqueueNativeMouseButton, type NativeInputQueueState } from '../native-input-queue'
import { advanceTouchLook, createTouchControlRoster, TOUCH_CONTROL_ACTIONS, TOUCH_LOOK_CONTROLLER_IDLE, type TouchControlAction, type TouchLookControllerState } from '../touch-input'

const createNativeInputQueueState = (): MutableState<NativeInputQueueState> & { readonly generation: () => number } => {
  let current = EMPTY_NATIVE_INPUT_QUEUE
  let generation = 0
  return {
    get: () => current,
    set: (next) => {
      // A clear invalidates a frame's budget even if later clicks restore the count.
      if (next.attack < current.attack || next.use < current.use) generation++
      current = next
    },
    generation: () => generation,
  }
}

export const createHostInputState = (): {
  readonly touchLook: MutableState<TouchLookControllerState>
  readonly nativeInputQueue: MutableState<NativeInputQueueState>
  readonly miningProgress: MutableState<MiningProgressState | null>
} => ({
  touchLook: createMutableState<TouchLookControllerState>(TOUCH_LOOK_CONTROLLER_IDLE),
  nativeInputQueue: createNativeInputQueueState(),
  miningProgress: createMutableState<MiningProgressState | null>(null),
})

export const installHostTouchLook = (
  touchLookSurface: HTMLElement,
  getState: () => TouchLookControllerState,
  setState: (state: TouchLookControllerState) => void,
): void => {
  const contactFrom = (touch: Touch) => ({
    identifier: touch.identifier,
    clientX: touch.clientX,
    clientY: touch.clientY,
  })
  const matchingLookContact = (event: TouchEvent): Touch | undefined =>
    Array.from(event.changedTouches).find(
      (touch) => touch.identifier === getState().activeIdentifier,
    )

  touchLookSurface.addEventListener('touchstart', (event) => {
    const touch = event.changedTouches.item(0)
    if (touch === null) return
    event.preventDefault()
    setState(advanceTouchLook(getState(), 'start', contactFrom(touch)))
  }, { passive: false })
  touchLookSurface.addEventListener('touchmove', (event) => {
    const touch = matchingLookContact(event)
    if (touch === undefined) return
    event.preventDefault()
    setState(advanceTouchLook(getState(), 'move', contactFrom(touch)))
  }, { passive: false })
  touchLookSurface.addEventListener('touchend', (event) => {
    const touch = matchingLookContact(event)
    if (touch === undefined) return
    event.preventDefault()
    setState(advanceTouchLook(getState(), 'end', contactFrom(touch)))
  }, { passive: false })
  touchLookSurface.addEventListener('touchcancel', (event) => {
    const touch = matchingLookContact(event)
    if (touch === undefined) return
    event.preventDefault()
    setState(advanceTouchLook(getState(), 'cancel', contactFrom(touch)))
  }, { passive: false })
}

export const createHostMouseDown = (
  canvas: HTMLCanvasElement,
  getState: () => NativeInputQueueState,
  setState: (state: NativeInputQueueState) => void,
): ((event: MouseEvent) => void) => {
  return (event) => {
    if (event.target !== canvas) return
    const bounds = canvas.getBoundingClientRect()
    const isOverCanvas = event.clientX >= bounds.left
      && event.clientX <= bounds.right
      && event.clientY >= bounds.top
      && event.clientY <= bounds.bottom
    if (!isOverCanvas && document.pointerLockElement !== canvas) return
    setState(enqueueNativeMouseButton(getState(), event.button))
  }
}

export const createHostTouchControls = (gameShell: HTMLElement): {
  readonly touchControls: ReturnType<typeof createTouchControlRoster>
  readonly touchAvailable: boolean
} => {
  const touchControlTargets = Object.fromEntries(TOUCH_CONTROL_ACTIONS.map((action) => {
    const target = gameShell.querySelector<HTMLElement>(`[data-touch-action="${action}"]`)
    if (target === null) throw new Error(`Missing touch control: ${action}`)
    return [action, target]
  })) as Record<TouchControlAction, HTMLElement>
  const touchControls = createTouchControlRoster(touchControlTargets)
  const touchAvailable = 'ontouchstart' in window || navigator.maxTouchPoints > 0
  return { touchControls, touchAvailable }
}

export const clearHostHeldInput = (
  gamepad: Pick<ReturnType<typeof makeHostGamepadInput>, 'reset'>,
  input: Pick<InputServiceApi, 'clearHeld'>,
): void => {
  Effect.runSync(gamepad.reset)
  Effect.runSync(input.clearHeld)
}

export const resetHostPrimaryAttack = (
  miningProgress: MutableState<MiningProgressState | null>,
  gestureConsumed: MutableState<boolean>,
): void => {
  miningProgress.set(null)
  gestureConsumed.set(false)
}
