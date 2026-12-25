import { expect, type Page } from '@playwright/test'
import { blockIdOf, ENTITY_TYPES } from '@nerima-games/mc-kernel'
import {
  ENDERMITE_KIND,
  initialBehaviourOfKind,
  MOB_BIOME_SPAWN_TABLE,
  MOB_DROP_TABLES,
  PASSIVE_MOB_KINDS,
} from '@nerima-games/mx-gameplay'
import { Option } from 'effect'

import type { SessionState } from '../../../apps/web/session-persistence'
import { savedWorld } from '../../../test/fixtures/catalog-save'
import { countOf, autopilotObservation } from '../../drivers/exec/observation.ts'
import { ensurePointerLock, lookAtPoint } from '../../drivers/navigate.ts'
import { readFixture } from '../../helpers/open-fixture'
import { callQa } from '../../helpers/qa'
import { test } from '../cases/measured.ts'
import { openScene } from './save-fixture'
import { waitForWorld } from './sky-scene'

type Vec = { readonly x: number; readonly y: number; readonly z: number }

type Snapshot = {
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

/** Every kind the game spawns by itself, plus the endermite a thrown pearl leaves. */
const MOB_KINDS = [...new Set([...PASSIVE_MOB_KINDS, ...Object.values(MOB_BIOME_SPAWN_TABLE).flat(), ENDERMITE_KIND].map(String))]
const PASSIVE = new Set(PASSIVE_MOB_KINDS.map(String))
/** Kinds that attack only after being provoked. */
const NEUTRAL = new Set(['enderman', 'zombified_piglin'])
/** Listed for the End, where the spawn search never finds a place. */
const NEVER_SPAWNED = new Set(['shulker'])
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

for (const type of ENTITY_TYPES.map(String)) {
  test(`t2/G-11 ${type} appears in the game`, { tag: '@catalog:t2/G-11' }, async ({ page }) => {
    test.skip(!MOB_KINDS.includes(type) || NEVER_SPAWNED.has(type), 'not checked: it never spawns by itself, and whether an action or a world event creates it is not judged here')
    await openArena(page, type, 20, FIELD, APART)
    await expect.poll(async () => (await snapshot(page)).renderedEntities.find((entity) => entity.id === MOB_ID)?.kind).toBe(type)
  })
}
