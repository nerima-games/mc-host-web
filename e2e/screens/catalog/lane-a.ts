import { expect, type Page } from '@playwright/test'

import { freezeScreen, startWorld } from '../../helpers/screens'
import { autoStartSessions } from '../../helpers/session'
import { createWorldFromTitle, HOST_WORLD_SEED, openWorldList, worldRow } from '../../helpers/title'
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

const WORLD_NAME = 'はじまりの谷'

/** The lists tell how long ago a world was played, so the capture holds the clock still. */
const fixClock = (page: Page): Promise<unknown> =>
  page.addInitScript((now) => { Reflect.set(Date, 'now', () => now) }, new Date(2026, 0, 1, 12, 0).getTime())

const createWorld = async (page: Page): Promise<void> => {
  await openTitle(page)
  await createWorldFromTitle(page, { name: WORLD_NAME, seed: HOST_WORLD_SEED })
  await page.waitForURL(/\?session=/u)
}

/** Creates a world, plays it and saves it; returns its session id. */
const playWorldOnce = async (page: Page): Promise<string> => {
  await fixClock(page)
  await autoStartSessions(page)
  await createWorld(page)
  await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running', { timeout: 30_000 })
  await flushToDisk(page)
  return new URL(page.url()).searchParams.get('session') ?? ''
}

const leaveWorld = async (page: Page): Promise<void> => {
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('pause-overlay')).toBeVisible()
  await page.getByTestId('save-quit-button').click()
  await expect(page.locator('[data-screen="S01"][data-screen-state="returning"]')).toBeVisible({ timeout: 30_000 })
}

const openJoin = async (page: Page, address: string): Promise<void> => {
  await openTitle(page)
  await page.locator('[data-screen="S01"]').getByRole('button', { name: 'マルチプレイ', exact: true }).click()
  await page.getByTestId('input-S15-address').fill(address)
  await page.getByTestId('input-S15-name').fill('Steve')
}

const entryScreen = (
  screen: 'S01' | 'S02' | 'S03' | 'S04' | 'S15',
  state: string,
  how: string,
  arrange: ScreenEntry['arrange'],
  options: { readonly root?: string; readonly tweaks?: ScreenEntry['board']['tweaks'] } = {},
): ScreenEntry => {
  const name = { S01: 'Title', S02: 'NewWorld', S03: 'Worlds', S04: 'Loading', S15: 'Multiplayer' }[screen]
  return {
    screen,
    state,
    title: `${screen} ${name} · ${state}`,
    board: { png: `docs/ux/design/png/${screen}-${name}.png`, tweaks: options.tweaks ?? {} },
    spec: `docs/ux/10-screens-entry.md#${screen}`,
    how,
    world: 'hidden',
    ...(options.root === undefined ? {} : { root: options.root }),
    arrange,
  }
}

// The framed state renders inside an iframe, which the capture harness cannot reach.
export const LANE_A: readonly ScreenEntry[] = [
  entryScreen('S01', 'firstRun', 'Open the title with no saved world.', openTitle, { tweaks: { returning: false } }),
  entryScreen('S01', 'returning', 'Play a world, save and quit.', async (page) => {
    await playWorldOnce(page)
    await leaveWorld(page)
  }, { tweaks: { returning: true } }),
  entryScreen('S01', 'returningNeedsRecovery', 'Play a world and open the title without saving and quitting.', async (page) => {
    await playWorldOnce(page)
    await openTitle(page)
  }, { tweaks: { returning: true } }),
  entryScreen('S01', 'lockedElsewhere', 'Play a world, then hold its lock from a second tab.', async (page) => {
    const sessionId = await playWorldOnce(page)
    await leaveWorld(page)
    // A second running game would render beside the capture and run it out of time.
    const other = await page.context().newPage()
    await openTitle(other)
    await other.evaluate((name) => new Promise<void>((held) => {
      void navigator.locks.request(name, () => {
        held()
        return new Promise(() => {})
      })
    }), `tsumiki-lands:world:${sessionId}`)
    await openTitle(page)
  }, { tweaks: { returning: true } }),
  entryScreen('S02', 'default', 'Press New World on the title.', async (page) => {
    await openTitle(page)
    await page.getByTestId('btn-S01-primary').click()
  }, { root: '[data-screen="S02"]' }),
  entryScreen('S03', 'default', 'Play a world, save and quit, then open Worlds.', async (page) => {
    await playWorldOnce(page)
    await leaveWorld(page)
    await openWorldList(page)
  }, { root: '[data-screen="S03"]', tweaks: { showDelete: false } }),
  entryScreen('S03', 'showDelete', 'Open Worlds and press Delete on a world.', async (page) => {
    await playWorldOnce(page)
    await leaveWorld(page)
    await openWorldList(page)
    await worldRow(page, WORLD_NAME).getByRole('button', { name: '削除する', exact: true }).click()
  }, { root: '[data-screen="S03"]:has([role="alertdialog"]:not([hidden]))', tweaks: { showDelete: true } }),
  entryScreen('S04', 'default', 'Create a world and wait until it is ready to start.', async (page) => {
    await createWorld(page)
    await expect(page.getByTestId('btn-S04-start')).toBeVisible({ timeout: 30_000 })
    await freezeScreen(page)
  }, { root: '[data-screen="S04"][data-screen-state="ready"]' }),
  entryScreen('S15', 'idle', 'Open Multiplayer and fill in a server and a name.', (page) => openJoin(page, 'example.test:25565'), { tweaks: { status: 'idle' } }),
  entryScreen('S15', 'connecting', 'Join a server that never answers.', async (page) => {
    await page.clock.install()
    await openJoin(page, 'example.test:25565')
    await page.evaluate(() => {
      Reflect.set(window, 'WebSocket', class extends EventTarget {
        close(): void { this.dispatchEvent(new Event('close')) }
      })
    })
    // The check gives up after 10 seconds, which is less than the captures take.
    await page.clock.pauseAt(await page.evaluate(() => Date.now()) + 1_000)
    await page.getByTestId('btn-S15-join').click()
  }, { tweaks: { status: 'connecting' } }),
  entryScreen('S15', 'failed', 'Join an address where no server listens.', async (page) => {
    await openJoin(page, '127.0.0.1:59998')
    await page.getByTestId('btn-S15-join').click()
    await expect(page.locator('[data-screen="S15"][data-screen-state="failed"]')).toBeVisible({ timeout: 15_000 })
  }, { tweaks: { status: 'failed' } }),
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
      await fixClock(page)
      await startWorld(page)
      await flushToDisk(page)
      await holdSaveAndQuit(page)
      await expect(page.locator(QUIT_FAILED)).toBeVisible({ timeout: 15_000 })
    },
  ),
]
