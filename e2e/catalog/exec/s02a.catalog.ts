import { expect, type Page } from '@playwright/test'
import { BLOCK_TYPES, blockIdOf, propertyOfBlockId, satisfiesHarvestTier, type BlockType, type ItemType } from '@nerima-games/mc-kernel'
import { blockLoot } from '@nerima-games/mx-gameplay'
import { Option, Result } from 'effect'

import { lockPointer } from '../../drivers/input'
import { callQa } from '../../helpers/qa'
import { test } from '../cases/measured.ts'
import type { SlotSpec } from '../../../test/fixtures/catalog-save'
import { openScene } from './save-fixture'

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
  // The right kind of tool mines at its speed even when its tier is too low to harvest.
  const rightTool = requirement.category === held
  const canHarvest = requirement.minTier === 'none' || (rightTool && satisfiesHarvestTier(requirement, tier.tier))
  const speed = rightTool ? tier.speed + (efficiency > 0 ? efficiency ** 2 + 1 : 0) : 1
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

const ticks = (value: Snapshot): number => Math.round(value.environmentalContact.simulationElapsedSecs * 20)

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
      // The break is applied a frame after mining completes. Only a block that takes no time needs
      // that tick back: elsewhere it would also hide mining that is one tick slow.
      atLeast: Math.max(0, ticks(present) - ticks(started) - (hardnessOf(block) === 0 ? 1 : 0)),
      atMost: ticks(current) - ticks(before),
      drops: gained(before, settled),
    }
  } finally {
    await page.mouse.up({ button: 'left' })
  }
}

/** Values either side of every drop chance and fortune step the loot table uses. */
const ROLLS = [0, 0.0199, 0.0999, 0.2, 0.45, 0.7, 0.999]

const dropKey = (drops: Record<string, number>): string => JSON.stringify(Object.entries(drops).sort())

/** Every result one break can have: the game rolls its own dice, so the oracle cannot name just one. */
const possibleDrops = (block: BlockType, context: object): ReadonlyMap<string, Record<string, number>> => {
  const outcomes = new Map<string, Record<string, number>>()
  for (const a of ROLLS) for (const b of ROLLS) for (const c of ROLLS) for (const d of ROLLS) {
    const drops: Record<string, number> = {}
    for (const drop of Result.getOrThrow(blockLoot(idOf(block) as never, context as never, [a, b, c, d]))) {
      drops[drop.item] = (drops[drop.item] ?? 0) + drop.count
    }
    outcomes.set(dropKey(drops), drops)
  }
  return outcomes
}

/** Five simulated minutes of holding per test leaves room under the per-test timeout on a slow runner. */
const HOLD_TICKS_PER_TEST = 5 * 60 * 20

/**
 * The longest one attempt can hold the button. A tool the game gives no speed takes the
 * bare-handed time, however much sooner the formula says it should finish.
 */
const worstHold = (block: BlockType, tier: Tier, efficiency: number): number =>
  Math.min(limitFor(expectedTicks(block, tier, efficiency)), expectedTicks(block, TIERS[0], 0))

/** Splits the tools, in slot order, so that no test holds the button longer than the budget. */
const toolGroups = (block: BlockType, efficiency: number): ReadonlyArray<ReadonlyArray<readonly [number, Tier]>> => {
  const groups: Array<Array<readonly [number, Tier]>> = []
  let held = Number.POSITIVE_INFINITY
  for (const [slot, tier] of TIERS.entries()) {
    // Efficiency cannot be put on the hand's stand-in, so hand is only measured at level 0.
    if (efficiency > 0 && tier.name === 'hand') continue
    const ticks = worstHold(block, tier, efficiency)
    if (held + ticks > HOLD_TICKS_PER_TEST) {
      groups.push([])
      held = 0
    }
    groups[groups.length - 1]!.push([slot, tier])
    held += ticks
  }
  return groups
}

const part = (index: number, total: number): string => total === 1 ? '' : ` part ${String(index + 1)}`

/** Records how coarse the observation was: a wide window cannot tell neighbouring levels apart. */
const noteWindow = (mined: Mined): void => {
  test.info().annotations.push({ type: 'mining-window-ticks', description: String(mined.atMost - mined.atLeast) })
}

const open = async (page: Page, slots: ReadonlyArray<SlotSpec>): Promise<ReadonlyMap<number, string>> => {
  const refused = await openScene(page, 'F01', { slots })
  await lockPointer(page)
  // The click that locks the pointer is an attack as well: it has to be over before a block is placed under it.
  const clicked = ticks(await snapshot(page))
  await expect.poll(async () => ticks(await snapshot(page)), { intervals: [50] }).toBeGreaterThanOrEqual(clicked + 4)
  return refused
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
  const groups = toolGroups(block, 0)
  for (const [index, group] of groups.entries()) {
    test(`t2/G-01 mining: ${block}${part(index, groups.length)}`, { tag: '@catalog:t2/G-01/S02a' }, async ({ page }) => {
      await open(page, toolSlots(block, undefined))
      const problems: string[] = []
      for (const [slot, tier] of group) {
        const expected = expectedTicks(block, tier, 0)
        const mined = await mine(page, block, slot, limitFor(expected))
        noteWindow(mined)
        problems.push(...timing(tier.name, expected, mined))
        if (!mined.broke) continue
        const context = tier.name === 'hand' || familyOf(block) !== 'pickaxe' ? {} : { heldTier: tier.tier }
        const wanted = possibleDrops(block, context)
        if (!wanted.has(dropKey(mined.drops))) {
          problems.push(`${tier.name}: drops ${JSON.stringify(mined.drops)}, expected one of ${JSON.stringify([...wanted.values()])}`)
        }
      }
      expect(problems).toEqual([])
    })
  }

  // One test per level: all six levels of a slow block together outlast the per-test timeout.
  // Level 0 is measured by the G-01 test too and repeated here so the case stands alone.
  for (let efficiency = 0; efficiency <= 5; efficiency += 1) {
    const levelGroups = toolGroups(block, efficiency)
    for (const [index, group] of levelGroups.entries()) {
      test(`t3/X-01 efficiency ${String(efficiency)}: ${block}${part(index, levelGroups.length)}`, { tag: '@catalog:t3/X-01' }, async ({ page }) => {
        const refused = await open(page, toolSlots(block, { efficiency }))
        const problems: string[] = []
        for (const [slot, tier] of group) {
          const reason = refused.get(slot)
          if (reason !== undefined) {
            problems.push(`${tier.name}: efficiency ${reason}`)
            continue
          }
          const expected = expectedTicks(block, tier, efficiency)
          const mined = await mine(page, block, slot, limitFor(expected))
          noteWindow(mined)
          problems.push(...timing(tier.name, expected, mined))
        }
        expect(problems).toEqual([])
      })
    }
  }
}

/** Breaks allowed before fortune counts as doing nothing: level 1 misses this by chance about 5 times in a million. */
const FORTUNE_TRIES = 30

for (const ore of ORES) {
  test(`t3/X-02 fortune and silk touch: ${ore}`, { tag: '@catalog:t3/X-02' }, async ({ page }) => {
    const problems: string[] = []
    // Diamond harvests every ore.
    const limit = limitFor(expectedTicks(ore, TIERS[5], 0))
    const plain = possibleDrops(ore, { heldTier: 'diamond' })
    const base = Math.max(...[...plain.values()].flatMap((drops) => Object.values(drops)))
    for (let fortune = 0; fortune <= 3; fortune += 1) {
      for (const silk of [false, true]) {
        const label = `fortune ${String(fortune)}${silk ? ' with silk touch' : ''}`
        const refused = await open(page, [{ item: 'diamond_pickaxe', enchantments: { fortune, silk_touch: silk ? 1 : 0 } }])
        // The two exclude each other, so these rows are judged by the game refusing the pair.
        if (silk && fortune > 0) {
          if (!refused.has(0)) problems.push(`${label}: the game accepted both enchantments`)
          continue
        }
        const reason = refused.get(0)
        if (reason !== undefined) { problems.push(`${label}: ${reason}`); continue }
        const wanted = silk
          ? new Map([[dropKey({ [ore]: 1 }), { [ore]: 1 }]])
          : possibleDrops(ore, { heldTier: 'diamond', fortuneLevel: fortune })
        const tries = silk || fortune === 0 ? 1 : FORTUNE_TRIES
        let multiplied = false
        let wrong = false
        for (let attempt = 0; attempt < tries && !multiplied && !wrong; attempt += 1) {
          const mined = await mine(page, ore, 0, limit)
          wrong = !mined.broke || !wanted.has(dropKey(mined.drops))
          if (wrong) problems.push(`${label}: ${mined.broke ? `drops ${JSON.stringify(mined.drops)}, expected one of ${JSON.stringify([...wanted.values()])}` : 'did not break'}`)
          multiplied = Object.values(mined.drops).some((count) => count > base)
        }
        if (tries > 1 && !multiplied && !wrong) problems.push(`${label}: no extra drop in ${String(tries)} breaks`)
      }
    }
    expect(problems).toEqual([])
  })
}
