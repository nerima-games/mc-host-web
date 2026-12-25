import {
  createCreativeInventoryScreenView,
  creativeInventoryScreenModel,
  creativeSearchQueryOf,
  type CreativeInventoryScreenActions,
  type CreativeScreenTab,
  type SlotView,
} from '@nerima-games/mx-ui'
import { Result } from 'effect'

import { itemDisplayNameOptionsFor } from './item-icons'

export type CreativeInventoryScreen = {
  readonly render: (hotbar: ReadonlyArray<SlotView>) => void
}

/** Draws the hotbar into the creative screen without losing the tab and the search the player has open. */
export const createCreativeInventoryScreen = (
  parent: HTMLElement,
  actions: Omit<CreativeInventoryScreenActions, 'onTabChange'>,
): CreativeInventoryScreen => {
  let tab: CreativeScreenTab = 'all'
  let drawnHotbar: string | undefined
  const { iconResolver } = itemDisplayNameOptionsFor('en')
  const view = createCreativeInventoryScreenView(
    document,
    parent,
    { ...actions, onTabChange: (selected) => { tab = selected } },
    iconResolver === undefined ? {} : { iconResolver },
  )
  const search = parent.querySelector<HTMLInputElement>('[data-mx-ui="creative-search"]')
  return {
    render: (hotbar) => {
      const signature = JSON.stringify(hotbar)
      // The catalog holds every item, so an unchanged hotbar is not drawn again.
      if (signature === drawnHotbar) return
      drawnHotbar = signature
      const query = Result.getOrThrow(creativeSearchQueryOf(search?.value ?? ''))
      view.render({ ...creativeInventoryScreenModel(query, tab), hotbar })
    },
  }
}
