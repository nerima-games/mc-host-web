import { expect, type Page } from '@playwright/test'
import { EntityHealthPoints, blockIdOf } from '@nerima-games/mc-kernel'
import { HungerPoints } from '@nerima-games/mc-sim'
import { Option } from 'effect'

import { autopilotObservation } from '../../drivers/exec/observation.ts'
import { ensurePointerLock, lookAtPoint } from '../../drivers/navigate.ts'
import { callQa } from '../../helpers/qa'
import { test } from '../cases/measured.ts'
import { MOB_KINDS, NEVER_SPAWNED } from './mob-kinds'
import { openSave } from './sky-scene'

/** Attack damage in Java Edition; the empty hand comes last because it is the empty slot after the weapons. */
const WEAPONS = [
  ['wooden_sword', 4], ['gold_sword', 4], ['stone_sword', 5], ['iron_sword', 6], ['diamond_sword', 7], ['netherite_sword', 8],
  ['wooden_axe', 7], ['gold_axe', 7], ['stone_axe', 9], ['iron_axe', 9], ['diamond_axe', 9], ['netherite_axe', 10],
  ['hand', 1],
] as const
type Weapon = (typeof WEAPONS)[number]

const ENCHANTMENTS = [
  undefined,
  ...(['sharpness', 'smite', 'bane_of_arthropods'] as const).flatMap((id) => [1, 2, 3, 4, 5].map((level) => ({ id, level }))),
]
type Enchantment = (typeof ENCHANTMENTS)[number]

const UNDEAD = new Set(['zombie', 'zombie_villager', 'skeleton', 'zombified_piglin', 'wither_skeleton', 'drowned', 'husk', 'stray', 'phantom'])
const ARTHROPODS = new Set(['spider', 'cave_spider', 'silverfish', 'endermite', 'bee'])

/** Java Edition's damage of one full-strength hit on a mob without armour. */
const expectedDamage = (kind: string, [weapon, base]: Weapon, enchantment: Enchantment): number => {
  if (enchantment === undefined || weapon === 'hand') return base
  const { id, level } = enchantment
  if (id === 'sharpness') return base + 0.5 * level + 0.5
  return base + ((id === 'smite' ? UNDEAD : ARTHROPODS).has(kind) ? 2.5 * level : 0)
}

const FLOOR_Y = 199
const CEILING = FLOOR_Y + 5
const MOB_ID = 'catalog-mob'
/** More than any run of hits takes away. */
const MOB_HEALTH = 1000
/** Longer than the slowest weapon here takes to recover its full strength. */
const RECOVERY_SECS = 1.5
const HOTBAR_SLOTS = 9

const PLAYER_Z = 3.5
type Room = { readonly southWall: number; readonly mobZ: number }
const CELL: Room = { southWall: 7, mobZ: 5.5 }
/** Each blow pushes a mob back 0.35 blocks. These do not walk up again, so the wall has to stop them within reach. */
const STAYS_AWAY = new Set(['bat', 'chicken', 'bee', 'blaze', 'enderman', 'skeleton', 'witch'])
const SHALLOW_CELL: Room = { southWall: 6, mobZ: 5.5 }
/** A creeper that starts within reach explodes before the first swing lands, so it has to walk up. */
const CORRIDOR: Room = { southWall: 13, mobZ: 11.38 }
/** A creeper steps an eighth of a block until it is this near, then lights its fuse. From 11.38 it stops at 2.88, in reach. */
const CREEPER_STOP = 3

const walls = ({ southWall }: Room) => {
  const depth = southWall - 1
  return Array.from({ length: 5 * depth * 6 }, (_, index) => ({
    x: 6 + index % 5,
    y: FLOOR_Y + Math.floor(index / (5 * depth)),
    z: 2 + Math.floor(index / 5) % depth,
  })).filter(({ x, y, z }) => y === FLOOR_Y || y === CEILING || x === 6 || x === 10 || z === 2 || z === southWall)
}

type Mob = { readonly id: string; readonly healthPoints: number; readonly feetPosition: { readonly x: number; readonly y: number; readonly z: number } }

const mobOf = async (page: Page): Promise<Mob | undefined> =>
  (await callQa<{ entities: ReadonlyArray<Mob> }>(page, 'gameplay.snapshot')).entities.find(({ id }) => id === MOB_ID)

const open = async (page: Page, kind: string, room: Room, weapons: ReadonlyArray<Weapon>, enchantment: Enchantment): Promise<void> => {
  const stone = Option.getOrThrow(blockIdOf('stone'))
  const piece = (name: 'helmet' | 'chestplate' | 'leggings' | 'boots') => ({ item: `netherite_${name}` as const, enchantments: { protection: 4 } })
  const refused = await openSave(
    page,
    weapons.flatMap(([item]) => item === 'hand' ? [] : [{
      item,
      ...(enchantment === undefined ? {} : { enchantments: { [enchantment.id]: enchantment.level } }),
    }]),
    {
      blocks: walls(room).map(({ x, y, z }) => [x, y, z, stone] as const),
      feetPosition: { x: 8.5, y: FLOOR_Y + 1, z: PLAYER_Z },
      ticks: 0,
      vitals: { healthPoints: EntityHealthPoints(20), hungerPoints: HungerPoints(20) },
      // A quarter of a witch's close throws are Weakness, which cuts melee damage. No potion affects a creative player.
      ...(kind === 'witch' ? { mode: 'creative' as const } : {}),
      equipment: { head: piece('helmet'), chest: piece('chestplate'), legs: piece('leggings'), feet: piece('boots') },
      mobs: [{ id: MOB_ID, kind, feetPosition: { x: 8.5, y: FLOOR_Y + 1, z: room.mobZ }, healthPoints: MOB_HEALTH }],
    },
  )
  expect([...refused.values()], 'the weapons carry the enchantment').toEqual([])
  await ensurePointerLock(page)
}

const gameSeconds = async (page: Page): Promise<number> => (await autopilotObservation(page)).tick / 20

const GONE = 'the mob is gone'

/** Health one hit takes, or why there is none. */
const hit = async (page: Page, slot: number, kind: string): Promise<number | string> => {
  await page.keyboard.press(`Digit${String(slot + 1)}`)
  for (let swing = 0; swing < 10; swing += 1) {
    if (kind === 'creeper') {
      await expect.poll(async () => (await mobOf(page))?.feetPosition.z ?? 0, { intervals: [50], timeout: 60_000 })
        .toBeLessThanOrEqual(PLAYER_Z + CREEPER_STOP)
    } else {
      const ready = await gameSeconds(page) + RECOVERY_SECS
      await expect.poll(() => gameSeconds(page), { intervals: [50], timeout: 60_000 }).toBeGreaterThanOrEqual(ready)
    }
    const before = await mobOf(page)
    if (before === undefined) return GONE
    await lookAtPoint(page, { ...before.feetPosition, y: before.feetPosition.y + 0.4 })
    await page.mouse.down()
    await page.mouse.up()
    const settled = await gameSeconds(page) + 0.25
    await expect.poll(() => gameSeconds(page), { intervals: [50], timeout: 60_000 }).toBeGreaterThanOrEqual(settled)
    const after = await mobOf(page)
    if (after === undefined) return GONE
    if (after.healthPoints < before.healthPoints) return before.healthPoints - after.healthPoints
  }
  return 'ten swings missed'
}

for (const kind of MOB_KINDS) {
  for (const enchantment of ENCHANTMENTS) {
    const name = enchantment === undefined ? 'no enchantment' : `${enchantment.id} ${String(enchantment.level)}`
    test(`t3/X-05 ${kind} hit by every weapon with ${name}`, { tag: '@catalog:t3/X-05' }, async ({ page }) => {
      test.skip(NEVER_SPAWNED.has(kind), 'not checked: the game never spawns this kind, so it is not a mob that appears')
      const creeper = kind === 'creeper'
      // A creeper is gone before a second weapon has recovered, and a bee dies after its sting, so each weapon meets a new one.
      // The first swing has full strength.
      const perScene = creeper || kind === 'bee' ? 1 : HOTBAR_SLOTS - 1
      for (let first = 0; first < WEAPONS.length; first += perScene) {
        const weapons = WEAPONS.slice(first, first + perScene)
        await open(page, kind, creeper ? CORRIDOR : STAYS_AWAY.has(kind) ? SHALLOW_CELL : CELL, weapons, enchantment)
        for (const [slot, weapon] of weapons.entries()) {
          const expected = expectedDamage(kind, weapon, enchantment)
          expect.soft(await hit(page, slot, kind), weapon[0]).toBeCloseTo(expected, 3)
        }
      }
    })
  }
}
