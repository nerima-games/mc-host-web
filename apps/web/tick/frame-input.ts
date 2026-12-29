import { ESCAPE_KEY_CODE, type InputAction, type InputSnapshot } from '@nerima-games/mc-render'
import type { DeltaTimeSecs, MonotonicTimeSecs } from '@nerima-games/mc-kernel'
import { Effect, Result } from 'effect'

import { gamepadLookDelta } from '../gamepad-input'
import { HOTBAR_ACTIONS } from '../player-experience'
import { dropRequestFromInput } from './basic-controls'
import type { H5aFrameInputContext, H5aFrameInputResult } from './h5a-context'

export type FrameTiming = {
  readonly raw: number
  readonly deltaSecs: DeltaTimeSecs
}

export const readFrameTiming = (
  nowSecs: MonotonicTimeSecs,
  previousSecs: MonotonicTimeSecs | undefined,
  firstFrameSecs: number,
  storePreviousSecs: (nowSecs: MonotonicTimeSecs) => void,
  clampDelta: (raw: number) => DeltaTimeSecs,
): FrameTiming => {
  const raw = previousSecs === undefined ? firstFrameSecs : nowSecs - previousSecs
  storePreviousSecs(nowSecs)
  return { raw, deltaSecs: clampDelta(raw) }
}

export const applyFrameLook = (
  context: H5aFrameInputContext,
  frameInput: InputSnapshot,
  frameDeltaSecs: DeltaTimeSecs,
  recordAppliedMouse: (x: number, y: number) => void,
): boolean => {
  const { state } = context
  const consumedTouchLook = context.touchLook.consume(state.touchLookState.get())
  state.touchLookState.set(consumedTouchLook.state)
  if (
    frameInput.justPressed.has(ESCAPE_KEY_CODE) || context.paused() || context.travelling() || context.playerIsDead()
    || state.inventoryOpen.get() || state.tradeOpen.get() || state.brewingOpen.get() || context.overlayOpen()
  ) {
    return false
  }

  const gamepadLook = gamepadLookDelta(frameInput.gamepadAxes, frameDeltaSecs)
  // Pointer and touch are accumulated pixel deltas; only the gamepad is a rate.
  const lookDelta = {
    x: frameInput.pointerDelta.x + consumedTouchLook.delta.positionX + gamepadLook.x,
    y: frameInput.pointerDelta.y + consumedTouchLook.delta.positionY + gamepadLook.y,
  }
  const looked = lookDelta.x !== 0 || lookDelta.y !== 0
  const { sensitivity } = context.playerSettings()
  Effect.runSync(context.playerApi.look(
    -lookDelta.x * context.lookSensitivity * sensitivity,
    -lookDelta.y * context.lookSensitivity * sensitivity,
  ))
  recordAppliedMouse(frameInput.pointerDelta.x, frameInput.pointerDelta.y)
  return looked
}

export const runTickFrameInput = (
  context: H5aFrameInputContext,
  nowSecs: MonotonicTimeSecs,
  frameInput: InputSnapshot,
): H5aFrameInputResult | undefined => {
  const { inputApi, state } = context

  if (frameInput.justPressed.has(ESCAPE_KEY_CODE)) {
    context.handlePauseRequest()
    context.renderCrosshair(nowSecs)
    state.previousSecs.set(nowSecs)
    return undefined
  }
  if (context.paused() || context.travelling()) {
    if (context.travelling()) context.syncTouchControls()
    context.renderCrosshair(nowSecs)
    state.previousSecs.set(nowSecs)
    return undefined
  }

  const timing = readFrameTiming(
    nowSecs,
    state.previousSecs.get(),
    context.firstFrameSecs,
    state.previousSecs.set,
    context.clampDelta,
  )
  // THE DELTA IS ALREADY CLAMPED to `MAX_FRAME_SECS` above, which keeps a
  // backgrounded tab from returning with a multi-second physics step.
  if (context.multiplayer === undefined) {
    if (state.redstoneDirty.get()) context.syncRedstoneSnapshot()
    else context.refreshWatchedParts()
  }

  const walk = frameInput
  // Hunger is ticked by mx-gameplay's survival-hunger stage inside the frame
  // (I4); its starvation death and save marking are handled after `runFrame`
  // in `runTickPlayerMovement`.
  state.simulationElapsedSecs.set(state.simulationElapsedSecs.get() + timing.deltaSecs)

  const dead = context.playerIsDead()
  context.syncTouchControls()
  if (dead) {
    if (state.inventoryOpen.get()) context.setInventoryOpen(false)
    if (state.brewingOpen.get()) context.setBrewingOpen(false)
    if (context.pointerLock.isLockedToCanvas()) context.pointerLock.exit()
  }

  const overlayOpen = context.overlayOpen()
  if (!dead && !overlayOpen && !state.inventoryOpen.get() && !state.tradeOpen.get() && !state.brewingOpen.get()) {
    context.openChatIfRequested(frameInput)
  }
  if (
    !dead &&
    !overlayOpen &&
    !context.bowInteractionLocked() &&
    Effect.runSync(inputApi.wasActionJustTriggered('openInventory', frameInput))
  ) {
    context.setInventoryOpen(
      !state.inventoryOpen.get(),
      context.isCreativeMode && context.multiplayer === undefined ? 'creative' : 'player',
    )
  }

  const justTriggered = (action: InputAction): boolean =>
    Effect.runSync(inputApi.wasActionJustTriggered(action, frameInput))
  if (!dead && !overlayOpen && !state.inventoryOpen.get() && !state.tradeOpen.get()) {
    const nextHotbarIndex = context.selectedHotbarAfterInput(
      state.selectedHotbarIndex.get(),
      walk.wheelSteps,
      justTriggered,
      // Selection and wheel steps come from validated local input; nine slots is fixed.
      (current, steps, size) => Result.getOrThrow(context.wrapHotbarSelection(current, steps, size)),
    )
    if (nextHotbarIndex !== state.selectedHotbarIndex.get()) {
      // Optimistic: the selection is purely local UI focus (which slot
      // this client is pointing at), not authoritative game state, so it
      // updates immediately regardless of connection mode — matching
      // single-player exactly — while the network command still carries
      // it to the server for reconciliation. Without this, a right-click
      // or "use" landing before the server's echo (`applyNetworkInventory`
      // at `selectedHotbarIndex = state.selectedSlot`) read the OLD
      // slot for the whole round trip.
      state.selectedHotbarIndex.set(nextHotbarIndex)
      if (context.multiplayer !== undefined) context.sendInventorySelection(nextHotbarIndex)
    }
  }

  const slotKeysReachScreen = !dead && !overlayOpen && state.inventoryOpen.get()
  const triggeredHotbarIndex = slotKeysReachScreen ? HOTBAR_ACTIONS.findIndex(justTriggered) : -1

  const held = (action: InputAction): number =>
    !dead && !overlayOpen && !state.inventoryOpen.get() && !state.tradeOpen.get() && !state.brewingOpen.get()
      && Effect.runSync(inputApi.isActionActive(action, frameInput)) ? 1 : 0
  state.vehicleControls.set({
    throttle: held('moveForward') - held('moveBackward'),
    steering: held('moveRight') - held('moveLeft'),
  })

  const queuedNativeAttack = state.nativeInputQueue.get().attack > 0
  if (queuedNativeAttack) context.resetPrimaryAttackGesture()
  const attackTriggered =
    !dead && !overlayOpen && !state.inventoryOpen.get() && !state.tradeOpen.get() && !state.brewingOpen.get()
    && (Effect.runSync(inputApi.wasActionJustTriggered('attack', frameInput)) || queuedNativeAttack)
  const attackHeld = held('attack') > 0 || queuedNativeAttack
  if (queuedNativeAttack) {
    state.nativeInputQueue.set(context.consumeNativeInput(state.nativeInputQueue.get(), 'attack').state)
  }
  if (!attackHeld) context.resetPrimaryAttackGesture()
  const canUse = !dead && !overlayOpen && !state.inventoryOpen.get() && !state.tradeOpen.get() && !state.brewingOpen.get()
  const nativeUse = canUse
    ? context.consumeNativeInput(state.nativeInputQueue.get(), 'use')
    : { triggered: false, state: state.nativeInputQueue.get() }
  state.nativeInputQueue.set(nativeUse.state)
  const useTriggered = canUse
    && (Effect.runSync(inputApi.wasActionJustTriggered('use', frameInput)) || nativeUse.triggered)
  const useHeld = held('use') > 0
  const dropRequest = dropRequestFromInput(
    frameInput,
    canUse && !context.bowInteractionLocked(),
  )

  const hoveredDropRequest = dropRequestFromInput(
    frameInput,
    slotKeysReachScreen && !context.bowInteractionLocked(),
  )

  const canPick = canUse && context.multiplayer === undefined && !context.bowInteractionLocked()

  return {
    nowSecs,
    ...timing,
    walk,
    dead,
    held,
    attackTriggered,
    attackHeld,
    canUse,
    useTriggered,
    useHeld,
    dropRequest,
    hoveredHotbarIndex: triggeredHotbarIndex < 0 ? undefined : triggeredHotbarIndex,
    hoveredDropRequest,
    canPick,
    looked: false,
  }
}
