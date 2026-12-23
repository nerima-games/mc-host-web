// Run with `tsx`, the loader of `pnpm perf:measure`: it wraps named inner functions in a `__name`
// helper that does not exist in the page. Vitest and Playwright do not, so they cannot see it.
import * as browser from '../../perf/browser'
import * as frameCounter from '../../scripts/perf/frame-counter'
import * as observe from '../../perf/observe'
import * as savedWorld from '../../perf/saved-world'
import * as saveQuitRun from '../../scripts/perf/save-quit-run'

const reached = new Set<string>()
const injected = new Set<string>()
let current = ''

const locator = { click: async () => {}, count: async () => 0, isVisible: async () => true, waitFor: async () => {} }
const page = {
  addInitScript: async (source: unknown) => {
    reached.add(current)
    if (String(source).includes('__name(')) injected.add(current)
  },
  evaluate: async (source: unknown) => {
    reached.add(current)
    if (String(source).includes('__name(')) injected.add(current)
    return null
  },
  keyboard: { down: async () => {}, press: async () => {}, up: async () => {} },
  locator: () => locator,
  mouse: { down: async () => {}, move: async () => {}, up: async () => {} },
  waitForTimeout: async () => {},
}

const run = async (): Promise<void> => {
  for (const [name, exported] of [browser, frameCounter, observe, savedWorld, saveQuitRun].flatMap((module) => Object.entries(module))) {
    if (typeof exported !== 'function') continue
    current = name
    try {
      await (exported as (...args: Array<unknown>) => unknown)(page, 5)
    } catch {
      // The fake page answers `null`; only the functions handed to it matter here.
    }
  }
  process.stdout.write(JSON.stringify({ injected: [...injected], reached: [...reached] }))
}

void run()
