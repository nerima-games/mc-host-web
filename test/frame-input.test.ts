import { createMutableState, mutableState } from '../apps/web/mutable-state'
import { describe, expect, it } from '@effect/vitest'
import { Effect, Result } from 'effect'

import { DeltaTimeSecs, MonotonicTimeSecs, position, PositionAxis, WorldId } from '@nerima-games/mc-kernel'
import {
  ESCAPE_KEY_CODE,
  wrapHotbarSelection,
  type InputAction,
  type InputSnapshot,
  defaultBindings,
  INITIAL_INPUT_SEQUENCE,
  makeInputService,
} from '@nerima-games/mc-render'
import { makeWorldCommitCoordinator, PlayerServiceSnapshotSchema } from '@nerima-games/mc-sim'
import { GAMEPLAY_ENTITIES_OWNER_ID, GAMEPLAY_PLAYER_OWNER_ID, GAMEPLAY_PLAYER_STORAGE_OWNER_ID, GAMEPLAY_VITALS_OWNER_ID, gameplayOwnerRegistrations, makeInMemoryWorld, type MobBehaviour } from '@nerima-games/mx-gameplay'

import { runHostSessionFrame } from '../apps/web/entrypoints/host-frame'
import { applyFrameLook as applyFrameLookObserved, runTickFrameInput, readFrameTiming } from '../apps/web/tick/frame-input'
import { type H5aFrameInputContext } from '../apps/web/tick/h5a-context'
import { consumeNativeInput, EMPTY_NATIVE_INPUT_QUEUE, type NativeInputQueueState } from '../apps/web/native-input-queue'
import { selectedHotbarAfterInput } from '../apps/web/player-experience'
import { advanceTouchLook, consumeTouchLook, TOUCH_LOOK_CONTROLLER_IDLE } from '../apps/web/touch-input'
import { makeOwnerBackedWorld } from '../apps/web/owner-backed-services'

const applyFrameLook = (context: H5aFrameInputContext, input: InputSnapshot, delta: ReturnType<typeof DeltaTimeSecs>): boolean =>
  applyFrameLookObserved(context, input, delta, () => {})

type FrameInputFixtureOptions = {
  readonly travelling?: boolean
  readonly paused?: boolean
  readonly escapePressed?: boolean
  readonly previousSecs?: number
  readonly simulationElapsedSecs?: number
  readonly redstoneDirty?: boolean
  readonly inventoryOpen?: boolean
  readonly tradeOpen?: boolean
  readonly brewingOpen?: boolean
  readonly selectedHotbarIndex?: number
  readonly nativeInputQueue?: NativeInputQueueState
  readonly triggeredActions?: ReadonlyArray<InputAction>
  readonly activeActions?: ReadonlyArray<InputAction>
  readonly pressedKeys?: ReadonlyArray<string>
  readonly wheelSteps?: number
  readonly playerDead?: boolean
  readonly isCreativeMode?: boolean
  readonly pointerLocked?: boolean
  readonly bowInteractionLocked?: boolean
  readonly gamepadAxes?: InputSnapshot['gamepadAxes']
}

const makeFrameInputFixture = (options: FrameInputFixtureOptions = {}) => {
  const calls: Array<string> = []
  let previousSecs: ReturnType<typeof MonotonicTimeSecs> | undefined = MonotonicTimeSecs(options.previousSecs ?? 9.875)
  let simulationElapsedSecs = options.simulationElapsedSecs ?? 0
  let redstoneDirty = options.redstoneDirty ?? false
  let inventoryOpen = options.inventoryOpen ?? false
  let tradeOpen = options.tradeOpen ?? false
  let brewingOpen = options.brewingOpen ?? false
  let selectedHotbarIndex = options.selectedHotbarIndex ?? 0
  let nativeInputQueue = options.nativeInputQueue ?? EMPTY_NATIVE_INPUT_QUEUE
  const playerDead = options.playerDead ?? false
  let watchedPartRefreshes = 0
  const triggeredActions = new Set(options.triggeredActions ?? [])
  const activeActions = new Set(options.activeActions ?? [])
  let sensitivity = 1
  const looks: Array<readonly [number, number]> = []
  const playerPose = {
    feetPosition: position(PositionAxis(0), PositionAxis(64), PositionAxis(0)),
    yawRadians: 0,
    pitchRadians: 0,
  }
  const context: H5aFrameInputContext = {
    firstFrameSecs: 0.016,
    clampDelta: (raw) => {
      calls.push(`clamp:${raw}`)
      return DeltaTimeSecs(Math.min(raw, 0.05))
    },
    inputApi: {
      wasActionJustTriggered: (action) => Effect.succeed(triggeredActions.has(action)),
      isActionActive: (action) => Effect.succeed(activeActions.has(action)),
    },
    state: {
      touchLookState: mutableState(() => TOUCH_LOOK_CONTROLLER_IDLE, () => undefined),
      previousSecs: mutableState(() => previousSecs, (value) => {
        previousSecs = value
        calls.push(`store:${value}`)
      }),
      simulationElapsedSecs: mutableState(() => simulationElapsedSecs, (value) => { simulationElapsedSecs = value }),
      redstoneDirty: mutableState(() => redstoneDirty, (value) => { redstoneDirty = value }),
      inventoryOpen: mutableState(() => inventoryOpen, (value) => { inventoryOpen = value }),
      tradeOpen: mutableState(() => tradeOpen, (value) => { tradeOpen = value }),
      brewingOpen: mutableState(() => brewingOpen, (value) => { brewingOpen = value }),
      selectedHotbarIndex: mutableState(() => selectedHotbarIndex, (value) => { selectedHotbarIndex = value }),
      vehicleControls: mutableState(() => ({ throttle: 0, steering: 0 }), () => undefined),
      nativeInputQueue: mutableState(() => nativeInputQueue, (value) => { nativeInputQueue = value }),
    },
    touchLook: {
      consume: (state) => {
        calls.push('consume-touch')
        return { state, delta: { positionX: 0, positionY: 0 } }
      },
    },
    handlePauseRequest: () => { calls.push('pause') },
    overlayOpen: () => false,
    travelling: () => options.travelling ?? false,
    openChatIfRequested: () => undefined,
    renderCrosshair: (nowSecs) => { calls.push(`crosshair:${nowSecs}`) },
    pointerLock: {
      isLockedToCanvas: () => options.pointerLocked ?? false,
      exit: () => { calls.push('pointer-exit') },
    },
    paused: () => options.paused ?? false,
    multiplayer: undefined,
    syncRedstoneSnapshot: () => { calls.push('redstone-sync') },
    refreshWatchedParts: () => { watchedPartRefreshes += 1 },
    isCreativeMode: options.isCreativeMode ?? false,
    playerIsDead: () => playerDead,
    syncTouchControls: () => { calls.push('touch-sync') },
    setInventoryOpen: (open, mode) => {
      calls.push(`inventory:${open}:${mode ?? 'default'}`)
      inventoryOpen = open
    },
    setBrewingOpen: (open) => {
      calls.push(`brewing:${open}`)
      brewingOpen = open
    },
    canvas: { setAttribute: () => undefined },
    bowInteractionLocked: () => options.bowInteractionLocked ?? false,
    selectedHotbarAfterInput,
    wrapHotbarSelection,
    sendInventorySelection: (index) => { calls.push(`inventory-selection:${index}`) },
    resetPrimaryAttackGesture: () => { calls.push('reset-attack') },
    consumeNativeInput,
    playerSettings: () => ({ sensitivity }),
    lookSensitivity: 1,
    playerApi: {
      look: (yaw, pitch) => {
        looks.push([yaw, pitch])
        return Effect.succeed(playerPose)
      },
    },
  }
  const frameInput: InputSnapshot = {
    sequence: INITIAL_INPUT_SEQUENCE,
    bindings: defaultBindings(),
    pressed: new Set(options.pressedKeys ?? []),
    justPressed: new Set(options.escapePressed ? [ESCAPE_KEY_CODE] : options.pressedKeys ?? []),
    heldActions: new Set(),
    justTriggeredActions: new Set(),
    uiClicks: new Set(),
    uiClickLandings: [],
    pointerDelta: { x: 0, y: 0 },
    wheelNotches: options.wheelSteps ?? 0,
    wheelSteps: options.wheelSteps ?? 0,
    pointerLocked: false,
    pointerLockState: 'unlocked',
    keyboardFocus: undefined,
    gamepadAxes: options.gamepadAxes ?? { leftX: 0, leftY: 0, rightX: 0, rightY: 0 },
  }

  return {
    calls, context, frameInput, looks,
    watchedPartRefreshes: () => watchedPartRefreshes,
    setSensitivity: (next: number) => { sensitivity = next },
  }
}

const makeOwnedLookFixture = (options: FrameInputFixtureOptions = {}) => Effect.gen(function* () {
  const fixture = makeFrameInputFixture(options)
  const coordinator = yield* makeWorldCommitCoordinator({
    world: WorldId('frame-look-test'),
    owners: gameplayOwnerRegistrations(),
  })
  const view = yield* makeOwnerBackedWorld({
    coordinator,
    world: yield* makeInMemoryWorld<MobBehaviour>(),
    ownerIds: {
      player: GAMEPLAY_PLAYER_OWNER_ID,
      playerStorage: GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
      vitals: GAMEPLAY_VITALS_OWNER_ID,
      entities: GAMEPLAY_ENTITIES_OWNER_ID,
    },
  })
  yield* view.player.look(0.25, -0.1)
  let touchState = TOUCH_LOOK_CONTROLLER_IDLE
  let lookCalls = 0
  let touchConsumes = 0
  const context: H5aFrameInputContext = {
    ...fixture.context,
    state: {
      ...fixture.context.state,
      touchLookState: mutableState(() => touchState, (next) => { touchState = next }),
    },
    touchLook: {
      consume: (state) => {
        touchConsumes += 1
        return consumeTouchLook(state)
      },
    },
    playerSettings: () => ({ sensitivity: 1.5 }),
    lookSensitivity: 0.002,
    playerApi: {
      look: (yaw, pitch) => {
        lookCalls += 1
        return view.player.look(yaw, pitch)
      },
    },
  }
  return {
    ...fixture,
    context,
    coordinator,
    view,
    lookCalls: () => lookCalls,
    touchConsumes: () => touchConsumes,
    touchState: () => touchState,
    startTouch: () => {
      touchState = advanceTouchLook(touchState, 'start', { identifier: 1, clientX: 0, clientY: 0 })
    },
    moveTouch: (clientX: number, clientY: number) => {
      touchState = advanceTouchLook(touchState, 'move', { identifier: 1, clientX, clientY })
    },
  }
})

describe('frame look ownership', () => {
  it('reports only mouse input accepted by the view', () => {
    const applied: Array<readonly [number, number]> = []
    const record = (x: number, y: number): void => { applied.push([x, y]) }
    const active = makeFrameInputFixture({ gamepadAxes: { leftX: 0, leftY: 0, rightX: 0.5, rightY: -0.25 } })
    applyFrameLookObserved(active.context, { ...active.frameInput, pointerDelta: { x: 12, y: -8 } }, DeltaTimeSecs(1 / 60), record)
    const blocked = makeFrameInputFixture({ inventoryOpen: true })
    applyFrameLookObserved(blocked.context, { ...blocked.frameInput, pointerDelta: { x: 3, y: 4 } }, DeltaTimeSecs(1 / 60), record)
    expect(applied).toEqual([[12, -8]])
  })

  it.effect('rotates the player view and owner once for one pointer reading', () => Effect.gen(function* () {
    const fixture = yield* makeOwnedLookFixture()
    const before = yield* fixture.coordinator.revision
    const looked = applyFrameLook(fixture.context, {
      ...fixture.frameInput,
      pointerDelta: { x: 12, y: -8 },
    }, DeltaTimeSecs(1 / 60))
    const pose = yield* fixture.view.player.pose
    const owner = yield* fixture.coordinator.snapshot(GAMEPLAY_PLAYER_OWNER_ID, PlayerServiceSnapshotSchema)
    expect(looked).toBe(true)
    expect(pose.yawRadians).toBeCloseTo(0.214, 12)
    expect(pose.pitchRadians).toBeCloseTo(-0.076, 12)
    expect(owner.state.pose.yawRadians).toBeCloseTo(0.214, 12)
    expect(owner.state.pose.pitchRadians).toBeCloseTo(-0.076, 12)
    expect(yield* fixture.coordinator.revision).toBe(before + 1)
    expect(fixture.lookCalls()).toBe(1)
    expect(fixture.touchConsumes()).toBe(1)
    expect(fixture.context.state.previousSecs.get()).toBe(MonotonicTimeSecs(9.875))
    expect(fixture.calls).toEqual([])
  }))

  it.effect('does not rotate or consume touch input while processing a tick', () => Effect.gen(function* () {
    const fixture = yield* makeOwnedLookFixture({ gamepadAxes: { leftX: 0, leftY: 0, rightX: 0.5, rightY: -0.25 } })
    fixture.startTouch()
    fixture.moveTouch(6, -4)
    const before = yield* fixture.coordinator.revision
    const frame = runTickFrameInput(fixture.context, MonotonicTimeSecs(10), {
      ...fixture.frameInput,
      pointerDelta: { x: 12, y: -8 },
    })
    const pose = yield* fixture.view.player.pose
    const owner = yield* fixture.coordinator.snapshot(GAMEPLAY_PLAYER_OWNER_ID, PlayerServiceSnapshotSchema)
    expect({
      yaw: pose.yawRadians,
      pitch: pose.pitchRadians,
      ownerYaw: owner.state.pose.yawRadians,
      ownerPitch: owner.state.pose.pitchRadians,
      revisionChange: (yield* fixture.coordinator.revision) - before,
      lookCalls: fixture.lookCalls(),
      touchConsumes: fixture.touchConsumes(),
      looked: frame?.looked,
    }).toEqual({ yaw: 0.25, pitch: -0.1, ownerYaw: 0.25, ownerPitch: -0.1, revisionChange: 0, lookCalls: 0, touchConsumes: 0, looked: false })
    expect(fixture.touchState().pending).toEqual({ positionX: 6, positionY: -4 })
  }))

  it.effect('integrates the same gamepad turn at 60 and 20 frames per second', () => Effect.gen(function* () {
    const sixty = yield* makeOwnedLookFixture({ gamepadAxes: { leftX: 0, leftY: 0, rightX: 0.25, rightY: -0.125 } })
    const twenty = yield* makeOwnedLookFixture({ gamepadAxes: { leftX: 0, leftY: 0, rightX: 0.25, rightY: -0.125 } })
    expect(sixty.coordinator).not.toBe(twenty.coordinator)
    for (let frame = 0; frame < 60; frame += 1) applyFrameLook(sixty.context, sixty.frameInput, DeltaTimeSecs(1 / 60))
    for (let frame = 0; frame < 20; frame += 1) applyFrameLook(twenty.context, twenty.frameInput, DeltaTimeSecs(1 / 20))
    const sixtyPose = yield* sixty.view.player.pose
    const twentyPose = yield* twenty.view.player.pose
    expect(sixtyPose.yawRadians).toBeCloseTo(-0.8, 12)
    expect(twentyPose.yawRadians).toBeCloseTo(-0.8, 12)
    expect(sixtyPose.pitchRadians).toBeCloseTo(0.425, 12)
    expect(twentyPose.pitchRadians).toBeCloseTo(0.425, 12)
    expect(sixty.lookCalls()).toBe(60)
    expect(twenty.lookCalls()).toBe(20)
  }))

  it.effect('uses touch pixel distance once at both 60 and 20 frame partitions', () => Effect.gen(function* () {
    const sixty = yield* makeOwnedLookFixture()
    const twenty = yield* makeOwnedLookFixture()
    expect(sixty.coordinator).not.toBe(twenty.coordinator)
    for (const { fixture, frames } of [{ fixture: sixty, frames: 60 }, { fixture: twenty, frames: 20 }]) {
      fixture.startTouch()
      for (let frame = 1; frame <= frames; frame += 1) {
        fixture.moveTouch(120 * frame / frames, -80 * frame / frames)
        applyFrameLook(fixture.context, fixture.frameInput, DeltaTimeSecs(1 / frames))
        expect(fixture.touchState().pending).toEqual({ positionX: 0, positionY: 0 })
      }
    }
    const sixtyPose = yield* sixty.view.player.pose
    const twentyPose = yield* twenty.view.player.pose
    expect(sixtyPose.yawRadians).toBeCloseTo(-0.11, 12)
    expect(twentyPose.yawRadians).toBeCloseTo(-0.11, 12)
    expect(sixtyPose.pitchRadians).toBeCloseTo(0.14, 12)
    expect(twentyPose.pitchRadians).toBeCloseTo(0.14, 12)
    expect(sixty.touchConsumes()).toBe(60)
    expect(twenty.touchConsumes()).toBe(20)
  }))

  it.effect('returns false for zero rotation while preserving the existing active look call', () => Effect.gen(function* () {
    const fixture = yield* makeOwnedLookFixture()
    const before = yield* fixture.coordinator.revision
    expect(applyFrameLook(fixture.context, fixture.frameInput, DeltaTimeSecs(1 / 60))).toBe(false)
    expect(fixture.lookCalls()).toBe(1)
    expect(yield* fixture.coordinator.revision).toBe(before + 1)
    const pose = yield* fixture.view.player.pose
    expect(pose.yawRadians).toBe(0.25)
    expect(pose.pitchRadians).toBe(-0.1)
  }))

  it('reports a vertical-only rotation for the save notification', () => {
    const fixture = makeFrameInputFixture()
    expect(applyFrameLook(fixture.context, {
      ...fixture.frameInput,
      pointerDelta: { x: 0, y: 3 },
    }, DeltaTimeSecs(1 / 60))).toBe(true)
    expect(fixture.looks).toEqual([[-0, -3]])
  })

  const blockedCases: ReadonlyArray<{ readonly name: string; readonly options: FrameInputFixtureOptions }> = [
    { name: 'Escape', options: { escapePressed: true } },
    { name: 'pause', options: { paused: true } },
    { name: 'death', options: { playerDead: true } },
    { name: 'inventory', options: { inventoryOpen: true } },
    { name: 'trade', options: { tradeOpen: true } },
    { name: 'brewing', options: { brewingOpen: true } },
  ]
  for (const entry of blockedCases) {
    it.effect(`consumes and discards touch look without rotating during ${entry.name}`, () => Effect.gen(function* () {
      const fixture = yield* makeOwnedLookFixture(entry.options)
      fixture.startTouch()
      fixture.moveTouch(6, -4)
      const before = yield* fixture.coordinator.revision
      expect(applyFrameLook(fixture.context, {
        ...fixture.frameInput,
        pointerDelta: { x: 12, y: -8 },
        gamepadAxes: { leftX: 0, leftY: 0, rightX: 0.5, rightY: -0.25 },
      }, DeltaTimeSecs(1 / 60))).toBe(false)
      expect(fixture.touchState().pending).toEqual({ positionX: 0, positionY: 0 })
      expect(fixture.touchConsumes()).toBe(1)
      expect(fixture.lookCalls()).toBe(0)
      expect(yield* fixture.coordinator.revision).toBe(before)
      expect(fixture.calls).toEqual([])
    }))
  }
})

describe('tick frame timing', () => {
  it('stores the current time and clamps a long frame to the physics limit', () => {
    const order: Array<string> = []
    const timing = readFrameTiming(
      MonotonicTimeSecs(2),
      MonotonicTimeSecs(1.5),
      0.016,
      (nowSecs) => { order.push(`store:${nowSecs}`) },
      (raw) => {
        order.push(`clamp:${raw}`)
        return DeltaTimeSecs(Math.min(raw, 0.05))
      },
    )

    expect(timing).toEqual({ raw: 0.5, deltaSecs: 0.05 })
    expect(order).toEqual(['store:2', 'clamp:0.5'])
  })

  it('uses the fixed first-frame interval when no previous time exists', () => {
    const timing = readFrameTiming(
      MonotonicTimeSecs(10),
      undefined,
      0.016,
      () => undefined,
      DeltaTimeSecs,
    )

    expect(timing).toEqual({ raw: 0.016, deltaSecs: 0.016 })
  })

  it('handles Escape and records the current time without consuming frame look', () => {
    const calls: Array<string> = []
    let previousSecs: ReturnType<typeof MonotonicTimeSecs> | undefined = MonotonicTimeSecs(1)
    const playerPose = {
      feetPosition: position(PositionAxis(0), PositionAxis(64), PositionAxis(0)),
      yawRadians: 0,
      pitchRadians: 0,
    }
    const context: H5aFrameInputContext = {
      firstFrameSecs: 0.016,
      clampDelta: DeltaTimeSecs,
      inputApi: {
        wasActionJustTriggered: () => Effect.succeed(false),
        isActionActive: () => Effect.succeed(false),
      },
      state: {
        touchLookState: mutableState(() => TOUCH_LOOK_CONTROLLER_IDLE, () => undefined),
        previousSecs: mutableState(() => previousSecs, (value) => { previousSecs = value }),
        simulationElapsedSecs: mutableState(() => 0, () => undefined),
        redstoneDirty: mutableState(() => false, () => undefined),
        inventoryOpen: mutableState(() => false, () => undefined),
        tradeOpen: mutableState(() => false, () => undefined),
        brewingOpen: mutableState(() => false, () => undefined),
        selectedHotbarIndex: mutableState(() => 0, () => undefined),
        vehicleControls: mutableState(() => ({ throttle: 0, steering: 0 }), () => undefined),
        nativeInputQueue: mutableState(() => EMPTY_NATIVE_INPUT_QUEUE, () => undefined),
      },
      touchLook: {
        consume: (state) => {
          calls.push('consume-touch')
          return { state, delta: { positionX: 4, positionY: -3 } }
        },
      },
      handlePauseRequest: () => { calls.push('pause') },
      overlayOpen: () => false,
      travelling: () => false,
      openChatIfRequested: () => undefined,
      renderCrosshair: (nowSecs: ReturnType<typeof MonotonicTimeSecs>) => {
        calls.push(`crosshair:${nowSecs}`)
      },
      pointerLock: { isLockedToCanvas: () => false, exit: () => undefined },
      paused: () => false,
      multiplayer: undefined,
      syncRedstoneSnapshot: () => undefined,
      refreshWatchedParts: () => undefined,
      isCreativeMode: false,
      playerIsDead: () => false,
      syncTouchControls: () => undefined,
      setInventoryOpen: () => undefined,
      setBrewingOpen: () => undefined,
      canvas: { setAttribute: () => undefined },
      bowInteractionLocked: () => false,
      selectedHotbarAfterInput,
      wrapHotbarSelection,
      sendInventorySelection: () => undefined,
      resetPrimaryAttackGesture: () => undefined,
      consumeNativeInput,
      playerSettings: () => ({ sensitivity: 1 }),
      lookSensitivity: 1,
      playerApi: { look: () => Effect.succeed(playerPose) },
    }
    const frameInput: InputSnapshot = {
      sequence: INITIAL_INPUT_SEQUENCE,
      bindings: defaultBindings(),
      pressed: new Set(),
      justPressed: new Set([ESCAPE_KEY_CODE]),
      heldActions: new Set(),
      justTriggeredActions: new Set(),
      uiClicks: new Set(),
      uiClickLandings: [],
      pointerDelta: { x: 0, y: 0 },
      wheelNotches: 0,
      wheelSteps: 0,
      pointerLocked: false,
      pointerLockState: 'unlocked',
      keyboardFocus: undefined,
      gamepadAxes: { leftX: 0, leftY: 0, rightX: 0, rightY: 0 },
    }

    expect(runTickFrameInput(context, MonotonicTimeSecs(2), frameInput)).toBeUndefined()

    expect(previousSecs).toBe(MonotonicTimeSecs(2))
    expect(calls).toEqual(['pause', 'crosshair:2'])
  })
})

describe('tick input from its reading', () => {
  // A reading, then live input that moves on: the key is released and the
  // frame ends before the tick consumes the reading.
  const readThenRelease = (code: string) => Effect.gen(function* () {
    const service = yield* makeInputService()
    yield* service.dispatch({ kind: 'keydown', code, target: 'window' })
    const reading = yield* service.snapshot
    yield* service.dispatch({ kind: 'keyup', code, target: 'window' })
    yield* service.endFrame(reading)
    return { service, reading }
  })

  it.effect('reads a held action from the tick reading, not from live input', () =>
    Effect.gen(function* () {
      const { service, reading } = yield* readThenRelease('KeyW')
      const fixture = makeFrameInputFixture()
      let controls = { throttle: 0, steering: 0 }
      const context: H5aFrameInputContext = {
        ...fixture.context,
        inputApi: service,
        state: {
          ...fixture.context.state,
          vehicleControls: mutableState(() => controls, (value) => { controls = value }),
        },
      }

      runTickFrameInput(context, MonotonicTimeSecs(10), reading)

      expect(yield* service.isActionActive('moveForward')).toBe(false)
      expect(controls).toStrictEqual({ throttle: 1, steering: 0 })
    }))

  it.effect('reads a just-pressed action from the tick reading after the frame ended', () =>
    Effect.gen(function* () {
      const { service, reading } = yield* readThenRelease('KeyE')
      const fixture = makeFrameInputFixture()

      runTickFrameInput({ ...fixture.context, inputApi: service }, MonotonicTimeSecs(10), reading)

      expect(fixture.calls).toContain('inventory:true:player')
    }))
})

describe('tick frame input branches', () => {
  it('adds the right stick to frame look and reads the current sensitivity', () => {
    const fixture = makeFrameInputFixture({ gamepadAxes: { leftX: 0, leftY: 0, rightX: 0.5, rightY: -0.25 } })
    fixture.setSensitivity(2)

    const looked = applyFrameLook(fixture.context, fixture.frameInput, DeltaTimeSecs(0.05))

    // At a 0.05 s frame: 0.5 * 1400 * 0.05 = 35 and -0.25 * 1400 * 0.05 = -17.5.
    expect(looked).toBe(true)
    expect(fixture.looks).toEqual([[-70, 35]])
  })

  it('stores the time and skips simulation while already paused', () => {
    const fixture = makeFrameInputFixture({ paused: true, previousSecs: 4 })

    const frame = runTickFrameInput(fixture.context, MonotonicTimeSecs(10), fixture.frameInput)

    expect(frame).toBeUndefined()
    expect(fixture.context.state.previousSecs.get()).toBe(MonotonicTimeSecs(10))
    expect(fixture.calls).toEqual(['crosshair:10', 'store:10'])
  })

  it('keeps touch controls in step while travel holds the simulation', () => {
    const fixture = makeFrameInputFixture({ travelling: true, previousSecs: 4 })

    const frame = runTickFrameInput(fixture.context, MonotonicTimeSecs(10), fixture.frameInput)

    expect(frame).toBeUndefined()
    expect(fixture.calls).toEqual(['touch-sync', 'crosshair:10', 'store:10'])
  })

  // Hunger and its starvation death moved into the frame (the survival-hunger
  // stage, handled after `runFrame` in player-movement.test.ts), so frame input
  // only closes the player UI of a player who is already dead.
  it('advances clamped time and closes player UI for a dead player without ticking hunger', () => {
    const fixture = makeFrameInputFixture({
      simulationElapsedSecs: 3,
      inventoryOpen: true,
      brewingOpen: true,
      pointerLocked: true,
      playerDead: true,
    })

    const frame = runTickFrameInput(fixture.context, MonotonicTimeSecs(10), fixture.frameInput)

    expect(frame?.raw).toBe(0.125)
    expect(frame?.deltaSecs).toBe(0.05)
    expect(frame?.dead).toBe(true)
    expect(frame?.canUse).toBe(false)
    expect(fixture.context.state.simulationElapsedSecs.get()).toBe(3.05)
    expect(fixture.context.state.inventoryOpen.get()).toBe(false)
    expect(fixture.context.state.brewingOpen.get()).toBe(false)
    expect(fixture.calls).toEqual([
      'store:10',
      'clamp:0.125',
      'touch-sync',
      'inventory:false:default',
      'brewing:false',
      'pointer-exit',
      'reset-attack',
    ])
  })

  it.each([
    { redstoneDirty: true, synced: ['redstone-sync'], refreshes: 0 },
    { redstoneDirty: false, synced: [], refreshes: 1 },
  ])('rebuilds the circuit when it is dirty=$redstoneDirty and otherwise only re-reads the watched parts', ({ redstoneDirty, synced, refreshes }) => {
    const fixture = makeFrameInputFixture({ redstoneDirty, simulationElapsedSecs: 5 })

    const frame = runTickFrameInput(fixture.context, MonotonicTimeSecs(10), fixture.frameInput)

    expect(frame?.deltaSecs).toBe(0.05)
    expect(fixture.context.state.simulationElapsedSecs.get()).toBe(5.05)
    expect(fixture.calls).toEqual(['store:10', 'clamp:0.125', ...synced, 'touch-sync', 'reset-attack'])
    expect(fixture.watchedPartRefreshes()).toBe(refreshes)
  })

  it('opens inventory from the bound action and suppresses use for the rest of the frame', () => {
    const fixture = makeFrameInputFixture({ triggeredActions: ['openInventory'] })

    const frame = runTickFrameInput(fixture.context, MonotonicTimeSecs(10), fixture.frameInput)

    expect(frame?.canUse).toBe(false)
    expect(fixture.context.state.inventoryOpen.get()).toBe(true)
    expect(fixture.calls).toEqual([
      'store:10',
      'clamp:0.125',
      'touch-sync',
      'inventory:true:player',
      'reset-attack',
    ])
  })

  it('opens the creative inventory in a creative single-player world', () => {
    const fixture = makeFrameInputFixture({ triggeredActions: ['openInventory'], isCreativeMode: true })

    runTickFrameInput(fixture.context, MonotonicTimeSecs(10), fixture.frameInput)

    expect(fixture.calls).toContain('inventory:true:creative')

    runTickFrameInput(fixture.context, MonotonicTimeSecs(11), fixture.frameInput)

    expect(fixture.calls.filter((call) => call.startsWith('inventory:'))).toEqual([
      'inventory:true:creative',
      'inventory:false:creative',
    ])
  })

  it('uses a direct hotbar key before wheel selection', () => {
    const fixture = makeFrameInputFixture({
      selectedHotbarIndex: 6,
      triggeredActions: ['hotbarSlot4'],
      wheelSteps: -2,
    })

    const frame = runTickFrameInput(fixture.context, MonotonicTimeSecs(10), fixture.frameInput)

    expect(frame?.dead).toBe(false)
    expect(fixture.context.state.selectedHotbarIndex.get()).toBe(3)
    expect(fixture.calls).toEqual([
      'store:10',
      'clamp:0.125',
      'touch-sync',
      'reset-attack',
    ])
  })

  it('gives the number and drop keys to the open inventory screen', () => {
    const fixture = makeFrameInputFixture({
      inventoryOpen: true,
      selectedHotbarIndex: 6,
      triggeredActions: ['hotbarSlot4'],
      pressedKeys: ['KeyQ', 'ControlLeft'],
    })

    const frame = runTickFrameInput(fixture.context, MonotonicTimeSecs(10), fixture.frameInput)

    expect(fixture.context.state.selectedHotbarIndex.get()).toBe(6)
    expect(frame).toMatchObject({ dropRequest: undefined, hoveredHotbarIndex: 3, hoveredDropRequest: 'stack' })
  })

  it('exchanges the slot under the pointer first in the tick', async () => {
    const fixture = makeFrameInputFixture({ inventoryOpen: true, triggeredActions: ['hotbarSlot4'] })
    const steps: string[] = []

    await Effect.runPromiseExit(runHostSessionFrame({
      frameBoundary: { frame: (body: Effect.Effect<unknown>) => body },
      readNow: () => MonotonicTimeSecs(10),
      beginStageTimings: () => undefined,
      timings: { timed: <A, E, R>(_name: string, run: Effect.Effect<A, E, R>) => run },
      renderLoading: () => undefined,
      renderSaveIndicator: () => undefined,
      renderNetwork: () => undefined,
      pollGamepad: Effect.void,
      input: { snapshot: Effect.succeed(fixture.frameInput), endFrame: () => Effect.void },
      fixedStep: {
        runFrame: ({ input }: { input: InputSnapshot }, runTick: (tick: unknown) => Effect.Effect<void>) =>
          runTick({ input, tick: 1, index: 0 }),
      },
      previousFrameSecs: createMutableState(MonotonicTimeSecs(9)),
      ticksTotal: createMutableState(0),
      processedFrames: createMutableState(0),
      appliedMovement: createMutableState({ x: 0, y: 0 }),
      firstFrameSecs: 0,
      clampDelta: DeltaTimeSecs,
      markSessionDirty: () => undefined,
      h5a: {
        ...fixture.context,
        swapHoveredWithHotbar: (index: number) => Effect.sync(() => { steps.push(`swap:${index}`) }),
      },
      updateHeldToolInput: () => {
        steps.push('held tool')
        return Effect.die('the rest of the tick is not under test')
      },
    } as never))

    expect(steps).toEqual(['swap:3', 'held tool'])
  })

  it('passes the drop key over a slot on in multiplayer', () => {
    const fixture = makeFrameInputFixture({ inventoryOpen: true, pressedKeys: ['KeyQ'] })
    const context = { ...fixture.context, multiplayer: {} as never }

    const frame = runTickFrameInput(context, MonotonicTimeSecs(10), fixture.frameInput)

    expect(frame).toMatchObject({ dropRequest: undefined, hoveredDropRequest: 'one' })
  })

  it.each([
    { when: 'no screen is open', options: {} },
    { when: 'the player is dead', options: { inventoryOpen: true, playerDead: true } },
  ])('keeps the slot keys from the inventory screen when $when', ({ options }) => {
    const fixture = makeFrameInputFixture({ ...options, triggeredActions: ['hotbarSlot4'], pressedKeys: ['KeyQ'] })

    const frame = runTickFrameInput(fixture.context, MonotonicTimeSecs(10), fixture.frameInput)

    expect(frame?.hoveredHotbarIndex).toBeUndefined()
    expect(frame?.hoveredDropRequest).toBeUndefined()
  })

  it('passes wheel input to hotbar wrapping when no direct slot is selected', () => {
    const fixture = makeFrameInputFixture({ selectedHotbarIndex: 2, wheelSteps: -1 })
    const context: H5aFrameInputContext = {
      ...fixture.context,
      wrapHotbarSelection: (current, steps, size) => {
        fixture.calls.push(`wrap:${current}:${steps}:${size}`)
        return Result.succeed(6)
      },
    }

    const frame = runTickFrameInput(context, MonotonicTimeSecs(10), fixture.frameInput)

    expect(frame?.dead).toBe(false)
    expect(context.state.selectedHotbarIndex.get()).toBe(6)
    expect(fixture.calls).toEqual([
      'store:10',
      'clamp:0.125',
      'touch-sync',
      'wrap:2:-1:9',
      'reset-attack',
    ])
  })

  it('consumes queued native attack and use once while reporting both actions', () => {
    const fixture = makeFrameInputFixture({ nativeInputQueue: { attack: 1, use: 1 } })

    const frame = runTickFrameInput(fixture.context, MonotonicTimeSecs(10), fixture.frameInput)

    expect(frame?.attackTriggered).toBe(true)
    expect(frame?.attackHeld).toBe(true)
    expect(frame?.canUse).toBe(true)
    expect(frame?.useTriggered).toBe(true)
    expect(frame?.useHeld).toBe(false)
    expect(fixture.context.state.nativeInputQueue.get()).toEqual({ attack: 0, use: 0 })
    expect(fixture.calls).toEqual([
      'store:10',
      'clamp:0.125',
      'touch-sync',
      'reset-attack',
    ])
  })
})

describe('throwing an item from the keyboard', () => {
  const request = (options: FrameInputFixtureOptions = {}) => {
    const { context, frameInput } = makeFrameInputFixture(options)
    return runTickFrameInput(
      { ...context, multiplayer: {} as unknown as NonNullable<H5aFrameInputContext['multiplayer']> },
      MonotonicTimeSecs(10),
      { ...frameInput, pressed: new Set(['KeyQ']), justPressed: new Set(['KeyQ']) },
    )?.dropRequest
  }

  it('asks for a throw on a server too', () => {
    expect(request()).toBe('one')
  })

  it('asks for none while dead, in a screen, or drawing a bow', () => {
    expect(request({ playerDead: true })).toBeUndefined()
    expect(request({ inventoryOpen: true })).toBeUndefined()
    expect(request({ bowInteractionLocked: true })).toBeUndefined()
  })
})
