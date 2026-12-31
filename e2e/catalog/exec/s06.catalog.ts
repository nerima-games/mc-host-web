import { readFileSync } from 'node:fs'

import { expect, type Page } from '@playwright/test'
import { blockIdOf, ENTITY_TYPES } from '@nerima-games/mc-kernel'
import { initialBehaviourOfKind, MOB_DROP_TABLES, PASSIVE_MOB_KINDS } from '@nerima-games/mx-gameplay'
import { Option } from 'effect'

import type { SessionState } from '../../../apps/web/session-persistence'
import { savedWorld } from '../../../test/fixtures/catalog-save'
import { countOf, autopilotObservation } from '../../drivers/exec/observation.ts'
import { ensurePointerLock, lookAtPoint } from '../../drivers/navigate.ts'
import { readFixture } from '../../helpers/open-fixture'
import { callQa } from '../../helpers/qa'
import { test } from '../cases/measured.ts'
import { MOB_KINDS, NEVER_SPAWNED } from './mob-kinds'
import { openScene } from './save-fixture'
import { waitForWorld } from './sky-scene'
import { cell, click, fill, openPlatform, Y } from './t1/s10-progress-scene'
import { cell as circuitCell, lever, openCircuit, put, useFloorPart, wire } from './t1/s09-redstone-scene'

type Vec = { readonly x: number; readonly y: number; readonly z: number }

type Snapshot = {
  readonly projectiles: ReadonlyArray<{ readonly id: string; readonly dimension: string; readonly state: string }>
  readonly ownerProjectiles: ReadonlyArray<{ readonly id: string; readonly dimension: string; readonly projectile: { readonly state: string } }>
  readonly experienceOrbs: ReadonlyArray<{ readonly id: string }>
  readonly eyesOfEnder: ReadonlyArray<{ readonly id: string; readonly dimension: string }>
  readonly vehicles: ReadonlyArray<{ readonly id: string; readonly type: string; readonly dimension: string }>
  readonly ownerTnt: ReadonlyArray<{ readonly id: string; readonly dimension: string }>
  readonly wither: { readonly withers: ReadonlyArray<{ readonly id: string }>; readonly skulls: ReadonlyArray<{ readonly id: string }> }
  readonly entities: ReadonlyArray<{
    readonly id: string
    readonly kind: string
    readonly feetPosition: Vec
    readonly behaviour: unknown
    readonly item?: string
  }>
  readonly renderedEntities: ReadonlyArray<{ readonly id: string; readonly kind: string }>
  readonly vitals: { readonly healthPoints: number }
}

const BASE = 'F01'
const MOB_ID = 'catalog-mob'
const FLOOR_Y = 199
type Start = { readonly player: Vec; readonly mob: Vec }
/** Two blocks apart, within reach of both. */
const CLOSE: Start = { player: { x: 8.5, y: FLOOR_Y + 1, z: 3.5 }, mob: { x: 8.5, y: FLOOR_Y + 1, z: 5.5 } }
/** Nine blocks apart, so that a hostile mob has to come, and a wandering one has its goal inside the field. */
const APART: Start = { player: { x: 8.5, y: FLOOR_Y + 1, z: 13.5 }, mob: { x: 8.5, y: FLOOR_Y + 1, z: 4.5 } }
/** Four blocks apart, closer than a ranged mob likes to stand, so that it backs away. */
const NEAR: Start = { player: APART.player, mob: { x: 8.5, y: FLOOR_Y + 1, z: 9.5 } }
/** A creeper that starts beside the player explodes before the first swing lands. */
const APPROACH: Start = { player: APART.player, mob: { x: 8.5, y: FLOOR_Y + 1, z: 5.5 } }
/** Clear of the tallest mob, the ghast. */
const CEILING = FLOOR_Y + 5
// A day is 24000 ticks here and noon is half way through it.
const DAY = 12_000
const NIGHT = 0

const PASSIVE = new Set(PASSIVE_MOB_KINDS.map(String))
/** Kinds that attack only after being provoked. */
const NEUTRAL = new Set(['enderman', 'zombified_piglin'])
/** They hold their ground at nine blocks and move only to keep their distance. */
const RANGED = new Set(['skeleton', 'witch', 'blaze', 'ghast'])
/** Ranged kinds that back away instead of attacking when the player is close. */
const HOLDS_FIRE_CLOSE = ['skeleton', 'blaze', 'ghast']

/** Inner bounds, both ends included. A mob cannot leave the player's reach inside the cage. */
type Room = { readonly x: readonly [number, number]; readonly z: readonly [number, number] }
const CAGE: Room = { x: [7, 9], z: [3, 6] }
/** Wide enough for a wandering mob's goal, eight blocks ahead, to be inside. */
const FIELD: Room = { x: [1, 14], z: [1, 14] }
/** A bat flees to the far wall, which has to stay within reach. */
const BAT_CAGE: Room = { x: [7, 9], z: [3, 5] }
const CORRIDOR: Room = { x: [7, 9], z: [3, 14] }
/** One block of floor behind the player: a spider cannot path to a player whose back is to a wall. */
const SPIDER_ROOM: Room = { x: [7, 9], z: [3, 7] }
const SPIDER_START: Start = { player: { x: 8.5, y: FLOOR_Y + 1, z: 4.5 }, mob: { x: 8.5, y: FLOOR_Y + 1, z: 6.5 } }

/** A walled floor high in the sky. */
const arena = ({ x: [west, east], z: [north, south] }: Room): ReadonlyArray<Vec> => {
  const blocks: Array<Vec> = []
  for (let x = west - 1; x <= east + 1; x += 1) {
    for (let z = north - 1; z <= south + 1; z += 1) {
      blocks.push({ x, y: FLOOR_Y, z }, { x, y: CEILING, z })
      if (x < west || x > east || z < north || z > south) {
        for (let y = FLOOR_Y + 1; y < CEILING; y += 1) blocks.push({ x, y, z })
      }
    }
  }
  return blocks
}

/** Deep enough for a squid to swim up toward its goal. */
const water = ({ x: [west, east], z: [north, south] }: Room): ReadonlyArray<Vec> => {
  const blocks: Array<Vec> = []
  for (let x = west; x <= east; x += 1) {
    for (let z = north; z <= south; z += 1) {
      for (let y = FLOOR_Y + 1; y <= FLOOR_Y + 3; y += 1) blocks.push({ x, y, z })
    }
  }
  return blocks
}

const openArena = async (page: Page, kind: string, healthPoints: number, room: Room, start: Start): Promise<void> => {
  expect(Option.isSome(blockIdOf('stone')), 'the game has stone').toBe(true)
  const base = readFixture(BASE)
  const { state } = savedWorld(base.records, base.sessionId)
  const mob = {
    id: MOB_ID,
    kind,
    feetPosition: start.mob,
    healthPoints,
    behaviour: initialBehaviourOfKind(kind as Parameters<typeof initialBehaviourOfKind>[0]),
  }
  await openScene(page, BASE, {
    slots: [{ item: 'diamond_sword' }],
    blocks: [
      ...arena(room).map((at) => ({ dimension: 'overworld' as const, at, block: 'stone' as const })),
      ...(kind === 'squid' && room === FIELD ? water(room).map((at) => ({ dimension: 'overworld' as const, at, block: 'water' as const })) : []),
    ],
    state: {
      player: { feetPosition: start.player, yawRadians: Math.PI / 4, pitchRadians: 0 },
      time: { ...state.time, ticks: PASSIVE.has(kind) ? DAY : NIGHT },
      entities: {
        ...state.entities,
        overworld: { ...state.entities.overworld, entities: [mob] },
      } as unknown as SessionState['entities'],
    },
  })
  await waitForWorld(page)
}

const snapshot = (page: Page): Promise<Snapshot> => callQa<Snapshot>(page, 'gameplay.snapshot')

const watchNewOwnerRecord = (page: Page, owner: 'projectiles' | 'ownerProjectiles' | 'experienceOrbs' | 'eyesOfEnder' | 'entities' | 'vehicles' | 'ownerTnt' | 'withers' | 'witherSkulls', prefix: string, ids: readonly string[], item?: string, kind?: string, ownerId?: string) =>
  page.evaluate(async ({ owner, prefix, ids, item, kind, ownerId }) => {
    const qa = window.__NERIMA_GAMES_QA__
    if (qa === undefined) throw new Error('missing QA transport')
    const deadline = performance.now() + 30_000
    while (performance.now() < deadline) {
      const result = await qa.dispatch('gameplay', 'snapshot', null)
      if (result._tag !== 'Success') throw new Error(`gameplay.snapshot failed: ${JSON.stringify(result.error)}`)
      const state = result.value as Snapshot
      const records = owner === 'withers' ? state.wither.withers : owner === 'witherSkulls' ? state.wither.skulls : state[owner]
      const record = records.find((candidate) =>
        candidate.id.startsWith(prefix) && !ids.includes(candidate.id)
        && (item === undefined || ('kind' in candidate && candidate.kind === 'dropped_item' && 'item' in candidate && candidate.item === item))
        && (kind === undefined || ('kind' in candidate && candidate.kind === kind) || ('type' in candidate && candidate.type === kind))
        && (ownerId === undefined || ('ownerId' in candidate && candidate.ownerId === ownerId)),
      )
      if (record !== undefined) return record
      await new Promise<void>((resolve) => { requestAnimationFrame(() => resolve()) })
    }
    return undefined
  }, { owner, prefix, ids, item, kind, ownerId })

const mobIn = (seen: Snapshot) => seen.entities.find((entity) => entity.id === MOB_ID)

for (const kind of MOB_KINDS) {
  const notSpawned = (): void => test.skip(NEVER_SPAWNED.has(kind), 'not checked: the game never spawns this kind, so it is not a mob that appears')

  test(`t2/G-10 ${kind} is drawn and acts`, { tag: '@catalog:t2/G-10' }, async ({ page }) => {
    notSpawned()
    test.skip(NEUTRAL.has(kind), 'not checked: an unprovoked neutral mob stands still in this game')
    const start = RANGED.has(kind) ? NEAR : APART
    await openArena(page, kind, 20, FIELD, start)
    await expect.poll(async () => (await snapshot(page)).renderedEntities.find((entity) => entity.id === MOB_ID)?.kind).toBe(kind)
    // Its age ticks up even when it stands still, so only a change of place counts as acting.
    await expect.poll(async () => {
      const mob = mobIn(await snapshot(page))
      return mob === undefined ? 0 : Math.hypot(mob.feetPosition.x - start.mob.x, mob.feetPosition.z - start.mob.z)
    }, { message: 'the mob moves', timeout: 30_000 }).toBeGreaterThan(0.5)
  })

  test(`t2/G-10 ${kind} dies and drops`, { tag: '@catalog:t2/G-10' }, async ({ page }) => {
    notSpawned()
    const creeper = kind === 'creeper'
    await openArena(page, kind, 1, creeper ? CORRIDOR : kind === 'bat' ? BAT_CAGE : CAGE, creeper ? APPROACH : CLOSE)
    await page.keyboard.press('Digit1')
    await ensurePointerLock(page)
    // At most 60 swings; the mob may move out of reach between the look and the click.
    for (let swing = 0; swing < 60; swing += 1) {
      const mob = mobIn(await snapshot(page))
      if (mob === undefined) break
      await lookAtPoint(page, { ...mob.feetPosition, y: mob.feetPosition.y + 0.4 })
      await page.mouse.down()
      await page.mouse.up()
      // A creeper has to be hit before its fuse runs out.
      await page.waitForTimeout(creeper ? 100 : 500)
    }
    expect(mobIn(await snapshot(page)), 'the mob dies').toBeUndefined()
    // A rule with no chance and a count of at least one drops on every kill.
    const certain = (MOB_DROP_TABLES[kind]?.rules ?? []).filter((rule) => rule.count >= 1 && !('chance' in rule))
    for (const { item } of certain) {
      await expect.poll(async () =>
        (await snapshot(page)).entities.some((entity) => entity.item === item)
        || countOf(await autopilotObservation(page), item) > 0,
      { message: `drops ${item}` }).toBe(true)
    }
  })

  if (PASSIVE.has(kind)) continue

  const hurts = (title: string, room: Room, start: Start): void => {
    test(`t2/G-10 ${kind} ${title}`, { tag: '@catalog:t2/G-10' }, async ({ page }) => {
      notSpawned()
      test.skip(NEUTRAL.has(kind), 'not checked: it attacks only when provoked')
      await openArena(page, kind, 20, room, start)
      const before = (await snapshot(page)).vitals.healthPoints
      await expect.poll(async () => (await snapshot(page)).vitals.healthPoints, { timeout: 60_000 }).toBeLessThan(before)
    })
  }

  if (RANGED.has(kind)) hurts('hurts the player', FIELD, APART)
  else if (kind === 'spider') hurts('hurts the player', SPIDER_ROOM, SPIDER_START)
  else if (kind === 'creeper') hurts('hurts the player', CORRIDOR, APPROACH)
  else hurts('hurts the player', CAGE, CLOSE)
  if (HOLDS_FIRE_CLOSE.includes(kind)) hurts('hurts a player two blocks away', CAGE, CLOSE)
  if (kind === 'spider') hurts('hurts a player whose back is to a wall', CAGE, CLOSE)
}

test('t2/G-10 spawn conditions, sound, saving and multiplayer', { tag: '@catalog:t2/G-10' }, () => {
  test.skip(true, 'not checked: spawn conditions, per-mob sound, survival across a reload and multiplayer sync have no judge here')
})

const entityTypes = ENTITY_TYPES.map(String)

test('t2/G-11 entity registry has 128 distinct kinds', { tag: '@catalog:t2/G-11' }, async () => {
  test.info().annotations.push({ type: 'qa-state-changes', description: '0' })
  expect(entityTypes).toHaveLength(128)
  expect(new Set(entityTypes).size).toBe(entityTypes.length)
  const ledger = JSON.parse(readFileSync(new URL('./g11-static-ledger.json', import.meta.url), 'utf8')) as { readonly rows: ReadonlyArray<{ readonly kind: string; readonly status: string }> }
  expect(ledger.rows.map(({ kind }) => kind).sort()).toEqual([...entityTypes].sort())
  expect(ledger.rows.every(({ status }) => ['entry-found', 'no-entry', 'not-fully-traced'].includes(status))).toBe(true)
  await test.info().attach('static-route-ledger.json', { body: JSON.stringify(ledger, null, 2), contentType: 'application/json' })
  const grouped = Object.values(routeGroups).flat()
  expect(new Set(grouped).size).toBe(grouped.length)
  expect(grouped.filter((kind) => !entityTypes.includes(kind))).toEqual([])
  await test.info().attach('entity-registry.json', {
    body: JSON.stringify({
      kernelVersion: '0.25.0',
      source: 'mc-kernel@0.25.0:dist/domain/entity/entity-type-data.js',
      kinds: entityTypes.map((kind) => ({
        kind,
        status: 'unconfirmed',
        reason: 'no completed observation is recorded in this registry',
        expectedSource: 'mc-kernel@0.25.0:dist/domain/entity/entity-type-data.js',
      })),
    }, null, 2),
    contentType: 'application/json',
  })
})

const observeEntityRoute = async (page: Page, type: string): Promise<void> => {
  if (type === 'wither_skull') {
    const sourceId = 'catalog-wither-source'
    await openScene(page, BASE, {
      blocks: arena(FIELD).map((at) => ({ dimension: 'overworld' as const, at, block: 'stone' as const })),
      state: {
        player: { feetPosition: APART.player, yawRadians: 0, pitchRadians: 0 },
        wither: {
          nextWitherId: 1,
          nextSkullId: 0,
          withers: [{
            id: sourceId,
            dimension: 'overworld',
            snapshot: { kind: 'wither', version: 1, state: { phase: 'airborne', healthPoints: 300, chargeRemainingSecs: 0, feetPosition: APART.mob, velocity: { x: 0, y: 0, z: 0 } } },
            rangedCooldownSecs: 6,
            meleeCooldownSecs: 1,
            shotsFired: 0,
          }],
          skulls: [],
        } as unknown as SessionState['wither'],
      },
    })
    await waitForWorld(page)
    const before = (await snapshot(page)).wither
    expect(before.withers.map(({ id }) => id), 'the attacking wither is present').toContain(sourceId)
    expect(before.skulls, `未確認: ${type} already exists before observation`).toEqual([])
    const observed = await watchNewOwnerRecord(page, 'witherSkulls', '', before.skulls.map(({ id }) => id), undefined, undefined, sourceId)
    if (observed === undefined) throw new Error(`未確認: the wither did not reveal a new ${type}; wither=${JSON.stringify((await snapshot(page)).wither)}`)
    await test.info().attach(`${type}-spawn.json`, {
      body: JSON.stringify({ kind: type, input: 'wither attacks', preparation: 'F01 with an active wither', owner: 'gameplay.snapshot.wither.skulls', route: 'mc-server@0.3.2:dist/apps/multiplayer-shared/wither-runtime.js:222-276', before: before.skulls, after: observed, kernelVersion: '0.25.0', gameplayVersion: '0.30.0' }, null, 2),
      contentType: 'application/json',
    })
    return
  }
  if (type === 'wither') {
    const body = [cell(8, 5, Y - 1), cell(7, 5), cell(8, 5), cell(9, 5)]
    await openPlatform(page, {
      player: { x: 8.5, z: 8 },
      floor: 'bedrock',
      slots: [{ item: 'wither_skeleton_skull' }],
      blocks: [
        ...body.map((at) => ({ dimension: 'overworld' as const, at, block: 'soul_sand' as const })),
        ...[7, 9].map((x) => ({ dimension: 'overworld' as const, at: cell(x, 5, Y + 1), block: 'wither_skeleton_skull' as const })),
        ...fill(cell(7, 4), cell(9, 4), 'bedrock'),
      ],
    })
    const before = (await snapshot(page)).wither.withers
    expect(before, `未確認: ${type} already exists before observation`).toEqual([])
    const watched = watchNewOwnerRecord(page, 'withers', '', before.map(({ id }) => id))
    await page.keyboard.press('Digit1')
    await click(page, { x: 8.5, y: Y + 1, z: 5.5 })
    const observed = await watched
    if (observed === undefined) throw new Error(`未確認: completing the structure did not reveal a new ${type}; wither=${JSON.stringify((await snapshot(page)).wither)}`)
    await test.info().attach(`${type}-spawn.json`, {
      body: JSON.stringify({ kind: type, input: 'place the final skull', preparation: 'F01 with soul sand and two skulls', owner: 'gameplay.snapshot.wither.withers', route: 'apps/web/tick/post-frame-gameplay.ts:978', before, after: observed, kernelVersion: '0.25.0', gameplayVersion: '0.30.0' }, null, 2),
      contentType: 'application/json',
    })
    return
  }
  if (type === 'tnt') {
    const dispenser = circuitCell(14, 3)
    await openCircuit(page, {
      player: { x: 1.5, z: 5.5 },
      blocks: [lever(circuitCell(1, 3)), ...wire(2, 13, 3), put(dispenser, 'dispenser', { facing: 'east' })],
      stored: [{ at: dispenser, kind: 'dispenser', items: [['tnt', 1]] }],
    })
    const before = (await snapshot(page)).ownerTnt
    expect(before, `未確認: ${type} already exists before observation`).toEqual([])
    const [observed] = await Promise.all([
      watchNewOwnerRecord(page, 'ownerTnt', 'dispenser:tnt:', before.map(({ id }) => id)),
      useFloorPart(page, circuitCell(1, 3)),
    ])
    if (observed === undefined) throw new Error(`未確認: powering the dispenser did not reveal a new ${type}`)
    await test.info().attach(`${type}-spawn.json`, {
      body: JSON.stringify({ kind: type, input: 'power TNT dispenser', preparation: 'F01 with TNT item, dispenser and lever', owner: 'gameplay.snapshot.ownerTnt', route: 'apps/web/redstone-container-runtime.ts:688-710,717-718,752-754; apps/web/redstone-dispense.ts:46-53,72-85', before, after: observed, kernelVersion: '0.25.0', gameplayVersion: '0.30.0' }, null, 2),
      contentType: 'application/json',
    })
    return
  }
  if (type === 'boat' || type === 'minecart') {
    const target = { x: 8, y: FLOOR_Y + 1, z: 11 }
    await openScene(page, BASE, {
      slots: [{ item: type === 'boat' ? 'oak_boat' : 'minecart' }],
      blocks: [
        ...arena(FIELD).map((at) => ({ dimension: 'overworld' as const, at, block: 'stone' as const })),
        ...(type === 'minecart' ? [{ dimension: 'overworld' as const, at: target, block: 'rail' as const }] : []),
      ],
      state: { player: { feetPosition: APART.player, yawRadians: 0, pitchRadians: 0 } },
    })
    await waitForWorld(page)
    await page.keyboard.press('Digit1')
    await ensurePointerLock(page)
    const before = (await snapshot(page)).vehicles
    expect(before.filter((vehicle) => vehicle.type === type), `未確認: ${type} already exists before observation`).toEqual([])
    const watched = watchNewOwnerRecord(page, 'vehicles', '', before.map(({ id }) => id), undefined, type)
    await lookAtPoint(page, { x: target.x + 0.5, y: target.y + 0.1, z: target.z + 0.5 })
    await page.mouse.down({ button: 'right' })
    await page.mouse.up({ button: 'right' })
    const observed = await watched
    if (observed === undefined) throw new Error(`未確認: placement did not reveal a new ${type}`)
    await test.info().attach(`${type}-spawn.json`, {
      body: JSON.stringify({ kind: type, input: `place ${type}`, preparation: `F01 with ${type} item${type === 'minecart' ? ' and rail' : ''}`, owner: 'gameplay.snapshot.vehicles', route: 'apps/web/tick/post-frame-gameplay.ts:457-493', before, after: observed, kernelVersion: '0.25.0', gameplayVersion: '0.30.0' }, null, 2),
      contentType: 'application/json',
    })
    return
  }
  if (type === 'item' || type === 'eye_of_ender') {
    const item = type === 'item' ? 'cobblestone' : 'eye_of_ender'
    await openScene(page, BASE, {
      slots: [{ item, count: 2 }],
      blocks: arena(FIELD).map((at) => ({ dimension: 'overworld' as const, at, block: 'stone' as const })),
      state: { player: { feetPosition: APART.player, yawRadians: 0, pitchRadians: 0.4 } },
    })
    await waitForWorld(page)
    await page.keyboard.press('Digit1')
    await ensurePointerLock(page)
    const beforeSnapshot = await snapshot(page)
    const owner = type === 'item' ? 'entities' : 'eyesOfEnder'
    const before = beforeSnapshot[owner]
    expect(type === 'item' ? beforeSnapshot.entities.filter(({ kind }) => kind === 'dropped_item') : before, `未確認: ${type} already exists before observation`).toEqual([])
    const watched = watchNewOwnerRecord(page, owner, '', before.map(({ id }) => id), type === 'item' ? item : undefined)
    if (type === 'item') await page.keyboard.press('KeyQ')
    else await page.locator('#game-canvas').click({ button: 'right' })
    const observed = await watched
    if (observed === undefined) throw new Error(`未確認: the input did not reveal a new ${type}`)
    await test.info().attach(`${type}-spawn.json`, {
      body: JSON.stringify({ kind: type, input: type === 'item' ? 'drop cobblestone' : 'throw eye of ender', preparation: 'F01 with selected item', owner: `gameplay.snapshot.${owner}`, route: type === 'item' ? 'apps/web/tick/post-frame.ts:530,541; apps/web/tick/basic-controls.ts:108' : 'apps/web/player-ui-runtime.ts:1142; apps/web/eye-of-ender-runtime.ts:32', before, after: observed, kernelVersion: '0.25.0', gameplayVersion: '0.30.0' }, null, 2),
      contentType: 'application/json',
    })
    return
  }
  if (type === 'arrow') {
    await openScene(page, BASE, {
      slots: [{ item: 'bow' }, { item: 'arrow', count: 8 }],
      blocks: arena(FIELD).map((at) => ({ dimension: 'overworld' as const, at, block: 'stone' as const })),
      state: { player: { feetPosition: APART.player, yawRadians: 0, pitchRadians: 0 } },
    })
    await waitForWorld(page)
    await page.keyboard.press('Digit1')
    await ensurePointerLock(page)
    const before = (await snapshot(page)).projectiles
    expect(before, `未確認: ${type} already exists before observation`).toEqual([])
    const watched = watchNewOwnerRecord(page, 'projectiles', '', before.map(({ id }) => id))
    await page.mouse.down({ button: 'right' })
    await page.waitForTimeout(1_500)
    await page.mouse.up({ button: 'right' })
    const observed = await watched
    if (observed === undefined) throw new Error(`未確認: drawing and releasing a bow did not reveal a new ${type}`)
    await test.info().attach('arrow-spawn.json', {
      body: JSON.stringify({ kind: type, input: 'draw and release bow', preparation: 'F01 with bow and arrows', owner: 'gameplay.snapshot.projectiles', route: 'apps/web/tick/post-frame.ts:1012; apps/web/projectile-runtime.ts:55', before, after: observed, kernelVersion: '0.25.0', gameplayVersion: '0.30.0' }, null, 2),
      contentType: 'application/json',
    })
    return
  }
  const mobProjectile = type === 'fireball' ? { shooter: 'ghast', projectile: 'ghast-fireball' }
    : type === 'small_fireball' ? { shooter: 'blaze', projectile: 'fireball' }
      : type === 'potion' ? { shooter: 'witch', projectile: 'potion' }
        : type === 'shulker_bullet' ? { shooter: 'shulker', projectile: 'shulker-bullet-guided' }
          : undefined
  if (mobProjectile !== undefined) {
    await openArena(page, mobProjectile.shooter, 20, FIELD, APART)
    const before = (await snapshot(page)).ownerProjectiles
    const prefix = `mx-gameplay:mob:${mobProjectile.projectile}:`
    expect(before.filter(({ id }) => id.startsWith(prefix)), `未確認: ${type} already exists before observation`).toEqual([])
    const observed = await watchNewOwnerRecord(page, 'ownerProjectiles', prefix, before.map(({ id }) => id))
    if (observed === undefined) throw new Error(`未確認: ${mobProjectile.shooter} did not reveal a new ${type}`)
    await test.info().attach(`${type}-spawn.json`, {
      body: JSON.stringify({ kind: type, input: `${mobProjectile.shooter} attack`, preparation: `F01 with ${mobProjectile.shooter}`, owner: 'gameplay.snapshot.ownerProjectiles', route: 'mx-gameplay@0.24.0:dist/stages/entities-stage.js:648', before, after: observed, kernelVersion: '0.25.0', gameplayVersion: '0.30.0' }, null, 2),
      contentType: 'application/json',
    })
    return
  }
  if (type === 'experience_orb') {
    await openArena(page, 'cow', 1, CAGE, CLOSE)
    await page.keyboard.press('Digit1')
    await ensurePointerLock(page)
    const before = (await snapshot(page)).experienceOrbs
    expect(before, `未確認: ${type} already exists before observation`).toEqual([])
    const watched = watchNewOwnerRecord(page, 'experienceOrbs', `mx-gameplay:experience-orb/${MOB_ID}/`, before.map(({ id }) => id))
    for (let swing = 0; swing < 60; swing += 1) {
      const mob = mobIn(await snapshot(page))
      if (mob === undefined) break
      await lookAtPoint(page, { ...mob.feetPosition, y: mob.feetPosition.y + 0.4 })
      await page.mouse.down()
      await page.mouse.up()
      await page.waitForTimeout(500)
    }
    const observed = await watched
    if (observed === undefined) throw new Error(`未確認: killing the cow did not reveal a new ${type}`)
    await test.info().attach('experience-orb-spawn.json', {
      body: JSON.stringify({ kind: type, input: 'kill cow', preparation: 'F01 with cow and sword', owner: 'gameplay.snapshot.experienceOrbs', route: 'mx-gameplay@0.24.0:dist/stages/entities-stage.js:2577', before, after: observed, kernelVersion: '0.25.0', gameplayVersion: '0.30.0' }, null, 2),
      contentType: 'application/json',
    })
    return
  }
throw new Error(`未確認: no observed creation route for ${type}`)
}
const observeNaturalRoutes = async (page: Page, types: readonly string[]): Promise<void> => {
  const base = readFixture(BASE)
  const { state } = savedWorld(base.records, base.sessionId)
  await openScene(page, BASE, { state: { time: { ...state.time, ticks: NIGHT } } })
  await waitForWorld(page)
  const before = (await snapshot(page)).entities
  const observed = await page.evaluate(async ({ types, ids }) => {
    const qa = window.__NERIMA_GAMES_QA__
    if (qa === undefined) throw new Error('missing QA transport')
    const found: Snapshot['entities'][number][] = []
    const deadline = performance.now() + 30_000
    while (performance.now() < deadline && found.length < types.length) {
      const result = await qa.dispatch('gameplay', 'snapshot', null)
      if (result._tag !== 'Success') throw new Error(`gameplay.snapshot failed: ${JSON.stringify(result.error)}`)
      for (const entity of (result.value as Snapshot).entities) {
        if (types.includes(entity.kind) && !ids.includes(entity.id) && !found.some(({ kind }) => kind === entity.kind)) found.push(entity)
      }
      await new Promise<void>((resolve) => { requestAnimationFrame(() => resolve()) })
    }
    return found
  }, { types, ids: before.map(({ id }) => id) })
  for (const entity of observed) {
    await test.info().attach(`${entity.kind}-spawn.json`, {
      body: JSON.stringify({ kind: entity.kind, input: 'natural spawning at night', preparation: 'F01 overworld at night', owner: 'gameplay.snapshot.entities', route: 'mx-gameplay@0.24.0:dist/stages/entities-stage.js:1839-1881', before, after: entity, kernelVersion: '0.25.0', gameplayVersion: '0.30.0' }, null, 2),
      contentType: 'application/json',
    })
  }
  const missing = types.filter((type) => !observed.some(({ kind }) => kind === type))
  expect(missing, `未確認: no natural spawn observed for ${missing.join(', ')}`).toEqual([])
}

const routeGroups = {
  structure: ['wither', 'wither_skull'],
  dispenser: ['tnt'],
  placement: ['boat', 'minecart'],
  natural: ['creeper', 'enderman', 'zombie', 'skeleton', 'spider', 'witch', 'zombie_villager'],
  itemUse: ['item', 'eye_of_ender', 'arrow'],
  mobAttack: ['fireball', 'small_fireball', 'potion', 'shulker_bullet'],
  mobDeath: ['experience_orb'],
} as const

const groupedTypes = new Set<string>(Object.values(routeGroups).flat())
for (const [mechanism, types] of Object.entries(routeGroups)) {
  test(`t2/G-11 ${mechanism} creation routes`, { tag: '@catalog:t2/G-11' }, async ({ page }) => {
    if (mechanism === 'natural') return observeNaturalRoutes(page, types)
    const failures: string[] = []
    for (const type of types) {
      try {
        await observeEntityRoute(page, type)
      } catch (error) {
        failures.push(`${type}: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
    expect(failures, `creation route failures: ${failures.join('; ')}`).toEqual([])
  })
}

for (const type of entityTypes.filter((kind) => !groupedTypes.has(kind))) {
  test(`t2/G-11 ${type} appears in the game`, { tag: '@catalog:t2/G-11' }, () => {
    throw new Error(`未確認: no observed creation route for ${type}`)
  })
}
