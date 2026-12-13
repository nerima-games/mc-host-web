/**
 * The host's pointer-lock state machine (docs/ux/00-foundations.md §3.4).
 * Browsers refuse a lock request for about a second after Esc, so a failed
 * request parks the pointer in `Cooldown` before the next attempt.
 */
export const POINTER_STATES = ['Unlocked', 'Requesting', 'Locked', 'ReleasingForUi', 'Cooldown'] as const
export type PointerState = typeof POINTER_STATES[number]

export type PointerEvent =
  | { readonly _tag: 'RequestLock' }
  | { readonly _tag: 'LockChanged'; readonly locked: boolean }
  | { readonly _tag: 'LockError' }
  | { readonly _tag: 'ReleaseForUi' }
  | { readonly _tag: 'CooldownElapsed' }

export type PointerStep = {
  readonly state: PointerState
  /** The lock was lost without the host asking for it: the session must pause in the same frame. */
  readonly pauseRequested: boolean
}

export const POINTER_COOLDOWN_MS = 1000

const stay = (state: PointerState): PointerStep => ({ state, pauseRequested: false })

export const stepPointerState = (state: PointerState, event: PointerEvent): PointerStep => {
  switch (event._tag) {
    case 'RequestLock':
      return state === 'Locked' || state === 'Requesting' ? stay(state) : stay('Requesting')
    case 'LockChanged':
      if (event.locked) return stay('Locked')
      if (state === 'Locked') return { state: 'Unlocked', pauseRequested: true }
      return state === 'ReleasingForUi' ? stay('Unlocked') : stay(state)
    case 'LockError':
      return state === 'Requesting' ? stay('Cooldown') : stay(state)
    case 'ReleaseForUi':
      return state === 'Locked' ? stay('ReleasingForUi') : stay(state)
    case 'CooldownElapsed':
      return state === 'Cooldown' ? stay('Unlocked') : stay(state)
  }
}

export type PointerStateController = {
  readonly get: () => PointerState
  readonly send: (event: PointerEvent) => PointerStep
  /** Sets a state without a transition; for QA that must show a state the browser cannot be made to produce. */
  readonly force: (state: PointerState) => void
  readonly subscribe: (listener: (next: PointerState, previous: PointerState) => void) => () => void
  readonly dispose: () => void
}

export const createPointerStateController = (
  schedule: (run: () => void, delayMs: number) => () => void,
): PointerStateController => {
  let state: PointerState = 'Unlocked'
  let cancelCooldown: (() => void) | undefined
  const listeners = new Set<(next: PointerState, previous: PointerState) => void>()
  const enter = (next: PointerState): void => {
    const previous = state
    if (next === previous) return
    state = next
    cancelCooldown?.()
    cancelCooldown = undefined
    if (next === 'Cooldown') {
      cancelCooldown = schedule(() => { cancelCooldown = undefined; send({ _tag: 'CooldownElapsed' }) }, POINTER_COOLDOWN_MS)
    }
    for (const listener of [...listeners]) listener(next, previous)
  }
  const send = (event: PointerEvent): PointerStep => {
    const step = stepPointerState(state, event)
    enter(step.state)
    return step
  }
  return {
    get: () => state,
    send,
    force: enter,
    subscribe: (listener) => {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    dispose: () => {
      cancelCooldown?.()
      cancelCooldown = undefined
      listeners.clear()
    },
  }
}
