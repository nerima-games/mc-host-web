import { test, type BrowserContext, type Page } from '@playwright/test'
import { chooseGraphics } from './helpers/graphics'
import { callQa } from './helpers/qa'
import { startGameSession } from './helpers/session'
import { travel } from './helpers/world'

type Span = readonly [start: number, end: number]
type Recorded = {
  hold: boolean
  channel: boolean
  readonly frames: Array<Span>
  readonly slices: Array<readonly [asked: number, start: number, end: number]>
  readonly transactions: Array<{ readonly mode: string; readonly start: number; end: number; puts: number; outcome: string }>
  release: () => void
}

const say = (label: string, value: unknown): void => {
  console.log(`CAUSE ${test.info().project.name} ${label} ${JSON.stringify(value)}`)
}
const running = (page: Page) => page.waitForFunction(() => document.body.dataset['mcComposeBoot'] === 'running', undefined, { timeout: 120_000 })

const record = (page: Page): Promise<unknown> => page.addInitScript(() => {
  const held = new Map<number, FrameRequestCallback>()
  const recorded: Recorded = {
    hold: false, channel: false, frames: [], slices: [], transactions: [],
    release: () => {
      recorded.hold = false
      const waiting = [...held.values()]
      held.clear()
      for (const callback of waiting) window.requestAnimationFrame(callback)
    },
  }
  Reflect.set(window, '__recorded', recorded)

  const request = window.requestAnimationFrame.bind(window)
  const cancel = window.cancelAnimationFrame.bind(window)
  window.requestAnimationFrame = (callback) => {
    const id = request((time) => {
      if (recorded.hold) { held.set(id, callback); return }
      const start = performance.now()
      try { callback(time) } finally { recorded.frames.push([start, performance.now()]) }
    })
    return id
  }
  window.cancelAnimationFrame = (id) => { held.delete(id); cancel(id) }

  const timeout = window.setTimeout
  const queue: Array<() => void> = []
  const channel = new MessageChannel()
  channel.port1.onmessage = () => { queue.shift()?.() }
  window.setTimeout = ((handler: TimerHandler, delay?: number, ...rest: unknown[]) => {
    if (delay !== 0 || typeof handler !== 'function') return Reflect.apply(timeout, window, [handler, delay, ...rest]) as number
    const asked = performance.now()
    const run = () => {
      const start = performance.now()
      try { Reflect.apply(handler, window, rest) } finally { recorded.slices.push([asked, start, performance.now()]) }
    }
    if (!recorded.channel) return timeout(run, 0)
    queue.push(run)
    channel.port2.postMessage(null)
    return 0
  }) as typeof window.setTimeout

  const open = IDBDatabase.prototype.transaction
  const owners = new WeakMap<IDBTransaction, Recorded['transactions'][number]>()
  IDBDatabase.prototype.transaction = function (this: IDBDatabase, ...input: Parameters<typeof open>) {
    const transaction = Reflect.apply(open, this, input) as IDBTransaction
    const entry = { mode: transaction.mode, start: performance.now(), end: Number.NaN, puts: 0, outcome: 'open' }
    owners.set(transaction, entry)
    recorded.transactions.push(entry)
    for (const outcome of ['complete', 'abort']) {
      transaction.addEventListener(outcome, () => { entry.end = performance.now(); entry.outcome = outcome })
    }
    return transaction
  } as typeof open
  const put = IDBObjectStore.prototype.put
  IDBObjectStore.prototype.put = function (this: IDBObjectStore, ...input: Parameters<typeof put>) {
    const entry = owners.get(this.transaction)
    if (entry !== undefined) entry.puts += 1
    return Reflect.apply(put, this, input) as IDBRequest<IDBValidKey>
  } as typeof put
})

/** Flushes (or waits, for a baseline) and splits the elapsed time by what ran in it. */
const measure = (page: Page, input: { readonly flush: boolean; readonly hold?: boolean; readonly channel?: boolean }) => page.evaluate(async ({ flush, hold, channel }) => {
  const recorded = Reflect.get(window, '__recorded') as Recorded
  const qa = Reflect.get(window, '__NERIMA_GAMES_QA__') as { dispatch: (namespace: string, operation: string, value: unknown) => Promise<{ _tag: string }> }
  const quality = () => document.querySelector('#game-canvas')?.getAttribute('data-render-quality') ?? null
  const before = quality()
  recorded.hold = hold === true
  recorded.channel = channel === true
  const from = performance.now()
  const finished = flush
    ? qa.dispatch('persistence', 'flush', null).then(({ _tag }) => _tag)
    : new Promise<string>((resolve) => { window.setTimeout(() => { resolve('waited') }, 3000) })
  const outcome = await Promise.race([finished, new Promise<string>((resolve) => { window.setTimeout(() => { resolve('still running') }, 90_000) })])
  const to = performance.now()
  recorded.channel = false
  if (recorded.hold) recorded.release()

  const clip = (spans: ReadonlyArray<Span>): Array<Span> => spans
    .map(([start, end]): Span => [Math.max(start, from), Math.min(Number.isNaN(end) ? to : end, to)])
    .filter(([start, end]) => end > start || (start >= from && start < to && end === start))
  const total = (spans: ReadonlyArray<Span>) => spans.reduce((sum, [start, end]) => sum + end - start, 0)
  const union = (spans: ReadonlyArray<Span>): Array<Span> => {
    const merged: Array<[number, number]> = []
    for (const [start, end] of [...spans].sort((one, other) => one[0] - other[0])) {
      const last = merged.at(-1)
      if (last !== undefined && start <= last[1]) last[1] = Math.max(last[1], end)
      else merged.push([start, end])
    }
    return merged
  }
  const frames = clip(recorded.frames)
  const slices = recorded.slices.filter(([, start]) => start >= from && start <= to)
  const sliceSpans = clip(slices.map(([, start, end]): Span => [start, end]))
  const transactions = recorded.transactions.filter(({ start, end }) => start <= to && !(end < from))
  const transactionSpans = clip(transactions.map(({ start, end }): Span => [start, end]))
  const script = union([...frames, ...sliceSpans])
  const known = union([...script, ...transactionSpans])
  const gaps: Array<readonly [at: number, length: number]> = []
  let cursor = from
  for (const [start, end] of [...known, [to, to] as const]) {
    if (start > cursor) gaps.push([Math.round(cursor - from), Math.round(start - cursor)])
    cursor = Math.max(cursor, end)
  }
  const round = Math.round
  return {
    outcome,
    ms: round(to - from),
    quality: [before, quality()],
    frames: frames.length,
    frameScriptMs: round(total(frames)),
    longestFrameMs: round(Math.max(0, ...frames.map(([start, end]) => end - start))),
    timers: slices.length,
    timerScriptMs: round(total(sliceSpans)),
    timerWaitMs: round(slices.reduce((sum, [asked, start]) => sum + start - asked, 0)),
    longestTimerWaitMs: round(Math.max(0, ...slices.map(([asked, start]) => start - asked))),
    transactions: transactions.map(({ mode, start, end, puts, outcome: ended }) => [mode, round(start - from), Number.isNaN(end) ? null : round(end - from), puts, ended]),
    transactionMs: round(total(union(transactionSpans))),
    scriptMs: round(total(script)),
    outsideScriptAndTransactionsMs: round(to - from - total(known)),
    longestGaps: gaps.sort((one, other) => other[1] - one[1]).slice(0, 4),
  }
}, input)

const COSTS = [
  { name: 'default', low: false, input: {} },
  { name: 'low', low: true, input: {} },
  { name: 'low-frames-held', low: true, input: { hold: true } },
  { name: 'low-channel-yield', low: true, input: { channel: true } },
] as const
for (const { name, low, input } of COSTS) {
  test(`G22SAVE-cost ${name}`, async ({ page }) => {
    test.setTimeout(6 * 60_000)
    await record(page)
    if (low) await chooseGraphics(page, { quality: 'low', adaptive: false })
    await startGameSession(page)
    await running(page)
    say(`cost ${name} first`, await measure(page, { flush: true, ...input }))
    await page.waitForTimeout(12_000)
    say(`cost ${name} idle`, await measure(page, { flush: false }))
    await travel(page, { x: 400, z: 400 })
    say(`cost ${name} travel`, await measure(page, { flush: true, ...input }))
  })
}

test('G22SAVE-cost natural', async ({ page }) => {
  test.setTimeout(6 * 60_000)
  await record(page)
  await startGameSession(page)
  await running(page)
  const at = await page.evaluate(() => performance.now())
  await page.waitForTimeout(60_000)
  say('cost natural', await page.evaluate((from) => (Reflect.get(window, '__recorded') as Recorded).transactions
    .filter(({ mode }) => mode === 'readwrite')
    .map(({ start, end, puts, outcome }) => [Math.round(start - from), Number.isNaN(end) ? null : Math.round(end - from), puts, outcome]), at))
})

test('G22SAVE-cost quit', async ({ page }) => {
  test.setTimeout(6 * 60_000)
  await chooseGraphics(page, { quality: 'low', adaptive: false })
  await startGameSession(page)
  await running(page)
  await page.locator('#loading-root [data-mx-ui="S04"]').waitFor({ state: 'hidden' })
  await page.keyboard.press('Escape')
  const button = page.getByTestId('save-quit-button')
  await button.waitFor()
  const from = Date.now()
  await button.click()
  await page.waitForURL('/', { timeout: 90_000, waitUntil: 'commit' })
  say('cost quit', { ms: Date.now() - from })
})

const stored = (page: Page) => page.evaluate(async () => {
  const ready = <A>(request: IDBRequest<A>): Promise<A> => new Promise((resolve, reject) => {
    request.onsuccess = () => { resolve(request.result) }
    request.onerror = () => { reject(new Error(String(request.error))) }
  })
  const counts: Record<string, number> = {}
  for (const { name } of await indexedDB.databases()) {
    if (name === undefined) continue
    const database = await ready(indexedDB.open(name))
    for (const store of database.objectStoreNames) {
      for (const key of await ready(database.transaction(store).objectStore(store).getAllKeys())) {
        const kind = `${name}/${store}: ${String(key).replace(/revision\/.*/u, 'revision/…')}`
        counts[kind] = (counts[kind] ?? 0) + 1
      }
    }
    database.close()
  }
  return counts
})

const leave = async (page: Page, how: 'close' | 'navigate'): Promise<void> => {
  if (how === 'navigate') {
    await page.goto('about:blank')
    await page.close()
    return
  }
  const closed = page.waitForEvent('close', { timeout: 60_000 })
  await page.close({ runBeforeUnload: true })
  await closed
}

const reopened = async (context: BrowserContext) => {
  const page = await context.newPage()
  await page.goto('/')
  const records = await stored(page)
  await startGameSession(page)
  await running(page)
  const { inventory } = await callQa<{ inventory: { slots: ReadonlyArray<{ item: string } | null> } }>(page, 'gameplay.snapshot')
  return { log: inventory.slots.some((slot) => slot?.item === 'oak_log'), records }
}

const startFlush = (page: Page): Promise<void> => page.evaluate(() => {
  const qa = Reflect.get(window, '__NERIMA_GAMES_QA__') as { dispatch: (namespace: string, operation: string, value: unknown) => Promise<unknown> }
  void qa.dispatch('persistence', 'flush', null)
})

for (const how of ['close', 'navigate'] as const) {
  for (const when of ['after the save', '150 ms into the first save', '3000 ms into the first save', 'right after a change in a saved world'] as const) {
    test(`G22SAVE-lose ${how} ${when}`, async ({ page, context }) => {
      test.setTimeout(6 * 60_000)
      await startGameSession(page)
      await running(page)
      if (when === 'right after a change in a saved world') {
        await callQa(page, 'persistence.flush')
        await page.waitForTimeout(12_000)
        await callQa(page, 'gameplay.seedCraftingLog')
      } else {
        await callQa(page, 'gameplay.seedCraftingLog')
        if (when === 'after the save') await callQa(page, 'persistence.flush')
        else {
          await startFlush(page)
          await page.waitForTimeout(when.startsWith('150') ? 150 : 3000)
        }
      }
      const state = await page.locator('body').getAttribute('data-session-persistence')
      await leave(page, how)
      say(`lose ${how} | ${when}`, { state, ...await reopened(context) })
    })
  }
}
