import { expect, type Locator, type Page } from '@playwright/test'
import {
  BLOCK_TYPES,
  BREWING_FUEL_ITEM,
  BREWING_TIME_SECS,
  VANILLA_BREWING_RECIPES,
  PositionAxis,
  RecipeGridDimension,
  VANILLA_CRAFTING_RECIPES,
  VANILLA_FUEL_RULES,
  VANILLA_ITEM_TAG_MEMBERSHIPS,
  VANILLA_SMELTING_RECIPES,
  blockIdOf,
  blockPositionOfPosition,
  craftGrid,
  position,
  type BlockType,
  type CraftingIngredient,
  type ItemType,
} from '@nerima-games/mc-kernel'
import {
  ExperienceLevel,
  SUPPORTED_VANILLA_ENCHANTMENT_RULES,
  TotalExperience,
  VANILLA_ENCHANTMENT_TABLE_RULES,
  totalExperienceAtLevel,
} from '@nerima-games/mc-sim'
import type { AutopilotIntent } from '@nerima-games/mx-gameplay'
import { Option, Result } from 'effect'

import { appliedEnchantmentsText, enchantingTableOffers } from '../../../apps/web/enchanting-offers'
import { centreOf } from '../../drivers/exec/screen.ts'
import { countOf, autopilotObservation } from '../../drivers/exec/observation.ts'
import { ensurePointerLock, lookAtPoint } from '../../drivers/navigate.ts'
import { callQa } from '../../helpers/qa'
import { test } from '../cases/measured.ts'
import { openSave } from './sky-scene'

type Snapshot = {
  readonly itemMetadata: {
    readonly enchantedItems: Readonly<Record<string, { readonly enchantments: ReadonlyArray<{ readonly id: string }> }>>
  }
}

type Recipe = (typeof VANILLA_CRAFTING_RECIPES)[number]
type Grid = Extract<AutopilotIntent, { _tag: 'Craft' }>['grid']

const FEET = { x: 8.5, y: 200, z: 8.5 }
const TABLE = Result.getOrThrow(blockPositionOfPosition(
  position(PositionAxis(8), PositionAxis(201), PositionAxis(6)),
))

/** Any one item the ingredient accepts. */
const pick = (ingredient: CraftingIngredient): ItemType => {
  if (ingredient._tag === 'Exact') return ingredient.item
  if (ingredient._tag === 'AnyOf') return pick(ingredient.options[0]!)
  return [...VANILLA_ITEM_TAG_MEMBERSHIPS.get(ingredient.tag)!][0]!
}

/** Where the ingredients go; a shapeless recipe fills the grid from the top left. */
const gridOf = (recipe: Recipe, side: 2 | 3): Grid => {
  if (recipe._tag === 'Shaped') {
    const { width, height, cells } = recipe.pattern
    const items = cells.map((cell) => cell === undefined ? undefined : pick(cell))
    return Result.getOrThrow(craftGrid(width, height, items))
  }
  const items = Array.from({ length: side * side }, (_, index) => {
    const ingredient = recipe.ingredients[index]
    return ingredient === undefined ? undefined : pick(ingredient)
  })
  return Result.getOrThrow(craftGrid(RecipeGridDimension(side), RecipeGridDimension(side), items))
}

const needsTable = (recipe: Recipe): boolean => recipe.tags.some((tag) => String(tag).endsWith('crafting_table'))

const inventoryCount = async (page: Page, item: ItemType): Promise<number> =>
  countOf(await autopilotObservation(page), item)

/**
 * Lays `grid` out on the screen the recipe needs. The shared craft driver is not used because it
 * clicks the output whether or not it is enabled, and does not report whether an ingredient landed.
 */
const layOut = async (page: Page, recipe: Recipe, grid: Grid, side: 2 | 3 = needsTable(recipe) ? 3 : 2) => {
  const held = new Map<ItemType, number>()
  for (const cell of gridOf(recipe, side).cells) {
    if (cell !== undefined) held.set(cell.item, (held.get(cell.item) ?? 0) + 1)
  }
  const stone = Option.getOrThrow(blockIdOf('stone'))
  const table = Option.getOrThrow(blockIdOf('crafting_table'))
  await openSave(page, [...held].map(([item, count]) => ({ item, count })), {
    blocks: [[8, 199, 8, stone], [TABLE.x, TABLE.y, TABLE.z, table]],
    feetPosition: FEET,
    ticks: 6000,
  })

  const inventory = page.locator('#inventory-root')
  if (side === 3) {
    await ensurePointerLock(page)
    await lookAtPoint(page, centreOf(TABLE))
    await page.mouse.down({ button: 'right' })
    await page.mouse.up({ button: 'right' })
  } else {
    await page.keyboard.press('KeyE')
  }
  const cells = inventory.locator('[data-region="crafting-grid"] [data-mx-ui="slot"]')
  await expect(cells).toHaveCount(side * side)

  const filled: { readonly item: ItemType; readonly cell: Locator; readonly label: string }[] = []
  for (const [index, ingredient] of grid.cells.entries()) {
    if (ingredient === undefined) continue
    const source = (await autopilotObservation(page)).storage.inventory.slots
      .findIndex((stack) => stack?.item === ingredient.item)
    const cell = inventory.locator(`[data-region="crafting-grid"] [data-slot-index="${String(
      Math.floor(index / grid.width) * side + (index % grid.width),
    )}"]`)
    const empty = await cell.getAttribute('aria-label')
    const sourceSlot = source < 9
      ? inventory.locator(`[data-region="hotbar"] [data-slot-index="${String(source)}"]`)
      : inventory.locator(`[data-region="main"] [data-slot-index="${String(source - 9)}"]`)
    await sourceSlot.click()
    await cell.click({ button: 'right' })
    await sourceSlot.click()
    await expect(cell).not.toHaveAttribute('aria-label', empty ?? '')
    filled.push({ item: ingredient.item, cell, label: (await cell.getAttribute('aria-label'))! })
  }

  return {
    filled,
    state: inventory.locator('[data-crafting-state]'),
    output: inventory.locator('[data-mx-ui="crafting-output"]'),
  }
}

/** Takes the output, then requires the result in the inventory and every ingredient gone. */
const craft = async (page: Page, recipe: Recipe, screen: Awaited<ReturnType<typeof layOut>>): Promise<void> => {
  await expect(screen.state).toHaveAttribute('data-crafting-state', 'match')
  await screen.output.click()
  await expect.poll(() => inventoryCount(page, recipe.output.item)).toBe(recipe.output.count)
  // A cell may hold a container the recipe gives back, so it only has to stop showing the ingredient.
  for (const { item, cell, label } of screen.filled) {
    await expect(cell, `${item} is consumed`).not.toHaveAttribute('aria-label', label)
    if (item !== recipe.output.item) expect(await inventoryCount(page, item), `${item} is not handed back`).toBe(0)
  }
}

const tag = '@catalog:t2/G-03'

for (const recipe of VANILLA_CRAFTING_RECIPES) {
  const name = String(recipe.id)
  const grid = gridOf(recipe, needsTable(recipe) ? 3 : 2)

  test(`t2/G-03 crafts: ${name}`, { tag }, async ({ page }) => {
    await craft(page, recipe, await layOut(page, recipe, grid))
  })

  test(`t2/G-03 refuses one ingredient short: ${name}`, { tag }, async ({ page }) => {
    const last = grid.cells.findLastIndex((cell) => cell !== undefined)
    const short = { ...grid, cells: grid.cells.map((cell, index) => index === last ? undefined : cell) }
    const screen = await layOut(page, recipe, short)
    // The last ingredient's cell and the recipe state are drawn together, so this read is current.
    // A smaller grid may match another recipe: take its output and count what this one makes.
    // Otherwise the output has to be disabled: a disabled button passes no click to the game.
    if (await screen.state.getAttribute('data-crafting-state') === 'match') {
      const slots = async () => JSON.stringify((await autopilotObservation(page)).storage.inventory.slots)
      const before = await slots()
      await screen.output.click()
      await expect.poll(slots).not.toBe(before)
    } else {
      await expect(screen.output, 'nothing can be taken').toBeDisabled()
    }
    expect(await inventoryCount(page, recipe.output.item)).toBeLessThan(recipe.output.count)
  })
}

/** `grid` shifted to (`left`, `top`) on the table's 3x3, optionally mirrored left to right. */
const placed = (grid: Grid, left: number, top: number, mirrored: boolean): Grid => {
  const items = Array.from({ length: 9 }, (_, index) => {
    const x = (index % 3) - left
    const y = Math.floor(index / 3) - top
    if (x < 0 || x >= grid.width || y < 0 || y >= grid.height) return undefined
    return grid.cells[y * grid.width + (mirrored ? grid.width - 1 - x : x)]
  })
  return Result.getOrThrow(craftGrid(RecipeGridDimension(3), RecipeGridDimension(3), items))
}

const layoutKey = (grid: Grid): string => grid.cells.map((cell) => cell?.item ?? '').join()

for (const recipe of VANILLA_CRAFTING_RECIPES) {
  if (recipe._tag !== 'Shaped') continue
  const grid = gridOf(recipe, 3)
  for (let top = 0; top <= 3 - grid.height; top += 1) {
    for (let left = 0; left <= 3 - grid.width; left += 1) {
      const straight = placed(grid, left, top, false)
      // A symmetric pattern mirrors onto itself, so it is laid out once.
      const mirrored = placed(grid, left, top, true)
      const layouts = layoutKey(mirrored) === layoutKey(straight) ? [straight] : [straight, mirrored]
      for (const [index, layout] of layouts.entries()) {
        const where = `column ${String(left)} row ${String(top)}${index === 1 ? ' mirrored' : ''}`
        test(`t3/X-03 crafts ${String(recipe.id)} at ${where}`, { tag: '@catalog:t3/X-03' }, async ({ page }) => {
          await craft(page, recipe, await layOut(page, recipe, layout, 3))
        })
      }
    }
  }
}

// A skipped test keeps a case with no failing recipe at not-run: what is left has no judge yet.
test('t2/G-03 not covered', { tag }, () => {
  test.skip(true, 'not checked: the other items an ingredient accepts, crafting everything at once with a shift click, crafting in multiplayer')
})

const openFurnace = async (page: Page): Promise<void> => {
  await ensurePointerLock(page)
  await lookAtPoint(page, centreOf(TABLE))
  await page.mouse.down({ button: 'right' })
  await page.mouse.up({ button: 'right' })
  await expect(page.locator('[data-furnace-slot="input"]')).toBeVisible()
}

/**
 * A furnace slot takes one of the item in hand per click, so it is selected before the screen opens.
 * The screen is left open.
 */
const feed = async (page: Page, hotbar: number, slot: 'input' | 'fuel', item: ItemType, count = 1): Promise<number> => {
  await page.keyboard.press(`Digit${String(hotbar + 1)}`)
  await openFurnace(page)
  const clickedAt = Date.now()
  for (let inserted = 0; inserted < count; inserted += 1) await page.locator(`[data-furnace-slot="${slot}"]`).click()
  await expect.poll(() => inventoryCount(page, item)).toBe(0)
  return clickedAt
}

const closeFurnace = async (page: Page): Promise<void> => {
  await page.keyboard.press('KeyE')
  await expect(page.locator('#inventory-root')).toBeHidden()
}

/** A furnace world holding `inputs` of an item in the first slot and one fuel in the second. */
const openFurnaceSave = async (page: Page, block: BlockType, input: ItemType, inputs: number, fuel: ItemType) =>
  openSave(page, [{ item: input, count: inputs }, { item: fuel, count: 1 }], {
    blocks: [
      [8, 199, 8, Option.getOrThrow(blockIdOf('stone'))],
      [TABLE.x, TABLE.y, TABLE.z, Option.getOrThrow(blockIdOf(block))],
    ],
    feetPosition: FEET,
    ticks: 6000,
  })

for (const recipe of VANILLA_SMELTING_RECIPES) {
  for (const station of recipe.stations) {
    test(`t2/G-04 smelts ${String(recipe.id)} in a ${station}`, { tag: '@catalog:t2/G-04' }, async ({ page }) => {
      // A recipe may name a station the game has no block for.
      const type = BLOCK_TYPES.find((candidate) => candidate === station)
      expect(type, `the game has no ${station} block`).toBeDefined()
      const { input } = recipe
      await openFurnaceSave(page, type!, input, 1, 'coal')
      await feed(page, 0, 'input', input)
      await closeFurnace(page)
      await feed(page, 1, 'fuel', 'coal')
      // An empty output slot ignores the click, so it is clicked until the item is cooked.
      await expect.poll(async () => {
        await page.locator('[data-furnace-slot="output"]').click()
        return inventoryCount(page, recipe.output.item)
      }, { intervals: [2_000], timeout: recipe.cookTimeSecs * 3_000 }).toBe(recipe.output.count)
    })
  }
}

const COOK_SECS = 10
const MAX_STACK = 64

for (const { fuel, burnTimeSecs } of VANILLA_FUEL_RULES) {
  test(`t2/G-05 burns ${fuel} for ${String(burnTimeSecs)} seconds`, { tag: '@catalog:t2/G-05' }, async ({ page }) => {
    const cooked = Math.floor(burnTimeSecs / COOK_SECS)
    // One input more than the fuel can cook, so running out of input does not end the count.
    const inputs = Math.min(cooked + 1, MAX_STACK)
    await openFurnaceSave(page, 'furnace', 'cobblestone', inputs, fuel)
    await feed(page, 0, 'input', 'cobblestone', inputs)
    await closeFurnace(page)
    const lit = await feed(page, 1, 'fuel', fuel)
    const burn = page.locator('[data-mx-ui="furnace-burn-progress"]')
    await expect(burn).not.toHaveAttribute('aria-valuenow', '0')
    const output = page.locator('[data-furnace-slot="output"]')
    if (cooked >= MAX_STACK) {
      await expect.poll(async () => {
        await output.click()
        return inventoryCount(page, 'stone')
      }, { intervals: [2_000], timeout: COOK_SECS * 3_000 }).toBeGreaterThan(0)
      test.skip(true, 'not checked: the full burn time, which outlasts a test and a stack of input')
    }
    await expect(burn).toHaveAttribute('aria-valuenow', '0', { timeout: (burnTimeSecs * 2 + 30) * 1_000 })
    // The game cannot run faster than the clock, so an earlier end means a shorter burn.
    expect(Date.now() - lit).toBeGreaterThanOrEqual(burnTimeSecs * 900)
    // The gauge rounds to whole percents and reads 0 just before the flame is out.
    await page.waitForTimeout(5_000)
    await output.click()
    await expect.poll(() => inventoryCount(page, 'stone')).toBe(cooked)
  })
}

for (const recipe of VANILLA_BREWING_RECIPES) {
  test(`t2/G-06 brews ${String(recipe.id)}`, { tag: '@catalog:t2/G-06' }, async ({ page }) => {
    const items = [recipe.input, BREWING_FUEL_ITEM, recipe.ingredient]
    await openSave(page, items.map((item) => ({ item, count: 1 })), {
      blocks: [
        [8, 199, 8, Option.getOrThrow(blockIdOf('stone'))],
        [TABLE.x, TABLE.y, TABLE.z, Option.getOrThrow(blockIdOf('brewing_stand'))],
      ],
      feetPosition: FEET,
      ticks: 6000,
    })
    await ensurePointerLock(page)
    await lookAtPoint(page, centreOf(TABLE))
    await page.mouse.down({ button: 'right' })
    await page.mouse.up({ button: 'right' })
    const brewing = page.locator('#brewing-root')
    await expect(brewing).toBeVisible()

    for (const [hotbar, item] of items.entries()) {
      await page.keyboard.press(`Digit${String(hotbar + 1)}`)
      await brewing.locator('[data-brewing-operation="insert-selected-item"]').click()
      await expect.poll(() => inventoryCount(page, item)).toBe(0)
    }
    // The bottle cannot be taken while it brews, so disabled then enabled marks a finished brew.
    const collect = brewing.locator('[data-brewing-operation="collect-bottle"]')
    await expect(collect).toBeDisabled()
    await expect(collect).toBeEnabled({ timeout: BREWING_TIME_SECS * 3_000 })
    await collect.click()
    await expect.poll(() => inventoryCount(page, recipe.output)).toBe(1)
  })
}

const SEEDS_SEARCHED = 20_000

type FoundOffer = { readonly seed: number; readonly slot: number; readonly item: ItemType; readonly applied: string }

/** The first table seed, and the first of `items` under it, that the host offers `id` for. */
const offerOf = (id: string, items: ReadonlyArray<ItemType>): FoundOffer | undefined => {
  for (let seed = 0; seed < SEEDS_SEARCHED; seed += 1) {
    for (const item of items) {
      const offers = Result.getOrThrow(enchantingTableOffers({
        seed, item: { item, durability: null, enchantments: [] }, bookshelfCount: 0,
      }))
      for (const [slot, offer] of offers.entries()) {
        if (offer?.enchantments.some((enchantment) => enchantment.id === id) === true) {
          return { seed, slot, item, applied: appliedEnchantmentsText(offer) }
        }
      }
    }
  }
  return undefined
}

const OUT_OF_SCOPE_ENCHANTMENT_IDS = new Set<string>([
  'breach',
  'channeling',
  'density',
  'impaling',
  'loyalty',
  'lunge',
  'multishot',
  'piercing',
  'quick_charge',
  'riptide',
  'wind_burst',
])

for (const id of OUT_OF_SCOPE_ENCHANTMENT_IDS) {
  const rule = SUPPORTED_VANILLA_ENCHANTMENT_RULES.find((candidate) => String(candidate.id) === id)
  expect(rule, `the game has an enchantment rule for ${id}`).toBeDefined()
  expect(rule?.applicableItems, `the out-of-scope enchantment ${id} has no applicable items`).toStrictEqual([])
}

for (const rule of SUPPORTED_VANILLA_ENCHANTMENT_RULES) {
  const id = String(rule.id)
  if (OUT_OF_SCOPE_ENCHANTMENT_IDS.has(id)) continue

  test(`t2/G-07 enchants with ${id} at the table`, { tag: '@catalog:t2/G-07' }, async ({ page }) => {
    expect(rule.applicableItems[0], `the game has no item ${id} goes on`).toBeDefined()
    const found = offerOf(id, rule.applicableItems)
    const tableRule = Object.entries(VANILLA_ENCHANTMENT_TABLE_RULES).find(([name]) => name === id)
    test.skip(found === undefined && tableRule?.[1].treasureOnly === true, 'not checked: a treasure enchantment the table never offers')
    expect(found, `the table never offers ${id}`).toBeDefined()
    await openSave(page, [{ item: found!.item, count: 1 }, { item: 'lapis_lazuli', count: 3 }], {
      blocks: [
        [8, 199, 8, Option.getOrThrow(blockIdOf('stone'))],
        [TABLE.x, TABLE.y, TABLE.z, Option.getOrThrow(blockIdOf('enchanting_table'))],
      ],
      feetPosition: FEET,
      ticks: 6000,
      enchantmentSeed: found!.seed,
      totalExperience: TotalExperience(totalExperienceAtLevel(ExperienceLevel(30))),
    })
    await page.keyboard.press('Digit1')
    await ensurePointerLock(page)
    await lookAtPoint(page, centreOf(TABLE))
    await page.mouse.down({ button: 'right' })
    await page.mouse.up({ button: 'right' })
    const table = page.locator('[data-mx-ui="enchanting-table"]')
    await expect(table).toBeVisible()
    const station = page.locator('[data-screen="S21"]')
    await station.locator('[data-region="hotbar"] [data-slot-index="0"]').click({ modifiers: ['Shift'] })
    await station.locator('[data-region="hotbar"] [data-slot-index="1"]').click({ modifiers: ['Shift'] })
    const offer = page.locator(`[data-mx-ui="enchanting-screen-offer"][data-operation-target="offer-${String(found!.slot + 1)}"]`)
    await expect(offer).toBeEnabled()
    await offer.click()
    await expect(page.locator('body')).toHaveAttribute('data-enchanting-result', found!.applied)
    await table.locator('[data-operation-target="item"]').click()
    await station.locator('[data-region="hotbar"] [data-slot-index="0"]').click()
    await table.locator('[data-operation-target="lapis"]').click()
    await station.locator('[data-region="hotbar"] [data-slot-index="1"]').click()
    // The result line is written from the computed item, so it shows even if the item was never stored.
    await expect.poll(async () => {
      const { itemMetadata } = await callQa<Snapshot>(page, 'gameplay.snapshot')
      return itemMetadata.enchantedItems['0']?.enchantments.map((enchantment) => enchantment.id) ?? []
    }, { message: 'the item in the first slot holds the enchantment' }).toContain(id)
    // The offer in slot N costs N lapis lazuli.
    await expect.poll(() => inventoryCount(page, 'lapis_lazuli')).toBe(3 - (found!.slot + 1))
  })
}
