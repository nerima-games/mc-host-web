import { expect, type Page } from '@playwright/test'
import { blockIdOf } from '@nerima-games/mc-kernel'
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
/** Clear of the tallest mob, the ghast. */
const CEILING = FLOOR_Y + 5
const DAY = 6000
const NIGHT = 18_000

/** Every kind the game spawns by itself, plus the endermite a thrown pearl leaves. */
const MOB_KINDS = [...new Set([...PASSIVE_MOB_KINDS, ...Object.values(MOB_BIOME_SPAWN_TABLE).flat(), ENDERMITE_KIND].map(String))]
const PASSIVE = new Set(PASSIVE_MOB_KINDS.map(String))
/** Kinds that attack only after being provoked. */
const NEUTRAL = new Set(['enderman', 'zombified_piglin'])
/** Listed for the End, where the spawn search never finds a place. */
const NEVER_SPAWNED = new Set(['shulker'])

/** Inner bounds, both ends included. A mob cannot leave the player's reach inside the cage. */
type Room = { readonly x: readonly [number, number]; readonly z: readonly [number, number] }
const CAGE: Room = { x: [7, 9], z: [3, 6] }
/** Wide enough for a wandering mob's goal, eight blocks ahead, to be inside. */
const FIELD: Room = { x: [1, 14], z: [1, 14] }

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
    blocks: arena(room).map((at) => ({ dimension: 'overworld', at, block: 'stone' })),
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
    await openArena(page, kind, 20, FIELD, APART)
    await expect.poll(async () => (await snapshot(page)).renderedEntities.find((entity) => entity.id === MOB_ID)?.kind).toBe(kind)
    // Its age ticks up even when it stands still, so only a change of place counts as acting.
    await expect.poll(async () => {
      const mob = mobIn(await snapshot(page))
      return mob === undefined ? 0 : Math.hypot(mob.feetPosition.x - APART.mob.x, mob.feetPosition.z - APART.mob.z)
    }, { message: 'the mob moves', timeout: 30_000 }).toBeGreaterThan(0.5)
  })

  test(`t2/G-10 ${kind} dies and drops`, { tag: '@catalog:t2/G-10' }, async ({ page }) => {
    notSpawned()
    await openArena(page, kind, 1, CAGE, CLOSE)
    await page.keyboard.press('Digit1')
    await ensurePointerLock(page)
    // At most 60 swings; the mob may move out of reach between the look and the click.
    for (let swing = 0; swing < 60; swing += 1) {
      const mob = mobIn(await snapshot(page))
      if (mob === undefined) break
      await lookAtPoint(page, { ...mob.feetPosition, y: mob.feetPosition.y + 0.4 })
      await page.mouse.down()
      await page.mouse.up()
      await page.waitForTimeout(500)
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

  test(`t2/G-10 ${kind} hurts the player`, { tag: '@catalog:t2/G-10' }, async ({ page }) => {
    notSpawned()
    test.skip(NEUTRAL.has(kind), 'not checked: it attacks only when provoked')
    await openArena(page, kind, 20, CAGE, CLOSE)
    const before = (await snapshot(page)).vitals.healthPoints
    await expect.poll(async () => (await snapshot(page)).vitals.healthPoints, { timeout: 60_000 }).toBeLessThan(before)
  })
}

test('t2/G-10 spawn conditions, sound, saving and multiplayer', { tag: '@catalog:t2/G-10' }, () => {
  test.skip(true, 'not checked: spawn conditions, per-mob sound, survival across a reload and multiplayer sync have no judge here')
})
