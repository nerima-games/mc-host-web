import type { ItemStack, Slot } from '@nerima-games/mc-sim'
import type { EnchantedItem } from '@nerima-games/mx-gameplay'
import {
  HOTBAR_SLOT_COUNT,
  inventoryViewModel,
  type ChestStorageSlotTarget,
  type ChestStorageViewModel,
  type InventorySnapshot,
  type InventoryViewModel,
  type ItemDisplayNameOptions,
  type RegionId,
  type SlotView,
} from '@nerima-games/mx-ui'

import { enchantmentsInComponent } from './enchanted-item-state'

/** The enchantments a book holds, which it does not have itself. */
export const storedEnchantmentsOf = (stack: ItemStack | null | undefined): EnchantedItem['enchantments'] =>
  enchantmentsInComponent(stack?.components.storedEnchantments)

export const withStoredEnchantments = <View extends SlotView>(view: View, stack: ItemStack | null | undefined): View => {
  const storedEnchantments = storedEnchantmentsOf(stack)
  return storedEnchantments.length === 0 ? view : { ...view, storedEnchantments }
}

/** The inventory screen, with the enchantments its books hold. */
export const inventoryScreenModel = (
  snapshot: InventorySnapshot,
  itemNames: ItemDisplayNameOptions,
): InventoryViewModel => {
  const model = inventoryViewModel(snapshot, itemNames)
  const stacks: Readonly<Record<RegionId, ReadonlyArray<Slot | null>>> = {
    hotbar: snapshot.inventory.slots.slice(0, HOTBAR_SLOT_COUNT),
    main: snapshot.inventory.slots.slice(HOTBAR_SLOT_COUNT),
    armour: snapshot.armour ?? [],
    offhand: [snapshot.offhand],
    'crafting-grid': snapshot.crafting?.grid ?? [],
  }
  return {
    ...model,
    carried: model.carried === undefined ? undefined : withStoredEnchantments(model.carried, snapshot.carried),
    regions: model.regions.map((region) => region.kind === 'unknown'
      ? region
      : { ...region, slots: region.slots.map((view, index) => withStoredEnchantments(view, stacks[region.id][index])) }),
  }
}

/** The storage screen, with the enchantments its books hold. The cursor shows the stack at `selected`. */
export const withChestBooks = (
  model: ChestStorageViewModel,
  selected: ChestStorageSlotTarget | undefined,
  stackAt: (target: ChestStorageSlotTarget) => ItemStack | null | undefined,
): ChestStorageViewModel => {
  const withBooks = (views: ChestStorageViewModel['chest']): ChestStorageViewModel['chest'] =>
    views.map((view) => withStoredEnchantments(view, stackAt(view.target)))
  return {
    chest: withBooks(model.chest),
    playerMain: withBooks(model.playerMain),
    playerHotbar: withBooks(model.playerHotbar),
    cursor: model.cursor === undefined || selected === undefined
      ? model.cursor
      : withStoredEnchantments(model.cursor, stackAt(selected)),
  }
}
