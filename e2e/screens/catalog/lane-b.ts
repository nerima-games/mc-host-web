import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { expect, type Page, type WebSocketRoute } from '@playwright/test'

import { E2E_MULTIPLAYER_PORT, E2E_MULTIPLAYER_URL } from '../../../playwright.config'
import { claimsFor, joinOverSocket, startServer, stopServer } from '../../helpers/multiplayer-server'
import { callQa } from '../../helpers/qa'
import { dismissOnboarding, freezeScreen, lockOnCanvas, startWorld, useTargetedBlock, type CanvasPoint } from '../../helpers/screens'
import { autoStartSessions, E2E_SESSION_ID } from '../../helpers/session'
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

const joinServer = async (page: Page, serverUrl: string, player: string, name: string, registrationToken?: string): Promise<void> => {
  await startWorld(page)
  // Joining reloads the page, which needs the world on disk.
  // The world can change again after a flush, which leaves it dirty until the next one.
  await expect(async () => {
    await callQa(page, 'persistence.flush')
    await expect(page.locator('body')).toHaveAttribute('data-session-persistence', 'saved', { timeout: 5_000 })
  }).toPass(WAIT)
  if (registrationToken !== undefined) {
    await page.evaluate(({ key, token }) => { window.sessionStorage.setItem(key, token) }, {
      key: `tsumiki-lands:multiplayer-registration:${JSON.stringify([serverUrl, E2E_SESSION_ID, player])}`,
      token: registrationToken,
    })
  }
  const url = new URL(page.url())
  url.searchParams.set('multiplayer', serverUrl)
  url.searchParams.set('player', player)
  url.searchParams.set('multiplayerName', name)
  await page.goto(url.href)
  await expect(page.locator('#game-canvas')).toHaveAttribute('data-multiplayer-connection', 'connected', WAIT)
  // The reload's loading screen would cover the capture.
  await expect(page.locator('#loading-root [data-mx-ui="S04"]')).toBeHidden(WAIT)
}

/** Joins the shared world over a socket the capture can tamper with. */
export const joinThrough = async (page: Page, player: string, route: (socket: WebSocketRoute) => void): Promise<void> => {
  await page.routeWebSocket(new RegExp(`:${String(E2E_MULTIPLAYER_PORT)}`), route)
  // A player id the server has seen needs that visit's resume token.
  await joinServer(page, E2E_MULTIPLAYER_URL, `${player}-${String(Date.now())}`, 'Steve')
}

const HOST_WORLD_SEED = 20_260_728
const SLEEPER = 'screens-sleeper'
const SLEEPER_SECRET = 'screens-sleeper-registration-secret'

/**
 * Sleeping waits for everyone, so this needs a night server of its own holding a bed, with a second
 * player who stays up. The server only accepts a bed within reach of the position it has saved, hence
 * the seeded position. It faces the bed as `gameplay.setPose` does, because the server answers a move it
 * refuses with this pose, and that answer can arrive after `setPose`.
 * Both the server and the second player last as long as `page`.
 */
const sleepBesideSomeoneAwake = async (page: Page): Promise<void> => {
  const directory = await mkdtemp(join(tmpdir(), 'mc-host-web-screens-sleep-'))
  const stateFile = join(directory, 'state.json')
  const claimsFile = join(directory, 'claims.json')
  await writeFile(stateFile, JSON.stringify({
    format: 1,
    worldId: 'overworld',
    seed: HOST_WORLD_SEED,
    state: {
      revision: 4,
      // Night on the server, which lets a player sleep from tick 12542.
      timeWeather: { timeOfDay: 19_000, weather: 'clear' },
      blocks: [{ at: { x: 8, y: 63, z: 8 }, block: 'bed' }],
      playerPositions: [{ player: SLEEPER, at: { x: 8.5, y: 64.5, z: 8.5 }, facing: { yawRadians: 0, pitchRadians: -Math.PI / 2 + 0.01 } }],
    },
  }))
  await writeFile(claimsFile, JSON.stringify(claimsFor({ [SLEEPER]: SLEEPER_SECRET })))
  const server = await startServer(stateFile, claimsFile, 'overworld', HOST_WORLD_SEED)
  // Without a game client of its own: a second one rendering beside the capture runs it out of time.
  const awake = await joinOverSocket(server.url, 'screens-awake', 'Alex')
  page.once('close', () => {
    awake.close()
    void stopServer(server.process).then(() => rm(directory, { recursive: true, force: true }))
  })
  await joinServer(page, server.url, SLEEPER, 'Steve', SLEEPER_SECRET)
  await expect(page.locator('body')).toHaveAttribute('data-sleep-required', '2', WAIT)
  await callQa(page, 'gameplay.setPose', BED_BLOCK_ID)
  await lockOnCanvas(page)
  await useTargetedBlock(page)
}

const entry = (
  screen: ScreenEntry['screen'],
  name: string,
  board: string,
  how: string,
  arrange: ScreenEntry['arrange'],
  root?: string,
  tweaks: ScreenEntry['board']['tweaks'] = {},
): ScreenEntry => ({
  screen,
  state: name,
  title: `${board.replace('-', ' ')} · ${name}`,
  board: { png: `docs/ux/design/png/${board}.png`, tweaks },
  spec: `docs/ux/30-screens-interrupt.md#${screen}`,
  how,
  world: 'hidden',
  ...(root === undefined ? {} : { root }),
  arrange,
})

const DEATH_ROOT = '#hud-root [data-mx-ui="death"]'
type DeathCause = 'zombie' | 'fall' | 'drown' | 'starve'

const deathEntry = (cause: DeathCause, how: string, arrange: ScreenEntry['arrange']): ScreenEntry =>
  entry('S11', cause, 'S11-Death', how, arrange, DEATH_ROOT, { cause })

const debug = async (page: Page, operation: string, input: unknown): Promise<void> => {
  const result = await page.evaluate(({ operation, input }) => {
    const qa = Reflect.get(window, '__NERIMA_GAMES_QA__') as {
      dispatch: (namespace: string, operation: string, input: unknown) => Promise<unknown>
    }
    return qa.dispatch('screens.debug', operation, input)
  }, { operation, input })
  expect(result).toMatchObject({ _tag: 'Success' })
}

type DeathSnapshot = {
  readonly inventory: { readonly slots: ReadonlyArray<{ readonly item: string; readonly count: number } | null> }
  readonly entities: ReadonlyArray<{ readonly kind: string; readonly item?: string; readonly count?: number }>
}

const prepareDeath = async (page: Page): Promise<void> => {
  await debug(page, 'give', { item: 'cobblestone', count: 27 })
  const snapshot = await callQa<DeathSnapshot>(page, 'gameplay.snapshot')
  expect(snapshot.inventory.slots.reduce((sum, slot) => sum + (slot?.item === 'cobblestone' ? slot.count : 0), 0)).toBeGreaterThanOrEqual(27)
}

const setVitals = (page: Page, hunger: number, oxygen: number): Promise<void> =>
  debug(page, 'setVitals', { health: 1, hunger, oxygen })

const freezeDeath = async (page: Page, cause: string | RegExp): Promise<void> => {
  const death = page.locator(DEATH_ROOT)
  await expect(death.locator('[data-mx-ui="death-cause"]')).toHaveText(cause, WAIT)
  await expect(death.getByRole('button', { name: 'リスポーン', exact: true })).toBeEnabled(WAIT)
  await expect.poll(async () => {
    const snapshot = await callQa<DeathSnapshot>(page, 'gameplay.snapshot')
    return snapshot.entities.reduce((sum, entity) => sum + (entity.kind === 'dropped_item' && entity.item === 'cobblestone' ? entity.count ?? 0 : 0), 0)
  }, WAIT).toBeGreaterThanOrEqual(27)
  await expect(death.locator('[data-mx-ui="death-expiry"]')).toContainText(/\d+:\d{2}/u)
  await expect(death.getByRole('button', { name: '保存してタイトルへ' })).toBeEnabled()
  await freezeScreen(page)
}

const startHardWorld = async (page: Page): Promise<void> => {
  await autoStartSessions(page)
  await page.goto(`/?${new URLSearchParams({ session: E2E_SESSION_ID, create: '1', name: E2E_SESSION_ID, mode: 'survival', difficulty: 'hard' }).toString()}`)
  await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running', WAIT)
  await dismissOnboarding(page)
  await expect(page.locator('#loading-root [data-mx-ui="S04"]')).toBeHidden(WAIT)
}

export const LANE_B: readonly ScreenEntry[] = [
  deathEntry('zombie', 'Be defeated by a zombie.', async (page) => {
    await startWorld(page)
    await prepareDeath(page)
    await debug(page, 'setTime', 0)
    await callQa(page, 'gameplay.seedZombiePursuitEncounter')
    await setVitals(page, 17, 10)
    await freezeDeath(page, 'ゾンビに倒されました')
  }),
  deathEntry('fall', 'Fall from a lethal height.', async (page) => {
    await startWorld(page)
    await prepareDeath(page)
    await callQa(page, 'gameplay.seedLethalFall')
    await freezeDeath(page, '高いところから落ちました（23ブロック）')
  }),
  deathEntry('drown', 'Run out of air underwater.', async (page) => {
    await startWorld(page)
    await prepareDeath(page)
    await callQa(page, 'gameplay.seedSubmergedSwimmingEncounter')
    await setVitals(page, 17, 0)
    await freezeDeath(page, 'おぼれました')
  }),
  deathEntry('starve', 'Run out of food in a hard world.', async (page) => {
    await startHardWorld(page)
    await prepareDeath(page)
    await setVitals(page, 0, 10)
    await freezeDeath(page, '空腹で力尽きました')
  }),
  entry('S18', 'sleeping', 'S18-Sleep', 'Use a bed during a storm.', async (page) => {
    await useBed(page, 'storm')
    await freezeOn(page, state('S18', 'sleeping'))
  }),
  entry('S18', 'blocked', 'S18-Sleep', 'Use a bed by day.', async (page) => {
    await useBed(page, 'day')
    await freezeOn(page, state('S18', 'blocked'))
  }),
  entry('S18', 'waiting', 'S18-Sleep', 'Two players share a server at night, and one of them uses a bed.', async (page) => {
    await sleepBesideSomeoneAwake(page)
    const waiting = page.locator(state('S18', 'waiting'))
    await expect(waiting).toContainText('1 / 2', WAIT)
    await expect(waiting).toContainText('Alex')
    await freezeOn(page, state('S18', 'waiting'))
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
