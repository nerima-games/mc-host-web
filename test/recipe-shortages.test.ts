import { ITEM_DISPLAY_NAMES, type ItemType } from '@nerima-games/mc-kernel'
import { emptyInventory, itemStack, type Inventory } from '@nerima-games/mc-sim'
import { recipeBookViewModel } from '@nerima-games/mx-ui'
import { Result } from 'effect'
import { describe, expect, it } from 'vitest'

import { recipeShortages } from '../apps/web/recipe-shortages'

const holding = (...stacks: ReadonlyArray<readonly [ItemType, number]>): Inventory => ({
  slots: emptyInventory().slots.map((empty, index) => {
    const stack = stacks[index]
    return stack === undefined ? empty : Result.getOrThrow(itemStack(stack[0], stack[1]))
  }),
})

const missingFor = (output: ItemType, inventory: Inventory) => {
  const { uncraftable } = Result.getOrThrow(recipeBookViewModel(inventory))
  const entry = uncraftable.find(({ recipe }) => recipe.output.item === output)
  return recipeShortages(uncraftable, inventory).find(({ recipeId }) => recipeId === entry?.recipe.id)?.missing
}

describe('recipe shortages', () => {
  it('names only the ingredients the player is short of', () => {
    expect(missingFor('diamond_pickaxe', holding(['diamond', 3], ['stick', 1])))
      .toEqual([{ name: ITEM_DISPLAY_NAMES.stick, count: 1 }])
  })

  it('adds up the stacks of one item', () => {
    expect(missingFor('crafting_table', holding(['oak_planks', 1], ['oak_planks', 1])))
      .toEqual([{ name: ITEM_DISPLAY_NAMES.oak_planks, count: 2 }])
  })

  it('accepts any of the items an ingredient allows', () => {
    expect(missingFor('torch', holding(['charcoal', 1])))
      .toEqual([{ name: ITEM_DISPLAY_NAMES.stick, count: 1 }])
  })

  it('reports a shortage for every recipe that cannot be crafted', () => {
    const inventory = holding(['oak_log', 1], ['cobblestone', 2], ['stick', 1])
    const { uncraftable } = Result.getOrThrow(recipeBookViewModel(inventory))

    expect(recipeShortages(uncraftable, inventory).filter(({ missing }) => missing?.length === 0)).toEqual([])
  })
})
