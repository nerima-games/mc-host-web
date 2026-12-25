import { ingredientMatches, ITEM_DISPLAY_NAMES, type CraftingIngredient, type ItemType, type Recipe } from '@nerima-games/mc-kernel'
import type { Inventory } from '@nerima-games/mc-sim'
import { CraftingMissingCountSchema, UiMessageTextSchema, type CraftingTableRecipeDetail, type RecipeBookEntry, type UiLanguage } from '@nerima-games/mx-ui'
import { Result, Schema } from 'effect'

const uiMessageText = Schema.decodeUnknownSync(UiMessageTextSchema)
const missingCount = Schema.decodeUnknownSync(CraftingMissingCountSchema)

const ingredientsOf = (recipe: Recipe): ReadonlyArray<CraftingIngredient> =>
  recipe._tag === 'Shapeless'
    ? recipe.ingredients
    : recipe.pattern.cells.filter((cell) => cell !== undefined)

const labelOf = (ingredient: CraftingIngredient, language: UiLanguage): string => {
  switch (ingredient._tag) {
    case 'AnyOf': return ingredient.options.map((option) => labelOf(option, language)).join(' / ')
    case 'ItemTag': return ingredient.tag
    case 'Exact': return ITEM_DISPLAY_NAMES[ingredient.item][language]
  }
}

const shortagesOf = (recipe: Recipe, held: ReadonlyMap<ItemType, number>): NonNullable<CraftingTableRecipeDetail['missing']> => {
  const demands = new Map<string, { readonly ingredient: CraftingIngredient; count: number }>()
  for (const ingredient of ingredientsOf(recipe)) {
    const label = labelOf(ingredient, 'en')
    const demand = demands.get(label)
    if (demand === undefined) demands.set(label, { ingredient, count: ingredient.count })
    else demand.count += ingredient.count
  }
  const remaining = new Map(held)
  return [...demands.values()]
    .map((demand) => ({
      ...demand,
      items: [...held.keys()].filter((item) => Result.getOrThrow(ingredientMatches(demand.ingredient, item))),
    }))
    // The pickiest ingredient takes its items first, so a wider one cannot use them up.
    .sort((left, right) => left.items.length - right.items.length)
    .flatMap(({ ingredient, count, items }) => {
      let missing = count
      for (const item of items) {
        const available = remaining.get(item) ?? 0
        const used = Math.min(missing, available)
        remaining.set(item, available - used)
        missing -= used
      }
      return missing === 0 ? [] : [{
        name: { ja: uiMessageText(labelOf(ingredient, 'ja')), en: uiMessageText(labelOf(ingredient, 'en')) },
        count: missingCount(missing),
      }]
    })
}

/** What each recipe still needs beyond the items the player holds. */
export const recipeShortages = (
  entries: ReadonlyArray<RecipeBookEntry>,
  inventory: Inventory,
): ReadonlyArray<CraftingTableRecipeDetail> => {
  const held = new Map<ItemType, number>()
  for (const stack of inventory.slots) {
    if (stack !== undefined) held.set(stack.item, (held.get(stack.item) ?? 0) + stack.count)
  }
  return entries.map(({ recipe }) => ({ recipeId: recipe.id, missing: shortagesOf(recipe, held) }))
}
