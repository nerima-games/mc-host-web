import { expect, type Page } from '@playwright/test'
import { BLOCK_TYPES, blockIdOf, propertyOfBlockId, satisfiesHarvestTier, type BlockType, type ItemType } from '@nerima-games/mc-kernel'
import { blockLoot } from '@nerima-games/mx-gameplay'
import { Option, Result } from 'effect'

import { lockPointer } from '../../drivers/input'
import { callQa } from '../../helpers/qa'
import { test } from '../cases/measured.ts'
import type { SlotSpec } from '../../../test/fixtures/catalog-save'
import { openSave } from './save-fixture'

/** Vanilla tool speeds by material (Minecraft Wiki "Breaking"). `hand` holds a stick. */
const TIERS = [
  { name: 'hand', tier: 'none', speed: 1 },
  { name: 'wooden', tier: 'wooden', speed: 2 },
  { name: 'stone', tier: 'stone', speed: 4 },
  { name: 'iron', tier: 'iron', speed: 6 },
  { name: 'gold', tier: 'wooden', speed: 12 },
  { name: 'diamond', tier: 'diamond', speed: 8 },
  { name: 'netherite', tier: 'netherite', speed: 9 },
] as const
type Tier = (typeof TIERS)[number]

const ORES = BLOCK_TYPES.filter((block) => block.endsWith('_ore'))
const MINEABLE = BLOCK_TYPES.filter((block) => block !== 'air' && block !== 'water' && block !== 'lava')

const idOf = (block: BlockType): number => Option.getOrThrow(blockIdOf(block))
const hardnessOf = (block: BlockType): number => Result.getOrThrow(propertyOfBlockId(Option.getOrThrow(blockIdOf(block)), 'hardness'))
const requirementOf = (block: BlockType) => Result.getOrThrow(propertyOfBlockId(Option.getOrThrow(blockIdOf(block)), 'harvestTool'))

/** The tool family the block asks for; blocks that ask for none are tried with pickaxes. */
const familyOf = (block: BlockType): 'pickaxe' | 'axe' | 'shovel' => {
  const category = requirementOf(block).category
  return category === 'axe' || category === 'shovel' ? category : 'pickaxe'
}

/** Break time in game ticks by the vanilla formula, from the kernel's hardness and tool requirement. */
const expectedTicks = (block: BlockType, tier: Tier, efficiency: number): number => {
  const hardness = hardnessOf(block)
  if (hardness < 0) return Number.POSITIVE_INFINITY
  if (hardness === 0) return 0
  const requirement = requirementOf(block)
  const held = tier.name === 'hand' ? 'none' : familyOf(block)
  const suitable = requirement.category === held && satisfiesHarvestTier(requirement, tier.tier)
  const canHarvest = requirement.minTier === 'none' || suitable
  const speed = suitable ? tier.speed + (efficiency > 0 ? efficiency ** 2 + 1 : 0) : 1
  return Math.ceil((hardness * (canHarvest ? 30 : 100)) / speed)
}

// Slot 0 is the empty-hand stand-in; slots 1..6 follow TIERS.
const toolSlots = (block: BlockType, enchantments: SlotSpec['enchantments']): ReadonlyArray<SlotSpec> =>
  TIERS.map((tier): SlotSpec => tier.name === 'hand'
    ? { item: 'stick' }
    : { item: `${tier.name}_${familyOf(block)}` as ItemType, ...(enchantments === undefined ? {} : { enchantments }) })

type Snapshot = {
  readonly target: { readonly block: number | null }
  readonly environmentalContact: { readonly simulationElapsedSecs: number }
  readonly inventory: { readonly slots: ReadonlyArray<null | undefined | { readonly item: string; readonly count: number }> }
  readonly entities: ReadonlyArray<{ readonly behaviour?: { readonly _tag?: string; readonly stack?: { readonly item: string; readonly count: number } } }>
}

const snapshot = (page: Page): Promise<Snapshot> => callQa<Snapshot>(page, 'gameplay.snapshot')

const itemCounts = (value: Snapshot): Map<string, number> => {
  const counts = new Map<string, number>()
  const add = (item: string, count: number): void => { counts.set(item, (counts.get(item) ?? 0) + count) }
  for (const slot of value.inventory.slots) if (slot !== null && slot !== undefined) add(slot.item, slot.count)
  for (const entity of value.entities) {
    const stack = entity.behaviour?._tag === 'DroppedItem' ? entity.behaviour.stack : undefined
    if (stack !== undefined) add(stack.item, stack.count)
  }
  return counts
}

const gained = (before: Snapshot, after: Snapshot): Record<string, number> => {
  const old = itemCounts(before)
  return Object.fromEntries([...itemCounts(after)].flatMap(([item, count]) => {
    const delta = count - (old.get(item) ?? 0)
    return delta > 0 ? [[item, delta]] : []
  }))
}

type Mined = {
  /** Bounds, in ticks, on the time the button was held before the block went. */
  readonly atLeast: number
  readonly atMost: number
  readonly broke: boolean
  readonly drops: Record<string, number>
}

/** Holds the left button on a freshly placed block until it breaks or `limitTicks` simulated ticks pass. */
const mine = async (page: Page, block: BlockType, slot: number, limitTicks: number): Promise<Mined> => {
  await page.keyboard.press(`Digit${String(slot + 1)}`)
  const placed = await callQa<Snapshot>(page, 'gameplay.setPose', idOf(block))
  expect(placed.target.block, `${block} placed`).toBe(idOf(block))
  const ticks = (value: Snapshot): number => Math.round(value.environmentalContact.simulationElapsedSecs * 20)
  const before = await snapshot(page)
  await page.mouse.down({ button: 'left' })
  try {
    const started = await snapshot(page)
    let present = started
    let current = started
    while (current.target.block === idOf(block) && ticks(current) - ticks(started) <= limitTicks) {
      present = current
      current = await snapshot(page)
    }
    const broke = current.target.block !== idOf(block)
    // The drop is spawned after the block goes, so read once more a few ticks later.
    let settled = current
    while (broke && ticks(settled) - ticks(current) < 4) settled = await snapshot(page)
    return {
      broke,
      atLeast: Math.max(0, ticks(present) - ticks(started)),
      atMost: ticks(current) - ticks(before),
      drops: gained(before, settled),
    }
  } finally {
    await page.mouse.up({ button: 'left' })
  }
}

const open = async (page: Page, slots: ReadonlyArray<SlotSpec>): Promise<void> => {
  await openSave(page, slots)
  await lockPointer(page)
}

/** Problems with one mining attempt's duration; empty when the expected time lies within what was observed. */
const timing = (label: string, expected: number, mined: Mined): readonly string[] => {
  if (!Number.isFinite(expected)) return mined.broke ? [`${label}: broke an unbreakable block`] : []
  if (!mined.broke) return [`${label}: still there after ${String(mined.atLeast)} ticks, expected ${String(expected)}`]
  return expected < mined.atLeast || expected > mined.atMost
    ? [`${label}: expected ${String(expected)} ticks, observed ${String(mined.atLeast)}..${String(mined.atMost)}`]
    : []
}

const limitFor = (expected: number): number => Number.isFinite(expected) ? expected * 4 + 40 : 100

for (const block of MINEABLE) {
  test(`t2/G-01 mining: ${block}`, { tag: '@catalog:t2/G-01/S02a' }, async ({ page }) => {
    await open(page, toolSlots(block, undefined))
    const problems: string[] = []
    for (const [slot, tier] of TIERS.entries()) {
      const expected = expectedTicks(block, tier, 0)
      const mined = await mine(page, block, slot, limitFor(expected))
      problems.push(...timing(tier.name, expected, mined))
      if (!mined.broke) continue
      // Random drops (gravel flint, fortune-free ore rolls) are compared by item kind only.
      const context = tier.name === 'hand' || familyOf(block) !== 'pickaxe' ? {} : { heldTier: tier.tier }
      const loot = Result.getOrThrow(blockLoot(idOf(block) as never, context as never))
      const wanted = [...new Set(loot.map((drop) => drop.item as string))].sort()
      const got = Object.keys(mined.drops).sort()
      if (wanted.join() !== got.join()) problems.push(`${tier.name}: drops [${got.join()}], expected [${wanted.join()}]`)
    }
    expect(problems).toEqual([])
  })

  // One test per level: all six levels of a slow block together outlast the per-test timeout.
  // Level 0 is measured by the G-01 test too and repeated here so the case stands alone.
  for (let efficiency = 0; efficiency <= 5; efficiency += 1) {
    test(`t3/X-01 efficiency ${String(efficiency)}: ${block}`, { tag: '@catalog:t3/X-01' }, async ({ page }) => {
      await open(page, toolSlots(block, { efficiency }))
      const problems: string[] = []
      for (const [slot, tier] of TIERS.entries()) {
        if (efficiency > 0 && tier.name === 'hand') continue
        const expected = expectedTicks(block, tier, efficiency)
        const mined = await mine(page, block, slot, limitFor(expected))
        problems.push(...timing(tier.name, expected, mined))
      }
      expect(problems).toEqual([])
    })
  }
}

for (const ore of ORES) {
  test(`t3/X-02 fortune and silk touch: ${ore}`, { tag: '@catalog:t3/X-02' }, async ({ page }) => {
    const problems: string[] = []
    const plain = Result.getOrThrow(blockLoot(idOf(ore) as never, { heldTier: 'netherite' } as never))
    for (let fortune = 0; fortune <= 3; fortune += 1) {
      for (const silk of [false, true]) {
        const label = `fortune ${String(fortune)}${silk ? ' with silk touch' : ''}`
        await open(page, [{ item: 'netherite_pickaxe', enchantments: { fortune, silk_touch: silk ? 1 : 0 } }])
        const mined = await mine(page, ore, 0, limitFor(expectedTicks(ore, TIERS[6], 0)))
        if (!mined.broke) { problems.push(`${label}: did not break`); continue }
        const got = Object.entries(mined.drops)
        if (silk) {
          if (got.length !== 1 || got[0]![0] !== ore || got[0]![1] !== 1) problems.push(`${label}: drops ${JSON.stringify(mined.drops)}, expected one ${ore}`)
          continue
        }
        for (const drop of plain) {
          const count = mined.drops[drop.item] ?? 0
          const max = drop.count * (fortune + 1)
          if (count < 1 || count > max) problems.push(`${label}: ${String(count)} ${drop.item}, expected 1..${String(max)}`)
        }
      }
    }
    expect(problems).toEqual([])
  })
}
