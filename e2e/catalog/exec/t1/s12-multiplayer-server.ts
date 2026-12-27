import { randomUUID } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test'
import type { TimeState } from '@nerima-games/mc-sim'

import type { ChunkObservation } from '../../../../apps/web/qa-world-observation'
import { STORAGE_NAMESPACE } from '../../../../apps/web/storage-namespace'
import { CATALOG_SESSION_ID, type BlockAt } from '../../../../test/fixtures/catalog-save'
import { autopilotObservation } from '../../../drivers/exec/observation'
import { ensurePointerLock, lookAtPoint } from '../../../drivers/navigate'
import { observe } from '../../../drivers/observe'
import { claimsFor, startServer, stopServer, type MultiplayerServer } from '../../../helpers/multiplayer-server'
import { waitForSimulationProgress } from '../../../helpers/simulation-wait'
import { cellsOf } from '../../../helpers/world-columns'
import { annotateQaStateChanges, watchQaStateChanges } from '../../cases/measured'
import { openScene } from '../save-fixture'

/** The world seed of the F01 save every client opens before it joins. */
const SEED = 20_260_728
const SLOTS = 36
const PLAYER_WAIT_MS = 60_000

/** The layer the players stand on, high above the terrain. */
export const Y = 200

export type ServerBlock = { readonly at: BlockAt; readonly block: string | null }
export type PlayerSpec = {
  readonly at: BlockAt
  readonly item?: { readonly item: string; readonly count: number }
}
export type World = {
  readonly players: Readonly<Record<string, PlayerSpec>>
  readonly blocks: ReadonlyArray<ServerBlock>
  readonly entities?: ReadonlyArray<Readonly<Record<string, unknown>>>
}
export type Player = { readonly name: string; readonly context: BrowserContext; readonly page: Page; readonly url: string }
export type Entity = { readonly id: string; readonly kind: string; readonly feetPosition: BlockAt }
type Snapshot = {
  readonly pose: { readonly feetPosition: BlockAt }
  readonly environmentalContact: { readonly simulationElapsedSecs: number }
  readonly vitals: { readonly healthPoints: number }
  readonly inventory: { readonly slots: ReadonlyArray<{ readonly item: string; readonly count: number } | null> }
  readonly renderedEntities: ReadonlyArray<Entity>
}

export const floor = (from: readonly [x: number, z: number], to: readonly [x: number, z: number]): ServerBlock[] => {
  const blocks: ServerBlock[] = []
  for (let x = from[0]; x <= to[0]; x += 1) {
    for (let z = from[1]; z <= to[1]; z += 1) blocks.push({ at: { x, y: Y - 1, z }, block: 'stone' })
  }
  return blocks
}

export const snapshot = (page: Page): Promise<Snapshot> => observe<Snapshot>(page, 'gameplay.snapshot')
export const timeOf = async (page: Page): Promise<TimeState> => (await autopilotObservation(page)).time as TimeState
export const itemsOf = async (page: Page, item: string): Promise<number> =>
  (await snapshot(page)).inventory.slots.reduce((total, slot) => total + (slot?.item === item ? slot.count : 0), 0)
/** What `page` draws for another player, or `undefined` while it draws none. */
export const seenPlayer = async (page: Page, name: string): Promise<Entity | undefined> =>
  (await snapshot(page)).renderedEntities.find(({ id }) => id === `multiplayer:${name}`)

/** The block `page` holds at a place, or `undefined` while its chunk is not loaded. */
export const blockSeen = async (page: Page, { x, y, z }: BlockAt): Promise<string | undefined> => {
  const column = (await observe<ChunkObservation>(page, 'world.chunks')).columns.find((candidate) => candidate.x === x && candidate.z === z)
  return column === undefined ? undefined : cellsOf(column)[y] ?? 'air'
}

export const advance = async (page: Page, secs: number): Promise<void> => {
  const read = async (): Promise<{ frames: number; value: number }> => ({
    frames: Number(await page.locator('body').getAttribute('data-frames')),
    value: (await snapshot(page)).environmentalContact.simulationElapsedSecs,
  })
  const until = (await read()).value + secs
  await waitForSimulationProgress(page, read, (now) => now >= until, { description: `${String(secs)} simulated seconds` })
}

export const press = async (page: Page, target: BlockAt, button: 'left' | 'right', holdSecs: number = 0.05): Promise<void> => {
  await ensurePointerLock(page)
  await lookAtPoint(page, target)
  await page.mouse.down({ button })
  await advance(page, holdSecs)
  await page.mouse.up({ button })
}

export const joined = async (page: Page): Promise<void> => {
  await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running', { timeout: PLAYER_WAIT_MS })
  await expect(page.locator('#game-canvas')).toHaveAttribute('data-multiplayer-connection', 'connected', { timeout: PLAYER_WAIT_MS })
  await expect(page.locator('#game-canvas'), `${new URL(page.url()).searchParams.get('player') ?? 'the player'} stands on the blocks the server has`)
    .toHaveAttribute('data-player-grounded', 'true', { timeout: PLAYER_WAIT_MS })
}

const enter = async (browser: Browser, server: MultiplayerServer, name: string, secret: string, prepare?: (page: Page) => Promise<void>): Promise<Player> => {
  const context = await browser.newContext()
  await watchQaStateChanges(context)
  const page = await context.newPage()
  await openScene(page, 'F01', {})
  // The server knows the saved players by the digest of this token.
  await page.evaluate(({ key, value }) => window.sessionStorage.setItem(key, value), {
    key: `${STORAGE_NAMESPACE}:multiplayer-registration:${JSON.stringify([server.url, CATALOG_SESSION_ID, name])}`,
    value: secret,
  })
  await prepare?.(page)
  const url = `/?${new URLSearchParams({ session: CATALOG_SESSION_ID, multiplayer: server.url, player: name, multiplayerName: name }).toString()}`
  await page.goto(url)
  await joined(page)
  await ensurePointerLock(page)
  return { name, context, page, url }
}

/**
 * Runs mc-server on a saved world and one browser context per player; the
 * catalog job has no server of its own. `prepare` runs before a player's page joins.
 */
export const withServer = async (
  browser: Browser,
  world: World,
  body: (players: Record<string, Player>, server: MultiplayerServer) => Promise<void>,
  prepare: Readonly<Record<string, (page: Page) => Promise<void>>> = {},
): Promise<void> => {
  const directory = await mkdtemp(join(tmpdir(), 'mc-catalog-multiplayer-'))
  const [stateFile, claimsFile] = [join(directory, 'state.json'), join(directory, 'claims.json')]
  const secrets = Object.fromEntries(Object.keys(world.players).map((name) => [name, randomUUID()]))
  await writeFile(stateFile, JSON.stringify({
    format: 1,
    worldId: 'overworld',
    seed: SEED,
    state: {
      revision: 0,
      blocks: world.blocks,
      inventories: Object.entries(world.players).map(([player, { item }]) => ({
        player,
        state: { slots: [item ?? null, ...Array.from({ length: SLOTS - 1 }, () => null)], selectedSlot: 0 },
      })),
      vitals: Object.keys(world.players).map((player) => ({ player, state: { health: 20, hunger: 20, experience: 0 } })),
      playerPositions: Object.entries(world.players).map(([player, { at }]) => ({ player, at, facing: { yawRadians: 0, pitchRadians: 0 } })),
      entities: world.entities ?? [],
      timeWeather: { timeOfDay: 6_000, weather: 'clear' },
      weatherClock: { remainingSecs: 100_000, seed: 1 },
    },
  }))
  await writeFile(claimsFile, JSON.stringify(claimsFor(secrets)))
  const server = await startServer(stateFile, claimsFile, 'overworld', SEED)
  const players: Record<string, Player> = {}
  try {
    for (const name of Object.keys(world.players)) players[name] = await enter(browser, server, name, secrets[name]!, prepare[name])
    for (const { page } of Object.values(players)) {
      await expect(page.locator('#game-canvas')).toHaveAttribute('data-multiplayer-player-count', String(Object.keys(players).length), { timeout: PLAYER_WAIT_MS })
    }
    await body(players, server)
  } finally {
    await annotateQaStateChanges(Object.values(players).flatMap(({ context }) => context.pages()), test.info().annotations)
    await Promise.all(Object.values(players).map(({ context }) => context.close()))
    await stopServer(server.process)
    await rm(directory, { recursive: true, force: true })
  }
}
