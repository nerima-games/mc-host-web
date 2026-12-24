import { durabilityForItem, itemStack, maxStackCountForItem, type InventoryCarriedSlot } from '@nerima-games/mc-sim'
import type { ItemType } from '@nerima-games/mc-kernel'
import type { CreativeInventoryScreenActions } from '@nerima-games/mx-ui'
import { Effect, Result } from 'effect'

import type { OwnerBackedInventory } from './owner-backed-services'

const STACK_COUNT = 64
const SWAP_METADATA_KEY = 'creative:swap'

type CreativeInventoryContext = {
  readonly inventory: Pick<OwnerBackedInventory, 'add' | 'getSlot' | 'setSlot'>
  readonly copyItemMetadata: (source: string, target: string) => void
  readonly deleteItemMetadata: (key: string) => void
  readonly getSelectedHotbarIndex: () => number
  readonly setSelectedHotbarIndex: (index: number) => void
  readonly defer: (work: () => void) => void
  /** Runs after each change, to save and draw it. */
  readonly onChange: () => void
}

/** What the creative inventory screen does to the player's items. */
export const createCreativeInventoryActions = (
  context: CreativeInventoryContext,
): Required<Omit<CreativeInventoryScreenActions, 'onTabChange'>> => {
  const { inventory } = context
  const change = (work: () => void): void => context.defer(() => {
    work()
    context.onChange()
  })
  const write = (index: number, slot: InventoryCarriedSlot): void => {
    Effect.runSync(inventory.setSlot(index, slot))
  }
  const take = (item: ItemType, count: number): void => change(() => {
    Effect.runSync(inventory.add(item, count))
  })
  const swap = (source: number, target: number): void => {
    const [moved, displaced] = [Effect.runSync(inventory.getSlot(source)), Effect.runSync(inventory.getSlot(target))]
    write(target, moved)
    write(source, displaced)
    context.copyItemMetadata(String(target), SWAP_METADATA_KEY)
    context.copyItemMetadata(String(source), String(target))
    context.copyItemMetadata(SWAP_METADATA_KEY, String(source))
    context.deleteItemMetadata(SWAP_METADATA_KEY)
  }
  return {
    onTake: ({ itemId }) => take(itemId, 1),
    onTakeStack: ({ itemId }) => take(itemId, Math.min(STACK_COUNT, maxStackCountForItem(itemId))),
    onHotbarActivate: (index) => change(() => context.setSelectedHotbarIndex(index)),
    onDiscard: (source) => {
      if (source?.kind === 'catalog') return
      change(() => {
        const index = source === null ? context.getSelectedHotbarIndex() : source.index
        write(index, undefined)
        context.deleteItemMetadata(String(index))
      })
    },
    onDropToHotbar: (source, index) => {
      if (source.kind === 'hotbar') {
        if (source.index !== index) change(() => swap(source.index, index))
        return
      }
      change(() => {
        const { itemId } = source.operation
        write(index, { ...Result.getOrThrow(itemStack(itemId, 1)), durability: durabilityForItem(itemId) ?? undefined })
        context.deleteItemMetadata(String(index))
      })
    },
  }
}
