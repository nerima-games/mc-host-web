import { expect, type Page } from '@playwright/test'
import type { AutopilotIntent } from '@nerima-games/mx-gameplay'
import {
  PositionAxis,
  RecipeGridDimension,
  VANILLA_CRAFTING_RECIPES,
  VANILLA_ITEM_TAG_MEMBERSHIPS,
  blockIdOf,
  blockPositionOfPosition,
  craftGrid,
  position,
  type CraftingIngredient,
  type ItemType,
} from '@nerima-games/mc-kernel'
import { Option, Result } from 'effect'

import { centreOf } from '../../drivers/exec/screen.ts'
import { countOf, autopilotObservation } from '../../drivers/exec/observation.ts'
import { ensurePointerLock, lookAtPoint } from '../../drivers/navigate.ts'
import { test } from '../cases/measured.ts'
import { openSave } from './save-fixture'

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
const layOut = async (page: Page, recipe: Recipe, grid: Grid) => {
  const side = needsTable(recipe) ? 3 : 2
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
  if (needsTable(recipe)) {
    await ensurePointerLock(page)
    await lookAtPoint(page, centreOf(TABLE))
    await page.mouse.down({ button: 'right' })
    await page.mouse.up({ button: 'right' })
  } else {
    await page.keyboard.press('KeyE')
  }
  const cells = inventory.locator('[data-region="crafting-grid"] [data-mx-ui="slot"]')
  await expect(cells).toHaveCount(side * side)

  for (const [index, ingredient] of grid.cells.entries()) {
    if (ingredient === undefined) continue
    const source = (await autopilotObservation(page)).storage.inventory.slots
      .findIndex((stack) => stack?.item === ingredient.item)
    const cell = inventory.locator(`[data-region="crafting-grid"] [data-slot-index="${String(
      Math.floor(index / grid.width) * side + (index % grid.width),
    )}"]`)
    const empty = await cell.getAttribute('aria-label')
    await inventory.locator(`[data-region="hotbar"] [data-slot-index="${String(source)}"]`).click()
    await cell.focus()
    await page.keyboard.press('Enter')
    await expect(cell).not.toHaveAttribute('aria-label', empty ?? '')
  }

  return {
    state: inventory.locator('[data-crafting-state]'),
    output: inventory.locator('[data-mx-ui="crafting-output"]'),
  }
}

const tag = '@catalog:t2/G-03'

for (const recipe of VANILLA_CRAFTING_RECIPES) {
  const name = String(recipe.id)
  const grid = gridOf(recipe, needsTable(recipe) ? 3 : 2)

  test(`t2/G-03 crafts: ${name}`, { tag }, async ({ page }) => {
    const screen = await layOut(page, recipe, grid)
    await expect(screen.state).toHaveAttribute('data-crafting-state', 'match')
    await screen.output.click()
    await expect.poll(() => inventoryCount(page, recipe.output.item)).toBe(recipe.output.count)
  })

  test(`t2/G-03 refuses one ingredient short: ${name}`, { tag }, async ({ page }) => {
    const last = grid.cells.findLastIndex((cell) => cell !== undefined)
    const short = { ...grid, cells: grid.cells.map((cell, index) => index === last ? undefined : cell) }
    const screen = await layOut(page, recipe, short)
    // The last ingredient's cell and the recipe state are drawn together, so this read is current.
    // A smaller grid may match another recipe: take its output and count what this one makes.
    if (await screen.state.getAttribute('data-crafting-state') === 'match') {
      const slots = async () => JSON.stringify((await autopilotObservation(page)).storage.inventory.slots)
      const before = await slots()
      await screen.output.click()
      await expect.poll(slots).not.toBe(before)
    }
    expect(await inventoryCount(page, recipe.output.item)).toBeLessThan(recipe.output.count)
  })
}

// A skipped test keeps a case with no failing recipe at not-run: what is left has no judge yet.
test('t2/G-03 not covered', { tag }, () => {
  test.skip(true, 'not checked: the other items an ingredient accepts, crafting everything at once with a shift click, crafting in multiplayer')
})
