import { describe, expect, it, vi } from 'vitest'
import {
  createPointerStateController,
  POINTER_COOLDOWN_MS,
  POINTER_STATES,
  stepPointerState,
  type PointerEvent,
  type PointerState,
} from '../apps/web/pointer-state'

const fakeScheduler = () => {
  const timers: Array<{ at: number; run: () => void; live: boolean }> = []
  let now = 0
  return {
    schedule: (run: () => void, ms: number) => {
      const timer = { at: now + ms, run, live: true }
      timers.push(timer)
      return () => { timer.live = false }
    },
    advance: (ms: number) => {
      now += ms
      for (const timer of timers) if (timer.live && timer.at <= now) { timer.live = false; timer.run() }
    },
    pending: () => timers.filter((timer) => timer.live).length,
  }
}

describe('stepPointerState', () => {
  const step = (state: PointerState, event: PointerEvent) => stepPointerState(state, event)

  it('requests a lock from Unlocked, Cooldown and ReleasingForUi, and follows the lock, error, cooldown and release transitions', () => {
    expect(step('Unlocked', { _tag: 'RequestLock' }).state).toBe('Requesting')
    expect(step('Cooldown', { _tag: 'RequestLock' }).state).toBe('Requesting')
    expect(step('ReleasingForUi', { _tag: 'RequestLock' }).state).toBe('Requesting')
    expect(step('Requesting', { _tag: 'LockChanged', locked: true }).state).toBe('Locked')
    expect(step('Requesting', { _tag: 'LockError' }).state).toBe('Cooldown')
    expect(step('Cooldown', { _tag: 'CooldownElapsed' }).state).toBe('Unlocked')
    expect(step('Locked', { _tag: 'ReleaseForUi' }).state).toBe('ReleasingForUi')
    expect(step('ReleasingForUi', { _tag: 'LockChanged', locked: false })).toEqual({ state: 'Unlocked', pauseRequested: false })
  })

  it('requests a pause only when an unlock arrives without a UI release', () => {
    expect(step('Locked', { _tag: 'LockChanged', locked: false })).toEqual({ state: 'Unlocked', pauseRequested: true })
  })

  it('ignores events that do not apply to the state', () => {
    expect(step('Locked', { _tag: 'RequestLock' }).state).toBe('Locked')
    expect(step('Unlocked', { _tag: 'LockError' }).state).toBe('Unlocked')
    expect(step('Unlocked', { _tag: 'CooldownElapsed' }).state).toBe('Unlocked')
    expect(step('Unlocked', { _tag: 'LockChanged', locked: false })).toEqual({ state: 'Unlocked', pauseRequested: false })
  })

  it('lists every state once', () => {
    expect(new Set(POINTER_STATES).size).toBe(POINTER_STATES.length)
  })
})

describe('createPointerStateController', () => {
  it('returns to Unlocked after the cooldown and not before', () => {
    const clock = fakeScheduler()
    const pointer = createPointerStateController(clock.schedule)
    pointer.send({ _tag: 'RequestLock' })
    pointer.send({ _tag: 'LockError' })
    clock.advance(POINTER_COOLDOWN_MS - 1)
    expect(pointer.get()).toBe('Cooldown')
    clock.advance(1)
    expect(pointer.get()).toBe('Unlocked')
  })

  it('cancels the cooldown timer when a new request leaves Cooldown', () => {
    const clock = fakeScheduler()
    const pointer = createPointerStateController(clock.schedule)
    pointer.send({ _tag: 'RequestLock' })
    pointer.send({ _tag: 'LockError' })
    pointer.send({ _tag: 'RequestLock' })
    expect(clock.pending()).toBe(0)
    clock.advance(POINTER_COOLDOWN_MS)
    expect(pointer.get()).toBe('Requesting')
  })

  it('starts the cooldown timer for a forced Cooldown', () => {
    const clock = fakeScheduler()
    const pointer = createPointerStateController(clock.schedule)
    pointer.force('Cooldown')
    clock.advance(POINTER_COOLDOWN_MS)
    expect(pointer.get()).toBe('Unlocked')
  })

  it('notifies subscribers with the next and previous state only on change', () => {
    const pointer = createPointerStateController(fakeScheduler().schedule)
    const listener = vi.fn()
    const unsubscribe = pointer.subscribe(listener)
    pointer.send({ _tag: 'RequestLock' })
    pointer.send({ _tag: 'RequestLock' })
    expect(listener).toHaveBeenCalledExactlyOnceWith('Requesting', 'Unlocked')
    unsubscribe()
    pointer.send({ _tag: 'LockChanged', locked: true })
    expect(listener).toHaveBeenCalledTimes(1)
  })

  it('stops the timer and listeners on dispose', () => {
    const clock = fakeScheduler()
    const pointer = createPointerStateController(clock.schedule)
    const listener = vi.fn()
    pointer.subscribe(listener)
    pointer.force('Cooldown')
    listener.mockClear()
    pointer.dispose()
    clock.advance(POINTER_COOLDOWN_MS)
    expect(listener).not.toHaveBeenCalled()
  })
})
