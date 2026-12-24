import { expect, type Page } from '@playwright/test'

import { startWorld } from '../../helpers/screens'
import type { ScreenEntry } from '../catalog'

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

const saveAndQuit: ScreenEntry = {
  screen: 'S13',
  state: 'default',
  title: 'S13 Save and quit · default',
  board: { png: 'docs/ux/design/png/S13-Quit.png', tweaks: {} },
  spec: 'docs/ux/30-screens-interrupt.md#S13',
  how: 'Start a survival session, hold the save flush and press Save and Quit.',
  world: 'hidden',
  root: '[data-screen="S13"][data-screen-state="running"]',
  arrange: async (page) => {
    await startWorld(page)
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
  },
}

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
  saveAndQuit,
]
