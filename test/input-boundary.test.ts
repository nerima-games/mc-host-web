import { describe, expect, it } from '@effect/vitest'
import { DeltaTimeSecs, MonotonicTimeSecs } from '@nerima-games/mc-kernel'
import { makeInputService } from '@nerima-games/mc-render'
import { Effect } from 'effect'

import { createHostFrameState } from '../apps/web/entrypoints/host-frame'
import { createHostInputState } from '../apps/web/entrypoints/host-input'
import { consumeNativeInput, enqueueNativeMouseButton } from '../apps/web/native-input-queue'
import { makeFixedStepFrameLoop } from '../apps/web/tick/fixed-step-frame'
import { runHostFrame } from '../apps/web/tick/host-frame'

describe('mouse input frame boundary', () => {
  for (const [action, button, code] of [
    ['use', 2, 'MouseRight'],
    ['attack', 0, 'MouseLeft'],
  ] as const) {
    it.effect(`accepts one ${action} when a click arrives between ticks`, () => Effect.gen(function* () {
      const service = yield* makeInputService()
      const fixedStep = yield* makeFixedStepFrameLoop()
      const state = createHostFrameState()
      const queue = createHostInputState().nativeInputQueue
      let injected = false
      let accepted = 0
      yield* service.dispatch({ kind: 'pointerlockchange', locked: true })
      const frame = (at: number) => runHostFrame({
        input: service,
        fixedStep,
        nativeInputQueue: queue,
        previousFrameSecs: state.previousFrameSecs,
        firstFrameSecs: 0.016,
        clampDelta: (raw) => DeltaTimeSecs(Math.min(Math.max(raw, 0.001), 0.05)),
        look: () => undefined,
        presents: () => true,
        present: () => Effect.void,
        tick: ({ input }, frameQueue) => Effect.gen(function* () {
          const native = consumeNativeInput(frameQueue!.get(), action)
          frameQueue!.set(native.state)
          const edge = yield* service.wasActionJustTriggered(action, input)
          if (native.triggered || edge) accepted++
          if (!injected) {
            injected = true
            queue.set(enqueueNativeMouseButton(queue.get(), button))
            yield* service.dispatch({ kind: 'mousedown', button: code, target: 'window', landing: 'lock-target' })
          }
          return 'continue' as const
        }),
      }, MonotonicTimeSecs(at))
      yield* frame(10)
      yield* frame(10.11)
      yield* frame(10.16)
      expect(accepted).toBe(1)
    }))
  }
})

describe('new clicks during a frame', () => {
  for (const clear of [false, true]) {
  it.effect(`keeps a click after ${clear ? 'clearing' : 'retaining'} the backlog`, () => Effect.gen(function* () {
    const service = yield* makeInputService()
    const fixedStep = yield* makeFixedStepFrameLoop()
    const state = createHostFrameState()
    const queue = createHostInputState().nativeInputQueue
    let injected = false
    let accepted = 0
    queue.set({ attack: 0, use: 2 })
    yield* service.dispatch({ kind: 'pointerlockchange', locked: true })
    const frame = (at: number) => runHostFrame({
      input: service,
      fixedStep,
      nativeInputQueue: queue,
      previousFrameSecs: state.previousFrameSecs,
      firstFrameSecs: 0.016,
      clampDelta: (raw) => DeltaTimeSecs(Math.min(Math.max(raw, 0.001), 0.05)),
      look: () => undefined,
      presents: () => true,
      present: () => Effect.void,
      tick: ({ input }, frameQueue) => Effect.gen(function* () {
        const native = consumeNativeInput(frameQueue!.get(), 'use')
        frameQueue!.set(native.state)
        if (native.triggered || (yield* service.wasActionJustTriggered('use', input))) accepted++
        if (!injected) {
          injected = true
          if (clear) queue.set({ attack: 0, use: 0 })
          queue.set(enqueueNativeMouseButton(queue.get(), 2))
          yield* service.dispatch({ kind: 'mousedown', button: 'MouseRight', target: 'window', landing: 'lock-target' })
        }
        return 'continue' as const
      }),
    }, MonotonicTimeSecs(at))
    yield* frame(10)
    yield* frame(10.11)
    yield* frame(10.16)
    expect(accepted).toBe(clear ? 2 : 3)
  }))
  }
})

describe('non-mouse edges and native backlog', () => {
  for (const [kind, backlog] of [['gamepadpress', 0], ['gamepadpress', 1], ['touchpress', 0], ['touchpress', 1]] as const) {
    it.effect(`accepts ${kind} once with ${backlog} pending native use`, () => Effect.gen(function* () {
      const service = yield* makeInputService()
      const fixedStep = yield* makeFixedStepFrameLoop()
      const state = createHostFrameState()
      const queue = createHostInputState().nativeInputQueue
      queue.set({ attack: 0, use: backlog })
      let accepted = 0
      yield* service.dispatch({ kind, action: 'use', target: 'window' })
      const frame = (at: number) => runHostFrame({
        input: service,
        fixedStep,
        nativeInputQueue: queue,
        previousFrameSecs: state.previousFrameSecs,
        firstFrameSecs: 0.016,
        clampDelta: (raw) => DeltaTimeSecs(Math.min(Math.max(raw, 0.001), 0.05)),
        look: () => undefined,
        presents: () => true,
        present: () => Effect.void,
        tick: ({ input }, frameQueue) => Effect.gen(function* () {
          const native = consumeNativeInput(frameQueue!.get(), 'use')
          frameQueue!.set(native.state)
          const edge = yield* service.wasActionJustTriggered('use', input)
          if (native.triggered || edge) accepted++
          return 'continue' as const
        }),
      }, MonotonicTimeSecs(at))
      yield* frame(10)
      yield* frame(10.06)
      yield* frame(10.11)
      expect(accepted).toBe(1)
    }))
  }
})

describe('independent clicks', () => {
  it.effect('preserves queued clicks across zero and multiple ticks', () => Effect.gen(function* () {
    const service = yield* makeInputService()
    const fixedStep = yield* makeFixedStepFrameLoop()
    const state = createHostFrameState()
    const queue = createHostInputState().nativeInputQueue
    let accepted = 0
    yield* service.dispatch({ kind: 'pointerlockchange', locked: true })
    for (let i = 0; i < 2; i++) {
      queue.set(enqueueNativeMouseButton(queue.get(), 2))
      yield* service.dispatch({ kind: 'mousedown', button: 'MouseRight', target: 'window', landing: 'lock-target' })
      yield* service.dispatch({ kind: 'mouseup', button: 'MouseRight', target: 'window' })
    }
    const frame = (at: number) => runHostFrame({
      input: service,
      fixedStep,
      nativeInputQueue: queue,
      previousFrameSecs: state.previousFrameSecs,
      firstFrameSecs: 0.016,
      clampDelta: (raw) => DeltaTimeSecs(Math.min(Math.max(raw, 0.001), 0.05)),
      look: () => undefined,
      presents: () => true,
      present: () => Effect.void,
      tick: ({ input }, frameQueue) => Effect.gen(function* () {
        const native = consumeNativeInput(frameQueue!.get(), 'use')
        frameQueue!.set(native.state)
        const edge = yield* service.wasActionJustTriggered('use', input)
        if (native.triggered || edge) accepted++
        return 'continue' as const
      }),
    }, MonotonicTimeSecs(at))
    yield* frame(10)
    expect(accepted).toBe(0)
    yield* frame(10.11)
    yield* frame(10.16)
    expect(accepted).toBe(2)
  }))
})
