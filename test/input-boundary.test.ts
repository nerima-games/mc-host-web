import { describe, expect, it } from '@effect/vitest'
import { DeltaTimeSecs, MonotonicTimeSecs } from '@nerima-games/mc-kernel'
import { makeInputService } from '@nerima-games/mc-render'
import { Effect } from 'effect'

import { createHostFrameState } from '../apps/web/entrypoints/host-frame'
import { createHostInputState } from '../apps/web/entrypoints/host-input'
import { clearHostPauseInput } from '../apps/web/entrypoints/host-pause'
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
        input: { snapshot: () => Effect.runSync(service.snapshot), endFrame: service.endFrame },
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
      input: { snapshot: () => Effect.runSync(service.snapshot), endFrame: service.endFrame },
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
        input: { snapshot: () => Effect.runSync(service.snapshot), endFrame: service.endFrame },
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
      input: { snapshot: () => Effect.runSync(service.snapshot), endFrame: service.endFrame },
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

const boundaryFixture = Effect.gen(function* () {
  const service = yield* makeInputService()
  const fixedStep = yield* makeFixedStepFrameLoop()
  const state = createHostFrameState()
  const owner = createHostInputState()
  const readings: Array<{ edge: boolean; held: boolean; native: boolean }> = []
  const frame = (at: number) => runHostFrame({
    input: { snapshot: () => Effect.runSync(service.snapshot), endFrame: service.endFrame },
    fixedStep,
    nativeInputQueue: owner.nativeInputQueue,
    previousFrameSecs: state.previousFrameSecs,
    firstFrameSecs: 0.016,
    clampDelta: (raw) => DeltaTimeSecs(Math.min(Math.max(raw, 0.001), 0.05)),
    look: () => undefined,
    presents: () => true,
    present: () => Effect.void,
    tick: ({ input }, frameQueue) => Effect.gen(function* () {
      const native = consumeNativeInput(frameQueue!.get(), 'use')
      frameQueue!.set(native.state)
      readings.push({
        native: native.triggered,
        edge: yield* service.wasActionJustTriggered('use', input),
        held: yield* service.isActionActive('use', input),
      })
      return 'continue' as const
    }),
  }, MonotonicTimeSecs(at))
  return { service, owner, readings, frame }
})

describe('input state across frame boundaries', () => {
  it.effect('keeps a rebound keyboard press and release distinct from held input', () => Effect.gen(function* () {
    const { service, readings, frame } = yield* boundaryFixture
    yield* service.rebind('use', 'KeyR')
    yield* frame(10)
    yield* service.dispatch({ kind: 'keydown', code: 'KeyR', target: 'window' })
    yield* frame(10.06)
    yield* frame(10.11)
    yield* service.dispatch({ kind: 'keyup', code: 'KeyR', target: 'window' })
    yield* frame(10.16)
    expect(readings.map(({ edge, held }) => ({ edge, held }))).toEqual([
      { edge: true, held: true },
      { edge: false, held: true },
      { edge: false, held: false },
    ])
  }))

  it.effect('keeps mouse held without repeating its edge and releases it', () => Effect.gen(function* () {
    const { service, owner, readings, frame } = yield* boundaryFixture
    yield* service.dispatch({ kind: 'pointerlockchange', locked: true })
    yield* frame(10)
    owner.nativeInputQueue.set(enqueueNativeMouseButton(owner.nativeInputQueue.get(), 2))
    yield* service.dispatch({ kind: 'mousedown', button: 'MouseRight', target: 'window', landing: 'lock-target' })
    yield* frame(10.06)
    yield* frame(10.11)
    yield* service.dispatch({ kind: 'mouseup', button: 'MouseRight', target: 'window' })
    yield* frame(10.16)
    expect(readings).toEqual([
      { native: true, edge: true, held: true },
      { native: false, edge: false, held: true },
      { native: false, edge: false, held: false },
    ])
  }))

  for (const reason of ['blur', 'pointerlockchange', 'pause'] as const) {
    it.effect(`clears held input after ${reason}`, () => Effect.gen(function* () {
      const { service, owner, readings, frame } = yield* boundaryFixture
      yield* service.dispatch({ kind: 'pointerlockchange', locked: true })
      yield* frame(10)
      owner.nativeInputQueue.set(enqueueNativeMouseButton(owner.nativeInputQueue.get(), 2))
      yield* service.dispatch({ kind: 'mousedown', button: 'MouseRight', target: 'window', landing: 'lock-target' })
      yield* frame(10.06)
      if (reason === 'pause') {
        clearHostPauseInput(service, { inputCleared: Effect.void }, owner.nativeInputQueue, owner.touchLook)
      } else if (reason === 'blur') {
        yield* service.dispatch({ kind: 'blur' })
      } else {
        yield* service.dispatch({ kind: 'pointerlockchange', locked: false })
      }
      yield* frame(10.11)
      expect(readings[0]).toEqual({ native: true, edge: true, held: true })
      expect(readings[1]).toEqual({ native: false, edge: false, held: false })
    }))
  }
})
