import type { MiningProgressState } from '@nerima-games/mx-gameplay'
import { createMutableState, type MutableState } from '../mutable-state'
import type { InputServiceApi } from '@nerima-games/mc-render'
import { Effect } from 'effect'
import type { makeHostGamepadInput } from '../gamepad-input'
import { EMPTY_NATIVE_INPUT_QUEUE, enqueueNativeMouseButton, type NativeInputQueueState } from '../native-input-queue'
import { advanceTouchLook, createTouchControlRoster, TOUCH_CONTROL_ACTIONS, TOUCH_LOOK_CONTROLLER_IDLE, type TouchControlAction, type TouchLookControllerState } from '../touch-input'
import type { PointerStateController } from '../pointer-state'

export const createHostInputState = (): {
  readonly touchLook: MutableState<TouchLookControllerState>
  readonly nativeInputQueue: MutableState<NativeInputQueueState>
  readonly miningProgress: MutableState<MiningProgressState | null>
  /** Browser clock time of the last landed melee hit; the crosshair pulses from it. */
  readonly lastMeleeHitAtSecs: MutableState<number | undefined>
} => ({
  touchLook: createMutableState<TouchLookControllerState>(TOUCH_LOOK_CONTROLLER_IDLE),
  nativeInputQueue: createMutableState<NativeInputQueueState>(EMPTY_NATIVE_INPUT_QUEUE),
  miningProgress: createMutableState<MiningProgressState | null>(null),
  lastMeleeHitAtSecs: createMutableState<number | undefined>(undefined),
})

export const installHostTouchLook = (
  touchLookSurface: HTMLElement,
  getState: () => TouchLookControllerState,
  setState: (state: TouchLookControllerState) => void,
): (() => void) => {
  const contactFrom = (touch: Touch) => ({
    identifier: touch.identifier,
    clientX: touch.clientX,
    clientY: touch.clientY,
  })
  const matchingLookContact = (event: TouchEvent): Touch | undefined =>
    Array.from(event.changedTouches).find(
      (touch) => touch.identifier === getState().activeIdentifier,
    )

  const start = (event: TouchEvent): void => {
    const touch = event.changedTouches.item(0)
    if (touch === null) return
    event.preventDefault()
    setState(advanceTouchLook(getState(), 'start', contactFrom(touch)))
  }
  const move = (event: TouchEvent): void => {
    const touch = matchingLookContact(event)
    if (touch === undefined) return
    event.preventDefault()
    setState(advanceTouchLook(getState(), 'move', contactFrom(touch)))
  }
  const end = (event: TouchEvent): void => {
    const touch = matchingLookContact(event)
    if (touch === undefined) return
    event.preventDefault()
    setState(advanceTouchLook(getState(), 'end', contactFrom(touch)))
  }
  const cancel = (event: TouchEvent): void => {
    const touch = matchingLookContact(event)
    if (touch === undefined) return
    event.preventDefault()
    setState(advanceTouchLook(getState(), 'cancel', contactFrom(touch)))
  }
  touchLookSurface.addEventListener('touchstart', start, { passive: false })
  touchLookSurface.addEventListener('touchmove', move, { passive: false })
  touchLookSurface.addEventListener('touchend', end, { passive: false })
  touchLookSurface.addEventListener('touchcancel', cancel, { passive: false })
  return () => {
    touchLookSurface.removeEventListener('touchstart', start)
    touchLookSurface.removeEventListener('touchmove', move)
    touchLookSurface.removeEventListener('touchend', end)
    touchLookSurface.removeEventListener('touchcancel', cancel)
  }
}

export const createHostMouseDown = (
  canvas: HTMLCanvasElement,
  getState: () => NativeInputQueueState,
  setState: (state: NativeInputQueueState) => void,
  pointer: PointerStateController,
): { readonly mouseDown: (event: MouseEvent) => void; readonly beginCaptureClick: () => void; readonly dispose: () => void } => {
  let everLocked = document.pointerLockElement === canvas || pointer.get() === 'Locked'
  let refused = pointer.get() === 'Cooldown'
  let pendingClick = false
  let candidateClick = false
  const unsubscribe = pointer.subscribe((next) => {
    if (next === 'Locked') {
      everLocked = true
      pendingClick = false
    } else if (next === 'Cooldown') {
      if (!everLocked && refused && pendingClick) setState(enqueueNativeMouseButton(getState(), 0))
      refused = true
      pendingClick = false
    }
  })
  const overCanvas = (event: MouseEvent): boolean => {
    if (event.target !== canvas) return false
    const bounds = canvas.getBoundingClientRect()
    return event.clientX >= bounds.left && event.clientX <= bounds.right
      && event.clientY >= bounds.top && event.clientY <= bounds.bottom
  }
  const mouseDown = (event: MouseEvent): void => {
    candidateClick = event.button === 0 && !everLocked && refused && document.pointerLockElement !== canvas && overCanvas(event)
    if (event.target !== canvas) return
    if (document.pointerLockElement !== canvas && (everLocked || !refused || event.button !== 2 || !overCanvas(event))) return
    setState(enqueueNativeMouseButton(getState(), event.button))
  }
  const beginCaptureClick = (): void => {
    pendingClick = candidateClick && !everLocked && refused && pointer.get() !== 'Requesting'
    candidateClick = false
  }
  return { mouseDown, beginCaptureClick, dispose: unsubscribe }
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
