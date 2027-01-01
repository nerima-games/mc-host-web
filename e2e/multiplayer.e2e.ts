import type { ChildProcess } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { blockIdOf, defaultBlockState, encodeBlockState } from '@nerima-games/mc-kernel'
import { expectedTerrain, type TerrainObservation } from '../test/helpers/expected-terrain'
import type { NetworkMessage } from '@nerima-games/mx-multiplayer'
import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test'
import { Option, Result } from 'effect'
import { tsImport } from 'tsx/esm/api'
import { WebSocket } from 'ws'

import { annotateQaStateChanges, test as catalogTest, watchQaStateChanges } from './catalog/cases/measured'
import { claimsFor, startServer as spawnServer, stopServer, type MultiplayerServer } from './helpers/multiplayer-server'
import { callQa } from './helpers/qa'
import { autoStartSessions, startGameSession } from './helpers/session'
import { E2E_MULTIPLAYER_URL } from '../playwright.config'
import { createWorldFromTitle, HOST_WORLD_SEED } from './helpers/title'

const LEGACY_SECRETS = {
  'alice-e2e': 'alice-e2e-registration-secret',
  'bob-e2e': 'bob-e2e-registration-secret',
} as const

type GameplaySnapshot = {
  readonly mode: 'survival' | 'creative'
  readonly dimension: 'overworld' | 'nether' | 'end'
  readonly inventory: {
    readonly slots: ReadonlyArray<Readonly<{ readonly item: string; readonly count: number }> | null>
  }
  readonly pose: {
    readonly feetPosition: { readonly x: number; readonly y: number; readonly z: number }
  }
  readonly vitals: {
    readonly healthPoints: number
  }
  readonly renderedEntities: ReadonlyArray<{
    readonly id: string
    readonly kind: string
  }>
  readonly ignitionTarget: {
    readonly position: { readonly x: number; readonly y: number; readonly z: number }
    readonly block: number | null
  }
  readonly bedExplosionProbe: {
    readonly block: number | null
  }
}

const snapshot = (page: Page): Promise<GameplaySnapshot> =>
  callQa(page, 'gameplay.snapshot')

const itemCount = (current: GameplaySnapshot, item: string): number =>
  current.inventory.slots.reduce(
    (total, slot) => total + (slot?.item === item ? slot.count : 0),
    0,
  )

const emptySlots = (): ReadonlyArray<null> => Array.from({ length: 36 }, () => null)

const grantPointerLock = async (page: Page): Promise<void> => {
  await page.evaluate(() => {
    const gameCanvas = document.querySelector<HTMLCanvasElement>('#game-canvas')
    if (gameCanvas === null) throw new Error('missing game canvas')
    Object.defineProperty(document, 'pointerLockElement', {
      configurable: true,
      get: () => gameCanvas,
    })
    document.dispatchEvent(new Event('pointerlockchange'))
  })
}

const useTargetedBlock = async (page: Page): Promise<void> => {
  const canvas = page.locator('#game-canvas')
  await canvas.hover()
  await grantPointerLock(page)
  await canvas.click({ button: 'right' })
}

const createCreativeWorld = async (page: Page, name: string, bootTimeout?: number): Promise<string> => {
  await autoStartSessions(page)
  await page.goto('/')
  await createWorldFromTitle(page, { name, mode: 'creative', seed: HOST_WORLD_SEED })
  await expect(page.locator('body')).toHaveAttribute(
    'data-mc-compose-boot',
    'running',
    bootTimeout === undefined ? undefined : { timeout: bootTimeout },
  )
  expect((await snapshot(page)).mode).toBe('creative')
  // Callers add a multiplayer query to this URL, which only a saved world's load URL keeps.
  await callQa(page, 'persistence.flush')
  await expect(page).toHaveURL(/\?session=[^&]+$/u)
  return page.url()
}

const createSurvivalWorld = async (page: Page, name: string, bootTimeout?: number): Promise<string> => {
  await autoStartSessions(page)
  await page.goto('/')
  await createWorldFromTitle(page, { name, seed: HOST_WORLD_SEED })
  await expect(page.locator('body')).toHaveAttribute(
    'data-mc-compose-boot',
    'running',
    bootTimeout === undefined ? undefined : { timeout: bootTimeout },
  )
  await callQa(page, 'gameplay.seedCreativePlacementEncounter')
  await page.keyboard.press('Escape')
  await expect(page.locator('body')).toHaveAttribute('data-session-paused', 'true')
  await callQa(page, 'persistence.flush')
  await expect(page.locator('body')).toHaveAttribute('data-session-persistence', 'saved')
  expect((await snapshot(page)).mode).toBe('survival')
  return page.url()
}

const multiplayerUrl = (
  sessionUrl: string,
  player: string,
  name: string,
  serverUrl = E2E_MULTIPLAYER_URL,
): string => {
  const url = new URL(sessionUrl)
  url.searchParams.set('multiplayer', serverUrl)
  url.searchParams.set('player', player)
  url.searchParams.set('multiplayerName', name)
  return url.href
}

const canvasRevision = async (page: Page): Promise<number> =>
  Number(await page.locator('#game-canvas').getAttribute('data-multiplayer-revision'))

type WireMessage = { readonly _tag: string; readonly [key: string]: unknown }

const { encodeFrame, PlayerId } = await tsImport(
  '@nerima-games/mx-multiplayer',
  import.meta.url,
) as typeof import('@nerima-games/mx-multiplayer')

const encode = (message: NetworkMessage): string => {
  const result = encodeFrame(message)
  if (result._tag === 'Failure') throw result.failure
  return result.success
}

type WireMessageReader = {
  readonly next: () => Promise<WireMessage>
  readonly close: () => void
}

const createWireMessageReader = (socket: WebSocket): WireMessageReader => {
  const messages: WireMessage[] = []
  const waiters: Array<{
    readonly resolve: (message: WireMessage) => void
    readonly reject: (error: Error) => void
  }> = []
  let failure: Error | undefined

  const cleanup = (): void => {
    socket.off('error', onError)
    socket.off('close', onClose)
    socket.off('message', onMessage)
  }

  const fail = (error: Error): void => {
    if (failure !== undefined) return
    failure = error
    cleanup()
    while (waiters.length > 0) waiters.shift()?.reject(error)
  }

  const onError = (error: Error): void => fail(error)
  const onClose = (code: number, reason: Buffer): void =>
    fail(new Error(`socket closed before receiving a message (${String(code)}): ${reason.toString()}`))
  const onMessage = (data: Buffer): void => {
    try {
      const frame = JSON.parse(data.toString()) as WireMessage & { readonly message?: WireMessage }
      const message = frame.message ?? frame
      const waiter = waiters.shift()
      if (waiter === undefined) messages.push(message)
      else waiter.resolve(message)
    } catch (error) {
      fail(error instanceof Error ? error : new Error(String(error)))
    }
  }

  const next = (): Promise<WireMessage> => {
    const message = messages.shift()
    if (message !== undefined) return Promise.resolve(message)
    if (failure !== undefined) return Promise.reject(failure)
    return new Promise((resolve, reject) => waiters.push({ resolve, reject }))
  }

  socket.on('error', onError)
  socket.on('close', onClose)
  socket.on('message', onMessage)
  return {
    next,
    close: cleanup,
  }
}

const receiveMessageBefore = (reader: WireMessageReader, timeoutMs: number): Promise<WireMessage> => {
  let timeout: ReturnType<typeof setTimeout> | undefined
  const timeoutPromise = new Promise<WireMessage>((_, reject) => {
    timeout = setTimeout(() => reject(new Error(`timed out after ${String(timeoutMs)}ms`)), timeoutMs)
  })
  return Promise.race([reader.next(), timeoutPromise]).finally(() => {
    if (timeout !== undefined) clearTimeout(timeout)
  })
}

const receiveMessageWithTag = async (reader: WireMessageReader, tag: string): Promise<WireMessage> => {
  const deadline = Date.now() + 5_000
  const observedTags: string[] = []
  try {
    while (Date.now() < deadline) {
      const message = await receiveMessageBefore(reader, deadline - Date.now())
      if (message._tag === tag) return message
      observedTags.push(message._tag)
    }
  } catch (error) {
    throw new Error(
      `did not receive ${tag} within 5000ms; observed ${observedTags.join(', ') || 'no messages'}`,
      { cause: error },
    )
  }
  throw new Error(`did not receive ${tag} within 5000ms; observed ${observedTags.join(', ') || 'no messages'}`)
}

const expectOutOfBoundsPlacementRejection = async (
  minimumRevision: number,
  serverUrl = E2E_MULTIPLAYER_URL,
): Promise<void> => {
  const socket = new WebSocket(serverUrl)
  let reader: WireMessageReader | undefined
  try {
    await new Promise<void>((resolve, reject) => {
      socket.once('open', resolve)
      socket.once('error', reject)
    })
    reader = createWireMessageReader(socket)
    socket.send(JSON.stringify({
      _tag: 'PlayerResume',
      player: 'invalid-mutation-e2e',
    }))
    expect(await reader.next()).toMatchObject({ _tag: 'PlayerResumeAccepted' })

    socket.send(encode({
      _tag: 'PlayerJoin',
      player: 'invalid-mutation-e2e',
      name: 'Invalid Mutation Probe',
      at: { x: 0, y: 64, z: 0 },
    } as NetworkMessage))
    const worldSnapshot: WireMessage = await reader.next()
    expect(worldSnapshot).toMatchObject({ _tag: 'WorldSnapshot' })
    const revision = worldSnapshot['revision']
    if (typeof revision !== 'number') throw new Error('world snapshot lacks a numeric revision')
    expect(revision).toBeGreaterThanOrEqual(minimumRevision)

    const stone = Option.getOrThrow(blockIdOf('stone'))
    const state = Result.getOrThrow(Result.flatMap(
      defaultBlockState(stone),
      (values) => encodeBlockState(stone, values),
    ))
    const at = { x: 30_000_001, y: 64, z: 0 }
    socket.send(encode({
      _tag: 'BlockPlace',
      player: 'invalid-mutation-e2e',
      at,
      block: 'stone',
      state,
    } as NetworkMessage))
    expect(await receiveMessageWithTag(reader, 'BlockMutationRejected')).toMatchObject({
      _tag: 'BlockMutationRejected',
      operation: 'place',
      reason: 'out-of-bounds',
      at,
      revision,
    })
  } finally {
    reader?.close()
    socket.close()
  }
}

// `bootTimeout` defaults to Playwright's own default (undefined => no
// `{ timeout }` override) for every existing caller. Two full game clients
// booting concurrently in one browser context — only the two-Creative-
// sessions test does this — measurably outlasts the bare 5s default on a
// real CI runner. That test threads `bootTimeout` through THREE call
// sites of this same contention: both `openPlayer` joins, and Bob's own
// reconnection after `bob.page.close()` — a plain `connectPage` call, not
// an `openPlayer` one, but booting a full client back into a context where
// Alice's is still live is the identical shape and needs the same budget.
const connectPage = async (
  page: Page,
  url: string,
  registrationToken?: string,
  bootTimeout?: number,
): Promise<void> => {
  if (registrationToken !== undefined) {
    const parsed = new URL(url)
    const serverUrl = parsed.searchParams.get('multiplayer')
    const player = parsed.searchParams.get('player')
    if (serverUrl === null || player === null) throw new Error('multiplayer URL lacks auth fields')
    const sessionId = await page.locator('body').getAttribute('data-session-id')
    if (sessionId === null) throw new Error('multiplayer session lacks an id')
    const key = `tsumiki-lands:multiplayer-registration:${JSON.stringify([serverUrl, sessionId, player])}`
    await page.evaluate(({ key: storageKey, token }) => {
      window.sessionStorage.setItem(storageKey, token)
    }, { key, token: registrationToken })
  }
  await autoStartSessions(page)
  await page.goto(url)
  const canvas = page.locator('#game-canvas')
  await expect(page.locator('body')).toHaveAttribute(
    'data-mc-compose-boot',
    'running',
    bootTimeout === undefined ? undefined : { timeout: bootTimeout },
  )
  await expect(canvas).toHaveAttribute('data-multiplayer-connection', 'connected')
}

// Servers still running when a test ends. A failure before a test's `try`, or in a
// `finally` step that precedes `stopServer`, would otherwise leave the child running.
const startedServers: ChildProcess[] = []

const startServer = async (...args: Parameters<typeof spawnServer>): Promise<MultiplayerServer> => {
  const server = await spawnServer(...args)
  startedServers.push(server.process)
  return server
}

test.afterEach(async () => {
  await Promise.all(startedServers.splice(0).map(stopServer))
})

const openPlayer = async (
  browser: Browser,
  worldName: string,
  player: string,
  name: string,
  serverUrl = E2E_MULTIPLAYER_URL,
  registrationToken?: string,
  createWorld: (page: Page, name: string, bootTimeout?: number) => Promise<string> = createCreativeWorld,
  existingContext?: BrowserContext,
  bootTimeout?: number,
): Promise<{ readonly context: BrowserContext; readonly page: Page; readonly url: string }> => {
  const context = existingContext ?? await browser.newContext()
  if (existingContext === undefined) await watchQaStateChanges(context)
  const page = await context.newPage()
  const sessionUrl = await createWorld(page, worldName, bootTimeout)
  if (createWorld !== createSurvivalWorld) {
    await callQa<GameplaySnapshot>(page, 'gameplay.seedCreativePlacementEncounter')
    await page.keyboard.press('Escape')
    await expect(page.locator('body')).toHaveAttribute('data-session-paused', 'true')
    await callQa(page, 'persistence.flush')
    await expect(page.locator('body')).toHaveAttribute('data-session-persistence', 'saved')
  }
  const url = multiplayerUrl(sessionUrl, player, name, serverUrl)
  await connectPage(page, url, registrationToken, bootTimeout)
  return { context, page, url }
}

/** Where the server on E2E_MULTIPLAYER_URL (seed 0) puts a new player; a world made from HOST_WORLD_SEED starts elsewhere. */
const SHARED_SERVER_SPAWN = { x: 0, y: 80, z: 0 }

catalogTest('joins a saved world from the title screen multiplayer form', { tag: ['@catalog:t1/S-01'] }, async ({ page }) => {
  await createCreativeWorld(page, 'Title Multiplayer E2E')
  await page.keyboard.press('Escape')
  await Promise.all([
    page.waitForURL((url) => url.pathname === '/'),
    page.getByTestId('save-quit-button').click(),
  ])
  await expect(page.locator('body')).toHaveAttribute('data-mc-compose-route', 'title')
  await autoStartSessions(page)
  await page.goto('/?multiplayer-dev=1')
  await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')
  await expect(page.locator('#multiplayer-join')).toBeVisible()

  await page.locator('#multiplayer-name').fill('Title Player')
  await page.locator('#multiplayer-player').fill('title-player-e2e')
  await page.locator('#multiplayer-url').fill(E2E_MULTIPLAYER_URL)
  await page.locator('#multiplayer-join-button').click()

  await expect(page.locator('#game-canvas')).toHaveAttribute(
    'data-multiplayer-connection',
    'connected',
  )
  await expect(page.locator('#multiplayer-status')).toHaveText('Connected as Title Player')
  await expect.poll(async () => (await snapshot(page)).pose.feetPosition).toEqual(SHARED_SERVER_SPAWN)
  expect(new URL(page.url()).searchParams.get('player')).toBe('title-player-e2e')
})

test('does not explode or mutate a Nether bed in multiplayer', async ({ page }) => {
  const stateDirectory = await mkdtemp(join(tmpdir(), 'mc-compose-multiplayer-e2e-'))
  const stateFile = join(stateDirectory, 'state.json')
  const claimsFile = join(stateDirectory, 'claims.json')
  const player = 'alice-e2e'
  await writeFile(stateFile, `${JSON.stringify({
    format: 1,
    worldId: 'nether',
    seed: HOST_WORLD_SEED,
    state: {
      // The local fixture advances before the multiplayer connection is established.
      // Keep the server snapshot newer so the client accepts it during reconciliation.
      revision: 4,
      blocks: [],
      inventories: [{
        player,
        state: { slots: [{ item: 'stone', count: 2 }, ...emptySlots().slice(1)], selectedSlot: 0 },
      }],
      playerPositions: [{
        player,
        at: { x: 8.5, y: 65, z: 10.5 },
        facing: { yawRadians: 0, pitchRadians: 0 },
      }],
    },
  })}\n`, 'utf8')
  await writeFile(claimsFile, `${JSON.stringify(claimsFor({
    [player]: LEGACY_SECRETS[player],
  }))}\n`, 'utf8')
    const server = await startServer(stateFile, claimsFile, 'nether', HOST_WORLD_SEED)

  try {
    const sessionUrl = await createCreativeWorld(page, 'Multiplayer Nether Bed E2E')
    await callQa<GameplaySnapshot>(page, 'gameplay.seedCreativePlacementEncounter')
    const seeded = await callQa<GameplaySnapshot>(page, 'gameplay.seedBedExplosionEncounter')
    expect(seeded.dimension).toBe('nether')
    expect(seeded.bedExplosionProbe.block).not.toBeNull()
    expect(seeded.bedExplosionProbe.block).not.toBe(0)
    await page.keyboard.press('Escape')
    await expect(page.locator('body')).toHaveAttribute('data-session-paused', 'true')
    await callQa(page, 'persistence.flush')
    await expect(page.locator('body')).toHaveAttribute('data-session-persistence', 'saved')
    await connectPage(
      page,
      multiplayerUrl(sessionUrl, player, 'Alice', server.url),
      LEGACY_SECRETS[player],
    )
    const before = await snapshot(page)
    expect(before.dimension).toBe('nether')
    expect(before.bedExplosionProbe.block).toBe(seeded.bedExplosionProbe.block)
    await expect.poll(() => canvasRevision(page)).toBe(4)
    const revisionBeforeUse = await canvasRevision(page)

    await useTargetedBlock(page)

    await expect(page.locator('body')).toHaveAttribute('data-sleep-result', 'unavailable')
    const after = await snapshot(page)
    expect(after.bedExplosionProbe.block).toBe(before.bedExplosionProbe.block)
    expect(after.vitals.healthPoints).toBe(before.vitals.healthPoints)
    expect(await canvasRevision(page)).toBe(revisionBeforeUse)
    await expect(page.locator('body')).not.toHaveAttribute('data-bed-explosion-request')
  } finally {
    await stopServer(server.process)
    await rm(stateDirectory, { recursive: true, force: true })
  }
})

test('fires a bow through the authoritative multiplayer server', async ({ browser }) => {
  const stateDirectory = await mkdtemp(join(tmpdir(), 'mc-compose-multiplayer-e2e-'))
  const stateFile = join(stateDirectory, 'state.json')
  const claimsFile = join(stateDirectory, 'claims.json')
  const player = 'alice-e2e'
  await writeFile(stateFile, `${JSON.stringify({
    format: 1,
    worldId: 'overworld',
    seed: 0,
    state: {
      // The browser advances its local revision while creating the Survival world.
      revision: 4,
      blocks: [],
      inventories: [{
        player,
        state: {
          slots: [{ item: 'bow', count: 1 }, { item: 'arrow', count: 2 }, ...emptySlots().slice(2)],
          selectedSlot: 0,
        },
      }],
      playerPositions: [{
        player,
        at: { x: 8.5, y: 65, z: 10.5 },
        facing: { yawRadians: 0, pitchRadians: 0 },
      }],
      vitals: [{ player, state: { health: 20, hunger: 20, experience: 0 } }],
      timeWeather: { timeOfDay: 6_000, weather: 'clear' },
      containers: [],
      furnaces: [],
      villagerTrades: [],
      entities: [],
    },
  })}\n`, 'utf8')
  await writeFile(claimsFile, `${JSON.stringify(claimsFor({
    [player]: LEGACY_SECRETS[player],
  }))}\n`, 'utf8')
  const server = await startServer(stateFile, claimsFile)
  let alice: Awaited<ReturnType<typeof openPlayer>> | undefined

  try {
    const playerSession = await openPlayer(
      browser,
      'Authoritative Bow E2E',
      player,
      'Alice',
      server.url,
      LEGACY_SECRETS[player],
      createSurvivalWorld,
    )
    alice = playerSession
    const canvas = playerSession.page.locator('#game-canvas')
    await expect.poll(() => canvasRevision(playerSession.page)).toBe(4)
    await expect.poll(async () => itemCount(await snapshot(playerSession.page), 'bow')).toBe(1)
    await expect.poll(async () => itemCount(await snapshot(playerSession.page), 'arrow')).toBe(2)
    const before = await snapshot(playerSession.page)
    expect(before.renderedEntities).not.toEqual(
      expect.arrayContaining([expect.objectContaining({ kind: 'arrow' })]),
    )
    const revisionBeforeDraw = await canvasRevision(playerSession.page)

    await canvas.hover()
    await grantPointerLock(playerSession.page)
    await playerSession.page.mouse.down({ button: 'right' })
    await playerSession.page.waitForTimeout(350)
    expect(await canvasRevision(playerSession.page)).toBe(revisionBeforeDraw)
    expect(itemCount(await snapshot(playerSession.page), 'arrow')).toBe(2)
    await playerSession.page.mouse.up({ button: 'right' })

    // A minimally-drawn arrow lands within a block of the shooter, and the
    // server converts a stuck arrow into an `:arrow:pickup:` item-drop the
    // frame it lands — the in-flight `kind: 'arrow'` entity exists for less
    // than one snapshot round-trip, so polling for it can only ever pass by
    // luck (this assertion was red on main long before Wave 0). The drop's id
    // is derived exclusively from the server-side arrow entity, so its arrival
    // in the client's render list proves the same round-trip — spawn, flight
    // simulation, impact conversion, entity delta, client render —
    // deterministically. Rendering a long-lived transient entity needs a QA
    // pause hook; deferred.
    await expect.poll(async () => (await snapshot(playerSession.page)).renderedEntities).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: 'dropped_item',
          id: expect.stringMatching(/:arrow:pickup:/u),
        }),
      ]),
    )
    await expect.poll(() => canvasRevision(playerSession.page)).toBeGreaterThan(revisionBeforeDraw)
    await expect.poll(async () => itemCount(await snapshot(playerSession.page), 'arrow')).toBe(1)
  } finally {
    await alice?.context.close()
    await stopServer(server.process)
    await rm(stateDirectory, { recursive: true, force: true })
  }
})

// A seed no other fixture uses, so terrain generated from the local default
// seed (20260728) or from seed 0 cannot match it by accident.
const SERVER_SEED = 1_234_567
const TERRAIN_EDIT = { x: 3, y: 100, z: 3 }

test('generates the world from the server seed and replays the server block edit over a saved world with another seed', { tag: ['@ledger:multiplayer/seed-handshake'] }, async ({ browser }) => {
  test.setTimeout(90_000)
  const stateDirectory = await mkdtemp(join(tmpdir(), 'mc-compose-multiplayer-e2e-'))
  const stateFile = join(stateDirectory, 'state.json')
  const claimsFile = join(stateDirectory, 'claims.json')
  const player = 'alice-e2e'
  await writeFile(stateFile, `${JSON.stringify({
    format: 1,
    worldId: 'overworld',
    seed: SERVER_SEED,
    state: {
      revision: 4,
      blocks: [{ at: TERRAIN_EDIT, block: 'stone' }],
      inventories: [{
        player,
        state: { slots: [{ item: 'stone', count: 2 }, ...emptySlots().slice(1)], selectedSlot: 0 },
      }],
      playerPositions: [{
        player,
        at: { x: 8.5, y: 80, z: 10.5 },
        facing: { yawRadians: 0, pitchRadians: 0 },
      }],
    },
  })}\n`, 'utf8')
  await writeFile(claimsFile, `${JSON.stringify(claimsFor({ [player]: LEGACY_SECRETS[player] }))}\n`, 'utf8')
  const server = await startServer(stateFile, claimsFile, 'overworld', SERVER_SEED)
  let alice: Awaited<ReturnType<typeof openPlayer>> | undefined
  try {
    // The saved world is created first, from the host's own seed.
    const session = await openPlayer(browser, 'Server Seed Multiplayer E2E', player, 'Alice', server.url, LEGACY_SECRETS[player])
    alice = session
    const observed = await callQa<TerrainObservation>(session.page, 'world.terrain')
    expect(observed.seed).toBe(SERVER_SEED)
    const expected = await expectedTerrain(SERVER_SEED, observed.columns)
    const edited = expected.map((column) => (
      column.x === TERRAIN_EDIT.x && column.z === TERRAIN_EDIT.z
        ? { ...column, top: TERRAIN_EDIT.y, block: Option.getOrThrow(blockIdOf('stone')) }
        : column
    ))
    await expect.poll(async () => (await callQa<TerrainObservation>(session.page, 'world.terrain')).columns).toEqual(edited)

    // Saving is suspended: a flush fails and the saved world keeps the host's seed.
    await expect(callQa(session.page, 'persistence.flush')).rejects.toThrow('QA command failed: persistence.flush')
    await annotateQaStateChanges([session.page], test.info().annotations)
    await session.page.close()
    const reopened = await session.context.newPage()
    const savedUrl = new URL(session.url)
    for (const key of ['multiplayer', 'player', 'multiplayerName']) savedUrl.searchParams.delete(key)
    await autoStartSessions(reopened)
    await reopened.goto(savedUrl.href)
    await expect(reopened.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running', { timeout: 30_000 })
    expect((await callQa<TerrainObservation>(reopened, 'world.terrain')).seed).toBe(HOST_WORLD_SEED)
  } finally {
    await alice?.context.close()
    await stopServer(server.process)
    await rm(stateDirectory, { recursive: true, force: true })
  }
})

test('synchronizes two Creative browser sessions through the authoritative server', async ({ browser }) => {
  // Two browser clients boot and join the authoritative server inside this one test.
  // On CI (ubuntu-latest, browser shard 2, workers 1) six passing runs took 40.2–82.7 s
  // (median 62.3 s), three over the 60 s default; 120 s is about 1.45x the slowest run.
  test.setTimeout(120_000)
  const stateDirectory = await mkdtemp(join(tmpdir(), 'mc-compose-multiplayer-e2e-'))
  const stateFile = join(stateDirectory, 'state.json')
  const claimsFile = join(stateDirectory, 'claims.json')
  const placementPose = { x: 8.5, y: 65, z: 10.5 }
  await writeFile(stateFile, `${JSON.stringify({
    format: 1,
    worldId: 'overworld',
    seed: HOST_WORLD_SEED,
    state: {
      revision: 0,
      // The QA placement encounter clears its target cell in the client's local
      // chunk store only. The server reads unedited cells from seed-0 generated
      // terrain, which is solid stone at (8,66,9) since mc-worldgen 0.9.x, so
      // the placement is rejected as occupied. A broken cell persists as a
      // null override, so the same value clears the cell on the server.
      blocks: [{ at: { x: 8, y: 66, z: 9 }, block: null }],
      // mc-sim 0.2.1's `restoreStorage` rejects any `slots` array whose length is
      // not exactly 36 (`PlayerStorageValidationError: expected exactly 36
      // slots` — see `player-storage.js`'s `hasExactKeys`/length check). The
      // fixture below used to send just one slot; that was already invalid by
      // this contract, but nothing on the path from this state file to
      // `AuthoritativeSnapshot` (`apps/multiplayer-server/inventory-state.ts`'s
      // `cloneInventory`, which is a 1:1 `.map`, not a pad-to-36) ever
      // normalized it, and nothing rejected it either before 0.2.1's stricter
      // validation. The first `AuthoritativeSnapshot` this fixture reaches — as
      // soon as Bob joins — now throws inside `apps/web/main.ts`'s
      // `applyNetworkInventory`, which crashes Alice's frame loop and freezes
      // `data-multiplayer-player-count` at its initial value. Pad to 36 the
      // same way the other multiplayer fixtures in this file already do
      // (`emptySlots().slice(n)`, see lines above for the bow/nether-bed
      // fixtures) rather than loosening the product's validation.
      inventories: [{
        player: 'alice-e2e',
        state: { slots: [{ item: 'stone', count: 2 }, ...emptySlots().slice(1)], selectedSlot: 0 },
      }],
      playerPositions: ['alice-e2e', 'bob-e2e'].map((player) => ({
        player,
        at: placementPose,
        facing: { yawRadians: 0, pitchRadians: 0 },
      })),
    },
  })}\n`, 'utf8')
  await writeFile(claimsFile, `${JSON.stringify(claimsFor(LEGACY_SECRETS))}\n`, 'utf8')
  const server = await startServer(stateFile, claimsFile, 'overworld', HOST_WORLD_SEED)
  const playerContext = await browser.newContext()
  const alice = await openPlayer(
    browser,
    'Alice Multiplayer E2E',
    'alice-e2e',
    'Alice',
    server.url,
    LEGACY_SECRETS['alice-e2e'],
    createCreativeWorld,
    playerContext,
  )
  await alice.page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => 'hidden',
    })
    document.dispatchEvent(new Event('visibilitychange'))
  })
  // Bob boots a second full game client into the same browser context while
  // Alice's is already running — the only scenario in this file with two
  // concurrent clients — which measurably outlasts the bare 5s boot-wait
  // default on a real CI runner (confirmed flaky there: same commit's CI run
  // failed on this wait once, passed on the automatic retry).
  const bob = await openPlayer(
    browser,
    'Bob Multiplayer E2E',
    'bob-e2e',
    'Bob',
    server.url,
    LEGACY_SECRETS['bob-e2e'],
    createCreativeWorld,
    playerContext,
    20_000,
  )
  try {
    const aliceCanvas = alice.page.locator('#game-canvas')
    const bobCanvas = bob.page.locator('#game-canvas')
    await expect(aliceCanvas).toHaveAttribute('data-multiplayer-player-count', '2')
    await expect(bobCanvas).toHaveAttribute('data-multiplayer-player-count', '2')

    await expect.poll(async () => (await snapshot(alice.page)).renderedEntities).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: 'multiplayer:bob-e2e', kind: 'player' }),
      ]),
    )
    await expect.poll(async () => (await snapshot(bob.page)).renderedEntities).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: 'multiplayer:alice-e2e', kind: 'player' }),
      ]),
    )

    const aliceSeed = await snapshot(alice.page)
    expect(aliceSeed.ignitionTarget.block).toBe(0)
    const revisionBeforePlace = await canvasRevision(alice.page)
    await callQa<GameplaySnapshot>(alice.page, 'gameplay.requestMultiplayerBlockPlacement')
    await expect.poll(() => canvasRevision(alice.page)).toBe(revisionBeforePlace + 1)
    await expect.poll(() => canvasRevision(bob.page)).toBe(revisionBeforePlace + 1)
    const placedBlock = (await snapshot(alice.page)).ignitionTarget.block
    expect(placedBlock).not.toBeNull()
    expect(placedBlock).not.toBe(0)
    await expect.poll(async () => (await snapshot(bob.page)).ignitionTarget.block).toBe(placedBlock)

    await callQa<GameplaySnapshot>(alice.page, 'gameplay.requestMultiplayerBlockBreak')
    const revisionAfterBreak = revisionBeforePlace + 2
    await expect.poll(() => canvasRevision(alice.page)).toBe(revisionAfterBreak)
    await expect.poll(() => canvasRevision(bob.page)).toBe(revisionAfterBreak)
    await expect.poll(async () => (await snapshot(bob.page)).ignitionTarget.block).toBe(0)

    const chatPayload = '<img src=x onerror=alert(1)> hello'
    await alice.page.locator('#game-canvas').focus()
    await alice.page.keyboard.press('KeyT')
    const chatInput = alice.page.getByTestId('input-S19-chat')
    await chatInput.fill(chatPayload)
    await chatInput.press('Enter')
    await expect(bob.page.locator('#multiplayer-chat-log li').last()).toHaveText(
      `<Alice> ${chatPayload}`,
    )
    await expect(bob.page.locator('#multiplayer-chat-log img')).toHaveCount(0)

    for (let index = 0; index < 51; index += 1) {
      await chatInput.fill(`bounded message ${index}`)
      await chatInput.press('Enter')
    }
    await expect(bob.page.locator('#multiplayer-chat-log li')).toHaveCount(50)
    await expect(bob.page.locator('#multiplayer-chat-log li').first()).toHaveText(
      '<Alice> bounded message 1',
    )

    const authoritativeX = (await snapshot(alice.page)).pose.feetPosition.x
    await callQa<GameplaySnapshot>(alice.page, 'gameplay.setMultiplayerInvalidPose')
    await expect(alice.page.locator('#multiplayer-status')).toContainText('corrected')
    await expect.poll(async () => Math.abs(
      (await snapshot(alice.page)).pose.feetPosition.x - authoritativeX,
    )).toBeLessThan(2)
    await expect.poll(async () => Math.abs(
      (await snapshot(alice.page)).pose.feetPosition.x - authoritativeX,
    )).toBeLessThan(2)

    // Revisions can advance from unrelated updates, so the probe uses its join snapshot and the clients only need agreement, floored at revisionAfterBreak.
    await expectOutOfBoundsPlacementRejection(revisionAfterBreak, server.url)
    await expect(aliceCanvas).toHaveAttribute('data-multiplayer-player-count', '2')
    await expect.poll(async () => (await canvasRevision(alice.page)) - (await canvasRevision(bob.page)))
      .toBe(0)
    expect(await canvasRevision(alice.page)).toBeGreaterThanOrEqual(revisionAfterBreak)

    await bob.page.close()
    await expect(aliceCanvas).toHaveAttribute('data-multiplayer-player-count', '1')

    const reconnectedBob = await bob.context.newPage()
    // Same concurrent-client contention as Bob's initial join above (Alice's
    // client is still fully live in this context) — confirmed flaky on CI at
    // the bare 5s default (trace: timed out at ~5.2s, still "starting").
    await connectPage(reconnectedBob, bob.url, undefined, 20_000)
    await expect(aliceCanvas).toHaveAttribute('data-multiplayer-player-count', '2')
    await expect(reconnectedBob.locator('#game-canvas')).toHaveAttribute(
      'data-multiplayer-player-count',
      '2',
    )
    await expect.poll(async () => (await canvasRevision(reconnectedBob)) - (await canvasRevision(alice.page)))
      .toBe(0)
    expect(await canvasRevision(reconnectedBob)).toBeGreaterThanOrEqual(revisionAfterBreak)
    await expect.poll(async () => (await snapshot(reconnectedBob)).ignitionTarget.block).toBe(0)
  } finally {
    await playerContext.close()
    await stopServer(server.process)
    await rm(stateDirectory, { recursive: true, force: true })
  }
})

test('multiplayer hotbar selection updates before the network round trip, not after (regression for the stale-selection race)', async ({ page }) => {
  const stateDirectory = await mkdtemp(join(tmpdir(), 'mc-compose-multiplayer-e2e-'))
  const stateFile = join(stateDirectory, 'state.json')
  const claimsFile = join(stateDirectory, 'claims.json')
  const player = 'alice-e2e'
  await writeFile(stateFile, `${JSON.stringify({
    format: 1,
    worldId: 'overworld',
    seed: 0,
    state: {
      revision: 4,
      blocks: [],
      inventories: [{
        player,
        state: {
          slots: [{ item: 'stone', count: 5 }, { item: 'dirt', count: 5 }, ...emptySlots().slice(2)],
          selectedSlot: 0,
        },
      }],
      playerPositions: [{
        player,
        at: { x: 8.5, y: 65, z: 10.5 },
        facing: { yawRadians: 0, pitchRadians: 0 },
      }],
    },
  })}\n`, 'utf8')
  await writeFile(claimsFile, `${JSON.stringify(claimsFor({ [player]: LEGACY_SECRETS[player] }))}\n`, 'utf8')
  const server = await startServer(stateFile, claimsFile)
  let holding = false
  let toClient: ((data: string) => void) | undefined
  const held: Array<{ readonly data: string | Buffer; readonly deliver: () => void }> = []

  try {
    await page.routeWebSocket(server.url, (client) => {
      const upstream = client.connectToServer()
      toClient = (data) => client.send(data)
      upstream.onMessage((data) => {
        const deliver = (): void => client.send(data)
        if (holding) held.push({ data, deliver })
        else deliver()
      })
    })
    const sessionUrl = await createCreativeWorld(page, 'Hotbar Race E2E')
    await page.keyboard.press('Escape')
    await expect(page.locator('body')).toHaveAttribute('data-session-paused', 'true')
    await callQa(page, 'persistence.flush')
    await expect(page.locator('body')).toHaveAttribute('data-session-persistence', 'saved')
    await connectPage(page, multiplayerUrl(sessionUrl, player, 'Alice', server.url), LEGACY_SECRETS[player])
    await expect.poll(() => canvasRevision(page)).toBe(4)

    // Reads what a right-click would act on: the HUD's `data-selected` marker.
    const hudHotbar = page.locator('#hud-root [data-mx-ui="hotbar"]')
    const selectedSlotIndex = (): Promise<number> =>
      hudHotbar.locator('[data-mx-ui="slot"]').evaluateAll((slots) =>
        slots.findIndex((slot) => slot.hasAttribute('data-selected')),
      )
    expect(await selectedSlotIndex()).toBe(0)

    // With every server reply held back, only the client itself can move the selection.
    holding = true
    await page.keyboard.press('Digit2')
    await expect.poll(selectedSlotIndex).toBe(1)
    await expect.poll(() => held.some(({ data }) => {
      const frame = JSON.parse(data.toString()) as WireMessage & { readonly message?: WireMessage }
      const message = frame.message ?? frame
      return message._tag === 'PlayerInventoryDelta' && JSON.stringify(message).includes('"selectedSlot":1')
    })).toBe(true)

    holding = false
    for (const { deliver } of held.splice(0)) deliver()
    // The client applies server messages in order, so a chat row sent behind the reply
    // shows that the reply has been applied. The HUD is redrawn by the next counted frame.
    const applied = 'selection reply applied'
    toClient?.(encode({ _tag: 'Chat', player: PlayerId.make(player), text: applied }))
    await expect(page.locator('#multiplayer-chat-log li').last()).toContainText(applied)
    const framesDrawn = async (): Promise<number> => Number(await page.locator('body').getAttribute('data-frames'))
    const framesAtApply = await framesDrawn()
    await expect.poll(framesDrawn).toBeGreaterThan(framesAtApply)
    expect(await selectedSlotIndex()).toBe(1)
  } finally {
    await stopServer(server.process)
    await rm(stateDirectory, { recursive: true, force: true })
  }
})

// Regression for: a connected multiplayer player could not craft anything at
// all. `activateInventoryTarget`'s multiplayer branch (main.ts) diverts every
// hotbar/main slot click into the network `moveInventoryItem`/selection flow
// and never calls `clickInventoryItem`, so `inventoryCarried` — the only
// thing `interactCraftingCellFromInventory` reads to fill a grid cell — stayed
// permanently `undefined`. Grid cells never received an item and the output
// button stayed `aria-disabled="true"` forever; a real click on it timed out
// against a genuinely disabled control. The fix reuses the local-only
// `pickupInventoryItem`/`carried` primitives (a read of `world.inventory`, never
// a `.click()` mutation of it) so the crafting grid stays client-local staging:
// nothing leaves the server-authoritative inventory until `requestCrafting`
// submits the grid contents and the server consumes the real slots itself.
test('a connected multiplayer player can craft (regression for the empty-grid defect)', async ({ page }) => {
  const stateDirectory = await mkdtemp(join(tmpdir(), 'mc-compose-multiplayer-e2e-'))
  const stateFile = join(stateDirectory, 'state.json')
  const claimsFile = join(stateDirectory, 'claims.json')
  const player = 'alice-e2e'
  await writeFile(stateFile, `${JSON.stringify({
    format: 1,
    worldId: 'overworld',
    seed: HOST_WORLD_SEED,
    state: {
      revision: 4,
      blocks: [],
      inventories: [{
        player,
        state: {
          slots: [{ item: 'oak_planks', count: 4 }, ...emptySlots().slice(1)],
          selectedSlot: 0,
        },
      }],
      playerPositions: [{
        player,
        at: { x: 8.5, y: 65, z: 10.5 },
        facing: { yawRadians: 0, pitchRadians: 0 },
      }],
    },
  })}\n`, 'utf8')
  await writeFile(claimsFile, `${JSON.stringify(claimsFor({ [player]: LEGACY_SECRETS[player] }))}\n`, 'utf8')
  const server = await startServer(stateFile, claimsFile, 'overworld', HOST_WORLD_SEED)

  try {
    await startGameSession(page, 'mp-crafting-e2e')
    await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')
    await page.keyboard.press('Escape')
    await expect(page.locator('body')).toHaveAttribute('data-session-paused', 'true')
    await callQa(page, 'persistence.flush')
    await expect(page.locator('body')).toHaveAttribute('data-session-persistence', 'saved')
    const sessionUrl = page.url()
    await connectPage(page, multiplayerUrl(sessionUrl, player, 'Alice', server.url), LEGACY_SECRETS[player])
    await expect.poll(() => canvasRevision(page)).toBe(4)

    await expect.poll(async () => itemCount(await snapshot(page), 'oak_planks')).toBe(4)
    expect(itemCount(await snapshot(page), 'stick')).toBe(0)

    const inventory = page.locator('#inventory-root')
    const hotbarSlot = inventory.locator('[data-region="hotbar"] [data-slot-index="0"]')
    // Stick is a shaped 1x2 recipe (`['P', 'P']`); the top-left column of the
    // default 2x2 grid is cells 0 and 2.
    const craftingCellTop = inventory.locator('[data-region="crafting-grid"] [data-slot-index="0"]')
    const craftingCellBottom = inventory.locator('[data-region="crafting-grid"] [data-slot-index="2"]')
    const output = inventory.locator('[data-mx-ui="crafting-output"]')
    const outcome = inventory.locator('[data-mx-ui="crafting-outcome"]')

    await page.keyboard.press('KeyE')
    await expect(inventory).toBeVisible()
    await expect(hotbarSlot).toHaveAttribute('aria-label', 'ホットバー 1: オークの板材、4 個')

    // One click selects the whole plank stack as the multiplayer move-source
    // (the same selection `activateInventoryTarget` already uses for
    // slot-to-slot moves); each crafting-grid click below consumes exactly
    // one item from it, so the same selection survives across both
    // placements without re-clicking the hotbar slot in between.
    await hotbarSlot.click()
    await craftingCellTop.click()
    await craftingCellBottom.click()

    // Real state, not a status attribute: `data-crafting-state` and
    // `aria-disabled` are both driven by the local recipe-match preview
    // against the grid's actual contents, never by network-pending status.
    await expect(outcome).toHaveAttribute('data-crafting-state', 'match')
    await expect(output).toHaveAttribute('aria-disabled', 'false')
    await expect(output).toHaveAttribute('aria-label', 'クラフト結果: 棒、4 個')

    // The real gate this defect broke: a genuine click on a genuinely
    // enabled button reaching the server.
    await output.click()

    await expect.poll(async () => ({
      rejection: await page.locator('body').getAttribute('data-crafting-rejection'),
      sticks: itemCount(await snapshot(page), 'stick'),
    })).toEqual({ rejection: null, sticks: 4 })
    await expect.poll(async () => itemCount(await snapshot(page), 'oak_planks')).toBe(2)
    await expect(craftingCellTop).toHaveAttribute('aria-label', /空き/)
  } finally {
    await stopServer(server.process)
    await rm(stateDirectory, { recursive: true, force: true })
  }
})

test('closing a chest is honored once a facility command already in flight resolves, not silently dropped', async ({ page }) => {
  const stateDirectory = await mkdtemp(join(tmpdir(), 'mc-compose-multiplayer-e2e-'))
  const stateFile = join(stateDirectory, 'state.json')
  const claimsFile = join(stateDirectory, 'claims.json')
  const player = 'alice-e2e'
  const CHEST_BLOCK_ID = 105
  const CHEST_CAPACITY = 27
  const containerId = 'overworld:8,63,8'
  await writeFile(stateFile, `${JSON.stringify({
    format: 1,
    worldId: 'overworld',
    seed: HOST_WORLD_SEED,
    state: {
      revision: 4,
      blocks: [],
      inventories: [{
        player,
        state: { slots: [{ item: 'oak_log', count: 1 }, ...emptySlots().slice(1)], selectedSlot: 0 },
      }],
      containers: [{
        containerId,
        kind: 'chest',
        slots: Array.from({ length: CHEST_CAPACITY }, () => null),
      }],
      playerPositions: [{
        player,
        at: { x: 8.5, y: 64.5, z: 8.5 },
        facing: { yawRadians: 0, pitchRadians: -Math.PI / 2 + 0.01 },
      }],
    },
  })}\n`, 'utf8')
  await writeFile(claimsFile, `${JSON.stringify(claimsFor({ [player]: LEGACY_SECRETS[player] }))}\n`, 'utf8')
  const server = await startServer(stateFile, claimsFile, 'overworld', HOST_WORLD_SEED)

  try {
    // Local single-player pass only places the chest BLOCK (terrain, which
    // survives the multiplayer reconnect below) — inventory and the
    // container's own contents are seeded through the server's state file
    // instead, since the authoritative sync overwrites anything set
    // client-side that isn't backed by the server (see the hotbar race
    // test above for the same lesson).
    await startGameSession(page, 'chest-close-race-e2e')
    await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')
    await callQa(page, 'gameplay.setPose', CHEST_BLOCK_ID)
    await page.keyboard.press('Escape')
    await expect(page.locator('body')).toHaveAttribute('data-session-paused', 'true')
    await callQa(page, 'persistence.flush')
    await expect(page.locator('body')).toHaveAttribute('data-session-persistence', 'saved')
    const sessionUrl = page.url()
    await connectPage(page, multiplayerUrl(sessionUrl, player, 'Alice', server.url), LEGACY_SECRETS[player])
    await expect.poll(() => canvasRevision(page)).toBe(4)

    const canvas = page.locator('#game-canvas')
    await canvas.hover()
    await grantPointerLock(page)
    await canvas.click({ button: 'right' })
    const chest = page.locator('[data-mx-ui="chest-storage"]')
    await expect(chest).toBeVisible()
    await expect(page.locator('body')).toHaveAttribute('data-inventory-open', 'true')

    // Two clicks select-then-move an item into the chest — this sends a
    // `ContainerCommand` (`move-item`) and sets `pendingFacilityCommand`
    // synchronously, before Playwright's click() promise even resolves
    // (main.ts's `activateChestSlot`, a plain DOM click handler, not
    // gated behind a rendered frame the way the hotbar's key-action system
    // is). No settling wait needed between this and the close below.
    await chest.locator('[data-region="player-hotbar"] [data-interaction-slot="0"]').click()

    // The move click and the Escape that follows it are dispatched in ONE
    // page-side turn, deliberately. Driving them as two separate Playwright
    // actions leaves a real round trip between them, and on a fast server the
    // move's own command can resolve inside that gap — the close then succeeds
    // immediately, which is correct behaviour but means the test never reached
    // the state it exists to cover. Asserting the refusal below would then fail
    // on a run where nothing is wrong. Both handlers are synchronous DOM
    // listeners (`activateChestSlot`, and main.ts's document keydown), so
    // dispatching them in the same synchronous turn makes "the command is still
    // in flight when the close is attempted" true by construction rather than
    // by luck.
    await page.evaluate(() => {
      const storage = document.querySelector('[data-mx-ui="chest-storage"]')
      const destination = storage?.querySelector('[data-region="chest"] [data-interaction-slot="0"]')
      if (destination === null || destination === undefined) throw new Error('chest destination slot missing')
      destination.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true }))
    })

    // The guard refused the close, because the move it queued is still pending.
    expect(await page.locator('body').getAttribute('data-inventory-open')).toBe('true')

    // The move command is still in flight; the close should apply itself
    // the moment that command resolves, without a second key press.
    await expect(page.locator('body')).toHaveAttribute('data-inventory-open', 'false', { timeout: 5_000 })
  } finally {
    await stopServer(server.process)
    await rm(stateDirectory, { recursive: true, force: true })
  }
})

test('breaking a chest through the authoritative multiplayer server drops its stored items instead of destroying them', async ({ page }) => {
  const stateDirectory = await mkdtemp(join(tmpdir(), 'mc-compose-multiplayer-e2e-'))
  const stateFile = join(stateDirectory, 'state.json')
  const claimsFile = join(stateDirectory, 'claims.json')
  const player = 'alice-e2e'
  const CHEST_BLOCK_ID = 105
  const CHEST_CAPACITY = 27
  const containerId = 'overworld:8,63,8'
  await writeFile(stateFile, `${JSON.stringify({
    format: 1,
    worldId: 'overworld',
    seed: HOST_WORLD_SEED,
    state: {
      revision: 4,
      // Unlike the chest-close-race fixture above (which never actually
      // needs the server to recognize the block, since it only exercises
      // the client's own pending-command bookkeeping), breaking the chest
      // requires the server's own `blockAt` to agree it's a chest — its
      // worldgen is seeded independently of whatever the client's local QA
      // fixture painted into its own chunk store, so an explicit override
      // here is what makes the two agree, not a shared save file.
      blocks: [{ at: { x: 8, y: 63, z: 8 }, block: 'chest' }],
      inventories: [{
        player,
        state: { slots: emptySlots(), selectedSlot: 0 },
      }],
      containers: [{
        containerId,
        kind: 'chest',
        slots: [{ item: 'stone', count: 5 }, ...Array.from({ length: CHEST_CAPACITY - 1 }, () => null)],
      }],
      playerPositions: [{
        player,
        at: { x: 8.5, y: 64.5, z: 8.5 },
        facing: { yawRadians: 0, pitchRadians: -Math.PI / 2 + 0.01 },
      }],
    },
  })}\n`, 'utf8')
  await writeFile(claimsFile, `${JSON.stringify(claimsFor({ [player]: LEGACY_SECRETS[player] }))}\n`, 'utf8')
  const server = await startServer(stateFile, claimsFile, 'overworld', HOST_WORLD_SEED)

  try {
    // Same local-pass-places-terrain-only shape as the chest-close-race test
    // above: the container's actual contents come from the server's state
    // file, not from anything set client-side before the multiplayer
    // connection replaces it with the authoritative snapshot. Creative mode
    // (not the chest-close-race test's survival session) is required here:
    // breaking is this test's real action, and a Creative attack gesture
    // breaks instantly, while Survival mining progress against a bare hand
    // never completes within the test's timeout.
    await createCreativeWorld(page, 'Chest Break Drop E2E')
    await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')
    await callQa(page, 'gameplay.setPose', CHEST_BLOCK_ID)
    await page.keyboard.press('Escape')
    await expect(page.locator('body')).toHaveAttribute('data-session-paused', 'true')
    await callQa(page, 'persistence.flush')
    await expect(page.locator('body')).toHaveAttribute('data-session-persistence', 'saved')
    const sessionUrl = page.url()
    await connectPage(page, multiplayerUrl(sessionUrl, player, 'Alice', server.url), LEGACY_SECRETS[player])
    await expect.poll(() => canvasRevision(page)).toBe(4)

    // A plain left click while pointer-locked is a real Creative-mode instant
    // break (main.ts's `attackTriggered` path), sent over the network as a
    // genuine `BlockBreak` command — the same path a live player uses, not a
    // QA shortcut that reaches into server state directly.
    const canvas = page.locator('#game-canvas')
    await canvas.hover()
    await grantPointerLock(page)
    await canvas.click({ button: 'left' })
    // Not gated on a specific revision number: other authoritative traffic
    // (vitals/weather ticks, position reconciliation) advances the same
    // counter independently of this break, so waiting for an exact value is
    // its own source of flakiness. The inventory settling on 5 stone is the
    // actual assertion; this is just giving that settling time to happen.
    await expect.poll(() => canvasRevision(page), { timeout: 8_000 }).toBeGreaterThanOrEqual(5)

    // The player stands directly above the broken chest, so the dropped
    // stack is within pickup range and gets swept into the inventory before
    // this test can observe it as a lingering `renderedEntities` entry — the
    // inventory ending up with the stone is itself the proof the contents
    // were not destroyed (mirrors the reporter's own repro: "zero stone in
    // the player's inventory" was the failure signature before this fix).
    await expect.poll(async () => itemCount(await snapshot(page), 'stone')).toBe(5)
  } finally {
    await stopServer(server.process)
    await rm(stateDirectory, { recursive: true, force: true })
  }
})

type PairSnapshot = Omit<GameplaySnapshot, 'renderedEntities'> & {
  readonly renderedEntities: ReadonlyArray<{
    readonly id: string
    readonly kind: string
    readonly feetPosition: { readonly x: number; readonly y: number; readonly z: number }
  }>
}

const pairSnapshot = (page: Page): Promise<PairSnapshot> => callQa(page, 'gameplay.snapshot')

const remotePlayer = async (page: Page, player: string): Promise<PairSnapshot['renderedEntities'][number] | undefined> =>
  (await pairSnapshot(page)).renderedEntities.find((entity) => entity.id === `multiplayer:${player}`)

const skyGreen = (page: Page): Promise<number | undefined> =>
  page.evaluate(() => {
    const gl = document.querySelector<HTMLCanvasElement>('#game-canvas')?.getContext('webgl2')
    if (gl === null || gl === undefined) return undefined
    return (gl.getParameter(gl.COLOR_CLEAR_VALUE) as Float32Array)[1]
  })

const ownState = async (page: Page): Promise<{ x: number; z: number; slots: PairSnapshot['inventory']['slots'] }> => {
  const current = await pairSnapshot(page)
  return { x: current.pose.feetPosition.x, z: current.pose.feetPosition.z, slots: current.inventory.slots }
}

type SeededBlock = Readonly<{ at: { x: number; y: number; z: number }; block: string | null }>

type Pair = Readonly<{
  alice: Awaited<ReturnType<typeof openPlayer>>
  bob: Awaited<ReturnType<typeof openPlayer>>
}>

const annotatePair = ({ alice, bob }: Pair): Promise<void> =>
  annotateQaStateChanges([alice.page, bob.page], test.info().annotations)

// Two clients in separate browser contexts on one server, joined under the given display names.
const withPlayerPair = async (
  browser: Browser,
  names: Readonly<{ alice: string; bob: string }>,
  timeWeather: Readonly<{ timeOfDay: number; weather: 'clear' | 'rain' }>,
  body: (pair: Pair) => Promise<void>,
  seeded: Readonly<{
    blocks?: ReadonlyArray<SeededBlock>
    aliceSlot?: Readonly<{ item: string; count: number }>
    bobAt?: Readonly<{ x: number; y: number; z: number }>
    routeAlice?: (context: BrowserContext, serverUrl: string) => Promise<void>
  }> = {},
): Promise<void> => {
  const stateDirectory = await mkdtemp(join(tmpdir(), 'mc-compose-multiplayer-e2e-'))
  const stateFile = join(stateDirectory, 'state.json')
  const claimsFile = join(stateDirectory, 'claims.json')
  await writeFile(stateFile, `${JSON.stringify({
    format: 1,
    worldId: 'overworld',
    seed: HOST_WORLD_SEED,
    state: {
      revision: 4,
      // Seeded terrain blocks Alice's way forward, so give her a clear walk north.
      // A later entry for the same position replaces the earlier one.
      blocks: [...new Map([
        ...[5, 6, 7, 8, 9, 10].flatMap((z): ReadonlyArray<SeededBlock> => [
          { at: { x: 8, y: 64, z }, block: 'stone' },
          { at: { x: 8, y: 65, z }, block: null },
          { at: { x: 8, y: 66, z }, block: null },
        ]),
        ...seeded.blocks ?? [],
      ].map((block) => [JSON.stringify(block.at), block])).values()],
      inventories: [
        { player: 'alice-e2e', state: { slots: [seeded.aliceSlot ?? { item: 'stone', count: 2 }, ...emptySlots().slice(1)], selectedSlot: 0 } },
        { player: 'bob-e2e', state: { slots: [{ item: 'dirt', count: 5 }, ...emptySlots().slice(1)], selectedSlot: 0 } },
      ],
      // The server accepts brewing commands only for stands it has registered.
      brewingStands: (seeded.blocks ?? []).filter(({ block }) => block === 'brewing_stand').map(({ at }) => ({
        at,
        // An empty stand in the format-1 shape this state file uses.
        state: { fuelUnits: 0 },
      })),
      playerPositions: [
        { player: 'alice-e2e', at: { x: 8.5, y: 65, z: 10.5 }, facing: { yawRadians: 0, pitchRadians: 0 } },
        { player: 'bob-e2e', at: seeded.bobAt ?? { x: 12.5, y: 65, z: 10.5 }, facing: { yawRadians: 0, pitchRadians: 0 } },
      ],
      timeWeather,
      // Without a clock the server's default one expires and replaces the seeded weather mid-test.
      weatherClock: { remainingSecs: 100_000, seed: 1 },
    },
  })}\n`, 'utf8')
  await writeFile(claimsFile, `${JSON.stringify(claimsFor(LEGACY_SECRETS))}\n`, 'utf8')
  const server = await startServer(stateFile, claimsFile, 'overworld', HOST_WORLD_SEED)
  const contexts: BrowserContext[] = []
  try {
    const aliceContext = await browser.newContext()
    contexts.push(aliceContext)
    await watchQaStateChanges(aliceContext)
    await seeded.routeAlice?.(aliceContext, server.url)
    const alice = await openPlayer(
      browser, 'Alice Ledger E2E', 'alice-e2e', names.alice, server.url, LEGACY_SECRETS['alice-e2e'],
      createCreativeWorld, aliceContext,
    )
    const bob = await openPlayer(
      browser, 'Bob Ledger E2E', 'bob-e2e', names.bob, server.url, LEGACY_SECRETS['bob-e2e'],
      createCreativeWorld, undefined, 20_000,
    )
    contexts.push(bob.context)
    await expect(alice.page.locator('#game-canvas')).toHaveAttribute('data-multiplayer-player-count', '2')
    await expect(bob.page.locator('#game-canvas')).toHaveAttribute('data-multiplayer-player-count', '2')
    await body({ alice, bob })
    // A no-op when the body already annotated before closing a page.
    await annotatePair({ alice, bob })
  } finally {
    await Promise.all(contexts.map((context) => context.close()))
    await stopServer(server.process)
    await rm(stateDirectory, { recursive: true, force: true })
  }
}

test('shares the server weather and a moving player with the other client', { tag: ['@ledger:multiplayer/player-time-sync'] }, async ({ browser }) => {
  test.setTimeout(150_000)
  await withPlayerPair(browser, { alice: 'Alice', bob: 'Bob' }, { timeOfDay: 6_000, weather: 'rain' }, async ({ alice, bob }) => {
    for (const { page } of [alice, bob]) {
      await expect(page.locator('#game-canvas')).toHaveAttribute('data-weather', 'rain')
      // A rainy noon sky is about 0.66 green; a fresh world's own dawn sky stays near 0.37.
      await expect.poll(() => skyGreen(page)).toBeGreaterThan(0.55)
    }

    await expect.poll(() => remotePlayer(bob.page, 'alice-e2e')).toBeDefined()
    const before = (await remotePlayer(bob.page, 'alice-e2e'))!.feetPosition
    await alice.page.bringToFront()
    await alice.page.locator('#game-canvas').focus()
    await alice.page.keyboard.down('KeyW')
    try {
      await expect.poll(async () => {
        const seen = (await remotePlayer(bob.page, 'alice-e2e'))?.feetPosition
        return seen === undefined ? 0 : Math.hypot(seen.x - before.x, seen.z - before.z)
      }, { timeout: 30_000 }).toBeGreaterThan(1)
    } finally {
      await alice.page.keyboard.up('KeyW')
    }
  })
})

test('removes a departed player from the remaining client', { tag: ['@ledger:multiplayer/entity-authority'] }, async ({ browser }) => {
  test.setTimeout(150_000)
  await withPlayerPair(browser, { alice: 'Alice', bob: 'Bob' }, { timeOfDay: 6_000, weather: 'clear' }, async ({ alice, bob }) => {
    await expect.poll(() => remotePlayer(alice.page, 'bob-e2e')).toBeDefined()
    await annotatePair({ alice, bob })
    await bob.page.close()
    await expect(alice.page.locator('#game-canvas')).toHaveAttribute('data-multiplayer-player-count', '1')
    await expect.poll(() => remotePlayer(alice.page, 'bob-e2e')).toBeUndefined()
  })
})

test('binds two same-named players back to their own state when they reconnect together', { tag: ['@ledger:multiplayer/reconnect-binding'] }, async ({ browser }) => {
  test.setTimeout(180_000)
  await withPlayerPair(browser, { alice: 'Sam', bob: 'Sam' }, { timeOfDay: 6_000, weather: 'clear' }, async ({ alice, bob }) => {
    await expect.poll(async () => (await ownState(alice.page)).slots[0]?.item).toBe('stone')
    await expect.poll(async () => (await ownState(bob.page)).slots[0]?.item).toBe('dirt')

    await annotatePair({ alice, bob })
    await Promise.all([alice.page.close(), bob.page.close()])
    const [aliceAgain, bobAgain] = await Promise.all([alice, bob].map(async (player) => {
      const page = await player.context.newPage()
      await connectPage(page, player.url, undefined, 30_000)
      return page
    }))

    await expect(aliceAgain!.locator('#game-canvas')).toHaveAttribute('data-multiplayer-player-count', '2')
    await expect.poll(async () => (await ownState(aliceAgain!)).slots[0]).toEqual(expect.objectContaining({ item: 'stone', count: 2 }))
    await expect.poll(async () => (await ownState(bobAgain!)).slots[0]).toEqual(expect.objectContaining({ item: 'dirt', count: 5 }))
    expect((await ownState(aliceAgain!)).x).toBeCloseTo(8.5, 0)
    expect((await ownState(bobAgain!)).x).toBeCloseTo(12.5, 0)
    expect((await remotePlayer(aliceAgain!, 'bob-e2e'))?.kind).toBe('player')
    expect((await remotePlayer(bobAgain!, 'alice-e2e'))?.kind).toBe('player')
  })
})

const bottlesInStand = async (page: Page): Promise<ReadonlyArray<string | null>> =>
  (await callQa<{ brewing: { bottles: ReadonlyArray<{ item: string } | null> } }>(page, 'gameplay.snapshot'))
    .brewing.bottles.map((bottle) => bottle?.item ?? null)

test('drinks a held potion in multiplayer without a brewing stand', async ({ browser }) => {
  test.setTimeout(150_000)
  await withPlayerPair(browser, { alice: 'Alice', bob: 'Bob' }, { timeOfDay: 6_000, weather: 'clear' }, async ({ alice }) => {
    const canvas = alice.page.locator('#game-canvas')
    await canvas.hover()
    await grantPointerLock(alice.page)
    await alice.page.mouse.down({ button: 'right' })
    try {
      await expect.poll(async () => itemCount(await snapshot(alice.page), 'glass_bottle')).toBe(1)
      expect(itemCount(await snapshot(alice.page), 'potion_of_regeneration')).toBe(0)
    } finally {
      await alice.page.mouse.up({ button: 'right' })
    }
  }, { aliceSlot: { item: 'potion_of_regeneration', count: 1 } })
})

test('receives absorption after eating a golden apple in multiplayer', async ({ browser }) => {
  test.setTimeout(150_000)
  await withPlayerPair(browser, { alice: 'Alice', bob: 'Bob' }, { timeOfDay: 6_000, weather: 'clear' }, async ({ alice }) => {
    await alice.page.locator('#game-canvas').hover()
    await grantPointerLock(alice.page)
    await alice.page.mouse.down({ button: 'right' })
    try {
      await expect.poll(async () => {
        const state = await callQa<{ statusEffects: { absorptionHealthPoints: number; effects: ReadonlyArray<{ type: string }> } }>(alice.page, 'gameplay.snapshot')
        return { health: state.statusEffects.absorptionHealthPoints, active: state.statusEffects.effects.some((effect) => effect.type === 'absorption') }
      }).toEqual({ health: 4, active: true })
      expect(itemCount(await snapshot(alice.page), 'golden_apple')).toBe(0)
    } finally {
      await alice.page.mouse.up({ button: 'right' })
    }
  }, { aliceSlot: { item: 'golden_apple', count: 1 } })
})

test('shows a bottle one player puts in a brewing stand to another player who opens it', async ({ browser }) => {
  test.setTimeout(150_000)
  await withPlayerPair(browser, { alice: 'Alice', bob: 'Bob' }, { timeOfDay: 6_000, weather: 'clear' }, async ({ alice, bob }) => {
    const brewing = alice.page.locator('#brewing-root')
    await useTargetedBlock(alice.page)
    await expect(brewing).toBeVisible()
    await expect(brewing.locator('.brewing-status')).toHaveText('')
    await brewing.locator('[data-brewing-operation="insert-selected-item"]').click()
    await expect.poll(() => bottlesInStand(alice.page)).toEqual(['water_bottle', null, null])

    await useTargetedBlock(bob.page)
    await expect(bob.page.locator('#brewing-root')).toBeVisible()
    await expect.poll(() => bottlesInStand(bob.page)).toEqual(['water_bottle', null, null])
  }, {
    // At eye level in front of both players, who stand at the same spot facing north.
    blocks: [{ at: { x: 8, y: 66, z: 9 }, block: 'brewing_stand' }],
    aliceSlot: { item: 'water_bottle', count: 1 },
    bobAt: { x: 8.5, y: 65, z: 10.5 },
  })
})

test('puts a bottle in a brewing stand when asked before the server answers the open command', async ({ browser }) => {
  test.setTimeout(150_000)
  let holding = true
  const held: Array<() => void> = []
  await withPlayerPair(browser, { alice: 'Alice', bob: 'Bob' }, { timeOfDay: 6_000, weather: 'clear' }, async ({ alice }) => {
    const brewing = alice.page.locator('#brewing-root')
    const status = brewing.locator('.brewing-status')
    await useTargetedBlock(alice.page)
    await expect(brewing).toBeVisible()
    await expect.poll(() => held.length).toBeGreaterThan(0)
    await brewing.locator('[data-brewing-operation="insert-selected-item"]').click()
    await expect(status).toHaveText('Waiting for the multiplayer server...')
    expect(await bottlesInStand(alice.page)).toEqual([null, null, null])
    holding = false
    for (const deliver of held.splice(0)) deliver()
    await expect.poll(() => bottlesInStand(alice.page)).toEqual(['water_bottle', null, null])
    await expect(status).toHaveText('')
  }, {
    blocks: [{ at: { x: 8, y: 66, z: 9 }, block: 'brewing_stand' }],
    aliceSlot: { item: 'water_bottle', count: 1 },
    routeAlice: (context, serverUrl) => context.routeWebSocket(serverUrl, (client) => {
      const upstream = client.connectToServer()
      upstream.onMessage((data) => {
        const deliver = (): void => client.send(data)
        if (holding && (held.length > 0 || data.toString().includes('"BrewingCommandAccepted"'))) held.push(deliver)
        else deliver()
      })
    }),
  })
})

test('walks forward without being pulled back while the server answers late', async ({ page }) => {
  test.setTimeout(90_000)
  const stateDirectory = await mkdtemp(join(tmpdir(), 'mc-compose-multiplayer-e2e-'))
  const stateFile = join(stateDirectory, 'state.json')
  const claimsFile = join(stateDirectory, 'claims.json')
  const player = 'alice-e2e'
  const start = { x: 8.5, y: 65, z: 10.5 }
  await writeFile(stateFile, `${JSON.stringify({
    format: 1,
    worldId: 'overworld',
    seed: HOST_WORLD_SEED,
    state: {
      revision: 4,
      // A clear walk north, longer than two seconds of walking.
      blocks: Array.from({ length: 16 }, (_, step) => 10 - step).flatMap((z): ReadonlyArray<SeededBlock> => [
        { at: { x: 8, y: 64, z }, block: 'stone' },
        { at: { x: 8, y: 65, z }, block: null },
        { at: { x: 8, y: 66, z }, block: null },
      ]),
      inventories: [{ player, state: { slots: emptySlots(), selectedSlot: 0 } }],
      playerPositions: [{ player, at: start, facing: { yawRadians: 0, pitchRadians: 0 } }],
    },
  })}\n`, 'utf8')
  await writeFile(claimsFile, `${JSON.stringify(claimsFor({ [player]: LEGACY_SECRETS[player] }))}\n`, 'utf8')
  const server = await startServer(stateFile, claimsFile, 'overworld', HOST_WORLD_SEED)

  try {
    // The whole round trip is added on the way back: a delay on the way out would bunch the moves the server times.
    await page.routeWebSocket(server.url, (client) => {
      const upstream = client.connectToServer()
      upstream.onMessage((data) => { setTimeout(() => client.send(data), 200) })
    })
    const sessionUrl = await createCreativeWorld(page, 'Late Server Walk E2E')
    await page.keyboard.press('Escape')
    await expect(page.locator('body')).toHaveAttribute('data-session-paused', 'true')
    await callQa(page, 'persistence.flush')
    await expect(page.locator('body')).toHaveAttribute('data-session-persistence', 'saved')
    await connectPage(page, multiplayerUrl(sessionUrl, player, 'Alice', server.url), LEGACY_SECRETS[player])
    // Joining places the player; every later correction would be a pull back.
    await expect.poll(async () => (await ownState(page)).z).toBeCloseTo(start.z, 5)

    const seen = [(await ownState(page)).z]
    await page.locator('#game-canvas').focus()
    await page.keyboard.down('KeyW')
    try {
      for (const until = Date.now() + 2_000; Date.now() < until;) seen.push((await ownState(page)).z)
    } finally {
      await page.keyboard.up('KeyW')
    }

    expect(seen.at(-1)).toBeLessThan(start.z - 2)
    expect(seen.filter((z, index) => index > 0 && z > seen[index - 1]! + 1e-6)).toEqual([])
  } finally {
    await stopServer(server.process)
    await rm(stateDirectory, { recursive: true, force: true })
  }
})
