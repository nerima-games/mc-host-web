import {
  EnchantmentLevel,
  SUPPORTED_VANILLA_ENCHANTMENT_IDS,
  type SupportedVanillaEnchantmentId,
} from '@nerima-games/mc-kernel'
import type { ItemStack, Slot } from '@nerima-games/mc-sim'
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

export type StoredEnchantment = {
  readonly id: SupportedVanillaEnchantmentId
  readonly level: EnchantmentLevel
}

/**
 * The enchantments a book holds, under the ids the rules and the screens use.
 * The component keys them by resource location, `minecraft:mending`.
 */
export const storedEnchantmentsOf = (stack: ItemStack | null | undefined): ReadonlyArray<StoredEnchantment> => {
  const stored = stack?.components.storedEnchantments
  if (stored === undefined) return []
  const levels = new Map(Object.entries(stored).map(([id, level]) => [id.replace(/^minecraft:/, ''), level]))
  return SUPPORTED_VANILLA_ENCHANTMENT_IDS.flatMap((id) => {
    const level = levels.get(id)
    return level !== undefined && EnchantmentLevel.is(level) && level > 0 ? [{ id, level }] : []
  })
}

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
