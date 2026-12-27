import { VANILLA_CRAFTING_RECIPES, type ItemType } from '@nerima-games/mc-kernel'
import { emptyInventory, itemStack, type Inventory } from '@nerima-games/mc-sim'
import { recipeBookViewModel } from '@nerima-games/mx-ui'
import { Result } from 'effect'
import { describe, expect, it } from 'vitest'

import { recipeBookOf } from '../apps/web/recipe-book'
import { recipeTableWithPack } from '../apps/web/recipe-packs'

const holding = (item: ItemType, count: number): Inventory => ({
  slots: emptyInventory().slots.map((empty, index) => index === 0 ? Result.getOrThrow(itemStack(item, count)) : empty),
})

const table = Result.getOrThrow(recipeTableWithPack({
  pack: 'demo:pack',
  format: 107.1,
  priority: 0,
  entries: [
    ['demo:small', ['DD', 'DD'], 'minecraft:diamond'],
    ['demo:large', ['DDD', 'DDD', 'DDD'], 'minecraft:emerald'],
  ].map(([id, pattern, output]) => ({
    id,
    value: { type: 'minecraft:crafting_shaped', pattern, key: { D: 'minecraft:dirt' }, result: { id: output } },
  })),
}))

describe('recipe book', () => {
  it('lists the built-in recipes as mx-ui does', () => {
    for (const inventory of [emptyInventory(), holding('oak_planks', 9)]) {
      expect(recipeBookOf(VANILLA_CRAFTING_RECIPES, inventory)).toEqual(recipeBookViewModel(inventory))
    }
  })

  it('hides uncraftable recipes only when their output is craftable', () => {
    const inventory = holding('oak_log', 1)
    const { craftable, uncraftable } = Result.getOrThrow(recipeBookOf(VANILLA_CRAFTING_RECIPES, inventory))
    const baseline = Result.getOrThrow(recipeBookViewModel(inventory))
    expect(craftable).toEqual(baseline.craftable)
    expect(uncraftable).toEqual(baseline.uncraftable.filter(({ recipe }) => recipe.output.item !== 'oak_planks'))
    expect(craftable.filter(({ recipe }) => recipe.output.item === 'oak_planks').map(({ recipe }) => recipe.id))
      .toEqual(['minecraft:oak-planks'])
    expect(uncraftable.filter(({ recipe }) => recipe.output.item === 'oak_planks')).toEqual([])

    const empty = Result.getOrThrow(recipeBookOf(VANILLA_CRAFTING_RECIPES, emptyInventory()))
    expect(empty.uncraftable.filter(({ recipe }) => recipe.output.item === 'oak_planks').map(({ recipe }) => recipe.id))
      .toEqual(['minecraft:oak-planks', 'minecraft:spruce-planks', 'minecraft:jungle-planks', 'minecraft:acacia-planks'])
  })

  it('lists the recipes of a pack by what the held items can craft', () => {
    const { craftable, uncraftable } = Result.getOrThrow(recipeBookOf(table, holding('dirt', 4)))
    expect(craftable).toMatchObject([{ recipe: { id: 'demo:small' }, gridWidths: [2, 3] }])
    expect(uncraftable.at(-1)).toMatchObject({ recipe: { id: 'demo:large' }, gridWidths: [3] })
  })
})
