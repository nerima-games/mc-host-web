import { expect, type Page } from '@playwright/test'

import type { BlockAt } from '../../../../test/fixtures/catalog-save'
import { ensurePointerLock, walkTo } from '../../../drivers/navigate'
import { stopServer } from '../../../helpers/multiplayer-server'
import { autoStartSessions } from '../../../helpers/session'
import { annotateQaStateChanges, test } from '../../cases/measured'
import {
  advance, blockSeen, floor, itemsOf, joined, press, seenPlayer, snapshot, timeOf, withServer, Y, type Player,
} from './s12-multiplayer-server'

/** How long one player's change may take to show up for another on a slow machine. */
const SYNC_MS = 30_000
const WALK_MS = 240_000

const top = (x: number, z: number): BlockAt => ({ x: x + 0.5, y: Y, z: z + 0.5 })
const placeOn = (page: Page, x: number, z: number): Promise<void> => press(page, top(x, z), 'right')
const standing = async (page: Page): Promise<BlockAt> => (await snapshot(page)).pose.feetPosition

const expectBlock = async (players: ReadonlyArray<Player>, at: BlockAt, block: string): Promise<void> => {
  for (const { name, page } of players) {
    await expect.poll(() => blockSeen(page, at), { message: `what ${name} has at ${JSON.stringify(at)}`, timeout: SYNC_MS }).toBe(block)
  }
}

/** `viewer` draws `other` where `other` itself stands. */
const expectSeenInPlace = (viewer: Player, other: Player): Promise<void> =>
  expect.poll(async () => {
    const [own, seen] = await Promise.all([standing(other.page), seenPlayer(viewer.page, other.name)])
    return seen === undefined ? Infinity : Math.hypot(seen.feetPosition.x - own.x, seen.feetPosition.y - own.y, seen.feetPosition.z - own.z)
  }, { message: `how far from ${other.name} ${viewer.name} draws ${other.name}`, timeout: SYNC_MS }).toBeLessThan(0.5)

const DAY_TOLERANCE = 0.01

test('S-02 two players share positions, blocks, mobs and the time', { tag: ['@catalog:t1/S-02'] }, async ({ browser }) => {
  await withServer(browser, {
    players: {
      alice: { at: { x: 4.5, y: Y, z: 10.5 }, item: { item: 'dirt', count: 5 } },
      bob: { at: { x: 11.5, y: Y, z: 10.5 } },
    },
    blocks: floor([0, 0], [15, 15]),
    entities: [{ _tag: 'living', entityId: 'catalog-cow', entityType: 'cow', at: { x: 8.5, y: Y, z: 3.5 }, health: 10, maxHealth: 10 }],
  }, async ({ alice, bob }) => {
    await expectSeenInPlace(alice!, bob!)
    await expectSeenInPlace(bob!, alice!)
    const before = await standing(alice!.page)
    expect(await walkTo(alice!.page, { x: 6.5, y: Y, z: 7.5 }, { timeoutMs: WALK_MS }), 'alice walked').toBe(true)
    const after = await standing(alice!.page)
    expect(Math.hypot(after.x - before.x, after.z - before.z), 'how far alice walked').toBeGreaterThan(2)
    await expectSeenInPlace(bob!, alice!)

    await placeOn(alice!.page, 6, 5)
    await expectBlock([alice!, bob!], { x: 6, y: Y, z: 5 }, 'dirt')
    await press(bob!.page, { x: 11.5, y: Y - 0.01, z: 8.5 }, 'left', 12)
    await expectBlock([alice!, bob!], { x: 11, y: Y - 1, z: 8 }, 'air')

    const cow = async (page: Page): Promise<BlockAt | undefined> =>
      (await snapshot(page)).renderedEntities.find(({ id }) => id === 'authoritative:catalog-cow')?.feetPosition
    await expect.poll(async () => {
      const [first, second] = await Promise.all([cow(alice!.page), cow(bob!.page)])
      return first === undefined || second === undefined ? Infinity : Math.hypot(first.x - second.x, first.y - second.y, first.z - second.z)
    }, { message: 'how far apart the two screens draw the cow', timeout: SYNC_MS }).toBeLessThan(0.5)

    // The saves the two pages opened say 0.30 of a day; the server says noon.
    const fractions = async (): Promise<ReadonlyArray<number>> => (await Promise.all([alice!, bob!].map(({ page }) => timeOf(page))))
      .map(({ ticks, dayLengthTicks }) => (ticks % dayLengthTicks) / dayLengthTicks)
    await expect.poll(async () => {
      const [first, second] = await fractions()
      const apart = Math.abs(first! - second!)
      return Math.min(apart, 1 - apart)
    }, { message: 'how much of a day the two clocks are apart', timeout: SYNC_MS }).toBeLessThan(DAY_TOLERANCE)
    for (const fraction of await fractions()) expect(fraction, 'a clock that follows the server').toBeGreaterThan(0.49)
  })
})

test('S-04 a player who drops out comes back to the same place and items', { tag: ['@catalog:t1/S-04'] }, async ({ browser }) => {
  await withServer(browser, {
    players: {
      alice: { at: { x: 4.5, y: Y, z: 10.5 }, item: { item: 'dirt', count: 5 } },
      bob: { at: { x: 11.5, y: Y, z: 10.5 } },
    },
    blocks: floor([0, 0], [15, 15]),
  }, async ({ alice, bob }) => {
    await placeOn(alice!.page, 4, 7)
    await expectBlock([alice!, bob!], { x: 4, y: Y, z: 7 }, 'dirt')
    await expect.poll(() => itemsOf(alice!.page, 'dirt'), { message: 'dirt left after placing one', timeout: SYNC_MS }).toBe(4)
    expect(await walkTo(alice!.page, { x: 8.5, y: Y, z: 12.5 }, { timeoutMs: WALK_MS }), 'alice walked').toBe(true)
    await expectSeenInPlace(bob!, alice!)
    const left = await standing(alice!.page)

    await annotateQaStateChanges([alice!.page, bob!.page], test.info().annotations)
    await alice!.page.close()
    await expect(bob!.page.locator('#game-canvas')).toHaveAttribute('data-multiplayer-player-count', '1', { timeout: SYNC_MS })
    await expect.poll(() => seenPlayer(bob!.page, 'alice'), { message: 'alice on bob’s screen once she is gone', timeout: SYNC_MS }).toBeUndefined()

    const page = await alice!.context.newPage()
    await autoStartSessions(page)
    await page.goto(alice!.url)
    await joined(page)
    await expect.poll(() => itemsOf(page, 'dirt'), { message: 'dirt after coming back', timeout: SYNC_MS }).toBe(4)
    const back = await standing(page)
    expect(Math.hypot(back.x - left.x, back.y - left.y, back.z - left.z), 'how far from where she left').toBeLessThan(0.5)
    const again: Player = { ...alice!, page }
    await expectBlock([again, bob!], { x: 4, y: Y, z: 7 }, 'dirt')
    await expectSeenInPlace(bob!, again)
  })
})

const LATENCY_MS = 200
const RETRANSMIT_MS = 600
const LOST_ONE_IN = 12

/**
 * A slow line that loses packets. WebSocket runs over TCP, so a lost packet never
 * loses a message: it holds that message and every later one back until it is sent again.
 */
const badLine = async (page: Page): Promise<void> => {
  await page.routeWebSocket(/^ws:\/\/127\.0\.0\.1:/, (client) => {
    const upstream = client.connectToServer()
    const line = (send: (data: string | Buffer) => void): ((data: string | Buffer) => void) => {
      let sent = 0
      let clearAt = 0
      return (data) => {
        sent += 1
        const now = Date.now()
        clearAt = Math.max(clearAt, now + LATENCY_MS + (sent % LOST_ONE_IN === 0 ? RETRANSMIT_MS : 0))
        setTimeout(() => { send(data) }, clearAt - now)
      }
    }
    client.onMessage(line((data) => { upstream.send(data) }))
    upstream.onMessage(line((data) => { client.send(data) }))
  })
}

test('S-06 two players on a slow, lossy line end up in the same world', { tag: ['@catalog:t1/S-06'] }, async ({ browser }) => {
  await withServer(browser, {
    players: {
      alice: { at: { x: 4.5, y: Y, z: 10.5 }, item: { item: 'dirt', count: 5 } },
      bob: { at: { x: 11.5, y: Y, z: 10.5 }, item: { item: 'cobblestone', count: 5 } },
    },
    blocks: floor([0, 0], [15, 15]),
  }, async ({ alice, bob }) => {
    await Promise.all([placeOn(alice!.page, 4, 7), placeOn(bob!.page, 11, 7)])
    await expectBlock([alice!, bob!], { x: 4, y: Y, z: 7 }, 'dirt')
    await expectBlock([alice!, bob!], { x: 11, y: Y, z: 7 }, 'cobblestone')
    const walked = await Promise.all([
      walkTo(alice!.page, { x: 6.5, y: Y, z: 11.5 }, { timeoutMs: WALK_MS }),
      walkTo(bob!.page, { x: 9.5, y: Y, z: 11.5 }, { timeoutMs: WALK_MS }),
    ])
    expect(walked, 'both players walked').toEqual([true, true])
    await Promise.all([placeOn(alice!.page, 6, 8), placeOn(bob!.page, 9, 8)])
    await expectBlock([alice!, bob!], { x: 6, y: Y, z: 8 }, 'dirt')
    await expectBlock([alice!, bob!], { x: 9, y: Y, z: 8 }, 'cobblestone')

    await expectSeenInPlace(alice!, bob!)
    await expectSeenInPlace(bob!, alice!)
    await expect.poll(() => itemsOf(alice!.page, 'dirt'), { message: 'dirt alice has left', timeout: SYNC_MS }).toBe(3)
    await expect.poll(() => itemsOf(bob!.page, 'cobblestone'), { message: 'cobblestone bob has left', timeout: SYNC_MS }).toBe(3)
    for (const { name, page } of [alice!, bob!]) {
      await expect(page.locator('#game-canvas'), `${name} is still connected`).toHaveAttribute('data-multiplayer-connection', 'connected')
    }
  }, { alice: badLine, bob: badLine })
})

test('S-07 two players breaking one block at once get one drop', { tag: ['@catalog:t1/S-07'] }, async ({ browser }) => {
  const contested = { x: 8, y: Y, z: 8 }
  await withServer(browser, {
    players: {
      alice: { at: { x: 8.5, y: Y, z: 10.5 } },
      bob: { at: { x: 8.5, y: Y, z: 6.5 } },
    },
    blocks: [...floor([0, 0], [15, 15]), { at: contested, block: 'dirt' }],
  }, async ({ alice, bob }) => {
    await expectBlock([alice!, bob!], contested, 'dirt')
    await Promise.all([alice!, bob!].map(({ page }) => press(page, { x: 8.5, y: Y + 0.5, z: 8.5 }, 'left', 2)))
    await expectBlock([alice!, bob!], contested, 'air')

    const held = async (): Promise<number> => await itemsOf(alice!.page, 'dirt') + await itemsOf(bob!.page, 'dirt')
    if (await held() === 0) expect(await walkTo(alice!.page, { x: 8.5, y: Y, z: 8.5 }, { timeoutMs: WALK_MS }), 'alice walked to the drop').toBe(true)
    await expect.poll(held, { message: 'dirt the two players hold', timeout: SYNC_MS }).toBe(1)
    // A second drop would be picked up, or still be lying there, a few seconds later.
    await advance(alice!.page, 3)
    expect(await held(), 'dirt the two players hold a little later').toBe(1)
    for (const { name, page } of [alice!, bob!]) {
      const drops = (await snapshot(page)).renderedEntities.filter(({ kind }) => kind === 'dropped_item')
      expect(drops, `drops still lying on ${name}’s screen`).toEqual([])
    }
    await expectBlock([alice!, bob!], contested, 'air')
  })
})

test('S-08 three players far apart edit and then meet in the same world', { tag: ['@catalog:t1/S-08'] }, async ({ browser }) => {
  const home = { alice: 8, bob: 104, carol: -88 }
  await withServer(browser, {
    players: {
      alice: { at: { x: home.alice + 0.5, y: Y, z: 8.5 }, item: { item: 'dirt', count: 5 } },
      bob: { at: { x: home.bob + 0.5, y: Y, z: 8.5 }, item: { item: 'cobblestone', count: 5 } },
      carol: { at: { x: home.carol + 0.5, y: Y, z: 8.5 }, item: { item: 'oak_planks', count: 5 } },
    },
    blocks: floor([home.carol - 4, 5], [home.bob + 4, 11]),
  }, async (players) => {
    const [alice, bob, carol] = [players['alice']!, players['bob']!, players['carol']!]
    const edits = [
      { player: alice, at: { x: home.alice, y: Y, z: 6 }, block: 'dirt' },
      { player: bob, at: { x: home.bob, y: Y, z: 6 }, block: 'cobblestone' },
      { player: carol, at: { x: home.carol, y: Y, z: 6 }, block: 'oak_planks' },
    ]
    for (const { player, at, block } of edits) {
      await placeOn(player.page, at.x, at.z)
      await expectBlock([player], at, block)
    }
    const met = await Promise.all([
      walkTo(bob.page, { x: home.alice + 2.5, y: Y, z: 8.5 }, { timeoutMs: WALK_MS }),
      walkTo(carol.page, { x: home.alice - 1.5, y: Y, z: 8.5 }, { timeoutMs: WALK_MS }),
    ])
    expect(met, 'bob and carol reached alice').toEqual([true, true])
    await expectBlock([alice, bob, carol], edits[0]!.at, 'dirt')
    for (const viewer of [alice, bob, carol]) {
      for (const other of [alice, bob, carol]) if (viewer !== other) await expectSeenInPlace(viewer, other)
    }
    const visited = await Promise.all([
      walkTo(alice.page, { x: home.bob - 1.5, y: Y, z: 8.5 }, { timeoutMs: WALK_MS }),
      walkTo(bob.page, { x: home.carol + 2.5, y: Y, z: 8.5 }, { timeoutMs: WALK_MS }),
    ])
    expect(visited, 'alice reached bob’s place and bob reached carol’s').toEqual([true, true])
    await expectBlock([alice], edits[1]!.at, 'cobblestone')
    await expectBlock([bob], edits[2]!.at, 'oak_planks')
  })
})

test('I-09 one player can hurt another', { tag: ['@catalog:t1/I-09'] }, async ({ browser }) => {
  await withServer(browser, {
    players: {
      alice: { at: { x: 8.5, y: Y, z: 10.5 }, item: { item: 'iron_sword', count: 1 } },
      bob: { at: { x: 8.5, y: Y, z: 8.5 }, item: { item: 'iron_sword', count: 1 } },
    },
    blocks: floor([0, 0], [15, 15]),
  }, async ({ alice, bob }) => {
    await expectSeenInPlace(alice!, bob!)
    await expectSeenInPlace(bob!, alice!)
    const health = async ({ page }: Player): Promise<number> => (await snapshot(page)).vitals.healthPoints
    for (const [attacker, victim] of [[alice!, bob!], [bob!, alice!]] as const) {
      const before = await health(victim)
      for (let swing = 0; swing < 5 && await health(victim) >= before; swing += 1) {
        const target = await standing(victim.page)
        await press(attacker.page, { x: target.x, y: target.y + 1, z: target.z }, 'left')
        await advance(attacker.page, 1)
      }
      expect(await health(victim), `${victim.name}’s health after ${attacker.name} struck five times`).toBeLessThan(before)
    }
  })
})

test('Y-06 losing the server leaves a way back to the title', { tag: ['@catalog:t1/Y-06'] }, async ({ browser }) => {
  await withServer(browser, {
    players: { alice: { at: { x: 8.5, y: Y, z: 8.5 } } },
    blocks: floor([0, 0], [15, 15]),
  }, async ({ alice }, server) => {
    const { page } = alice!
    const errors: string[] = []
    page.on('pageerror', (error) => { errors.push(error.message) })
    await ensurePointerLock(page)
    await stopServer(server.process)
    await expect(page.locator('#game-canvas')).toHaveAttribute('data-multiplayer-connection', 'closed', { timeout: SYNC_MS })
    await expect(page.locator('[data-mx-ui="S19"]')).toHaveAttribute('data-screen-state', 'disconnected')
    await expect(page.getByTestId('btn-S19-reconnect')).toBeVisible()
    expect(errors, 'errors after the server went away').toEqual([])

    await annotateQaStateChanges([page], test.info().annotations)
    await page.getByTestId('btn-S19-title').click()
    await expect(page.locator('body')).toHaveAttribute('data-mc-compose-route', 'title')
  })
})
