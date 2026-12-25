import type { Inventory } from '@nerima-games/mc-sim'
import { createInventoryScreen, recipeBookViewModel, type InventoryInteractionView, type InventoryViewModel } from '@nerima-games/mx-ui'
import { Result } from 'effect'

export type PlayerInventoryScreen = {
  readonly render: (
    model: { readonly inventory: InventoryViewModel; readonly items: Inventory },
    interaction: InventoryInteractionView,
  ) => void
}

export const createPlayerInventoryScreen = (parent: HTMLElement, onClose: () => void): PlayerInventoryScreen => {
  const view = createInventoryScreen(document, parent, { onClose })
  let drawn: string | undefined
  return {
    render: ({ inventory, items }, interaction) => {
      const visible = parent.isConnected && parent.closest('[hidden]') === null
      const signature = JSON.stringify([inventory, interaction])
      // mx-ui rewrites every recipe card on each render, so a closed or unchanged screen is not drawn again.
      if (drawn !== undefined && (!visible || signature === drawn)) return
      drawn = signature
      view.render({ inventory, recipes: Result.getOrThrow(recipeBookViewModel(items)) }, interaction)
    },
  }
}
