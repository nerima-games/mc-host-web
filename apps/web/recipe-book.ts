import type { RecipeTable } from '@nerima-games/mc-kernel'
import type { Inventory } from '@nerima-games/mc-sim'
import {
  recipeCraftableInInventory,
  recipePlacementOperationOf,
  type RecipeBookEntry,
  type RecipeBookViewModel,
  type RecipeBookViewModelFailure,
  type RecipeGridWidth,
} from '@nerima-games/mx-ui'
import { Result } from 'effect'

const GRID_WIDTHS: ReadonlyArray<RecipeGridWidth> = [2, 3]

/** mx-ui's `recipeBookViewModel`, which only knows the built-in recipes, for any table. */
export const recipeBookOf = (
  recipes: RecipeTable,
  inventory: Inventory,
): Result.Result<RecipeBookViewModel, RecipeBookViewModelFailure> => Result.gen(function* () {
  const craftable: Array<RecipeBookEntry> = []
  const uncraftable: Array<RecipeBookEntry> = []
  for (const recipe of recipes) {
    const gridWidths = GRID_WIDTHS.filter((width) => Result.isSuccess(recipePlacementOperationOf(recipe, width)))
    const list = (yield* recipeCraftableInInventory(recipe, inventory)) ? craftable : uncraftable
    list.push({ gridWidths, recipe })
  }
  const craftableItems = new Set(craftable.map(({ recipe }) => recipe.output.item))
  return { craftable, uncraftable: uncraftable.filter(({ recipe }) => !craftableItems.has(recipe.output.item)) }
})
