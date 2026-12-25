import { Effect, Result } from 'effect'
import { describe, expect, it } from 'vitest'
import { EnchantmentLevel, type ItemType } from '@nerima-games/mc-kernel'
import { itemStack, makeInventoryService, storageFromInventory, INVENTORY_SLOT_COUNT, type ItemStack } from '@nerima-games/mc-sim'
import { enchantmentAppliesTo, enchantmentOffers } from '@nerima-games/mx-gameplay'

import { enchantmentsOf, withEnchantments } from '../apps/web/enchanted-item-state'
import { createPlayerStorageUpdate } from '../apps/web/entrypoints/host-player-storage'
import { createPlayerUiRuntimeHarness, FakeElement } from './helpers/player-ui-runtime-harness'

const stackOf = (item: ItemType, count = 1): ItemStack => Result.getOrThrow(itemStack(item, count))

const firstOffer = (seed: number) => Result.getOrThrow(enchantmentOffers(seed, 15))[0].enchantment
const seedFor = (item: ItemType): number => {
  for (let seed = 0; seed < 1000; seed += 1) if (enchantmentAppliesTo(firstOffer(seed).id, item)) return seed
  throw new Error(`no seed offers an enchantment for ${item}`)
}

/** The runtime over mc-sim's own inventory, so every move is the one the game makes. */
const openWith = (stacks: Readonly<Record<number, ItemStack>>, seed = 0) => {
  const inventory = Effect.runSync(makeInventoryService())
  Effect.runSync(inventory.restoreStorage(storageFromInventory({
    slots: Array.from({ length: INVENTORY_SLOT_COUNT }, (_, slot) => stacks[slot]),
  })))
  const harness = createPlayerUiRuntimeHarness({
    worldInventory: inventory,
    inventoryService: inventory,
    inventoryStorageSnapshot: inventory.storageSnapshot,
    updatePlayerStorage: createPlayerStorageUpdate(inventory),
    getInventorySnapshot: () => inventory.snapshot,
    getEnchantmentSeed: () => seed,
    getExperienceLevel: () => 30,
  })
  harness.state.multiplayer = false
  harness.runtime.installInventoryListeners()
  return { harness, inventory, slots: () => Effect.runSync(inventory.snapshot).slots }
}

describe('an enchantment from the table', () => {
  it('is part of the item it was put on, wherever the item goes', () => {
    const seed = seedFor('diamond_sword')
    const { id, level } = firstOffer(seed)
    const { harness, slots } = openWith({ 0: stackOf('diamond_sword'), 5: stackOf('lapis_lazuli', 3) }, seed)
    harness.runtime.setInventoryOpen(true, 'enchanting')
    const offer = new FakeElement()
    offer.setAttribute('data-operation-target', 'offer-1')
    harness.elements.inventoryParent.append(offer)

    harness.elements.inventoryParent.dispatch('click', offer)

    expect(harness.context.setEnchantingStatus).toHaveBeenLastCalledWith(`Applied ${id}`)
    expect(slots()[0]?.components.enchantments).toEqual({ [`minecraft:${id}`]: level })
    expect(slots()[5]).toMatchObject({ item: 'lapis_lazuli', count: 2 })

    harness.runtime.setInventoryOpen(true, 'player')
    harness.elements.inventoryParent.dispatch('click', harness.makeSlot('hotbar', 0))
    harness.elements.inventoryParent.dispatch('click', harness.makeSlot('hotbar', 8))

    expect(slots()[0]).toBeUndefined()
    expect(slots()[8]).toMatchObject({ item: 'diamond_sword' })
    expect(enchantmentsOf(slots()[8])).toEqual([{ id, level }])
  })
})

describe('enchanted armour', () => {
  it('keeps its enchantments when it is put on and taken off', () => {
    const protection = [{ id: 'protection' as const, level: EnchantmentLevel(4) }]
    const { harness, inventory, slots } = openWith({ 0: withEnchantments(stackOf('iron_chestplate'), protection) })
    const worn = () => Effect.runSync(inventory.equipmentSnapshot).slots.chest
    harness.runtime.setInventoryOpen(true, 'player')

    harness.elements.inventoryParent.dispatch('click', harness.makeSlot('hotbar', 0), { shiftKey: true })

    expect(slots()[0]).toBeUndefined()
    expect(enchantmentsOf(worn())).toEqual(protection)

    Effect.runSync(inventory.unequipToInventory('chest', 0))

    expect(worn()).toBeNull()
    expect(enchantmentsOf(slots()[0])).toEqual(protection)
  })
})
