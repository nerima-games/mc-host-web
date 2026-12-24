import { expect, type Page, type WebSocketRoute } from '@playwright/test'

import { E2E_MULTIPLAYER_PORT, E2E_MULTIPLAYER_URL } from '../../../playwright.config'
import { callQa } from '../../helpers/qa'
import { freezeScreen, lockOnCanvas, startWorld, useTargetedBlock, type CanvasPoint } from '../../helpers/screens'
import { observeAt } from '../../helpers/world'
import type { ScreenEntry } from '../catalog'

const BED_BLOCK_ID = 112
const PONG_DELAY_MS = 800
const WAIT = { timeout: 60_000 }

type Snapshot = { readonly end: { readonly exitPortalMaterialized: boolean; readonly portalComplete: boolean } }

// Far enough from the spawn that coming back has chunks to load.
const FAR_FROM_SPAWN = { x: 2000, z: 2000 }

const state = (screen: string, name: string): string => `[data-screen="${screen}"][data-screen-state="${name}"]`

const freezeOn = async (page: Page, selector: string): Promise<void> => {
  await expect(page.locator(selector)).toBeVisible(WAIT)
  await freezeScreen(page)
}

/**
 * Loading lasts only a few frames. The watcher is armed before `start` and freezes from the same
 * callback that sees the screen, so no frame runs in between.
 */
const freezeDuringTravel = async (page: Page, destination: string, start: () => Promise<unknown>): Promise<void> => {
  const frozen = page.waitForFunction(
    (selector) => {
      const visible = (query: string): boolean => document.querySelector(query)?.checkVisibility() === true
      // The ending covers a travel screen that is already drawn underneath it.
      if (!visible(selector) || visible('[data-screen="S26"]')) return false
      void window.__NERIMA_GAMES_QA__?.dispatch('screens.debug', 'freeze', null)
      return true
    },
    state('S25', destination),
    { ...WAIT, polling: 'raf' },
  )
  await start()
  await frozen
  await freezeScreen(page)
}

const useBed = async (page: Page, weather: 'storm' | 'day'): Promise<void> => {
  await startWorld(page)
  await callQa(page, 'gameplay.setPose', BED_BLOCK_ID)
  if (weather === 'storm') await callQa(page, 'gameplay.setWeather')
  await lockOnCanvas(page)
  await useTargetedBlock(page)
}

// Stops aimed at the completed portal; the next use enters it.
const enterEnd = async (page: Page): Promise<void> => {
  await startWorld(page)
  await callQa(page, 'gameplay.seedEndPortalFinalFrame')
  // The seeded pose has no floor, so its level aim drops below the frame. This one looks straight down at it.
  await callQa(page, 'gameplay.targetNearestStrongholdFrame')
  await lockOnCanvas(page)
  await useTargetedBlock(page)
  await expect.poll(async () => (await callQa<Snapshot>(page, 'gameplay.snapshot')).end.portalComplete, WAIT).toBe(true)
  await callQa(page, 'gameplay.targetCompletedEndPortal')
}

/** `aim` moves the pointer off anything drawn over the middle of the canvas. */
export const finishDragon = async (
  page: Page,
  departure?: { readonly x: number; readonly z: number },
  aim?: CanvasPoint,
): Promise<void> => {
  await startWorld(page)
  if (departure !== undefined) await observeAt(page, departure.x, departure.z)
  await callQa(page, 'gameplay.seedEndDragonFinalHit')
  await lockOnCanvas(page, aim)
  // The player falls while aiming, so a blow can miss: aim again until the dragon is down.
  await expect(async () => {
    await callQa(page, 'gameplay.targetEndDragon')
    await page.locator('#game-canvas').click(aim === undefined ? {} : { position: aim })
    await expect.poll(async () => (await callQa<Snapshot>(page, 'gameplay.snapshot')).end.exitPortalMaterialized, { timeout: 2_000 }).toBe(true)
  }).toPass(WAIT)
  await callQa(page, 'gameplay.targetEndExitPortal')
  await useTargetedBlock(page, aim)
}

/**
 * A floating player marks the session dirty again on the next frame, and a slow frame is all a
 * later query sees. The observer is armed before the flush so it sees `saved` when it is written.
 */
export const flushToDisk = async (page: Page): Promise<void> => {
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

/** Joins the world over a socket the capture can tamper with. */
export const joinThrough = async (page: Page, player: string, route: (socket: WebSocketRoute) => void): Promise<void> => {
  await page.routeWebSocket(new RegExp(`:${String(E2E_MULTIPLAYER_PORT)}`), route)
  await startWorld(page)
  // Joining reloads the page, which needs the world on disk.
  await flushToDisk(page)
  const url = new URL(page.url())
  url.searchParams.set('multiplayer', E2E_MULTIPLAYER_URL)
  // A player id the server has seen needs that visit's resume token.
  url.searchParams.set('player', `${player}-${String(Date.now())}`)
  url.searchParams.set('multiplayerName', 'Steve')
  await page.goto(url.href)
  await expect(page.locator('#game-canvas')).toHaveAttribute('data-multiplayer-connection', 'connected', WAIT)
  // The reload's loading screen would cover the capture.
  await expect(page.locator('#loading-root [data-mx-ui="loading"]')).toBeHidden(WAIT)
}

const entry = (
  screen: ScreenEntry['screen'],
  name: string,
  board: string,
  how: string,
  arrange: ScreenEntry['arrange'],
  root?: string,
): ScreenEntry => ({
  screen,
  state: name,
  title: `${board.replace('-', ' ')} · ${name}`,
  board: { png: `docs/ux/design/png/${board}.png`, tweaks: {} },
  spec: `docs/ux/30-screens-interrupt.md#${screen}`,
  how,
  world: 'hidden',
  ...(root === undefined ? {} : { root }),
  arrange,
})

export const LANE_B: readonly ScreenEntry[] = [
  entry('S18', 'sleeping', 'S18-Sleep', 'Use a bed during a storm.', async (page) => {
    await useBed(page, 'storm')
    await freezeOn(page, state('S18', 'sleeping'))
  }),
  entry('S18', 'blocked', 'S18-Sleep', 'Use a bed by day.', async (page) => {
    await useBed(page, 'day')
    await freezeOn(page, state('S18', 'blocked'))
  }),
  entry('S19', 'typing', 'S19-Chat', 'Press T.', async (page) => {
    await startWorld(page)
    await lockOnCanvas(page)
    await page.keyboard.press('t')
    await freezeOn(page, state('S19', 'typing'))
  }),
  entry('S19', 'playerList', 'S19-Chat', 'Join a server and hold Tab.', async (page) => {
    await joinThrough(page, 'screens-list', (socket) => { socket.connectToServer() })
    await lockOnCanvas(page)
    await page.keyboard.down('Tab')
    await freezeOn(page, state('S19', 'playerList'))
  }),
  entry('S19', 'unstable', 'S19-Chat', 'Join a server that answers 800 ms late and wait five seconds.', async (page) => {
    await joinThrough(page, 'screens-unstable', (socket) => {
      const server = socket.connectToServer()
      server.onMessage((message) => {
        if (String(message).includes('"Pong"')) setTimeout(() => socket.send(message), PONG_DELAY_MS)
        else socket.send(message)
      })
    })
    await freezeOn(page, state('S19', 'unstable'))
  }),
  entry('S19', 'disconnected', 'S19-Chat', 'Join a server, then drop the connection.', async (page) => {
    let connection: WebSocketRoute | undefined
    await joinThrough(page, 'screens-lost', (socket) => {
      socket.connectToServer()
      connection = socket
    })
    await connection?.close()
    await freezeOn(page, state('S19', 'disconnected'))
  }),
  entry('S25', 'portalWait', 'S25-DimensionTravel', 'Stand in a nether portal.', async (page) => {
    await startWorld(page)
    await callQa(page, 'gameplay.seedPortalEncounter')
    await freezeOn(page, state('S25', 'portalWait'))
  }, state('S25', 'portalWait')),
  entry('S25', 'travelNether', 'S25-DimensionTravel', 'Stand in a nether portal until travel starts.', async (page) => {
    await startWorld(page)
    await freezeDuringTravel(page, 'nether', () => callQa(page, 'gameplay.seedPortalEncounter'))
  }, state('S25', 'nether')),
  entry('S25', 'travelEnd', 'S25-DimensionTravel', 'Complete an End portal and use it.', async (page) => {
    await enterEnd(page)
    await freezeDuringTravel(page, 'end', () => useTargetedBlock(page))
  }, state('S25', 'end')),
  entry('S25', 'travelOverworld', 'S25-DimensionTravel', 'Defeat the dragon, take the exit portal and close the ending.', async (page) => {
    await finishDragon(page, FAR_FROM_SPAWN)
    await expect(page.locator(state('S26', 'default'))).toBeVisible(WAIT)
    await freezeDuringTravel(page, 'overworld', () => page.getByTestId('btn-S26-return').click(WAIT))
  }, state('S25', 'overworld')),
  entry('S26', 'default', 'S26-Ending', 'Defeat the dragon and take the exit portal.', async (page) => {
    await finishDragon(page)
    await freezeOn(page, state('S26', 'default'))
  }),
]
