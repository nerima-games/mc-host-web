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
  ['wooden_sword', 4], ['golden_sword', 4], ['stone_sword', 5], ['iron_sword', 6], ['diamond_sword', 7], ['netherite_sword', 8],
  ['wooden_axe', 7], ['golden_axe', 7], ['stone_axe', 9], ['iron_axe', 9], ['diamond_axe', 9], ['netherite_axe', 10],
  ['hand', 1],
] as const
type Weapon = (typeof WEAPONS)[number]

const ENCHANTMENTS = [
  undefined,
  ...(['sharpness', 'smite', 'bane_of_arthropods'] as const).flatMap((id) => [1, 2, 3, 4, 5].map((level) => ({ id, level }))),
]
type Enchantment = (typeof ENCHANTMENTS)[number]

const UNDEAD = new Set(['zombie', 'skeleton', 'zombified_piglin', 'wither_skeleton', 'drowned', 'husk', 'stray', 'phantom'])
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

/** A closed cell whose every corner is within the player's reach. */
const CELL = Array.from({ length: 5 * 6 * 6 }, (_, index) => ({
  x: 6 + index % 5,
  y: FLOOR_Y + Math.floor(index / 30),
  z: 2 + Math.floor(index / 5) % 6,
})).filter(({ x, y, z }) => y === FLOOR_Y || y === CEILING || x === 6 || x === 10 || z === 2 || z === 7)

type Mob = { readonly id: string; readonly healthPoints: number; readonly feetPosition: { readonly x: number; readonly y: number; readonly z: number } }

const mobOf = async (page: Page): Promise<Mob | undefined> =>
  (await callQa<{ entities: ReadonlyArray<Mob> }>(page, 'gameplay.snapshot')).entities.find(({ id }) => id === MOB_ID)

const open = async (page: Page, kind: string, weapons: ReadonlyArray<Weapon>, enchantment: Enchantment): Promise<void> => {
  const stone = Option.getOrThrow(blockIdOf('stone'))
  const piece = (name: 'helmet' | 'chestplate' | 'leggings' | 'boots') => ({ item: `netherite_${name}` as const, enchantments: { protection: 4 } })
  const refused = await openSave(
    page,
    weapons.flatMap(([item]) => item === 'hand' ? [] : [{
      item,
      ...(enchantment === undefined ? {} : { enchantments: { [enchantment.id]: enchantment.level } }),
    }]),
    {
      blocks: CELL.map(({ x, y, z }) => [x, y, z, stone] as const),
      feetPosition: { x: 8.5, y: FLOOR_Y + 1, z: 3.5 },
      ticks: 0,
      vitals: { healthPoints: EntityHealthPoints(20), hungerPoints: HungerPoints(20) },
      equipment: { head: piece('helmet'), chest: piece('chestplate'), legs: piece('leggings'), feet: piece('boots') },
      mobs: [{ id: MOB_ID, kind, feetPosition: { x: 8.5, y: FLOOR_Y + 1, z: 5.5 }, healthPoints: MOB_HEALTH }],
    },
  )
  expect([...refused.values()], 'the weapons carry the enchantment').toEqual([])
  await ensurePointerLock(page)
}

const gameSeconds = async (page: Page): Promise<number> => (await autopilotObservation(page)).tick / 20

/** Health one hit takes, or undefined when the mob is gone or ten swings all miss. */
const hit = async (page: Page, slot: number, recovery: number): Promise<number | undefined> => {
  await page.keyboard.press(`Digit${String(slot + 1)}`)
  for (let swing = 0; swing < 10; swing += 1) {
    const ready = await gameSeconds(page) + recovery
    await expect.poll(() => gameSeconds(page), { intervals: [50], timeout: 60_000 }).toBeGreaterThanOrEqual(ready)
    const before = await mobOf(page)
    if (before === undefined) return undefined
    await lookAtPoint(page, { ...before.feetPosition, y: before.feetPosition.y + 0.4 })
    await page.mouse.down()
    await page.mouse.up()
    const settled = await gameSeconds(page) + 0.25
    await expect.poll(() => gameSeconds(page), { intervals: [50], timeout: 60_000 }).toBeGreaterThanOrEqual(settled)
    const after = await mobOf(page)
    if (after === undefined) return undefined
    if (after.healthPoints < before.healthPoints) return before.healthPoints - after.healthPoints
  }
  return undefined
}

for (const kind of MOB_KINDS) {
  for (const enchantment of ENCHANTMENTS) {
    const name = enchantment === undefined ? 'no enchantment' : `${enchantment.id} ${String(enchantment.level)}`
    test(`t3/X-05 ${kind} hit by every weapon with ${name}`, { tag: '@catalog:t3/X-05' }, async ({ page }) => {
      test.skip(NEVER_SPAWNED.has(kind), 'not checked: the game never spawns this kind, so it is not a mob that appears')
      // A creeper is gone before a second weapon has recovered, so each weapon meets a new one and swings at once.
      const creeper = kind === 'creeper'
      const perScene = creeper ? 1 : HOTBAR_SLOTS - 1
      for (let first = 0; first < WEAPONS.length; first += perScene) {
        const weapons = WEAPONS.slice(first, first + perScene)
        await open(page, kind, weapons, enchantment)
        for (const [slot, weapon] of weapons.entries()) {
          const expected = expectedDamage(kind, weapon, enchantment)
          expect.soft(await hit(page, slot, creeper ? 0 : RECOVERY_SECS), weapon[0]).toBeCloseTo(expected, 3)
        }
      }
    })
  }
}
