import { expect, type Page } from '@playwright/test'
import { EnchantmentLevel, type BlockType, type ItemType } from '@nerima-games/mc-kernel'
import {
  EntityKind, INVENTORY_SLOT_COUNT, durabilityForItem, equip, equipmentItem, itemStack, storageFromInventory, type EquipmentSlot,
} from '@nerima-games/mc-sim'
import { encodeEnchantedItem, initialBehaviourOfKind, type EnchantmentId } from '@nerima-games/mx-gameplay'
import { Result } from 'effect'

import type { SessionState } from '../../../../apps/web/session-persistence'
import { savedWorld, type SlotSpec } from '../../../../test/fixtures/catalog-save'
import { lookAt } from '../../../drivers/input'
import { anglesTo, ensurePointerLock } from '../../../drivers/navigate'
import { observe } from '../../../drivers/observe'
import { readFixture } from '../../../helpers/open-fixture'
import { waitForSimulationProgress } from '../../../helpers/simulation-wait'
import { test } from '../../cases/measured'
import { readSave } from '../read-save'
import { openScene } from '../save-fixture'
import { waitForWorld } from '../sky-scene'

/** The top of the stage floor: high enough that only sky is around it. */
const GROUND = 200
const MIDNIGHT = 0

type Vec = { readonly x: number; readonly y: number; readonly z: number }
type Placed = readonly [x: number, y: number, z: number, block: BlockType]
type Snapshot = {
  readonly pose: { readonly feetPosition: Vec }
  readonly environmentalContact: { readonly simulationElapsedSecs: number }
  readonly fall: { readonly grounded: boolean }
  readonly vitals: { readonly healthPoints: number }
  readonly entities: ReadonlyArray<{ readonly id: string; readonly kind: string; readonly feetPosition: Vec; readonly healthPoints: number }>
}
type Sample = {
  readonly secs: number
  readonly player: Vec
  readonly grounded: boolean
  readonly health: number
  /** Absent once the mob has left the world. */
  readonly mob?: { readonly at: Vec; readonly health: number }
}

test.use({ viewport: { width: 640, height: 360 } })

const box = (
  [x0, x1]: readonly [number, number],
  [y0, y1]: readonly [number, number],
  [z0, z1]: readonly [number, number],
  block: BlockType,
): Placed[] => {
  const cells: Placed[] = []
  for (let x = x0; x <= x1; x += 1) {
    for (let y = y0; y <= y1; y += 1) {
      for (let z = z0; z <= z1; z += 1) cells.push([x, y, z, block])
    }
  }
  return cells
}

/** No part of it is 24 blocks from where a player stands: at night other mobs would come there. */
const FIELD = box([2, 14], [GROUND - 1, GROUND - 1], [-10, 15], 'stone')

/** Three walls around one cell. A skeleton this near only backs away, so it stays in the cell. */
const TARGET: Vec = { x: 8.5, y: GROUND, z: 6.5 }
const POCKET = [
  ...FIELD,
  ...box([7, 7], [GROUND, GROUND + 1], [5, 7], 'stone'),
  ...box([9, 9], [GROUND, GROUND + 1], [5, 7], 'stone'),
  ...box([8, 8], [GROUND, GROUND + 1], [5, 5], 'stone'),
]
const STRIKER: Vec = { x: 8.5, y: GROUND, z: 8.7 }
/** An aim that crosses the target from the ground and from the top of a jump alike. */
const STRIKE_PITCH = -Math.atan(0.44)

type Worn = { readonly item: ItemType; readonly enchantments?: SlotSpec['enchantments'] }
type Stage = {
  readonly blocks: ReadonlyArray<Placed>
  readonly from?: Vec
  readonly yaw?: number
  readonly pitch?: number
  readonly slots?: ReadonlyArray<SlotSpec & { readonly uses?: number }>
  readonly worn?: Partial<Record<EquipmentSlot, Worn>>
  readonly mob?: { readonly kind: 'skeleton' | 'zombie' | 'zombified_piglin'; readonly at: Vec; readonly health?: number }
}

const encoded = (item: ItemType, enchantments: NonNullable<SlotSpec['enchantments']>, durability: ReturnType<typeof durabilityForItem>): string => {
  const result = encodeEnchantedItem({
    item,
    durability,
    enchantments: Object.entries(enchantments).map(([id, level]) => ({ id: id as EnchantmentId, level: Result.getOrThrow(EnchantmentLevel.result(level)) })),
  })
  if (!result.ok) throw new Error(`${item}: ${result.issues.map((issue) => issue.reason).join(', ')}`)
  return result.encoded
}

/** What the player carries and wears, with the enchantments the host keeps beside the stacks. */
const loadout = ({ slots = [], worn = {} }: Stage): Pick<SessionState, 'storage' | 'workstations'> => {
  const stacks = slots.map(({ item, count }) => Result.getOrThrow(itemStack(item as never, count ?? 1)))
  const carried = storageFromInventory({ slots: Array.from({ length: INVENTORY_SLOT_COUNT }, (_, index) => stacks[index]) })
  const inventoryDurability = carried.inventoryDurability.map((durability, index) => {
    const uses = slots[index]?.uses
    return uses === undefined || durability === null || durability === undefined ? durability : { ...durability, current: uses }
  })
  const enchantedItems: Record<string, string> = {}
  slots.forEach(({ item, enchantments }, index) => {
    if (enchantments !== undefined) enchantedItems[String(index)] = encoded(item, enchantments, inventoryDurability[index] ?? null)
  })
  let { equipment } = carried
  for (const [slot, { item, enchantments }] of Object.entries(worn) as ReadonlyArray<[EquipmentSlot, Worn]>) {
    const durability = durabilityForItem(item)
    equipment = equip(equipment, slot, Result.getOrThrow(equipmentItem(Result.getOrThrow(itemStack(item as never, 1)), durability))).equipment
    if (enchantments !== undefined) enchantedItems[`equipment:${slot}`] = encoded(item, enchantments, durability)
  }
  return {
    storage: { ...carried, inventoryDurability, equipment },
    workstations: { enchantmentSeed: 1, customNames: {}, respawn: null, enchantedItems },
  }
}

const snapshot = (page: Page): Promise<Snapshot> => observe<Snapshot>(page, 'gameplay.snapshot')

const show = async (page: Page, stage: Stage): Promise<void> => {
  const base = readFixture('F01')
  const { state } = savedWorld(base.records, base.sessionId)
  const { mob } = stage
  await openScene(page, 'F01', {
    blocks: stage.blocks.map(([x, y, z, block]) => ({ dimension: 'overworld', at: { x, y, z }, block })),
    state: {
      ...loadout(stage),
      player: { feetPosition: stage.from ?? STRIKER, yawRadians: stage.yaw ?? 0, pitchRadians: stage.pitch ?? 0 },
      time: { ...state.time, ticks: MIDNIGHT },
      // Seventeen of twenty: too little for the health to come back by itself.
      vitals: { ...state.vitals, hungerPoints: 17, saturation: 0 } as SessionState['vitals'],
      entities: {
        overworld: {
          entities: mob === undefined ? [] : [{
            id: 'target', kind: mob.kind, feetPosition: mob.at, healthPoints: mob.health ?? 20, behaviour: initialBehaviourOfKind(EntityKind(mob.kind)),
          }],
          nextSerial: 1,
        },
        nether: { entities: [], nextSerial: 0 },
        end: { entities: [], nextSerial: 0 },
      } as unknown as SessionState['entities'],
    },
  })
  await waitForWorld(page)
}

const until = (page: Page, done: (value: Snapshot) => boolean, description: string): Promise<Snapshot> =>
  waitForSimulationProgress(
    page,
    async () => ({ frames: Number(await page.locator('body').getAttribute('data-frames')), value: await snapshot(page) }),
    done,
    { description, frameStallTimeoutMs: 20_000 },
  )

/** Waits on the simulation's own clock, so a slow renderer never changes what a test measures. */
const advance = async (page: Page, secs: number): Promise<Snapshot> => {
  const target = (await snapshot(page)).environmentalContact.simulationElapsedSecs + secs
  return until(page, (value) => value.environmentalContact.simulationElapsedSecs >= target, `${String(secs)} simulated seconds`)
}

/** The player and the target after every rendered frame for `secs` simulated seconds. Only reads the game. */
const record = (page: Page, secs: number): Promise<ReadonlyArray<Sample>> =>
  page.evaluate(async (span) => {
    const transport = window.__NERIMA_GAMES_QA__
    if (transport === undefined) throw new Error('missing QA transport')
    const samples: Sample[] = []
    for (;;) {
      const result = await transport.dispatch('gameplay', 'snapshot', null)
      if (result._tag === 'Failure') throw new Error(JSON.stringify(result.error))
      const { pose, environmentalContact, fall, vitals, entities } = result.value as Snapshot
      const secsNow = environmentalContact.simulationElapsedSecs
      if (samples.at(-1)?.secs !== secsNow) {
        const mob = entities.find(({ id }) => id === 'target')
        samples.push({
          secs: secsNow, player: pose.feetPosition, grounded: fall.grounded, health: vitals.healthPoints,
          ...(mob === undefined ? {} : { mob: { at: mob.feetPosition, health: mob.healthPoints } }),
        })
      }
      if (secsNow >= samples[0]!.secs + span) return samples
      await new Promise<void>((resolve) => { requestAnimationFrame(() => { resolve() }) })
    }
  }, secs)

const press = async (page: Page): Promise<void> => {
  await page.mouse.down()
  await page.mouse.up()
}

const mobHealth = async (page: Page): Promise<number> =>
  (await snapshot(page)).entities.find(({ id }) => id === 'target')?.healthPoints ?? 0

/** Longer than the slowest weapon needs to be ready again. */
const READY_SECS = 2.5

/** Stands before the target with a full charge. The click that locks the pointer goes the other way. */
const openToStrike = async (page: Page, stage: Stage, pitch = STRIKE_PITCH): Promise<void> => {
  await show(page, { ...stage, yaw: Math.PI })
  await expect(page.locator('#game-canvas')).toHaveAttribute('data-player-grounded', 'true')
  await ensurePointerLock(page)
  await lookAt(page, 0, pitch)
  await advance(page, READY_SECS)
}

const SKELETON = { kind: 'skeleton', at: TARGET } as const

/** The health one full-charge hit takes from a skeleton. */
const hitWith = async (page: Page, slots: Stage['slots']): Promise<number> => {
  await openToStrike(page, { blocks: POCKET, slots: slots ?? [], mob: SKELETON })
  const before = await mobHealth(page)
  await press(page)
  await advance(page, 0.5)
  return before - await mobHealth(page)
}

// Attack damage from the game's published tables: a full-charge hit by a player with no effects.
const DAMAGE: ReadonlyArray<readonly [ItemType | null, number]> = [
  [null, 1],
  ['wooden_sword', 4], ['gold_sword', 4], ['stone_sword', 5], ['iron_sword', 6], ['diamond_sword', 7], ['netherite_sword', 8],
  ['wooden_axe', 7], ['gold_axe', 7], ['stone_axe', 9], ['iron_axe', 9], ['diamond_axe', 9], ['netherite_axe', 10],
  ['wooden_pickaxe', 2], ['gold_pickaxe', 2], ['stone_pickaxe', 3], ['iron_pickaxe', 4], ['diamond_pickaxe', 5], ['netherite_pickaxe', 6],
  ['wooden_shovel', 2.5], ['gold_shovel', 2.5], ['stone_shovel', 3.5], ['iron_shovel', 4.5], ['diamond_shovel', 5.5], ['netherite_shovel', 6.5],
  ['wooden_hoe', 1], ['gold_hoe', 1], ['stone_hoe', 1], ['iron_hoe', 1], ['diamond_hoe', 1], ['netherite_hoe', 1],
]

const watch = (page: Page, secs: number, id: string): Promise<string> => page.evaluate(async ({ span, who }) => {
  let clicks = 0
  window.addEventListener('mousedown', () => { clicks += 1 }, true)
  const lines: string[] = []
  let first: number | undefined
  let last = -1
  for (;;) {
    const result = await window.__NERIMA_GAMES_QA__!.dispatch('gameplay', 'snapshot', null)
    if (result._tag === 'Failure') throw new Error(JSON.stringify(result.error))
    const v = result.value as any
    const now = v.environmentalContact.simulationElapsedSecs as number
    first ??= now
    if (now !== last) {
      last = now
      const p = v.pose.feetPosition
      const m = v.entities.find((e: any) => e.id === who)
      const b = m?.behaviour?.behaviour ?? m?.behaviour
      lines.push(`${(now - first).toFixed(2)} c${clicks} p${(p.x - 8.5).toFixed(2)},${(p.y - 200).toFixed(2)},${p.z.toFixed(2)}${v.fall.grounded ? 'g' : 'a'} pitch${v.pose.pitchRadians.toFixed(2)} hp${v.vitals.healthPoints} m${m === undefined ? '-' : `${(m.feetPosition.x - 8.5).toFixed(2)},${(m.feetPosition.y - 200).toFixed(2)},${m.feetPosition.z.toFixed(2)}`} mh${m?.healthPoints} pr${b?.provoked} cd${b?.attackCooldownTicks}`)
    }
    if (now >= first + span) return lines.join(' | ')
    await new Promise<void>((resolve) => { requestAnimationFrame(() => { resolve() }) })
  }
}, { span: secs, who: id })

for (const [name, z, pitch, delay, hold] of [
  ['far held', 8.7, STRIKE_PITCH, 100, true], ['far tapped', 8.7, STRIKE_PITCH, 0, false],
  ['near held', 8, -Math.atan(0.72), 100, true], ['near held later', 8, -Math.atan(0.72), 250, true], ['near tapped', 8, -Math.atan(0.72), 0, false],
] as const) {
  test(`DIAG jump ${name}`, async ({ page }) => {
    await openToStrike(page, { blocks: POCKET, slots: [{ item: 'stone_sword' }], mob: SKELETON, from: { ...STRIKER, z } }, pitch)
    const seen = watch(page, 3, 'target')
    await page.keyboard.down('Space')
    if (!hold) await page.keyboard.up('Space')
    await page.waitForTimeout(delay)
    await press(page)
    if (hold) { await page.waitForTimeout(300); await page.keyboard.up('Space') }
    expect(await seen).toBe('')
  })
}
