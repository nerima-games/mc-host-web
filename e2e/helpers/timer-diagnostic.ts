import type { Page } from '@playwright/test'

export const installTimerDiagnostic = async (page: Page): Promise<void> => {
  await page.addInitScript(() => {
    type Item = { kind: string; scheduled: number; fired?: number; delay: number | null; due?: number; callback?: number; rafTimestamp?: number; framesBefore?: string | null; visibility?: string; focus?: boolean; cancelled?: boolean }
    const events: Item[] = []
    let overflow = 0
    const put = (item: Item): void => { if (events.length < 100_000) events.push(item); else overflow++ }
    const nativeTimeout = window.setTimeout
    const nativeClear = window.clearTimeout
    const timers = new Map<number, Item>()
    window.setTimeout = ((callback: TimerHandler, delay?: number, ...args: unknown[]): number => {
      const item: Item = { kind: 'timeout', scheduled: performance.now(), delay: typeof delay === 'number' ? Math.max(0, delay) : delay === undefined ? 0 : null }
      if (item.delay !== null && Number.isFinite(item.delay)) item.due = item.scheduled + item.delay
      put(item)
      if (typeof callback !== 'function') {
        item.kind = 'timeout-unobserved'
        return nativeTimeout(callback, delay, ...args)
      }
      const id = nativeTimeout(function (this: Window, ...values: unknown[]) {
        item.fired = performance.now()
        timers.delete(id)
        return callback.apply(this, values)
      }, delay, ...args)
      timers.set(id, item)
      return id
    }) as typeof window.setTimeout
    window.clearTimeout = ((id?: number): void => {
      if (id !== undefined) { const item = timers.get(id); if (item !== undefined) item.cancelled = true; timers.delete(id) }
      nativeClear(id)
    }) as typeof window.clearTimeout
    const nativeRaf = window.requestAnimationFrame
    const nativeCancelRaf = window.cancelAnimationFrame
    const rafs = new Map<number, Item>()
    const callbacks = new WeakMap<FrameRequestCallback, number>()
    let nextCallback = 0
    window.requestAnimationFrame = ((callback: FrameRequestCallback): number => {
      let id = callbacks.get(callback)
      if (id === undefined) { id = ++nextCallback; callbacks.set(callback, id) }
      const item: Item = { kind: 'raf', scheduled: performance.now(), delay: null, callback: id }
      put(item)
      const request = nativeRaf((timestamp) => {
        rafs.delete(request)
        item.fired = performance.now()
        item.rafTimestamp = timestamp
        item.framesBefore = document.body?.getAttribute('data-frames') ?? null
        item.visibility = document.visibilityState
        item.focus = document.hasFocus()
        callback(timestamp)
      })
      rafs.set(request, item)
      return request
    }) as typeof window.requestAnimationFrame
    window.cancelAnimationFrame = ((id: number): void => {
      const item = rafs.get(id)
      if (item !== undefined) item.cancelled = true
      rafs.delete(id)
      nativeCancelRaf(id)
    }) as typeof window.cancelAnimationFrame
    const NativeChannel = window.MessageChannel
    window.MessageChannel = class extends NativeChannel {
      constructor() {
        super()
        const pending1: Item[] = []
        const pending2: Item[] = []
        const wrap = (port: MessagePort, outgoing: Item[], incoming: Item[]): void => {
          const post = port.postMessage.bind(port)
          port.postMessage = ((...args: Parameters<MessagePort['postMessage']>): void => {
            const item: Item = { kind: 'message', scheduled: performance.now(), delay: 0 }
            post(...args)
            put(item)
            outgoing.push(item)
          }) as typeof port.postMessage
          port.addEventListener('message', () => { const item = incoming.shift(); if (item !== undefined) item.fired = performance.now() })
        }
        wrap(this.port1, pending2, pending1)
        wrap(this.port2, pending1, pending2)
      }
    }
    Object.assign(globalThis, { __s04TimerDiagnostic: () => ({ origin: performance.timeOrigin, now: performance.now(), events, overflow, visibility: document.visibilityState, focus: document.hasFocus(), webdriver: navigator.webdriver }) })
  })
}

export const readTimerDiagnostic = async (page: Page): Promise<unknown> => page.evaluate(() => {
  const target = globalThis as typeof globalThis & { __s04TimerDiagnostic?: () => unknown }
  return target.__s04TimerDiagnostic?.() ?? null
})
