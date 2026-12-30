import { Effect, Result, Schema } from 'effect'
import { describe, expect, it, vi } from 'vitest'
import { EnchantmentLevel, RandomSeed, type ItemType } from '@nerima-games/mc-kernel'
import { itemStack, makeInventoryService, storageFromInventory, INVENTORY_SLOT_COUNT, type ItemStack } from '@nerima-games/mc-sim'
import {
  EnchantmentTableShelfCountSchema,
  generateEnchantmentTableOffersForItem,
} from '@nerima-games/mx-gameplay'

import { enchantmentsOf, withEnchantments } from '../apps/web/enchanted-item-state'
import { enchantingTableOffers } from '../apps/web/enchanting-offers'
import { createPlayerStorageUpdate } from '../apps/web/entrypoints/host-player-storage'
import { createPlayerUiRuntimeHarness, FakeElement } from './helpers/player-ui-runtime-harness'

const stackOf = (item: ItemType, count = 1): ItemStack => Result.getOrThrow(itemStack(item, count))

const FULL_SHELVES = Schema.decodeUnknownSync(EnchantmentTableShelfCountSchema)(15)
const rolledFor = (item: ItemType, seed: number) =>
  Result.getOrThrow(generateEnchantmentTableOffersForItem(item, RandomSeed(seed), FULL_SHELVES))

/** The runtime over mc-sim's own inventory, so every move is the one the game makes. */
const openWith = (stacks: Readonly<Record<number, ItemStack>>, seed = 0, multiplayer = false) => {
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
  harness.state.multiplayer = multiplayer
  harness.runtime.installInventoryListeners()
  return { harness, inventory, slots: () => Effect.runSync(inventory.snapshot).slots }
}

const shownOffers = (item: ItemType, seed: number, multiplayer = false) => {
  const { harness } = openWith({ 0: stackOf(item), 5: stackOf('lapis_lazuli', 64) }, seed, multiplayer)
  harness.runtime.setInventoryOpen(true, 'enchanting')
  if (!multiplayer) {
    harness.elements.inventoryParent.dispatch('click', harness.makeSlot('hotbar', 0), { shiftKey: true })
    harness.elements.inventoryParent.dispatch('click', harness.makeSlot('hotbar', 5), { shiftKey: true })
  }
  const model = vi.mocked(harness.views.enchantingView.render).mock.lastCall?.[0]
  if (model === undefined) throw new Error('the enchanting table was not drawn')
  return model.offers
}
const SEEDS = Array.from({ length: 40 }, (_, seed) => seed)

describe('the offers of the table', () => {
  it('shows the server item-specific roll at zero shelves in multiplayer', () => {
    const item = { item: 'book' as const, durability: null, enchantments: [] }
    const expected = Result.getOrThrow(generateEnchantmentTableOffersForItem('book', RandomSeed(0), Schema.decodeUnknownSync(EnchantmentTableShelfCountSchema)(0)))
    const actual = Result.getOrThrow(enchantingTableOffers({ seed: 0, item, bookshelfCount: 0 }))
    expect(actual.map((offer) => offer?.rolled)).toEqual(expected)
  })
  it.each(['diamond_pickaxe', 'diamond_axe', 'gold_sword', 'netherite_boots', 'leather_helmet', 'bow', 'iron_chestplate'] as const)(
    'always include one a level 30 player can take for a %s', (item) => {
      const deadEnds = SEEDS.filter((seed) => shownOffers(item, seed).every((offer) => offer.reason !== undefined))
      expect(deadEnds).toEqual([])
    },
  )

  it('keep their button when an earlier one is empty', () => {
    const seed = Array.from({ length: 5_000 }, (_, candidate) => candidate).find((candidate) => {
      const [first, second] = rolledFor('fishing_rod', candidate)
      return first === undefined && second !== undefined
    })
    expect(seed).toBeDefined()
    const offers = shownOffers('fishing_rod', seed!)
    expect(offers[0]).toBeUndefined()
    expect(offers[1]).toMatchObject({ lapisCost: 2 })
  })

  it('does not offer table enchantments for elytra', () => {
    expect(SEEDS.every((seed) => shownOffers('elytra', seed).length === 0)).toBe(true)
  })

  it('stay the ones the server rolls in multiplayer', () => {
    const expected = rolledFor('diamond_pickaxe', 3)
    expect(shownOffers('diamond_pickaxe', 3, true).map(({ requiredLevel }) => requiredLevel))
      .toEqual(expected.map((offer) => offer === undefined ? undefined : Math.max(offer.levelCost, offer.lapisCost)))
  })
})

describe('an enchantment from the table', () => {
  it.each(['unreadable', 'changed'] as const)('does not consume anything when the table is %s', (reason) => {
    const { harness, slots } = openWith({ 0: stackOf('book'), 5: stackOf('lapis_lazuli', 3) })
    const table = vi.spyOn(harness.context, 'getEnchantingTable')
    harness.runtime.setInventoryOpen(true, 'enchanting')
    harness.elements.inventoryParent.dispatch('click', harness.makeSlot('hotbar', 0), { shiftKey: true })
    harness.elements.inventoryParent.dispatch('click', harness.makeSlot('hotbar', 5), { shiftKey: true })
    const before = slots()
    const restore = vi.mocked(harness.context.restoreVitalsAtExperience)
    const seed = vi.mocked(harness.context.setEnchantmentSeed)
    const dirty = vi.mocked(harness.context.markSessionDirty)
    restore.mockClear(); seed.mockClear(); dirty.mockClear()
    table.mockReturnValue(reason === 'unreadable' ? undefined : { at: { x: 0, y: 64, z: 0 }, bookshelfCount: 0 })
    const offer = new FakeElement()
    offer.setAttribute('data-operation-target', 'offer-1')
    harness.elements.inventoryParent.append(offer)
    harness.elements.inventoryParent.dispatch('click', offer)
    expect(slots()).toEqual(before)
    expect(restore).not.toHaveBeenCalled()
    expect(seed).not.toHaveBeenCalled()
    expect(dirty).not.toHaveBeenCalled()
    expect(harness.context.setEnchantingStatus).toHaveBeenLastCalledWith('Enchanting table is unavailable or changed')
  })
  it('turns a book into an enchanted book with stored enchantments', () => {
    const enchantments = rolledFor('book', 0)[0]?.enchantments ?? []
    expect(enchantments).not.toEqual([])
    const { harness, slots } = openWith({ 0: stackOf('book'), 5: stackOf('lapis_lazuli', 3) })
    harness.runtime.setInventoryOpen(true, 'enchanting')
    harness.elements.inventoryParent.dispatch('click', harness.makeSlot('hotbar', 0), { shiftKey: true })
    harness.elements.inventoryParent.dispatch('click', harness.makeSlot('hotbar', 5), { shiftKey: true })
    const offer = new FakeElement()
    offer.setAttribute('data-operation-target', 'offer-1')
    harness.elements.inventoryParent.append(offer)
    harness.elements.inventoryParent.dispatch('click', offer)
    const item = new FakeElement()
    item.setAttribute('data-operation-target', 'item')
    harness.elements.inventoryParent.append(item)
    harness.elements.inventoryParent.dispatch('click', item)
    harness.elements.inventoryParent.dispatch('click', harness.makeSlot('hotbar', 0))
    expect(slots()[0]).toMatchObject({
      item: 'enchanted_book', count: 1,
      components: { storedEnchantments: Object.fromEntries(enchantments.map(({ id, level }) => [`minecraft:${id}`, level])) },
    })
    expect(slots()[0]?.components.enchantments).toBeUndefined()
  })

  it('is part of the item it was put on, wherever the item goes', () => {
    const seed = 0
    const enchantments = rolledFor('diamond_sword', seed)[0]?.enchantments ?? []
    expect(enchantments).not.toEqual([])
    const { harness, slots } = openWith({ 0: stackOf('diamond_sword'), 5: stackOf('lapis_lazuli', 3) }, seed)
    harness.runtime.setInventoryOpen(true, 'enchanting')
    harness.elements.inventoryParent.dispatch('click', harness.makeSlot('hotbar', 0), { shiftKey: true })
    harness.elements.inventoryParent.dispatch('click', harness.makeSlot('hotbar', 5), { shiftKey: true })
    const offer = new FakeElement()
    offer.setAttribute('data-operation-target', 'offer-1')
    harness.elements.inventoryParent.append(offer)
    const playerPosition = Effect.runSync(harness.context.getPlayerPose()).feetPosition

    harness.elements.inventoryParent.dispatch('click', offer)

    expect(harness.context.setEnchantingStatus).toHaveBeenLastCalledWith(`Applied ${enchantments.map(({ id }) => id).join(', ')}`)
    expect(harness.context.audio.play).toHaveBeenCalledWith('enchant', { position: playerPosition })
    const item = new FakeElement()
    item.setAttribute('data-operation-target', 'item')
    harness.elements.inventoryParent.append(item)
    const lapis = new FakeElement()
    lapis.setAttribute('data-operation-target', 'lapis')
    harness.elements.inventoryParent.append(lapis)
    harness.elements.inventoryParent.dispatch('click', item)
    harness.elements.inventoryParent.dispatch('click', harness.makeSlot('hotbar', 0))
    harness.elements.inventoryParent.dispatch('click', lapis)
    harness.elements.inventoryParent.dispatch('click', harness.makeSlot('hotbar', 5))
    expect(slots()[0]?.components.enchantments).toEqual(
      Object.fromEntries(enchantments.map(({ id, level }) => [`minecraft:${id}`, level])),
    )
    expect(slots()[5]).toMatchObject({ item: 'lapis_lazuli', count: 2 })

    harness.runtime.setInventoryOpen(true, 'player')
    harness.elements.inventoryParent.dispatch('click', harness.makeSlot('hotbar', 0))
    harness.elements.inventoryParent.dispatch('click', harness.makeSlot('hotbar', 8))

    expect(slots()[0]).toBeUndefined()
    expect(slots()[8]).toMatchObject({ item: 'diamond_sword' })
    expect(enchantmentsOf(slots()[8])).toHaveLength(enchantments.length)
  })

  it('does not play the enchant cue when an offer cannot be paid', () => {
    const { harness } = openWith({ 0: stackOf('diamond_sword') }, 0)
    harness.runtime.setInventoryOpen(true, 'enchanting')
    harness.elements.inventoryParent.dispatch('click', harness.makeSlot('hotbar', 0), { shiftKey: true })
    vi.mocked(harness.context.audio.play).mockClear()
    const offer = new FakeElement()
    offer.setAttribute('data-operation-target', 'offer-1')
    harness.elements.inventoryParent.append(offer)

    harness.elements.inventoryParent.dispatch('click', offer)

    expect(harness.context.setEnchantingStatus).toHaveBeenLastCalledWith('insufficient_lapis')
    expect(harness.context.audio.play).not.toHaveBeenCalled()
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
