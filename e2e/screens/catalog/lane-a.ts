import { expect, type Page } from '@playwright/test'

import { startWorld } from '../../helpers/screens'
import type { ScreenEntry } from '../catalog'

/**
 * A floating player marks the session dirty again on the next frame, and a slow frame is all a
 * later query sees. The observer is armed before the flush so it sees `saved` when it is written.
 */
const flushToDisk = async (page: Page): Promise<void> => {
  const saved = await page.evaluate(async () => {
    let seen = false
    const observer = new MutationObserver(() => {
      seen ||= document.body.getAttribute('data-session-persistence') === 'saved'
    })
    observer.observe(document.body, { attributeFilter: ['data-session-persistence'] })
    const result = await window.__NERIMA_GAMES_QA__?.dispatch('persistence', 'flush', null)
    observer.disconnect()
    return result?._tag === 'Success' && seen
  })
  expect(saved).toBe(true)
}

const openTitle = async (page: Page): Promise<void> => {
  await page.goto('/')
  await expect(page.getByTestId('title-screen')).toBeVisible()
}

const startupError = (state: string, how: string, arrange: ScreenEntry['arrange']): ScreenEntry => ({
  screen: 'S30',
  state,
  title: `S30 Errors · ${state}`,
  board: { png: 'docs/ux/design/png/S30-Errors.png', tweaks: {} },
  spec: 'docs/ux/10-screens-entry.md#S30',
  how,
  world: 'hidden',
  arrange,
})

const holdSaveAndQuit = async (page: Page): Promise<void> => {
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('pause-overlay')).toBeVisible()
  const held = await page.evaluate(async () => {
    const qa = Reflect.get(window, '__NERIMA_GAMES_QA__') as {
      dispatch: (namespace: string, operation: string, input: unknown) => Promise<unknown>
    }
    return qa.dispatch('screens.debug', 'holdFlush', 'arm')
  })
  expect(held).toMatchObject({ _tag: 'Success' })
  await page.locator('[data-pause-action="save-and-quit"]').click()
}

const saveAndQuit = (
  state: string,
  how: string,
  root: string,
  tweaks: ScreenEntry['board']['tweaks'],
  arrange: ScreenEntry['arrange'],
): ScreenEntry => ({
  screen: 'S13',
  state,
  title: `S13 Save and quit · ${state}`,
  board: { png: 'docs/ux/design/png/S13-Quit.png', tweaks },
  spec: 'docs/ux/30-screens-interrupt.md#S13',
  how,
  world: 'hidden',
  root,
  arrange,
})

const QUIT_FAILED = '[data-screen="S13"][data-screen-state="failed"]'

// The framed state renders inside an iframe, which the capture harness cannot reach.
export const LANE_A: readonly ScreenEntry[] = [
  startupError('webgl', 'Open the title in a browser without WebGL2.', async (page) => {
    await page.addInitScript(() => {
      const getContext = HTMLCanvasElement.prototype.getContext
      Reflect.set(HTMLCanvasElement.prototype, 'getContext', function (this: HTMLCanvasElement, ...args: Parameters<typeof getContext>) {
        return args[0] === 'webgl2' ? null : Reflect.apply(getContext, this, args)
      })
    })
    await page.goto('/')
  }),
  startupError('storage', 'Open the title with browser storage blocked.', async (page) => {
    await page.addInitScript(() => {
      IDBFactory.prototype.open = () => { throw new DOMException('blocked for the capture', 'SecurityError') }
    })
    await page.goto('/')
  }),
  startupError('crash', 'Throw an uncaught error while the title is open.', async (page) => {
    await openTitle(page)
    await page.evaluate(() => { window.setTimeout(() => { throw new Error('thrown for the capture') }) })
  }),
  startupError('updated', 'Fail to load a late chunk while the title is open.', async (page) => {
    await openTitle(page)
    await page.evaluate(() => { window.dispatchEvent(new Event('vite:preloadError', { cancelable: true })) })
  }),
  startupError('outdated', 'Publish a different version while the title is open.', async (page) => {
    await page.route('**/version.json', (route) => route.fulfill({ json: { version: '0.0.0-capture' } }))
    await openTitle(page)
  }),
  saveAndQuit(
    'default',
    'Start a survival session, hold the save flush and press Save and Quit.',
    '[data-screen="S13"][data-screen-state="running"]',
    {},
    async (page) => {
      await startWorld(page)
      await holdSaveAndQuit(page)
    },
  ),
  saveAndQuit(
    'saveFails',
    'Start a survival session, hold the save flush, press Save and Quit and wait 10 seconds.',
    QUIT_FAILED,
    { saveFails: true },
    async (page) => {
      // The screen shows the time of the last save.
      await page.addInitScript((now) => { Reflect.set(Date, 'now', () => now) }, new Date(2026, 0, 1, 12, 0).getTime())
      await startWorld(page)
      await flushToDisk(page)
      await holdSaveAndQuit(page)
      await expect(page.locator(QUIT_FAILED)).toBeVisible({ timeout: 15_000 })
    },
  ),
]
