/* oxlint-disable curly, func-names, max-statements, no-magic-numbers, no-undefined, no-use-before-define, sort-imports, sort-keys -- Test fixtures favor direct state assertions over production-style decomposition. */
import { describe, expect, it } from '@effect/vitest'
import { Deferred, Effect, Option } from 'effect'
import type { MonotonicTimeSecs } from '@nerima-games/mc-kernel'
import {
  makeBrowserPreview,
  type BrowserFrameScheduler,
  type BrowserPreviewRuntime,
} from '../apps/web/browser-preview'

const matchResult = <A, E>(effect: Effect.Effect<A, E>) =>
  Effect.match(effect, {
    onFailure: (left) => ({ _tag: 'Left' as const, left }),
    onSuccess: (right) => ({ _tag: 'Right' as const, right }),
  })

const fakeDom = () => {
  const children: Array<unknown> = []
  const rawCanvas = {
    parentNode: undefined as unknown,
    remove() {
      const index = children.indexOf(canvas)
      if (index >= 0) children.splice(index, 1)
      rawCanvas.parentNode = undefined
    },
  }
  const canvas = rawCanvas as unknown as HTMLCanvasElement
  const container = {
    appendChild(child: HTMLCanvasElement) {
      children.push(child)
      ;(child as unknown as { parentNode: unknown }).parentNode = container
      return child
    },
  } as unknown as HTMLElement
  return { canvas, container, children }
}

const fakeScheduler = () => {
  let nextId = 0
  const callbacks = new Map<number, FrameRequestCallback>()
  const cancelled: Array<number> = []
  const scheduler: BrowserFrameScheduler = {
    request(callback) {
      const id = ++nextId
      callbacks.set(id, callback)
      return id
    },
    cancel(id) {
      cancelled.push(id)
      callbacks.delete(id)
    },
  }
  const runNext = (timestamp: number) => {
    const next = callbacks.entries().next().value as [number, FrameRequestCallback] | undefined
    if (next === undefined) return
    callbacks.delete(next[0])
    next[1](timestamp)
  }
  return { scheduler, callbacks, cancelled, runNext }
}

describe('browser preview', () => {
  it('waits for asynchronous cleanup before removing the canvas', async () => {
    const dom = fakeDom()
    let finish = (): void => {}
    const pending = new Promise<void>((resolve) => { finish = resolve })
    const calls: Array<string> = []
    const preview = await Effect.runPromise(makeBrowserPreview({
      container: dom.container,
      createCanvas: () => dom.canvas,
      scheduler: fakeScheduler().scheduler,
      startRuntime: (surface) => Effect.sync(() => {
        surface.onCleanup(() => { calls.push('last') })
        surface.onCleanup(() => pending)
        return { stop: Effect.void }
      }),
    }))
    const handle = await Effect.runPromise(preview.start)
    const stopping = Effect.runPromise(handle.stop)
    await Promise.resolve()
    expect(calls).toEqual([])
    expect(dom.children).toHaveLength(1)
    finish()
    await stopping
    expect(calls).toEqual(['last'])
    expect(dom.children).toHaveLength(0)
  })

  it.effect('finishes a yielded frame synchronously when requested', () =>
    Effect.gen(function* () {
      const dom = fakeDom()
      const animation = fakeScheduler()
      const changes: Array<string> = []
      const preview = yield* makeBrowserPreview({
        container: dom.container,
        canvas: dom.canvas,
        scheduler: animation.scheduler,
        startRuntime: () => Effect.succeed({
          frame: () => Effect.gen(function* () {
            changes.push('started')
            yield* Effect.yieldNow
            changes.push('finished')
          }),
          stop: Effect.void,
        }),
      })
      const handle = yield* preview.start
      animation.runNext(100)
      expect(changes).toEqual(['started'])
      handle.finishFrame()
      expect(changes).toEqual(['started', 'finished'])
      yield* handle.stop
    }),
  )

  it.effect('owns one canvas/runtime and restarts as a fresh generation', () =>
    Effect.gen(function* () {
      const dom = fakeDom()
      const frames: Array<number> = []
      let starts = 0
      let stops = 0
      let listenerCleanup = 0
      const animation = fakeScheduler()
      const preview = yield* makeBrowserPreview({
        container: dom.container,
        createCanvas: () => dom.canvas,
        scheduler: animation.scheduler,
        startRuntime: (surface) => Effect.sync(() => {
          starts += 1
          surface.onCleanup(() => { listenerCleanup += 1 })
          return {
            frame: (nowSecs) => Effect.sync(() => { frames.push(nowSecs) }),
            stop: Effect.sync(() => { stops += 1 }),
          } satisfies BrowserPreviewRuntime
        }),
      })

      const first = yield* preview.start
      const current = yield* preview.current
      expect(Option.isSome(current) && current.value === first).toBe(true)
      const duplicate = yield* preview.start
      expect(duplicate).toBe(first)
      expect(starts).toBe(1)
      expect(dom.children).toHaveLength(1)

      animation.runNext(100)
      yield* Effect.yieldNow
      animation.runNext(116)
      yield* Effect.yieldNow
      animation.runNext(1_000)
      yield* Effect.yieldNow
      // One frame per animation frame, given its timestamp in seconds.
      expect(frames).toStrictEqual([0.1, 0.116, 1])

      const second = yield* preview.restart
      expect(second).not.toBe(first)
      expect(starts).toBe(2)
      expect(stops).toBe(1)
      expect(listenerCleanup).toBe(1)
      expect(dom.children).toHaveLength(1)

      yield* preview.stop
      yield* preview.stop
      expect(stops).toBe(2)
      expect(listenerCleanup).toBe(2)
      expect(dom.children).toHaveLength(0)
      expect(animation.callbacks.size).toBe(0)
      expect(animation.cancelled.length).toBeGreaterThanOrEqual(2)
    }),
  )

  it.effect('serializes asynchronous frames instead of overlapping RAF work', () =>
    Effect.gen(function* () {
      const dom = fakeDom()
      const animation = fakeScheduler()
      const attributes = new Map<string, string>()
      Object.assign(dom.container, { ownerDocument: { body: { setAttribute: (name: string, value: string) => { attributes.set(name, value) } } } })
      const firstFrame = yield* Deferred.make<void>()
      const frames: Array<MonotonicTimeSecs> = []
      const preview = yield* makeBrowserPreview({
        container: dom.container,
        createCanvas: () => dom.canvas,
        scheduler: animation.scheduler,
        startRuntime: () => Effect.succeed({
          frame: (nowSecs) => Effect.gen(function* () {
            frames.push(nowSecs)
            if (frames.length === 1) yield* Deferred.await(firstFrame)
          }),
          stop: Effect.void,
        }),
      })

      yield* preview.start
      expect(attributes.get('data-skipped-frames')).toBe('0')
      animation.runNext(100)
      yield* Effect.yieldNow
      // The first frame is still running, so the animation frames at 150 and
      // 200 are skipped rather than queued; the loop keeps requesting frames.
      animation.runNext(150)
      yield* Effect.yieldNow
      expect(frames).toStrictEqual([0.1])
      expect(attributes.get('data-skipped-frames')).toBe('1')
      expect(animation.callbacks.size).toBe(1)

      animation.runNext(200)
      yield* Effect.yieldNow
      expect(frames).toStrictEqual([0.1])
      expect(attributes.get('data-skipped-frames')).toBe('2')
      yield* Deferred.succeed(firstFrame, undefined)
      yield* Effect.yieldNow
      expect(animation.callbacks.size).toBe(1)
      animation.runNext(250)
      yield* Effect.yieldNow
      // The next frame takes its own timestamp; the runtime's delta covers the skipped time.
      expect(frames).toStrictEqual([0.1, 0.25])
      yield* preview.stop
    }),
  )

  it.effect('captures the frame handler once for the RAF loop', () =>
    Effect.gen(function* () {
      const dom = fakeDom()
      const animation = fakeScheduler()
      const frames: Array<MonotonicTimeSecs> = []
      let frameReads = 0
      const preview = yield* makeBrowserPreview({
        container: dom.container,
        createCanvas: () => dom.canvas,
        scheduler: animation.scheduler,
        startRuntime: () => Effect.succeed({
          get frame() {
            frameReads += 1
            return (nowSecs: MonotonicTimeSecs) => Effect.sync(() => { frames.push(nowSecs) })
          },
          stop: Effect.void,
        } satisfies BrowserPreviewRuntime),
      })

      yield* preview.start
      animation.runNext(100)
      yield* Effect.yieldNow
      animation.runNext(150)
      yield* Effect.yieldNow

      expect(frames).toStrictEqual([0.1, 0.15])
      expect(frameReads).toBe(1)
      yield* preview.stop
    }),
  )

  it.effect('interrupts an active frame before releasing runtime resources', () =>
    Effect.gen(function* () {
      const dom = fakeDom()
      const animation = fakeScheduler()
      const neverFinish = yield* Deferred.make<void>()
      const events: Array<string> = []
      const preview = yield* makeBrowserPreview({
        container: dom.container,
        createCanvas: () => dom.canvas,
        scheduler: animation.scheduler,
        startRuntime: () => Effect.succeed({
          frame: () => Effect.acquireUseRelease(
            Effect.sync(() => { events.push('frame:start') }),
            () => Deferred.await(neverFinish),
            () => Effect.sync(() => { events.push('frame:release') }),
          ),
          stop: Effect.sync(() => { events.push('runtime:stop') }),
        }),
      })

      const handle = yield* preview.start
      animation.runNext(100)
      yield* Effect.yieldNow
      yield* handle.stop
      expect(events).toStrictEqual(['frame:start', 'frame:release', 'runtime:stop'])
      expect(animation.callbacks.size).toBe(0)
    }),
  )

  it.effect('rolls back owned resources when startup fails', () =>
    Effect.gen(function* () {
      const dom = fakeDom()
      let cleaned = 0
      const preview = yield* makeBrowserPreview({
        container: dom.container,
        createCanvas: () => dom.canvas,
        scheduler: fakeScheduler().scheduler,
        startRuntime: (surface) => Effect.gen(function* () {
          surface.onCleanup(() => { cleaned += 1 })
          return yield* Effect.fail('webgl-unavailable')
        }),
      })

      const result = yield* matchResult(preview.start)
      expect(result._tag === 'Left').toBe(true)
      if (result._tag === 'Right') return
      expect(result.left).toMatchObject({ cause: 'webgl-unavailable', rollbackFailures: [] })
      expect(cleaned).toBe(1)
      expect(dom.children).toHaveLength(0)
      expect(Option.isNone(yield* preview.current)).toBe(true)
    }),
  )

  it.effect('stops on an external abort and preserves a caller-owned canvas', () =>
    Effect.gen(function* () {
      const dom = fakeDom()
      dom.container.appendChild(dom.canvas)
      const external = new AbortController()
      let stops = 0
      const preview = yield* makeBrowserPreview({
        container: dom.container,
        canvas: dom.canvas,
        signal: external.signal,
        scheduler: fakeScheduler().scheduler,
        startRuntime: () => Effect.succeed({
          stop: Effect.sync(() => { stops += 1 }),
        }),
      })

      const handle = yield* preview.start
      external.abort()
      yield* Effect.yieldNow
      yield* Effect.yieldNow
      expect(stops).toBe(1)
      expect(yield* handle.isRunning).toBe(false)
      expect(dom.children).toStrictEqual([dom.canvas])
      expect(Option.isNone(yield* preview.current)).toBe(true)
    }),
  )

  it.effect('uses the real browser scheduler when none is injected', () =>
    Effect.gen(function* () {
      const dom = fakeDom()
      const requested: Array<number> = []
      const cancelled: Array<number> = []
      let nextId = 0
      const fakeWindow = {
        requestAnimationFrame: () => {
          nextId += 1
          requested.push(nextId)
          return nextId
        },
        cancelAnimationFrame: (id: number) => { cancelled.push(id) },
      }
      const originalWindow = (globalThis as { window?: unknown }).window
      ;(globalThis as { window?: unknown }).window = fakeWindow
      try {
        const preview = yield* makeBrowserPreview({
          container: dom.container,
          createCanvas: () => dom.canvas,
          startRuntime: () => Effect.succeed({
            frame: () => Effect.void,
            stop: Effect.void,
          }),
        })
        yield* preview.start
        expect(requested).toStrictEqual([1])
        yield* preview.stop
        expect(cancelled).toStrictEqual([1])
      } finally {
        ;(globalThis as { window?: unknown }).window = originalWindow
      }
    }),
  )

  it.effect('fails fast when the signal is already aborted before start', () =>
    Effect.gen(function* () {
      const dom = fakeDom()
      const controller = new AbortController()
      controller.abort('reason-x')
      const preview = yield* makeBrowserPreview({
        container: dom.container,
        createCanvas: () => dom.canvas,
        signal: controller.signal,
        scheduler: fakeScheduler().scheduler,
        startRuntime: () => Effect.succeed({ stop: Effect.void }),
      })

      const result = yield* matchResult(preview.start)
      expect(result._tag === 'Left').toBe(true)
      if (result._tag === 'Right') return
      expect(result.left).toMatchObject({ cause: 'reason-x', rollbackFailures: [] })
      expect(dom.children).toHaveLength(0)
    }),
  )

  it.effect('reports accumulated rollback failures when the runtime fails to stop', () =>
    Effect.gen(function* () {
      const dom = fakeDom()
      const preview = yield* makeBrowserPreview({
        container: dom.container,
        createCanvas: () => dom.canvas,
        scheduler: fakeScheduler().scheduler,
        startRuntime: () => Effect.succeed({
          stop: Effect.fail('runtime-stop-boom'),
        }),
      })

      yield* preview.start
      const result = yield* matchResult(preview.stop)
      expect(result._tag === 'Left').toBe(true)
      if (result._tag === 'Right') return
      expect(result.left).toMatchObject({
        _tag: 'BrowserPreviewStopError',
        failures: ['runtime-stop-boom'],
      })
    }),
  )

  it.effect('stops the generation when a frame effect fails', () =>
    Effect.gen(function* () {
      const dom = fakeDom()
      const animation = fakeScheduler()
      const preview = yield* makeBrowserPreview({
        container: dom.container,
        createCanvas: () => dom.canvas,
        scheduler: animation.scheduler,
        startRuntime: () => Effect.succeed({
          frame: () => Effect.fail('frame-boom'),
          stop: Effect.void,
        }),
      })

      const handle = yield* preview.start
      animation.runNext(100)
      yield* Effect.yieldNow
      yield* Effect.yieldNow
      expect(yield* handle.isRunning).toBe(false)
      expect(Option.isNone(yield* preview.current)).toBe(true)
    }),
  )

  it.effect('creates its own canvas via document.createElement when no factory is given', () =>
    Effect.gen(function* () {
      const dom = fakeDom()
      const created: Array<string> = []
      const rawCanvas = {
        parentNode: undefined as unknown,
        remove() {
          rawCanvas.parentNode = undefined
        },
      }
      const fakeCanvas = rawCanvas as unknown as HTMLCanvasElement
      const fakeDocument = {
        createElement: (tag: string) => {
          created.push(tag)
          return fakeCanvas
        },
      }
      const originalDocument = (globalThis as { document?: unknown }).document
      ;(globalThis as { document?: unknown }).document = fakeDocument
      try {
        const preview = yield* makeBrowserPreview({
          container: dom.container,
          scheduler: fakeScheduler().scheduler,
          startRuntime: () => Effect.succeed({ stop: Effect.void }),
        })
        const handle = yield* preview.start
        expect(created).toStrictEqual(['canvas'])
        expect(handle.canvas).toBe(fakeCanvas)
      } finally {
        ;(globalThis as { document?: unknown }).document = originalDocument
      }
    }),
  )

  it.effect('captures a cleanup that throws into rollback failures', () =>
    Effect.gen(function* () {
      const dom = fakeDom()
      const boom = new Error('cleanup-boom')
      const preview = yield* makeBrowserPreview({
        container: dom.container,
        createCanvas: () => dom.canvas,
        scheduler: fakeScheduler().scheduler,
        startRuntime: (surface) => Effect.sync(() => {
          surface.onCleanup(() => { throw boom })
          return { stop: Effect.void }
        }),
      })

      yield* preview.start
      const result = yield* matchResult(preview.stop)
      expect(result._tag === 'Left').toBe(true)
      if (result._tag === 'Right') return
      expect(result.left).toMatchObject({ _tag: 'BrowserPreviewStopError', failures: [boom] })
    }),
  )

  it.effect('is idempotent when the same handle.stop is awaited twice directly', () =>
    Effect.gen(function* () {
      const dom = fakeDom()
      let stops = 0
      const preview = yield* makeBrowserPreview({
        container: dom.container,
        createCanvas: () => dom.canvas,
        scheduler: fakeScheduler().scheduler,
        startRuntime: () => Effect.succeed({
          stop: Effect.sync(() => { stops += 1 }),
        }),
      })

      const handle = yield* preview.start
      yield* handle.stop
      yield* handle.stop
      expect(stops).toBe(1)
    }),
  )

  it.effect('ignores a frame callback that fires after stop (RAF/cancel race)', () =>
    Effect.gen(function* () {
      const dom = fakeDom()
      const captured: { callback: FrameRequestCallback | undefined } = { callback: undefined }
      const cancelled: Array<number> = []
      const scheduler: BrowserFrameScheduler = {
        request: (callback) => {
          captured.callback = callback
          return 1
        },
        cancel: (id) => { cancelled.push(id) },
      }
      const frames: Array<MonotonicTimeSecs> = []
      const preview = yield* makeBrowserPreview({
        container: dom.container,
        createCanvas: () => dom.canvas,
        scheduler,
        startRuntime: () => Effect.succeed({
          frame: (nowSecs) => Effect.sync(() => { frames.push(nowSecs) }),
          stop: Effect.void,
        }),
      })

      yield* preview.start
      yield* preview.stop
      expect(cancelled).toStrictEqual([1])
      const stale = captured.callback
      if (stale === undefined) throw new Error('scheduler never requested a frame')
      stale(999)
      expect(frames).toStrictEqual([])
    }),
  )
})
