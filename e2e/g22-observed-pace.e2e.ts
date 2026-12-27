import { appendFileSync } from 'node:fs'
import { expect, test } from '@playwright/test'
import { startGameSession } from './helpers/session'
import { travel } from './helpers/world'

type ProbeEvent = { kind: string; at: number; id?: number; mode?: string }
type Probe = { events: Array<ProbeEvent>; observed: boolean; saving: boolean; transactions: number; overflow: boolean }
const mode = process.env['SAVE_PROBE_MODE']
const observed = process.env['SAVE_PROBE_OBSERVED'] === '1'
const control = process.env['SAVE_PROBE_CONTROL'] === '1'
if (mode !== 'plain' && mode !== 'channel' && mode !== 'hold') throw new Error('Missing SAVE_PROBE_MODE')
const places = [[400, 400], [800, 0], [0, 800], [-400, -400]] as const

test('records save latency and actual frame boundaries', async ({ page }) => {
  test.setTimeout(360_000)
  await page.addInitScript(({ selected, instrumented, unwrapped }) => {
    type Entry = { kind: string; at: number; id?: number; mode?: string }
    const probe: Probe = { events: [], observed: instrumented, saving: false, transactions: 0, overflow: false }
    const record = (kind: string, extra: Partial<Entry> = {}) => {
      if (probe.events.length >= 200_000) { probe.overflow = true; return }
      probe.events.push({ kind, at: performance.now(), ...extra })
    }
    Reflect.set(window, '__saveProbe', probe)
    if (instrumented) Reflect.set(window, '__saveProbeTrace', (kind: string) => {
      if (kind === 'save-start') probe.saving = true
      if (kind === 'save-end') probe.saving = false
      record(kind)
    })
    const owners = new WeakMap<IDBTransaction, number>()
    const active = new Set<number>()
    let nextId = 0
    const transaction = IDBDatabase.prototype.transaction
    const waiting = new Map<number, { callback: FrameRequestCallback; timer: number }>()
    const request = window.requestAnimationFrame.bind(window)
    const cancel = window.cancelAnimationFrame.bind(window)
    const release = (id: number) => {
      const pending = waiting.get(id)
      if (pending === undefined) return
      waiting.delete(id)
      window.clearTimeout(pending.timer)
      record('raf', { id })
      pending.callback(performance.now())
    }
    if (!unwrapped) window.requestAnimationFrame = (callback) => {
      const id = request((timestamp) => {
        record('raf-arrived', { id })
        if (selected !== 'hold' || active.size === 0) { record('raf', { id }); callback(timestamp); return }
        const timer = window.setTimeout(() => { release(id) }, 50)
        waiting.set(id, { callback, timer })
      })
      return id
    }
    if (!unwrapped) window.cancelAnimationFrame = (id) => {
      const pending = waiting.get(id)
      if (pending !== undefined) { window.clearTimeout(pending.timer); waiting.delete(id) }
      cancel(id)
    }
    if (instrumented || selected === 'hold') IDBDatabase.prototype.transaction = function (this: IDBDatabase, ...args: Parameters<typeof transaction>) {
      const tx = Reflect.apply(transaction, this, args) as IDBTransaction
      const id = ++nextId
      owners.set(tx, id)
      active.add(id)
      probe.transactions = active.size
      if (instrumented) record('transaction-start', { id, mode: tx.mode })
      const finish = (event: Event) => {
        active.delete(id)
        probe.transactions = active.size
        if (instrumented) record('transaction-end', { id, mode: tx.mode, kind: `transaction-${event.type}` })
        if (active.size === 0) for (const pending of [...waiting.keys()]) release(pending)
      }
      tx.addEventListener('complete', finish, { once: true })
      tx.addEventListener('abort', finish, { once: true })
      return tx
    } as typeof transaction
    if (instrumented) for (const name of ['get', 'put', 'delete', 'openCursor', 'getAll'] as const) {
      const original = IDBObjectStore.prototype[name]
      if (typeof original !== 'function') continue
      Reflect.set(IDBObjectStore.prototype, name, function (this: IDBObjectStore, ...args: unknown[]) {
        const id = owners.get(this.transaction)
        if (id !== undefined) record('request', { id, mode: name })
        return Reflect.apply(original, this, args)
      })
    }
    if (selected === 'channel') {
      const timeout = window.setTimeout.bind(window)
      const cancelTimeout = window.clearTimeout.bind(window)
      let sequence = 0
      const pending = new Map<number, () => void>()
      const channel = new MessageChannel()
      channel.port1.onmessage = (event: MessageEvent<number>) => {
        const task = pending.get(event.data)
        pending.delete(event.data)
        task?.()
      }
      window.setTimeout = ((handler: TimerHandler, delay?: number, ...args: unknown[]) => {
        if (delay !== 0 || typeof handler !== 'function') return timeout(handler, delay, ...args)
        const id = --sequence
        pending.set(id, () => { Reflect.apply(handler, window, args) })
        channel.port2.postMessage(id)
        return id
      }) as typeof window.setTimeout
      window.clearTimeout = ((id?: number) => {
        if (id !== undefined && id < 0) { pending.delete(id); return }
        cancelTimeout(id)
      }) as typeof window.clearTimeout
    }
  }, { selected: mode, instrumented: observed, unwrapped: control })
  await startGameSession(page)
  await page.waitForFunction(() => document.body.dataset['mcComposeBoot'] === 'running', undefined, { timeout: 120_000 })
  if (observed) await page.waitForFunction(() => (Reflect.get(window, '__saveProbe') as Probe).events.some((event) => event.kind === 'frame-end'))
  const save = (label: string) => page.evaluate(async (name) => {
    const probe = Reflect.get(window, '__saveProbe') as Probe
    const qa = Reflect.get(window, '__NERIMA_GAMES_QA__') as { dispatch: (namespace: string, operation: string, value: unknown) => Promise<{ _tag: string }> }
    const start = performance.now()
    const runningAtRequest = probe.observed ? probe.saving : null
    const activeAtRequest = probe.transactions
    const outcome = (await qa.dispatch('persistence', 'flush', null))._tag
    const end = performance.now()
    await new Promise((resolve) => { window.setTimeout(resolve, 500) })
    return { name, start, end, outcome, runningAtRequest, activeAtRequest, overflow: probe.overflow, events: probe.events.filter((event) => event.at >= start - 1000 && event.at <= end + 500) }
  }, label)
  const measurements = [await save('first')]
  await page.waitForTimeout(10_000)
  for (const [x, z] of places) {
    await travel(page, { x, z })
    await page.waitForTimeout(3_000)
    measurements.push(await save(`${String(x)},${String(z)}`))
    await page.waitForFunction(() => {
      const probe = Reflect.get(window, '__saveProbe') as Probe
      return !probe.saving && probe.transactions === 0
    }, undefined, { timeout: 30_000 })
    measurements.push(await save(`idle:${String(x)},${String(z)}`))
  }
  for (const result of measurements) {
    expect(result.outcome).toBe('Success')
    expect(result.overflow).toBe(false)
    if (!control) {
      expect(result.events.some((event) => event.kind === 'raf' && event.at < result.start)).toBe(true)
      expect(result.events.some((event) => event.kind === 'raf' && event.at > result.end)).toBe(true)
    }
    if (observed) expect(result.events.some((event) => event.kind === 'frame-start')).toBe(true)
    appendFileSync('observed-pace.jsonl', `${JSON.stringify({ mode, observed, control, arm: process.env['SAVE_PROBE_ARM'], round: process.env['SAVE_PROBE_ROUND'], runner: process.env['SAVE_PROBE_RUNNER'], ...result })}\n`)
  }
})
