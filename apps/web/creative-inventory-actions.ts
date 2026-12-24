import { durabilityForItem, itemStack, maxStackCountForItem, type InventoryCarriedSlot } from '@nerima-games/mc-sim'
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
  /** Runs one change to the player's items, then saves and draws it. */
  readonly commit: (change: Effect.Effect<void, unknown>) => void
}

/** What the creative inventory screen does to the player's items. */
export const createCreativeInventoryActions = (
  context: CreativeInventoryContext,
): Required<Omit<CreativeInventoryScreenActions, 'onTabChange'>> => {
  const { commit, inventory } = context
  const swap = (source: number, target: number) => Effect.gen(function* () {
    const moved = yield* inventory.getSlot(source)
    const displaced = yield* inventory.getSlot(target)
    yield* inventory.setSlot(target, moved)
    yield* inventory.setSlot(source, displaced)
    context.copyItemMetadata(String(target), SWAP_METADATA_KEY)
    context.copyItemMetadata(String(source), String(target))
    context.copyItemMetadata(SWAP_METADATA_KEY, String(source))
    context.deleteItemMetadata(SWAP_METADATA_KEY)
  })
  const replace = (index: number, slot: InventoryCarriedSlot) => Effect.gen(function* () {
    yield* inventory.setSlot(index, slot)
    context.deleteItemMetadata(String(index))
  })
  return {
    onTake: ({ itemId }) => commit(Effect.asVoid(inventory.add(itemId, 1))),
    onTakeStack: ({ itemId }) =>
      commit(Effect.asVoid(inventory.add(itemId, Math.min(STACK_COUNT, maxStackCountForItem(itemId))))),
    onHotbarActivate: (index) => commit(Effect.sync(() => context.setSelectedHotbarIndex(index))),
    onDiscard: (source) => {
      if (source?.kind === 'catalog') return
      commit(Effect.suspend(() => replace(source === null ? context.getSelectedHotbarIndex() : source.index, undefined)))
    },
    onDropToHotbar: (source, index) => {
      if (source.kind === 'hotbar') {
        if (source.index !== index) commit(swap(source.index, index))
        return
      }
      const { itemId } = source.operation
      commit(replace(index, {
        ...Result.getOrThrow(itemStack(itemId, 1)),
        durability: durabilityForItem(itemId) ?? undefined,
      }))
    },
  }
}
