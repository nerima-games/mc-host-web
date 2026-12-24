import { Effect, Result } from 'effect'
import { describe, expect, it, vi } from 'vitest'
import { EnchantmentLevel } from '@nerima-games/mc-kernel'
import { ExperienceLevel, itemStack, totalExperienceAtLevel, type InventoryServiceApi, type ItemStack, type PlayerStorage } from '@nerima-games/mc-sim'
import type { SlotView } from '@nerima-games/mx-ui'

import { mendingBook } from './fixtures/enchanted-book'
import { createPlayerUiRuntimeHarness, FakeElement, type PlayerUiRuntimeHarness } from './helpers/player-ui-runtime-harness'

const MENDING = [{ id: 'mending', level: 1 }]
const PICKAXE_WEAR = { current: 1000, max: 1561 }
const START_LEVEL = 10

type Views = PlayerUiRuntimeHarness['views']

const shownSlots = (view: Views['inventoryView' | 'chestView' | 'anvilView']): ReadonlyArray<SlotView> => {
  const model: unknown = vi.mocked(view.render as (model: unknown) => void).mock.lastCall?.[0]
  const found: Array<SlotView> = []
  const visit = (value: unknown): void => {
    if (typeof value !== 'object' || value === null) return
    if ('itemId' in value && 'empty' in value) found.push(value as SlotView)
    else Object.values(value).forEach(visit)
  }
  visit(model)
  return found
}
const shownBooks = (view: Parameters<typeof shownSlots>[0]) => shownSlots(view)
  .filter(({ itemId }) => itemId === 'enchanted_book')
  .map(({ storedEnchantments }) => storedEnchantments)

const put = (harness: PlayerUiRuntimeHarness, stacks: Readonly<Record<number, ItemStack>>): void => {
  const { storage } = harness.state
  harness.state.storage = {
    ...storage,
    inventory: { slots: storage.inventory.slots.map((slot, index) => stacks[index] ?? slot) },
  }
}

describe('a book from a structure chest', () => {
  it.each(['player', 'craftingTable'] as const)('shows its effect in the %s screen', (mode) => {
    const harness = createPlayerUiRuntimeHarness()
    put(harness, { 5: mendingBook(), 20: mendingBook() })

    harness.runtime.setInventoryOpen(true, mode)

    expect(shownBooks(harness.views.inventoryView)).toEqual([MENDING, MENDING])
  })

  it('shows its effect in the chest and beside it', () => {
    const harness = createPlayerUiRuntimeHarness()
    harness.state.activeChestId = 'overworld:1,64,1'
    harness.state.activeChestContainer = { slots: Array.from({ length: 27 }, (_, slot) => slot === 3 ? mendingBook() : null) }
    put(harness, { 5: mendingBook() })

    harness.runtime.setInventoryOpen(true, 'chest')

    expect(shownBooks(harness.views.chestView)).toEqual([MENDING, MENDING])
  })
})

describe('a book on the anvil', () => {
  const openAnvil = ({ stacks, name = '', multiplayer = false, prepare }: {
    readonly stacks: Readonly<Record<number, ItemStack>>
    readonly name?: string
    readonly multiplayer?: boolean
    readonly prepare?: (harness: PlayerUiRuntimeHarness) => void
  }) => {
    const totalExperience = totalExperienceAtLevel(ExperienceLevel(START_LEVEL))
    const restoreVitalsAtExperience = vi.fn(() => Result.succeed(undefined))
    const harness: PlayerUiRuntimeHarness = createPlayerUiRuntimeHarness({
      worldInventory: {
        restoreStorage: (storage: PlayerStorage) => Effect.sync(() => { harness.state.storage = storage }),
      } as unknown as InventoryServiceApi,
      getVitalsSnapshot: () => ({ totalExperience }),
      getTotalExperience: () => totalExperience,
      getAnvilName: () => name,
      restoreVitalsAtExperience,
    })
    harness.state.multiplayer = multiplayer
    put(harness, stacks)
    prepare?.(harness)
    harness.runtime.installInventoryListeners()
    harness.runtime.setInventoryOpen(true, 'anvil')
    const output = new FakeElement()
    output.setAttribute('data-operation-target', 'output')
    harness.elements.inventoryParent.append(output)
    return {
      harness,
      restoreVitalsAtExperience,
      shown: shownSlots(harness.views.anvilView),
      apply: () => harness.elements.inventoryParent.dispatch('click', output),
      slots: () => harness.state.storage.inventory.slots,
    }
  }
  const pickaxe = (): ItemStack => Result.getOrThrow(itemStack('diamond_pickaxe', 1))
  const wear = (harness: PlayerUiRuntimeHarness): void => {
    const { storage } = harness.state
    harness.state.storage = {
      ...storage,
      inventoryDurability: storage.inventoryDurability.map((durability, index) => index === 0 ? PICKAXE_WEAR : durability),
    }
  }

  it('puts its effect on the selected tool for the levels it shows', () => {
    const anvil = openAnvil({
      stacks: { 0: pickaxe(), 5: mendingBook() },
      name: 'Digger',
      prepare: (harness) => {
        wear(harness)
        harness.context.customNames.set('0', 'Digger')
      },
    })

    expect(anvil.shown.map(({ itemId, enchantments, storedEnchantments }) => ({ itemId, enchantments, storedEnchantments }))).toEqual([
      { itemId: 'diamond_pickaxe', enchantments: undefined, storedEnchantments: undefined },
      { itemId: 'enchanted_book', enchantments: undefined, storedEnchantments: MENDING },
      { itemId: 'diamond_pickaxe', enchantments: MENDING, storedEnchantments: undefined },
    ])
    expect(anvil.harness.views.anvilView.render).toHaveBeenLastCalledWith(
      expect.objectContaining({ levelCost: 2, rejectionReason: undefined }),
      expect.anything(),
    )

    anvil.apply()

    expect(anvil.slots()[0]?.item).toBe('diamond_pickaxe')
    expect(anvil.slots()[5]).toBeUndefined()
    expect(anvil.harness.context.enchantedItems.get('0')).toEqual({
      item: 'diamond_pickaxe',
      durability: PICKAXE_WEAR,
      enchantments: MENDING,
    })
    expect(anvil.harness.context.customNames.get('0')).toBe('Digger')
    expect(anvil.harness.context.deleteItemMetadata).toHaveBeenCalledWith('5')
    expect(anvil.restoreVitalsAtExperience).toHaveBeenCalledWith(totalExperienceAtLevel(ExperienceLevel(START_LEVEL - 2)))
    expect(anvil.harness.context.setAnvilStatus).toHaveBeenLastCalledWith('Item enchanted')
    expect(anvil.harness.context.markSessionDirty).toHaveBeenCalled()
  })

  it('adds its effect to another book', () => {
    const unbreaking = Result.getOrThrow(itemStack('enchanted_book', 1, {
      components: { ...mendingBook().components, storedEnchantments: { 'minecraft:unbreaking': EnchantmentLevel(2) } },
    }))
    const anvil = openAnvil({ stacks: { 0: unbreaking, 5: mendingBook() } })

    anvil.apply()

    expect(anvil.slots()[0]?.components.storedEnchantments).toEqual({ 'minecraft:mending': 1, 'minecraft:unbreaking': 2 })
    expect(anvil.slots()[5]).toBeUndefined()
    expect(anvil.harness.context.enchantedItems.size).toBe(0)
  })

  it.each([
    ['the tool already has its effect', {
      stacks: { 0: pickaxe(), 5: mendingBook() },
      prepare: (harness: PlayerUiRuntimeHarness) => {
        harness.context.enchantedItems.set('0', {
          item: 'diamond_pickaxe', durability: null, enchantments: [{ id: 'mending', level: EnchantmentLevel(1) }],
        })
      },
    }],
    ['the item takes no enchantment', { stacks: { 0: Result.getOrThrow(itemStack('torch', 1)), 5: mendingBook() } }],
    ['the player only typed a new name', { stacks: { 0: pickaxe(), 5: mendingBook() }, name: 'Digger' }],
    ['the server owns the anvil', { stacks: { 0: pickaxe(), 5: mendingBook() }, multiplayer: true }],
  ])('keeps the book when %s', (_case, options) => {
    const anvil = openAnvil(options)

    expect(anvil.shown.map(({ itemId }) => itemId)).not.toContain('enchanted_book')
    anvil.apply()

    expect(anvil.slots()[5]).toEqual(mendingBook())
  })
})
