import { writeFile } from 'node:fs/promises'
import { expect, test } from '@playwright/test'
import { startGameSession } from './helpers/session'

test('frame scheduler uses the selected asynchronous dispatch and cleans up', async ({ page }, testInfo) => {
  const mode = process.env['S04_MODE']
  if (mode !== 'A' && mode !== 'B') throw new Error('preflight requires A or B')
  await page.addInitScript((value) => {
    sessionStorage.setItem('s04-scheduler-mode', value)
    sessionStorage.setItem('s04-scheduler-probe', '1')
  }, mode)
  await startGameSession(page)
  await page.waitForFunction(() => Boolean((window as any).__s04SchedulerProbe?.fiber && (window as any).__s04SchedulerProbe.fiberDispatches() > 0))
  const result = await page.evaluate(async () => {
    const w = window as any
    const probe = w.__s04SchedulerProbe
    const scheduler = probe.scheduler
    const originalTimer = window.setTimeout
    let timers = 0
    window.setTimeout = ((...args: Parameters<typeof setTimeout>) => { timers++; return originalTimer(...args) }) as typeof setTimeout
    let cancelled = 0
    let executed = 0
    const cancel = scheduler.setImmediate(() => { cancelled++ })
    cancel()
    let synchronous = true
    let wasAsync = false
    scheduler.setImmediate(() => { executed++; wasAsync = !synchronous })
    synchronous = false
    const order: number[] = []
    const dispatcher = scheduler.makeDispatcher()
    dispatcher.scheduleTask(() => order.push(2), 2)
    dispatcher.scheduleTask(() => order.push(1), 1)
    dispatcher.scheduleTask(() => order.push(3), 2)
    const dispatchTimers = timers
    await new Promise<void>((resolve) => originalTimer(resolve, 100))
    window.setTimeout = originalTimer
    const dispatch = { mode: probe.mode, fiber: probe.fiber, fiberDispatches: probe.fiberDispatches(), async: wasAsync, cancelled, executed, order, timers: dispatchTimers, posted: probe.posted(), fired: probe.fired(), hasSetImmediate: 'setImmediate' in globalThis, executionMode: scheduler.executionMode }
    const fakeFiber = { currentOpCount: 2048, cache: { maxOpsBeforeYield: 2048 } }
    const fakeBelow = { currentOpCount: 2047, cache: { maxOpsBeforeYield: 2048 } }
    const budget = { at: scheduler.shouldYield(fakeFiber), below: scheduler.shouldYield(fakeBelow) }
    const { makeBrowserPreview, Effect } = w.__s04PreviewTest
    const lifecycle = []
    for (const action of ['stop', 'abort']) {
      let callback: FrameRequestCallback | undefined
      const controller = new AbortController()
      const container = document.createElement('div')
      document.body.appendChild(container)
      const preview = await Effect.runPromise(makeBrowserPreview({
        container,
        signal: controller.signal,
        scheduler: { request: (f: FrameRequestCallback) => { callback = f; return 1 }, cancel: () => { callback = undefined } },
        startRuntime: () => Effect.succeed({ frame: () => Effect.never, stop: Effect.void }),
      }))
      const handle = await Effect.runPromise(preview.start)
      const item = w.__s04SchedulerProbe
      callback?.(1)
      if (action === 'stop') await Effect.runPromise(handle.stop)
      else { controller.abort(); await new Promise<void>((resolve) => originalTimer(resolve, 100)) }
      lifecycle.push({ action, stopped: !(await Effect.runPromise(handle.isRunning)), pending: item.pending(), closed: item.closed(), cancelledAnimation: callback === undefined })
      container.remove()
    }
    return { dispatch, budget, lifecycle, browser: navigator.userAgent }
  })
  await writeFile(`diagnostic-results/preflight-${mode}.json`, JSON.stringify(result))
  await testInfo.attach(`scheduler-preflight-${mode}`, { body: JSON.stringify(result), contentType: 'application/json' })
  expect(result.dispatch.fiber).toBe(true)
  expect(result.dispatch.fiberDispatches).toBeGreaterThan(0)
  expect(result.dispatch.executionMode).toBe('async')
  expect(result.dispatch.async).toBe(true)
  expect(result.dispatch.cancelled).toBe(0)
  expect(result.dispatch.executed).toBe(1)
  expect(result.dispatch.order).toEqual([1, 2, 3])
  expect(result.budget).toEqual({ at: true, below: false })
  if (mode === 'A') {
    expect(result.dispatch.hasSetImmediate).toBe(false)
    expect(result.dispatch.timers).toBeGreaterThan(0)
    expect(result.dispatch.posted).toBe(0)
  } else {
    expect(result.dispatch.timers).toBe(0)
    expect(result.dispatch.posted).toBeGreaterThan(0)
    expect(result.dispatch.fired).toBeGreaterThan(0)
  }
  for (const entry of result.lifecycle) {
    expect(entry.stopped).toBe(true)
    expect(entry.cancelledAnimation).toBe(true)
    expect(entry.pending).toBe(0)
    expect(entry.closed).toBe(mode === 'B')
  }
})
