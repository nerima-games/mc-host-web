import { expect, type Page } from '@playwright/test'
import { emptyEquipment, INVENTORY_SLOT_COUNT, itemStack, storageFromInventory } from '@nerima-games/mc-sim'
import { encodeEnchantedItem, StatusEffectStateSchema } from '@nerima-games/mx-gameplay'
import { EnchantmentLevel, type ItemType } from '@nerima-games/mc-kernel'
import { Result, Schema } from 'effect'

import type { SessionState } from '../../../../apps/web/session-persistence'
import type { BlockAt } from '../../../../test/fixtures/catalog-save'
import { lookAt } from '../../../drivers/input'
import { ensurePointerLock } from '../../../drivers/navigate'
import { observe } from '../../../drivers/observe'
import { test } from '../../cases/measured'
import { openScene } from '../save-fixture'
import { waitForWorld } from '../sky-scene'
import { cell, click, countItem, fill, openPlatform, snapshot, within, Y, type Dimension } from './s10-progress-scene'

type EndState = { readonly end: { readonly portalComplete: boolean; readonly frames: ReadonlyArray<{ readonly eye: boolean }> } }

/** The portal room of the stronghold e2e/structures.e2e.ts pins: twelve frames around a 3 x 3 opening. */
const PORTAL = { x: 126, y: 6, z: 199 }
const FRAMES: ReadonlyArray<BlockAt> = [-1, 0, 1].flatMap((offset) => [
  { x: PORTAL.x + offset, y: PORTAL.y, z: PORTAL.z - 2 },
  { x: PORTAL.x + offset, y: PORTAL.y, z: PORTAL.z + 2 },
  { x: PORTAL.x - 2, y: PORTAL.y, z: PORTAL.z + offset },
  { x: PORTAL.x + 2, y: PORTAL.y, z: PORTAL.z + offset },
])
const LAST_FRAME = { x: PORTAL.x, y: PORTAL.y, z: PORTAL.z + 2 }

const dimensionOf = async (page: Page): Promise<Dimension> => (await snapshot(page)).dimension

test('P-05 the last eye opens the End portal and walking in leads to the End', { tag: ['@catalog:t1/P-05'] }, async ({ page }) => {
  await openScene(page, 'F01', {
    slots: [{ item: 'eye_of_ender', count: 1 }],
    blocks: FRAMES
      .filter(({ x, z }) => x !== LAST_FRAME.x || z !== LAST_FRAME.z)
      .map((at) => ({ dimension: 'overworld', at, block: 'end_portal_frame_filled' })),
    state: {
      dimension: 'overworld',
      player: { feetPosition: { x: PORTAL.x + 0.5, y: PORTAL.y, z: PORTAL.z + 4.5 }, yawRadians: Math.PI, pitchRadians: 0 } as SessionState['player'],
    },
  })
  await waitForWorld(page)
  await expect(page.locator('#game-canvas')).toHaveAttribute('data-player-grounded', 'true')
  await ensurePointerLock(page)
  const end = (): Promise<EndState> => observe<EndState>(page, 'gameplay.snapshot')
  expect((await end()).end.portalComplete, 'the portal before the last eye').toBe(false)

  await click(page, { x: LAST_FRAME.x + 0.5, y: LAST_FRAME.y + 0.9, z: LAST_FRAME.z + 0.5 })
  const opened = await within(page, 5, end, (state) => state.end.portalComplete)
  expect(opened.end.portalComplete, 'the portal after the last eye').toBe(true)
  expect(countItem(await snapshot(page), 'eye_of_ender'), 'eyes left').toBe(0)

  // Over the frame and into the opening, as a player steps into any portal.
  await lookAt(page, 0, 0)
  await page.keyboard.down('KeyW')
  await page.keyboard.down('Space')
  try {
    await within(page, 5, async () => (await snapshot(page)).pose.feetPosition.z, (z) => z < PORTAL.z + 1.3)
  } finally {
    await page.keyboard.up('Space')
    await page.keyboard.up('KeyW')
  }
  const walked = await within(page, 10, () => dimensionOf(page), (dimension) => dimension === 'end')
  if (walked !== 'end') {
    await click(page, { x: PORTAL.x + 0.5, y: PORTAL.y + 0.5, z: PORTAL.z - 0.5 })
    const used = await within(page, 10, () => dimensionOf(page), (dimension) => dimension === 'end')
    await test.info().attach('portal-entry.json', { body: JSON.stringify({ walkedInto: walked, rightClicked: used }), contentType: 'application/json' })
  }
  expect(walked, 'the dimension after walking into the portal').toBe('end')
  await expect(page.locator('#game-canvas')).toHaveAttribute('data-player-grounded', 'true')
})

type Wither = { readonly id: string; readonly snapshot: { readonly state: { readonly phase: string; readonly healthPoints: number; readonly feetPosition: BlockAt } } }
const withers = async (page: Page): Promise<ReadonlyArray<Wither>> =>
  (await observe<{ readonly wither: { readonly withers: ReadonlyArray<Wither> } }>(page, 'gameplay.snapshot')).wither.withers

const ARMOUR = { head: 'iron_helmet', chest: 'iron_chestplate', legs: 'iron_leggings', feet: 'iron_boots' } as const

/** What the save hands the player: the summoning blocks, a sharp sword, armour and the potions a fight like this takes. */
const armedState = (items: ReadonlyArray<readonly [ItemType, number]>): Partial<SessionState> => {
  const stack = (item: ItemType, count: number) => Result.getOrThrow(itemStack(item as never, count))
  const storage = storageFromInventory({
    slots: Array.from({ length: INVENTORY_SLOT_COUNT }, (_, index) => items[index] === undefined ? undefined : stack(...items[index])),
  })
  const worn = storageFromInventory({
    slots: Array.from({ length: INVENTORY_SLOT_COUNT }, (_, index) => Object.values(ARMOUR)[index] === undefined ? undefined : stack(Object.values(ARMOUR)[index]!, 1)),
  }).inventoryDurability
  const equipped = Object.fromEntries(Object.entries(ARMOUR).map(([slot, item], index) => [slot, { ...stack(item, 1), durability: worn[index] ?? null }]))
  const sword = items.findIndex(([item]) => item === 'diamond_sword')
  const sharp = encodeEnchantedItem({
    item: 'diamond_sword',
    durability: storage.inventoryDurability[sword] ?? null,
    enchantments: [{ id: 'sharpness', level: Result.getOrThrow(EnchantmentLevel.result(5)) }],
  })
  if (!sharp.ok) throw new Error('the game refused a sharp sword')
  return {
    storage: { ...storage, equipment: { slots: { ...emptyEquipment().slots, ...equipped } } } as SessionState['storage'],
    workstations: { enchantmentSeed: 1, customNames: {}, respawn: null, enchantedItems: { [String(sword)]: sharp.encoded } },
    statusEffects: Schema.decodeUnknownSync(StatusEffectStateSchema)({
      effects: ['resistance', 'regeneration'].map((type) => ({ type, amplifier: 2, remainingSecs: 600, pulseClockSecs: 0 })),
    }),
  }
}

test('P-07 a summoned wither can be slain for its nether star', { tag: ['@catalog:t1/P-07'] }, async ({ page }) => {
  // The base stands in a trench, so the player on the floor looks down on the arms.
  const body = [cell(8, 5, Y - 1), cell(7, 5), cell(8, 5), cell(9, 5)]
  await openPlatform(page, {
    player: { x: 8.5, z: 8 },
    // Neither the summoning blast nor a skull breaks bedrock, so nobody falls out of the sky.
    floor: 'bedrock',
    blocks: [
      ...fill(cell(0, 0, Y - 2), cell(31, 31, Y - 2), 'bedrock'),
      ...fill(cell(0, 16, Y - 1), cell(31, 31, Y - 1), 'bedrock'),
      ...fill(cell(7, 5, Y - 1), cell(9, 5, Y - 1), 'air'),
      ...fill(cell(7, 4), cell(9, 4), 'bedrock'),
    ],
    state: { ...armedState([['soul_sand', 4], ['wither_skeleton_skull', 3], ['diamond_sword', 1]]), dimension: 'overworld' },
  })
  const isThere = async (at: BlockAt, block: string): Promise<boolean> => {
    const { columns } = await observe<{ columns: ReadonlyArray<{ x: number; z: number; runs: ReadonlyArray<readonly [string, number]> }> }>(page, 'world.chunks')
    const column = columns.find(({ x, z }) => x === at.x && z === at.z)
    let top = 0
    for (const [name, height] of column?.runs ?? []) {
      top += height
      if (at.y < top) return name === block
    }
    return false
  }
  const place = async (at: BlockAt, aim: BlockAt, block: string): Promise<void> => {
    await click(page, aim)
    expect(await within(page, 3, () => isThere(at, block), Boolean), `${block} placed at ${JSON.stringify(at)}`).toBe(true)
  }
  await page.keyboard.press('Digit1')
  // Each block of the body goes against the wall behind it.
  await place(body[0]!, { x: 8.5, y: Y - 0.3, z: 5 }, 'soul_sand')
  for (const arm of body.slice(1)) await place(arm, { x: arm.x + 0.5, y: Y + 0.5, z: 5 }, 'soul_sand')
  await page.keyboard.press('Digit2')
  const above = (x: number): BlockAt => ({ x: x + 0.5, y: Y + 1, z: 5.5 })
  await place(cell(7, 5, Y + 1), above(7), 'wither_skeleton_skull')
  await place(cell(9, 5, Y + 1), above(9), 'wither_skeleton_skull')
  expect(await withers(page), 'withers before the third skull').toEqual([])
  await click(page, above(8))

  const born = await within(page, 5, () => withers(page), (found) => found.length === 1)
  expect(born, 'withers after the third skull').toHaveLength(1)
  for (const at of body) expect(await isThere(at, 'soul_sand'), `the soul sand at ${JSON.stringify(at)} is used up`).toBe(false)
  await lookAt(page, 0, 0)
  await page.keyboard.down('KeyS')
  try {
    const away = await within(page, 8, () => snapshot(page), (current) => current.pose.feetPosition.z >= 24)
    expect(away.pose.feetPosition.z, 'the player leaves the spawn blast area during charge').toBeGreaterThanOrEqual(24)
  } finally {
    await page.keyboard.up('KeyS')
  }
  const awake = await within(page, 20, () => withers(page), (found) => found[0]?.snapshot.state.phase === 'airborne')
  expect(awake[0]?.snapshot.state.phase, 'the wither once it has charged').toBe('airborne')
  await page.keyboard.down('KeyW')
  try {
    const returned = await within(page, 8, () => snapshot(page), (current) => current.pose.feetPosition.z <= 9)
    expect(returned.pose.feetPosition.z, 'the player returns to the fight').toBeLessThanOrEqual(9)
  } finally {
    await page.keyboard.up('KeyW')
  }
  expect((await snapshot(page)).dead, 'the player returns after the spawn blast').toBe(false)

  await page.keyboard.press('Digit3')
  const left = await within(page, 180, async () => {
    const found = await withers(page)
    const target = found[0]?.snapshot.state.feetPosition
    if (target !== undefined) await click(page, { x: target.x, y: target.y + 1.75, z: target.z }, 'left')
    return { found, dead: (await snapshot(page)).dead }
  }, ({ found, dead }) => found.length === 0 || dead)
  expect(left.dead, 'the player died').toBe(false)
  expect(left.found, 'withers after the fight').toEqual([])

  const star = await within(page, 5, async () => {
    const now = await snapshot(page)
    return countItem(now, 'nether_star') + now.entities.filter(({ item }) => item === 'nether_star').length
  }, (count) => count > 0)
  expect(star, 'nether stars dropped or picked up').toBe(1)
})
