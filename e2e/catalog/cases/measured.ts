import { test as base, type BrowserContext } from '@playwright/test'

import { loadCatalog } from './generate.ts'

const COUNTER_KEY = '__catalogQaStateChanges'

type Transport = { stateChangingQaCommands?: number }
type CatalogWindow = Window & { __NERIMA_GAMES_QA__?: Transport; __catalogQaSeen?: Transport[] }

// The transport is installed with `Object.defineProperty` and removed again at
// teardown, which would take its count with it. This keeps a reference to every
// transport a document installs; a replacement carries the count of the one it
// replaces, so the largest count is the document's total. A page loses that on
// navigation, so each document hands its total to the tab's sessionStorage as it goes.
const watchCounter = (key: string): void => {
  const seen: Transport[] = []
  const win = window as CatalogWindow
  win.__catalogQaSeen = seen
  const define = Object.defineProperty
  Object.defineProperty = ((target: object, property: PropertyKey, descriptor: PropertyDescriptor): object => {
    if (target === win && property === '__NERIMA_GAMES_QA__' && 'value' in descriptor) seen.push(descriptor.value as Transport)
    return define(target, property, descriptor)
  }) as typeof Object.defineProperty
  addEventListener('pagehide', () => {
    try {
      const total = Math.max(0, ...seen.map((transport) => transport.stateChangingQaCommands ?? 0))
      sessionStorage.setItem(key, String(Number(sessionStorage.getItem(key) ?? 0) + total))
    } catch {
      // No storage on this document; nothing carried.
    }
  })
}

const readCounter = (key: string): number => {
  const seen = (window as CatalogWindow).__catalogQaSeen
  if (seen === undefined) throw new Error('this page is not instrumented: call watchQaStateChanges on its context before it loads')
  const live = Math.max(0, ...seen.map((transport) => transport.stateChangingQaCommands ?? 0))
  return Number(sessionStorage.getItem(key) ?? 0) + live
}

type Counted = { evaluate: (read: typeof readCounter, key: string) => Promise<number> }
type Annotation = { type: string; description?: string }

/**
 * Adds the `qa-state-changes` annotation for the pages still open. A page whose
 * counter cannot be read (it was never instrumented, or, like `about:blank`,
 * refuses `sessionStorage`), and a context with no open page left, gets no count at all:
 * the converter then treats the test as unmeasured, where a 0 would claim that no state change happened.
 * The first verdict wins, whichever kind it is, so a later call cannot replace an unreadable one.
 */
export const annotateQaStateChanges = async (pages: readonly Counted[], annotations: Annotation[]): Promise<void> => {
  if (annotations.some((note) => note.type === 'qa-state-changes' || note.type === 'qa-state-changes-unreadable')) return
  if (pages.length === 0) {
    annotations.push({ type: 'qa-state-changes-unreadable', description: 'no page is open to read the counter from' })
    return
  }
  let total = 0
  for (const page of pages) {
    try {
      total += await page.evaluate(readCounter, COUNTER_KEY)
    } catch (error) {
      annotations.push({ type: 'qa-state-changes-unreadable', description: String(error) })
      return
    }
  }
  annotations.push({ type: 'qa-state-changes', description: String(total) })
}

/**
 * Counts the QA state changes of every page a context opens. The `test` below
 * does this for the default context only. A spec that adds a context calls this
 * before the context loads its first page, and calls `annotateQaStateChanges`
 * itself with every page of every context before it closes any of them: the first
 * annotation wins, so leaving it to `test` would count the default context alone.
 */
export const watchQaStateChanges = async (context: BrowserContext): Promise<void> => {
  await context.addInitScript(watchCounter, COUNTER_KEY)
}

/**
 * `test` for a spec the catalog names. Every test it declares reports the QA
 * state changes it caused, which the status converter requires from any tagged
 * test that passes; the tags themselves are passed at each declaration
 * (`{ tag: CATALOG_TAGS }`) so Playwright keeps the spec file's own location.
 */
export const test: typeof base = base.extend<{ catalogQaStateChanges: undefined }>({
  catalogQaStateChanges: [async ({ context }, use, testInfo) => {
    await watchQaStateChanges(context)
    await use(undefined)
    await annotateQaStateChanges(context.pages(), testInfo.annotations)
  }, { auto: true }],
})

/** The `@catalog:` tags of the cases that name this spec file (without `.e2e.ts`). */
export const catalogTags = (spec: string): string[] => {
  const tags = loadCatalog().cases.filter((item) => item.specs.includes(spec)).map((item) => `@catalog:${item.id}`)
  if (tags.length === 0) throw new Error(`no catalog case names spec ${spec}`)
  return tags
}
