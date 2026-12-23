import { expect, type Page } from '@playwright/test'
import type { AutopilotIntent } from '@nerima-games/mx-gameplay'
import {
  PositionAxis,
  StackCount,
  VANILLA_CRAFTING_RECIPES,
  VANILLA_ITEM_TAG_MEMBERSHIPS,
  blockIdOf,
  blockPositionOfPosition,
  position,
  type CraftingIngredient,
  type ItemType,
} from '@nerima-games/mc-kernel'
import { Option, Result } from 'effect'

import { craft } from '../../drivers/exec/screen.ts'
import { countOf, autopilotObservation } from '../../drivers/exec/observation.ts'
import { test } from '../cases/measured.ts'
import { openSave } from './save-fixture'

type Recipe = (typeof VANILLA_CRAFTING_RECIPES)[number]
type Grid = Extract<AutopilotIntent, { _tag: 'Craft' }>['grid']
type Cell = Grid['cells'][number]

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
  const cellOf = (ingredient: CraftingIngredient): Cell => ({ item: pick(ingredient), count: StackCount(1) })
  if (recipe._tag === 'Shaped') {
    return {
      width: recipe.pattern.width as Grid['width'],
      height: recipe.pattern.height as Grid['height'],
      cells: recipe.pattern.cells.map((cell) => cell === undefined ? undefined : cellOf(cell)),
    }
  }
  return { width: side, height: side, cells: recipe.ingredients.map(cellOf) }
}

const needsTable = (recipe: Recipe): boolean => recipe.tags.some((tag) => String(tag).endsWith('crafting_table'))

const run = async (page: Page, recipe: Recipe, grid: Grid): Promise<number> => {
  const held = new Map<ItemType, number>()
  for (const cell of gridOf(recipe, needsTable(recipe) ? 3 : 2).cells) {
    if (cell !== undefined) held.set(cell.item, (held.get(cell.item) ?? 0) + 1)
  }
  const stone = Option.getOrThrow(blockIdOf('stone'))
  const table = Option.getOrThrow(blockIdOf('crafting_table'))
  await openSave(page, [...held].map(([item, count]) => ({ item, count })), {
    blocks: [[8, 199, 8, stone], [TABLE.x, TABLE.y, TABLE.z, table]],
    feetPosition: FEET,
    ticks: 6000,
  })
  await craft(page, { _tag: 'Craft', grid, ...(needsTable(recipe) ? { station: TABLE } : {}) })
  return countOf(await autopilotObservation(page), recipe.output.item)
}

const tag = '@catalog:t2/G-03'

for (const recipe of VANILLA_CRAFTING_RECIPES) {
  const name = String(recipe.id)
  const grid = gridOf(recipe, needsTable(recipe) ? 3 : 2)

  test(`t2/G-03 crafts: ${name}`, { tag }, async ({ page }) => {
    expect(await run(page, recipe, grid)).toBe(recipe.output.count)
  })

  test(`t2/G-03 refuses one ingredient short: ${name}`, { tag }, async ({ page }) => {
    const last = grid.cells.findLastIndex((cell) => cell !== undefined)
    const short = { ...grid, cells: grid.cells.map((cell, index) => index === last ? undefined : cell) }
    expect(await run(page, recipe, short)).toBeLessThan(recipe.output.count)
  })
}

// A skipped test keeps a case with no failing recipe at not-run: what is left has no judge yet.
test('t2/G-03 not covered', { tag }, () => {
  test.skip(true, 'not checked: crafting everything at once with a shift click, crafting in multiplayer')
})
