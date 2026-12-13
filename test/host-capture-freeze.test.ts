import { describe, expect, it } from '@effect/vitest'
import { makeInputService } from '@nerima-games/mc-render'
import { Effect } from 'effect'
import { vi } from 'vitest'
import { createCaptureFreeze, createHostCaptureFreeze, discardFrozenInput, renderWhileNotFrozen, type FrozenInput } from '../apps/web/entrypoints/host-capture-freeze'
import { createMutableState } from '../apps/web/mutable-state'
import { EMPTY_NATIVE_INPUT_QUEUE, enqueueNativeMouseButton, type NativeInputQueueState } from '../apps/web/native-input-queue'
import { advanceTouchLook, consumeTouchLook, TOUCH_LOOK_CONTROLLER_IDLE, type TouchLookControllerState } from '../apps/web/touch-input'

const animation = (playState: AnimationPlayState) => ({ playState, pause: vi.fn(), play: vi.fn() })

const frozenInputFixture = Effect.gen(function* () {
  const input = yield* makeInputService()
  const nativeInputQueue = createMutableState<NativeInputQueueState>(EMPTY_NATIVE_INPUT_QUEUE)
  const touchLook = createMutableState<TouchLookControllerState>(TOUCH_LOOK_CONTROLLER_IDLE)
  const frozenInput: FrozenInput = { input, nativeInputQueue, touchLook }
  return { input, nativeInputQueue, touchLook, frozenInput }
})

const clockFixture = () => {
  let frozen = false
  return {
    isFrozen: () => frozen,
    freeze: vi.fn(() => Effect.sync(() => { frozen = true })),
    unfreeze: vi.fn(() => Effect.sync(() => { frozen = false })),
  }
}

describe('discardFrozenInput', () => {
  it.effect('drops what piled up while frozen and keeps held keys and later input', () => Effect.gen(function* () {
    const { input, nativeInputQueue, touchLook, frozenInput } = yield* frozenInputFixture
    yield* input.dispatch({ kind: 'pointerlockchange', locked: true })
    yield* input.dispatch({ kind: 'keydown', code: 'KeyW', target: 'window' })
    yield* input.endFrame(yield* input.snapshot)
    // Collected while the frame loop is stopped.
    yield* input.dispatch({ kind: 'pointermove', deltaX: 5, deltaY: 3 })
    yield* input.dispatch({ kind: 'keydown', code: 'KeyE', target: 'window' })
    yield* input.dispatch({ kind: 'wheel', deltaY: 100, deltaMode: 'pixel' } as never)
    nativeInputQueue.set(enqueueNativeMouseButton(nativeInputQueue.get(), 0))
    touchLook.set(advanceTouchLook(advanceTouchLook(touchLook.get(), 'start', { identifier: 1, clientX: 10, clientY: 10 }),
      'move', { identifier: 1, clientX: 60, clientY: 40 }))
    const piled = yield* input.snapshot
    expect(piled.pointerDelta).not.toEqual({ x: 0, y: 0 })
    expect([...piled.justPressed]).toContain('KeyE')
    expect(piled.wheelNotches).not.toBe(0)

    discardFrozenInput(frozenInput)

    const after = yield* input.snapshot
    expect(after.pointerDelta).toEqual({ x: 0, y: 0 })
    expect([...after.justPressed]).toEqual([])
    expect(after.wheelNotches).toBe(0)
    expect([...after.pressed]).toContain('KeyW')
    expect(nativeInputQueue.get()).toEqual(EMPTY_NATIVE_INPUT_QUEUE)
    expect(consumeTouchLook(touchLook.get()).delta).toEqual({ positionX: 0, positionY: 0 })

    // The drag in progress survives and keeps producing deltas.
    touchLook.set(advanceTouchLook(touchLook.get(), 'move', { identifier: 1, clientX: 70, clientY: 45 }))
    expect(consumeTouchLook(touchLook.get()).delta).not.toEqual({ positionX: 0, positionY: 0 })
    yield* input.dispatch({ kind: 'pointermove', deltaX: 1, deltaY: 1 })
    yield* input.dispatch({ kind: 'keydown', code: 'Space', target: 'window' })
    const later = yield* input.snapshot
    expect(later.pointerDelta).not.toEqual({ x: 0, y: 0 })
    expect([...later.justPressed]).toContain('Space')
  }))
})

describe('capture freeze', () => {
  it.effect('pauses only the running animations and resumes exactly those', () => Effect.gen(function* () {
    const { frozenInput } = yield* frozenInputFixture
    const running = animation('running')
    const idle = animation('paused')
    const subject = createCaptureFreeze({ clock: clockFixture(), getAnimations: () => [running, idle], frozenInput: () => frozenInput, refreshSettingsPersistence: vi.fn() })
    subject.freeze()
    expect(running.pause).toHaveBeenCalledOnce()
    expect(idle.pause).not.toHaveBeenCalled()
    subject.unfreeze()
    expect(running.play).toHaveBeenCalledOnce()
    expect(idle.play).not.toHaveBeenCalled()
  }))

  it.effect('ignores a second freeze and an unfreeze with nothing to resume', () => Effect.gen(function* () {
    const { input, frozenInput } = yield* frozenInputFixture
    const clock = clockFixture()
    const refresh = vi.fn()
    const subject = createCaptureFreeze({ clock, getAnimations: () => [], frozenInput: () => frozenInput, refreshSettingsPersistence: refresh })
    yield* input.dispatch({ kind: 'pointerlockchange', locked: true })
    yield* input.dispatch({ kind: 'pointermove', deltaX: 2, deltaY: 2 })
    subject.unfreeze()
    // Not frozen: live input is kept and nothing refreshes.
    expect((yield* input.snapshot).pointerDelta).not.toEqual({ x: 0, y: 0 })
    expect(refresh).not.toHaveBeenCalled()
    subject.freeze()
    subject.freeze()
    expect(clock.freeze).toHaveBeenCalledOnce()
    subject.unfreeze()
    subject.unfreeze()
    expect(clock.unfreeze).toHaveBeenCalledOnce()
    expect(refresh).toHaveBeenCalledOnce()
    expect((yield* input.snapshot).pointerDelta).toEqual({ x: 0, y: 0 })
  }))

  it.effect('discards the input collected between freeze and unfreeze', () => Effect.gen(function* () {
    const { input, frozenInput } = yield* frozenInputFixture
    const subject = createCaptureFreeze({ clock: clockFixture(), getAnimations: () => [], frozenInput: () => frozenInput, refreshSettingsPersistence: vi.fn() })
    yield* input.dispatch({ kind: 'pointerlockchange', locked: true })
    subject.freeze()
    yield* input.dispatch({ kind: 'pointermove', deltaX: 9, deltaY: 9 })
    subject.unfreeze()
    expect((yield* input.snapshot).pointerDelta).toEqual({ x: 0, y: 0 })
  }))
})

describe('renderWhileNotFrozen', () => {
  it('follows the clock and is absent without one', () => {
    expect(renderWhileNotFrozen(undefined)).toBeUndefined()
    const clock = clockFixture()
    const gate = renderWhileNotFrozen(clock)
    expect(gate?.()).toBe(true)
    Effect.runSync(clock.freeze())
    expect(gate?.()).toBe(false)
    Effect.runSync(clock.unfreeze())
    expect(gate?.()).toBe(true)
  })
})

describe('createHostCaptureFreeze', () => {
  it.effect('derives the frame probe, the redraw gate and the freeze pair from one clock', () => Effect.gen(function* () {
    const { input, nativeInputQueue, touchLook, frozenInput } = yield* frozenInputFixture
    const clock = clockFixture()
    const refresh = vi.fn()
    // The input state does not exist yet when the host builds this; it is read when the freeze runs.
    let late: FrozenInput | undefined
    const subject = createHostCaptureFreeze({ clock, getAnimations: () => [], frozenInput: () => {
      if (late === undefined) throw new Error('input read before it exists')
      return late
    }, refreshSettingsPersistence: refresh })
    late = frozenInput
    expect(subject.isFrozen?.()).toBe(false)
    expect(subject.shouldRender?.()).toBe(true)
    yield* input.dispatch({ kind: 'pointerlockchange', locked: true })
    subject.freeze()
    expect(subject.isFrozen?.()).toBe(true)
    expect(subject.shouldRender?.()).toBe(false)
    yield* input.dispatch({ kind: 'pointermove', deltaX: 4, deltaY: 4 })
    nativeInputQueue.set(enqueueNativeMouseButton(nativeInputQueue.get(), 0))
    touchLook.set(advanceTouchLook(advanceTouchLook(touchLook.get(), 'start', { identifier: 2, clientX: 0, clientY: 0 }),
      'move', { identifier: 2, clientX: 9, clientY: 9 }))
    subject.unfreeze()
    expect(subject.isFrozen?.()).toBe(false)
    expect(subject.shouldRender?.()).toBe(true)
    expect((yield* input.snapshot).pointerDelta).toEqual({ x: 0, y: 0 })
    expect(nativeInputQueue.get()).toEqual(EMPTY_NATIVE_INPUT_QUEUE)
    expect(consumeTouchLook(touchLook.get()).delta).toEqual({ positionX: 0, positionY: 0 })
    expect(refresh).toHaveBeenCalledOnce()
  }))

  it.effect('has no probe and no gate without a screens clock', () => Effect.gen(function* () {
    const { frozenInput } = yield* frozenInputFixture
    const subject = createHostCaptureFreeze({ clock: undefined, getAnimations: () => [], frozenInput: () => frozenInput, refreshSettingsPersistence: vi.fn() })
    expect(subject.isFrozen).toBeUndefined()
    expect(subject.shouldRender).toBeUndefined()
    subject.freeze()
    subject.unfreeze()
  }))
})
