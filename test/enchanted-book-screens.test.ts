import { Effect, Result } from 'effect'
import { describe, expect, it, vi } from 'vitest'
import { EnchantmentLevel } from '@nerima-games/mc-kernel'
import { ExperienceLevel, itemStack, makeInventoryService, storageFromInventory, totalExperienceAtLevel, type ItemStack } from '@nerima-games/mc-sim'
import type { SlotView } from '@nerima-games/mx-ui'

import { enchantedItemOf, enchantmentsOf, withEnchantments } from '../apps/web/enchanted-item-state'
import { createPlayerStorageUpdate } from '../apps/web/entrypoints/host-player-storage'
import { enchantedBook, mendingBook } from './fixtures/enchanted-book'
import { createPlayerUiRuntimeHarness, FakeElement, type PlayerUiRuntimeHarness } from './helpers/player-ui-runtime-harness'

const MENDING = [{ id: 'mending', level: 1 }]
const EFFICIENCY = [{ id: 'efficiency', level: 2 }]
const PICKAXE_WEAR = { current: 1000, max: 1561 }
const START_LEVEL = 10

type Views = PlayerUiRuntimeHarness['views']

const slotsIn = (model: unknown): ReadonlyArray<SlotView> => {
  const found: Array<SlotView> = []
  const visit = (value: unknown): void => {
    if (typeof value !== 'object' || value === null) return
    if ('itemId' in value && 'empty' in value) found.push(value as SlotView)
    else Object.values(value).forEach(visit)
  }
  visit(model)
  return found
}
const shownBooks = (view: Views['inventoryView' | 'chestView' | 'machineView']) =>
  slotsIn(vi.mocked(view.render as (model: unknown) => void).mock.lastCall?.[0])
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

  it.each([
    ['chest', 27, 'chestView'],
    ['hopper', 5, 'machineView'],
    ['dispenser', 9, 'machineView'],
  ] as const)('shows its effect in the %s and beside it', (kind, length, view) => {
    const harness = createPlayerUiRuntimeHarness()
    harness.state.activeChestId = 'overworld:1,64,1'
    harness.state.activeChestContainer = { kind, slots: Array.from({ length }, (_, slot) => slot === 3 ? mendingBook() : null) }
    put(harness, { 5: mendingBook() })

    harness.runtime.setInventoryOpen(true, 'chest')

    expect(shownBooks(harness.views[view])).toEqual([MENDING, MENDING])
  })
})

describe('a book on the anvil', () => {
  const openAnvil = ({ stacks, name = '', multiplayer = false, prepare, useInputs = false }: {
    readonly stacks: Readonly<Record<number, ItemStack>>
    readonly name?: string
    readonly multiplayer?: boolean
    readonly useInputs?: boolean
    readonly prepare?: (harness: PlayerUiRuntimeHarness) => void
  }) => {
    const totalExperience = totalExperienceAtLevel(ExperienceLevel(START_LEVEL))
    const restoreVitalsAtExperience = vi.fn(() => Result.succeed(undefined))
    const inventory = Effect.runSync(makeInventoryService())
    const harness: PlayerUiRuntimeHarness = createPlayerUiRuntimeHarness({
      worldInventory: inventory,
      inventoryService: inventory,
      inventoryStorageSnapshot: inventory.storageSnapshot,
      updatePlayerStorage: createPlayerStorageUpdate(inventory),
      getInventorySnapshot: () => inventory.snapshot,
      getVitalsSnapshot: () => ({ totalExperience }),
      getTotalExperience: () => totalExperience,
      getAnvilName: () => name,
      restoreVitalsAtExperience,
    })
    harness.state.multiplayer = multiplayer
    put(harness, stacks)
    prepare?.(harness)
    const initialized = storageFromInventory(harness.state.storage.inventory)
    Effect.runSync(inventory.restoreStorage({
      ...initialized,
      inventoryDurability: initialized.inventoryDurability.map((durability, index) => harness.state.storage.inventoryDurability[index] ?? durability),
    }))
    harness.runtime.installInventoryListeners()
    harness.runtime.setInventoryOpen(true, 'anvil')
    if (useInputs) {
      harness.elements.inventoryParent.dispatch('click', harness.makeSlot('hotbar', 0), { shiftKey: true })
      harness.elements.inventoryParent.dispatch('click', harness.makeSlot('hotbar', 5), { shiftKey: true })
    }
    const output = new FakeElement()
    output.setAttribute('data-operation-target', 'output')
    harness.elements.inventoryParent.append(output)
    return {
      harness,
      restoreVitalsAtExperience,
      shown: slotsIn(vi.mocked(harness.views.anvilView.render).mock.lastCall?.[0].anvil),
      tryApply: () => harness.elements.inventoryParent.dispatch('click', output),
      apply: () => {
        harness.elements.inventoryParent.dispatch('click', output)
        if (useInputs) expect(harness.runtime.inventoryInteraction.state().inventoryCarried).toBeDefined()
        if (harness.runtime.inventoryInteraction.state().inventoryCarried !== undefined) {
          harness.elements.inventoryParent.dispatch('click', harness.makeSlot('hotbar', 0))
        }
      },
      slots: () => Effect.runSync(inventory.snapshot).slots,
      storage: () => Effect.runSync(inventory.storageSnapshot),
    }
  }
  const pickaxe = (): ItemStack => Result.getOrThrow(itemStack('diamond_pickaxe', 1))
  const enchantedPickaxe = (): ItemStack => withEnchantments(pickaxe(), [{ id: 'efficiency', level: EnchantmentLevel(3) }])
  const efficiencyBook = (): ItemStack => enchantedBook({ 'minecraft:efficiency': 2 })
  const wear = (harness: PlayerUiRuntimeHarness): void => {
    const { storage } = harness.state
    harness.state.storage = {
      ...storage,
      inventoryDurability: storage.inventoryDurability.map((durability, index) => index === 0 ? PICKAXE_WEAR : durability),
    }
  }

  it('puts its effect on the selected tool for the levels it shows', () => {
    const anvil = openAnvil({
      stacks: { 0: pickaxe(), 5: efficiencyBook() },
      name: 'Digger',
      useInputs: true,
      prepare: (harness) => {
        wear(harness)
        harness.context.customNames.set('0', 'Digger')
        harness.context.customNames.set('5', 'Book')
      },
    })

    expect(anvil.shown.map(({ itemId, enchantments, storedEnchantments }) => ({ itemId, enchantments, storedEnchantments }))).toEqual([
      { itemId: 'diamond_pickaxe', enchantments: undefined, storedEnchantments: undefined },
      { itemId: 'enchanted_book', enchantments: undefined, storedEnchantments: EFFICIENCY },
      { itemId: 'diamond_pickaxe', enchantments: EFFICIENCY, storedEnchantments: undefined },
    ])
    expect(anvil.harness.views.anvilView.render).toHaveBeenLastCalledWith(
      expect.objectContaining({ anvil: expect.objectContaining({ levelCost: 2, rejectionReason: undefined }) }),
      expect.anything(),
      expect.anything(),
    )

    anvil.apply()

    expect(anvil.slots()[0]?.item).toBe('diamond_pickaxe')
    expect(anvil.slots()[5]).toBeUndefined()
    expect(enchantedItemOf(anvil.slots()[0], anvil.storage().inventoryDurability[0])).toEqual({
      item: 'diamond_pickaxe',
      durability: PICKAXE_WEAR,
      enchantments: EFFICIENCY,
    })
    expect(anvil.harness.context.customNames.get('0')).toBe('Digger')
    expect(anvil.harness.context.customNames.has('5')).toBe(false)
    expect(anvil.restoreVitalsAtExperience).toHaveBeenCalledWith(totalExperienceAtLevel(ExperienceLevel(START_LEVEL - 2)))
    expect(anvil.harness.context.setAnvilStatus).toHaveBeenLastCalledWith('Item enchanted')
    expect(anvil.harness.context.markSessionDirty).toHaveBeenCalled()
  })

  it('does not call a book it can use an invalid combination', () => {
    const anvil = openAnvil({
      stacks: { 0: enchantedPickaxe(), 5: enchantedBook({ 'minecraft:fortune': 2 }) },
      useInputs: true,
    })

    expect(anvil.shown.map(({ itemId }) => itemId)).toContain('enchanted_book')
    expect(anvil.harness.views.anvilView.render).toHaveBeenLastCalledWith(
      expect.objectContaining({ invalidCombination: false }),
      expect.anything(),
      expect.anything(),
    )
  })

  it('adds its effect to another book', () => {
    const anvil = openAnvil({ stacks: { 0: enchantedBook({ 'minecraft:unbreaking': 2 }), 5: efficiencyBook() }, useInputs: true })

    anvil.apply()

    expect(anvil.slots()[0]?.components.storedEnchantments).toEqual({ 'minecraft:efficiency': 2, 'minecraft:unbreaking': 2 })
    expect(anvil.slots()[5]).toBeUndefined()
    expect(enchantmentsOf(anvil.slots()[0])).toEqual([])
  })

  it('keeps incompatible inputs and levels when the output is clicked', () => {
    const book = efficiencyBook()
    const anvil = openAnvil({ stacks: { 0: Result.getOrThrow(itemStack('torch', 1)), 5: book }, useInputs: true })

    expect(anvil.shown.map(({ itemId }) => itemId)).toEqual(['torch', 'enchanted_book', undefined])
    expect(vi.mocked(anvil.harness.views.anvilView.render).mock.lastCall?.[0].invalidCombination).toBe(true)
    anvil.tryApply()

    expect(anvil.restoreVitalsAtExperience).not.toHaveBeenCalled()
    expect(anvil.harness.runtime.inventoryInteraction.state().inventoryCarried).toBeUndefined()
    anvil.harness.runtime.setInventoryOpen(false)
    expect(anvil.slots()).toContainEqual(book)
    expect(anvil.slots()).toContainEqual(Result.getOrThrow(itemStack('torch', 1)))
  })

  it('shows an invalid combination when only an unsupported effect would increase', () => {
    const axe = withEnchantments(Result.getOrThrow(itemStack('diamond_axe', 1)), [{ id: 'unbreaking', level: EnchantmentLevel(1) }])
    const book = enchantedBook({ 'minecraft:unbreaking': 1 })
    const anvil = openAnvil({ stacks: { 0: axe, 5: book }, useInputs: true })

    expect(anvil.shown.map(({ itemId }) => itemId)).toEqual(['diamond_axe', 'enchanted_book', undefined])
    expect(vi.mocked(anvil.harness.views.anvilView.render).mock.lastCall?.[0].invalidCombination).toBe(true)
    anvil.tryApply()
    expect(anvil.restoreVitalsAtExperience).not.toHaveBeenCalled()
    anvil.harness.runtime.setInventoryOpen(false)
    expect(anvil.slots()).toContainEqual(book)
  })

  it.each([
    ['the tool already has more of its effect', enchantedPickaxe()],
    ['the item takes no enchantment', Result.getOrThrow(itemStack('torch', 1))],
  ])('keeps the book when %s', (_case, item) => {
    const anvil = openAnvil({ stacks: { 0: item, 5: efficiencyBook() }, useInputs: true })

    expect(anvil.shown.map(({ itemId }) => itemId)).toEqual([item.item, 'enchanted_book', undefined])
    expect(vi.mocked(anvil.harness.views.anvilView.render).mock.lastCall?.[0].invalidCombination).toBe(true)
    anvil.tryApply()
    expect(anvil.restoreVitalsAtExperience).not.toHaveBeenCalled()
    anvil.harness.runtime.setInventoryOpen(false)
    expect(anvil.slots()).toContainEqual(efficiencyBook())
  })

  it.each(['name', 'multiplayer'] as const)('does not automatically take a book for %s', (mode) => {
    const anvil = openAnvil({ stacks: { 0: pickaxe(), 5: efficiencyBook() }, name: mode === 'name' ? 'Digger' : '', multiplayer: mode === 'multiplayer' })

    if (mode === 'name') anvil.harness.elements.inventoryParent.dispatch('click', anvil.harness.makeSlot('hotbar', 0), { shiftKey: true })
    expect(anvil.shown.map(({ itemId }) => itemId)).not.toContain('enchanted_book')
    anvil.tryApply()
    expect(anvil.slots()[5]).toEqual(efficiencyBook())
  })

  it.each([
    ['diamond_pickaxe', { 'minecraft:efficiency': 2, 'minecraft:silk_touch': 1 }],
    ['fishing_rod', { 'minecraft:lure': 2 }],
    ['iron_shovel', { 'minecraft:unbreaking': 2 }],
    ['diamond_hoe', { 'minecraft:efficiency': 2 }],
  ] as const)('spends neither the book nor levels when a %s would not get the effect of %o', (item, levels) => {
    const book = enchantedBook(levels)
    const anvil = openAnvil({ stacks: { 0: Result.getOrThrow(itemStack(item, 1)), 5: book }, useInputs: true })

    expect(anvil.shown.map(({ itemId }) => itemId)).toEqual([item, 'enchanted_book', undefined])
    expect(vi.mocked(anvil.harness.views.anvilView.render).mock.lastCall?.[0].invalidCombination).toBe(true)
    anvil.tryApply()

    expect(anvil.restoreVitalsAtExperience).not.toHaveBeenCalled()
    anvil.harness.runtime.setInventoryOpen(false)
    expect(anvil.slots()).toContainEqual(book)
    expect(anvil.slots().filter((slot) => slot?.item === item).flatMap(enchantmentsOf)).toEqual([])
  })

  it.each([
    ['an effect that does not work', { 'minecraft:silk_touch': 1 }],
    ['effects no single item takes', { 'minecraft:power': 2 }],
  ] as const)('does not make a book with %s', (_case, levels) => {
    const anvil = openAnvil({ stacks: { 0: enchantedBook(levels), 5: efficiencyBook() }, useInputs: true })

    expect(anvil.shown.map(({ itemId }) => itemId)).toEqual(['enchanted_book', 'enchanted_book', undefined])
    expect(vi.mocked(anvil.harness.views.anvilView.render).mock.lastCall?.[0].invalidCombination).toBe(true)
    anvil.tryApply()

    expect(anvil.restoreVitalsAtExperience).not.toHaveBeenCalled()
    anvil.harness.runtime.setInventoryOpen(false)
    expect(anvil.slots()).toContainEqual(enchantedBook(levels))
    expect(anvil.slots()).toContainEqual(efficiencyBook())
  })

  it.each([
    ['bow', { 'minecraft:power': 2, 'minecraft:unbreaking': 2 }],
    ['iron_shovel', { 'minecraft:fortune': 2 }],
    ['iron_boots', { 'minecraft:feather_falling': 2 }],
    ['diamond_pickaxe', { 'minecraft:mending': 1 }],
    ['bow', { 'minecraft:mending': 1 }],
    ['shield', { 'minecraft:mending': 1 }],
    ['shield', { 'minecraft:unbreaking': 3 }],
    ['diamond_sword', { 'minecraft:unbreaking': 2 }],
    ['diamond_sword', { 'minecraft:fire_aspect': 1, 'minecraft:looting': 1, 'minecraft:sharpness': 2 }],
    ['diamond_chestplate', { 'minecraft:mending': 1, 'minecraft:protection': 1, 'minecraft:unbreaking': 1 }],
  ] as const)('puts an effect that works on a %s', (item, levels) => {
    const anvil = openAnvil({ stacks: { 0: Result.getOrThrow(itemStack(item, 1)), 5: enchantedBook(levels) }, useInputs: true })

    anvil.apply()

    expect(anvil.slots()[5]).toBeUndefined()
    expect(anvil.slots()[0]?.components.enchantments).toEqual(levels)
  })
})
