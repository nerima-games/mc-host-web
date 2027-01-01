import type { RecipeTable } from '@nerima-games/mc-kernel'
import type { Inventory } from '@nerima-games/mc-sim'
import { createInventoryScreen, type InventoryInteractionView, type InventoryViewModel, type RecipePlacementOperation } from '@nerima-games/mx-ui'
import { Result } from 'effect'

import { recipeBookOf } from './recipe-book'

export type PlayerInventoryScreen = {
  readonly render: (
    model: { readonly inventory: InventoryViewModel; readonly items: Inventory; readonly recipes: RecipeTable },
    interaction: InventoryInteractionView,
  ) => void
}

export const createPlayerInventoryScreen = (parent: HTMLElement, onClose: () => void, onPlaceRecipe: (operation: RecipePlacementOperation) => void): PlayerInventoryScreen => {
  const view = createInventoryScreen(document, parent, { onClose, recipes: { onPlaceRecipe } })
  let drawn: string | undefined
  return {
    render: ({ inventory, items, recipes }, interaction) => {
      const visible = parent.isConnected && parent.closest('[hidden]') === null
      const signature = JSON.stringify([inventory, interaction])
      // mx-ui rewrites every recipe card on each render, so a closed or unchanged screen is not drawn again.
      if (drawn !== undefined && (!visible || signature === drawn)) return
      drawn = signature
      view.render({ inventory, recipes: Result.getOrThrow(recipeBookOf(recipes, items)) }, interaction)
    },
  }
}
