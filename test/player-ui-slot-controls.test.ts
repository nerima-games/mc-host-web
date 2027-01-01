import { afterEach, describe, expect, it, vi } from 'vitest'
import { Effect, Result } from 'effect'
import { EnchantmentLevel, itemStack, position, PositionAxis, StackCount, VANILLA_CRAFTING_RECIPES, WorldId } from '@nerima-games/mc-kernel'
import { durabilityForItem, emptyFurnaceState, makeWorldCommitCoordinator, SPAWN_VITALS, type ItemStack, type StorageLocation } from '@nerima-games/mc-sim'
import {
  GAMEPLAY_ENTITIES_OWNER_ID,
  GAMEPLAY_PLAYER_OWNER_ID,
  GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
  GAMEPLAY_VITALS_OWNER_ID,
  gameplayOwnerRegistrations,
  makeInMemoryWorld,
  type MobBehaviour,
} from '@nerima-games/mx-gameplay'

import { enchantmentsOf, withEnchantments } from '../apps/web/enchanted-item-state'
import { createPlayerStorageUpdate } from '../apps/web/entrypoints/host-player-storage'
import { createItemMetadataStore } from '../apps/web/item-metadata-store'
import { makeOwnerBackedWorld } from '../apps/web/owner-backed-services'
import { handleLocalPlayerDeath, type H4aDeathContext } from '../apps/web/player-ui-h4a'
import { contentAt, withContentAt } from '../apps/web/slot-moves'
import { createPlayerUiRuntimeHarness, FakeElement } from './helpers/player-ui-runtime-harness'

afterEach(() => vi.unstubAllGlobals())

const CHEST = 'chest-42'
const hotbar = (slotIndex: number): StorageLocation => ({ _tag: 'Inventory', slotIndex })
const main = (index: number): StorageLocation => ({ _tag: 'Inventory', slotIndex: 9 + index })
const worn = (slot: 'head' | 'chest' | 'legs' | 'feet' | 'offhand'): StorageLocation => ({ _tag: 'Equipment', slot })

const openScreen = async (mode: 'player' | 'craftingTable' | 'chest' | 'furnace' | 'anvil' | 'enchanting', kind: 'chest' | 'shulker_box' = 'chest') => {
  const coordinator = await Effect.runPromise(makeWorldCommitCoordinator({
    world: WorldId('slot-controls-test'),
    owners: gameplayOwnerRegistrations(),
  }))
  const { inventory } = await Effect.runPromise(makeOwnerBackedWorld({
    coordinator,
    world: await Effect.runPromise(makeInMemoryWorld<MobBehaviour>()),
    ownerIds: {
      player: GAMEPLAY_PLAYER_OWNER_ID,
      playerStorage: GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
      vitals: GAMEPLAY_VITALS_OWNER_ID,
      entities: GAMEPLAY_ENTITIES_OWNER_ID,
    },
  }))
  Effect.runSync(inventory.createContainer(CHEST, kind))
  const metadata = createItemMetadataStore()
  const updatePlayerStorage = createPlayerStorageUpdate(inventory)
  const harness = createPlayerUiRuntimeHarness({
    inventoryService: inventory,
    worldInventory: inventory,
    inventoryStorageSnapshot: inventory.storageSnapshot,
    getInventorySnapshot: () => inventory.snapshot,
    updatePlayerStorage,
    transferContainerItem: (request) => Effect.runSync(inventory.transferContainerItem(request)),
    getActiveChestContainer: (id) => Effect.runSync(inventory.containerSnapshot(id)),
    ...metadata,
  })
  harness.state.multiplayer = false
  harness.state.activeFurnaceKey = 'furnace-42'
  harness.state.furnaceState = Result.getOrThrow(emptyFurnaceState())
  harness.runtime.installInventoryListeners()
  harness.runtime.setInventoryOpen(true, mode)
  const parent = harness.elements.inventoryParent
  const put = (location: StorageLocation, item: ItemStack['item'], count = 1, name?: string): void => {
    const content = {
      stack: { ...Result.getOrThrow(itemStack(item, StackCount(count))), durability: durabilityForItem(item) ?? undefined },
      name,
    }
    expect(Result.isSuccess(updatePlayerStorage((storage) => withContentAt(storage, location, content)))).toBe(true)
    if (name !== undefined && location._tag === 'Inventory') metadata.customNames.set(String(location.slotIndex), name)
  }
  const putInChest = (slot: number, item: ItemStack['item'], count: number, name?: string): void => {
    const before = Effect.runSync(inventory.containerStorageSnapshot)
    Effect.runSync(inventory.restoreContainerStorage({
      ...before,
      containers: before.containers.map((container) => ({
        ...container,
        slots: container.slots.map((stack, index) => index === slot
          ? { ...Result.getOrThrow(itemStack(item, StackCount(count))), durability: durabilityForItem(item) }
          : stack),
      })),
    }))
    if (name !== undefined) metadata.customNames.set(metadata.containerMetadataKey(CHEST, slot), name)
  }
  return {
    harness,
    inventory,
    put,
    putInChest,
    clear: (location: StorageLocation): void => {
      expect(Result.isSuccess(updatePlayerStorage((storage) => withContentAt(storage, location, undefined)))).toBe(true)
    },
    names: metadata.customNames,
    /** The item, count and name in a player slot. */
    at: (location: StorageLocation) => {
      const content = contentAt(Effect.runSync(inventory.storageSnapshot), metadata.customNames, location)
      return content === undefined ? undefined : [content.stack.item, content.stack.count, content.name]
    },
    inChest: (slot: number) => {
      const stack = Effect.runSync(inventory.containerSnapshot(CHEST))?.slots[slot]
      return stack == null ? undefined : [stack.item, stack.count, metadata.customNames.get(metadata.containerMetadataKey(CHEST, slot))]
    },
    carried: () => {
      const stack = harness.runtime.inventoryInteraction.state().inventoryCarried
      return stack === undefined ? undefined : [stack.item, stack.count]
    },
    left: (slot: FakeElement, shiftKey = false) => parent.dispatch('click', slot, { shiftKey }),
    right: (slot: FakeElement) => parent.dispatch('contextmenu', slot),
    hover: (slot: FakeElement) => parent.dispatch('pointerover', slot),
    leave: () => parent.dispatch('pointerleave', parent),
    drag: (source: FakeElement, target: FakeElement) => {
      const dataTransfer = { setData: vi.fn(), effectAllowed: '', dropEffect: '' }
      parent.dispatch('dragstart', source, { dataTransfer })
      parent.dispatch('dragover', target, { dataTransfer })
      parent.dispatch('drop', target, { dataTransfer })
      parent.dispatch('dragend', source, { dataTransfer })
    },
  }
}

describe('recipe placement', () => {
  const recipe = VANILLA_CRAFTING_RECIPES.find((entry) => entry.output.item === 'oak_planks')!
  const operation = { kind: 'place-recipe', recipeId: recipe.id, gridWidth: 2 } as const

  it('returns the old local grid and moves the selected ingredient through the storage owner', async () => {
    const screen = await openScreen('player')
    screen.put(hotbar(0), 'dirt', 1, 'Soil')
    screen.left(screen.harness.makeSlot('hotbar', 0))
    screen.left(screen.harness.makeSlot('crafting-grid', 0))
    screen.put(hotbar(1), 'oak_log', 2, 'Timber')
    screen.harness.runtime.placeRecipe(operation)
    expect(screen.at(hotbar(0))).toEqual(['dirt', 1, 'Soil'])
    expect(screen.at(hotbar(1))).toEqual(['oak_log', 1, 'Timber'])
    expect(screen.harness.runtime.snapshotWorkstationItems()?.map(({ stack, name }) => [stack.item, stack.count, name])).toEqual([['oak_log', 1, 'Timber']])
    expect(screen.harness.runtime.inventoryInteraction.state().preview?._tag).not.toBe('NoMatch')
  })

  it('uses a multiplayer draft without modifying the server-owned inventory', async () => {
    const screen = await openScreen('player')
    screen.put(hotbar(0), 'oak_log', 2, 'Timber')
    screen.harness.state.multiplayer = true
    const before = Effect.runSync(screen.inventory.storageSnapshot)
    screen.harness.runtime.placeRecipe(operation)
    expect(Effect.runSync(screen.inventory.storageSnapshot)).toEqual(before)
    expect(screen.at(hotbar(0))).toEqual(['oak_log', 2, 'Timber'])
    expect(screen.harness.runtime.inventoryInteraction.state().grid.cells[0]).toMatchObject({ item: 'oak_log', count: 1 })
  })
})

describe('furnace screen cursor', () => {
  it('renders the multiplayer furnace inventory without interaction', async () => {
    const screen = await openScreen('furnace')
    screen.harness.state.multiplayer = true
    screen.harness.runtime.renderPlayerUi()
    expect(screen.harness.views.furnaceView.render).toHaveBeenLastCalledWith(
      expect.anything(), expect.anything(), undefined,
    )
  })

  it('passes the inventory interaction state to the furnace screen', async () => {
    const screen = await openScreen('furnace')
    expect(screen.harness.views.furnaceView.render).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.objectContaining({ focusedSlot: 'input', status: '' }),
      { focused: { kind: 'slot', region: 'hotbar', index: 0 }, status: '' },
    )
  })

  it.each(['left', 'right'] as const)('places a carried stack with a %s click', async (button) => {
    const screen = await openScreen('furnace')
    screen.put(hotbar(0), 'dirt', 4)
    screen.left(screen.harness.makeSlot('hotbar', 0))
    screen[button](screen.harness.makeFurnaceSlot('input'))
    expect(screen.harness.state.furnaceState?.input).toMatchObject({ item: 'dirt', count: button === 'left' ? 4 : 1 })
    expect(screen.carried()).toEqual(button === 'left' ? undefined : ['dirt', 3])
  })

  it.each(['close', 'switch'] as const)('returns a carried stack on %s', async (action) => {
    const screen = await openScreen('furnace')
    screen.put(hotbar(0), 'dirt', 4, 'Soil')
    screen.left(screen.harness.makeSlot('hotbar', 0))
    expect(screen.carried()).toEqual(['dirt', 4])
    if (action === 'close') screen.harness.runtime.setInventoryOpen(false)
    else screen.harness.runtime.setInventoryOpen(true, 'player')
    expect(screen.at(hotbar(0))).toEqual(['dirt', 4, 'Soil'])
    expect(screen.carried()).toBeUndefined()
  })

  it('keeps incompatible fuel and different stacks on the cursor', async () => {
    const screen = await openScreen('furnace')
    screen.put(hotbar(0), 'dirt', 4)
    screen.left(screen.harness.makeSlot('hotbar', 0))
    screen.right(screen.harness.makeFurnaceSlot('fuel'))
    expect(screen.carried()).toEqual(['dirt', 4])
    screen.harness.state.furnaceState = { ...Result.getOrThrow(emptyFurnaceState()), input: Result.getOrThrow(itemStack('stone', StackCount(2))) }
    screen.left(screen.harness.makeFurnaceSlot('input'))
    expect(screen.carried()).toEqual(['dirt', 4])
    expect(screen.harness.state.furnaceState.input).toMatchObject({ item: 'stone', count: 2 })
  })

  it('shift-clicks a smeltable stack into the input', async () => {
    const screen = await openScreen('furnace')
    screen.put(hotbar(0), 'raw_iron', 4)
    screen.left(screen.harness.makeSlot('hotbar', 0), true)
    expect(screen.at(hotbar(0))).toBeUndefined()
    expect(screen.harness.state.furnaceState?.input).toMatchObject({ item: 'raw_iron', count: 4 })
  })

  it.each(['spruce_log', 'acacia_log', 'jungle_log'] as const)('accepts %s as fuel', async (item) => {
    const screen = await openScreen('furnace')
    screen.put(hotbar(0), item, 2)
    screen.left(screen.harness.makeSlot('hotbar', 0))
    screen.left(screen.harness.makeFurnaceSlot('fuel'))
    expect(screen.harness.state.furnaceState?.fuel).toMatchObject({ item, count: 2 })
    expect(screen.carried()).toBeUndefined()
    expect(screen.at(hotbar(0))).toBeUndefined()
  })

  it.each(['spruce_log', 'acacia_log', 'jungle_log'] as const)('shift-clicks %s into the input before fuel', async (item) => {
    const screen = await openScreen('furnace')
    screen.put(hotbar(0), item, 2)
    screen.left(screen.harness.makeSlot('hotbar', 0), true)
    expect(screen.harness.state.furnaceState?.input).toMatchObject({ item, count: 2 })
    expect(screen.harness.state.furnaceState?.fuel).toBeUndefined()
    expect(screen.at(hotbar(0))).toBeUndefined()
  })

  it('shift-clicks an input stack back into the inventory', async () => {
    const screen = await openScreen('furnace')
    screen.harness.state.furnaceState = { ...Result.getOrThrow(emptyFurnaceState()), input: Result.getOrThrow(itemStack('dirt', StackCount(4))) }
    screen.left(screen.harness.makeFurnaceSlot('input'), true)
    expect(screen.harness.state.furnaceState?.input).toBeUndefined()
    expect(screen.at(main(0))).toEqual(['dirt', 4, undefined])
  })

  it('drags an inventory stack into the input', async () => {
    const screen = await openScreen('furnace')
    screen.put(hotbar(0), 'dirt', 4)
    screen.drag(screen.harness.makeSlot('hotbar', 0), screen.harness.makeFurnaceSlot('input'))
    expect(screen.at(hotbar(0))).toBeUndefined()
    expect(screen.harness.state.furnaceState?.input).toMatchObject({ item: 'dirt', count: 4 })
  })

  it('swaps and drops the hovered furnace input', async () => {
    const screen = await openScreen('furnace')
    screen.harness.state.furnaceState = { ...Result.getOrThrow(emptyFurnaceState()), input: Result.getOrThrow(itemStack('dirt', StackCount(4))) }
    screen.put(hotbar(1), 'stone', 2)
    screen.hover(screen.harness.makeFurnaceSlot('input'))
    Effect.runSync(screen.harness.runtime.swapHoveredWithHotbar(1))
    expect(screen.at(hotbar(1))).toEqual(['dirt', 4, undefined])
    expect(screen.harness.state.furnaceState?.input).toMatchObject({ item: 'stone', count: 2 })
    expect(Effect.runSync(screen.harness.runtime.takeHoveredItem('one'))?.stack).toMatchObject({ item: 'stone', count: 1 })
    expect(screen.harness.state.furnaceState?.input).toMatchObject({ item: 'stone', count: 1 })
  })

  it('returns the furnace cursor before collecting death drops', async () => {
    const screen = await openScreen('furnace')
    screen.put(hotbar(0), 'dirt', 4, 'Soil')
    screen.left(screen.harness.makeSlot('hotbar', 0))
    expect(screen.carried()).toEqual(['dirt', 4])
    const spawnDroppedItems = vi.fn((_drops: Parameters<H4aDeathContext['spawnDroppedItems']>[0]) => [{ id: 'drop' }])
    handleLocalPlayerDeath({
      closeInventory: () => screen.harness.runtime.setInventoryOpen(false),
      getPlayerPosition: () => position(PositionAxis(0), PositionAxis(64), PositionAxis(0)),
      getStorageSnapshot: () => Effect.runSync(screen.inventory.storageSnapshot),
      customNames: screen.names,
      getGameplayTick: () => 0,
      spawnDroppedItems,
      getPlayerDimension: () => 'overworld',
      droppedItemMetadataKey: (dimension, id) => `${dimension}:${id}`,
      droppedItemMetadata: new Map(),
      equipmentMetadataKey: (slot) => `equipment:${slot}`,
      restoreEmptyStorage: vi.fn(),
      getVitalsSnapshot: () => SPAWN_VITALS,
      restoreVitals: vi.fn(),
      setDeathDropDimension: vi.fn(),
      markSessionDirty: vi.fn(),
      recordDeathSite: vi.fn(),
      getExperienceLevel: () => 0,
      recordDeathSummary: vi.fn(),
    })
    expect(spawnDroppedItems.mock.calls[0]?.[0]).toMatchObject([{ item: 'dirt', count: 4, customName: 'Soil' }])
    expect(screen.carried()).toBeUndefined()
  })

  it.each(['Enter', ' '] as const)('moves a stack with the %s key', async (key) => {
    vi.stubGlobal('HTMLElement', FakeElement)
    const screen = await openScreen('furnace')
    screen.put(hotbar(0), 'dirt', 4)
    const parent = screen.harness.elements.inventoryParent
    parent.dispatch('keydown', screen.harness.makeSlot('hotbar', 0), { key })
    expect(screen.carried()).toEqual(['dirt', 4])
    parent.dispatch('keydown', screen.harness.makeFurnaceSlot('input'), { key })
    expect(screen.carried()).toBeUndefined()
    expect(screen.harness.state.furnaceState?.input).toMatchObject({ item: 'dirt', count: 4 })
  })
})

describe('workstation input ownership', () => {
  const input = (screen: Awaited<ReturnType<typeof openScreen>>, id: string): FakeElement => {
    const node = new FakeElement()
    node.setAttribute('data-operation-target', id)
    screen.harness.elements.inventoryParent.append(node)
    return node
  }
  it.each(['anvil', 'enchanting'] as const)('passes inventory interaction to the %s screen', async (mode) => {
    const screen = await openScreen(mode)
    const view = mode === 'anvil' ? screen.harness.views.anvilView : screen.harness.views.enchantingView
    expect(view.render).toHaveBeenCalledWith(expect.anything(), expect.anything(), expect.objectContaining({
      focused: expect.anything(),
      status: expect.any(String),
    }))
  })
  it.each(['anvil', 'enchanting'] as const)('moves an item into %s and returns it on close', async (mode) => {
    const screen = await openScreen(mode)
    screen.put(hotbar(0), 'iron_pickaxe', 1, 'Tool')
    screen.left(screen.harness.makeSlot('hotbar', 0))
    screen.left(input(screen, mode === 'anvil' ? 'primary-input' : 'item'))
    expect(screen.at(hotbar(0))).toBeUndefined()
    expect(screen.harness.runtime.snapshotWorkstationItems()).toMatchObject([{ name: 'Tool', stack: { item: 'iron_pickaxe' } }])
    screen.harness.runtime.setInventoryOpen(false)
    expect(screen.at(hotbar(0))).toEqual(['iron_pickaxe', 1, 'Tool'])
    expect(screen.harness.runtime.snapshotWorkstationItems()).toBeUndefined()
  })
  it('puts one item into the enchanting item slot and keeps the rest on the cursor', async () => {
    const screen = await openScreen('enchanting')
    screen.put(hotbar(0), 'dirt', 2)
    screen.left(screen.harness.makeSlot('hotbar', 0))
    screen.left(input(screen, 'item'))
    expect(screen.carried()).toEqual(['dirt', 1])
    expect(screen.harness.runtime.snapshotWorkstationItems()?.map(({ stack }) => stack.count)).toEqual([1, 1])
    screen.harness.runtime.setInventoryOpen(false)
    expect(screen.at(hotbar(0))).toEqual(['dirt', 2, undefined])
  })
  it('routes shift-clicked lapis to its own slot and swaps the item with a number key', async () => {
    const screen = await openScreen('enchanting')
    screen.put(hotbar(0), 'dirt', 2)
    screen.put(hotbar(1), 'lapis_lazuli', 3)
    screen.left(screen.harness.makeSlot('hotbar', 0), true)
    screen.left(screen.harness.makeSlot('hotbar', 1), true)
    expect(screen.at(hotbar(0))).toEqual(['dirt', 1, undefined])
    expect(screen.at(hotbar(1))).toBeUndefined()
    expect(screen.harness.runtime.snapshotWorkstationItems()?.map(({ stack }) => [stack.item, stack.count])).toEqual([['dirt', 1], ['lapis_lazuli', 3]])
    const slot = input(screen, 'item')
    screen.hover(slot)
    Effect.runSync(screen.harness.runtime.swapHoveredWithHotbar(1))
    expect(screen.at(hotbar(1))).toEqual(['dirt', 1, undefined])
    expect(screen.harness.runtime.snapshotWorkstationItems()?.map(({ stack }) => stack.item)).toEqual(['lapis_lazuli'])
  })
  it('drops one from the hovered input without changing other items', async () => {
    const screen = await openScreen('anvil')
    screen.put(hotbar(0), 'dirt', 2)
    screen.left(screen.harness.makeSlot('hotbar', 0), true)
    screen.hover(input(screen, 'primary-input'))
    expect(Effect.runSync(screen.harness.runtime.takeHoveredItem('one'))?.stack.count).toBe(1)
    expect(screen.harness.runtime.snapshotWorkstationItems()?.[0]?.stack.count).toBe(1)
  })
  it('updates the anvil name when the left input changes by number key, shift-click, or drop', async () => {
    const screen = await openScreen('anvil')
    const slot = input(screen, 'primary-input')
    screen.put(hotbar(0), 'iron_pickaxe', 1, 'Tool')
    screen.hover(slot)
    Effect.runSync(screen.harness.runtime.swapHoveredWithHotbar(0))
    expect(screen.harness.context.setAnvilName).toHaveBeenLastCalledWith('Tool')
    screen.left(slot, true)
    expect(screen.harness.context.setAnvilName).toHaveBeenLastCalledWith('')
    screen.left(screen.harness.makeSlot('main', 0), true)
    expect(screen.harness.context.setAnvilName).toHaveBeenLastCalledWith('Tool')
    screen.hover(slot)
    Effect.runSync(screen.harness.runtime.takeHoveredItem('stack'))
    expect(screen.harness.context.setAnvilName).toHaveBeenLastCalledWith('')
  })
  it('renames the entire input stack when the anvil output is taken', async () => {
    const screen = await openScreen('anvil')
    vi.spyOn(screen.harness.context, 'getTotalExperience').mockReturnValue(100)
    vi.spyOn(screen.harness.context, 'getAnvilName').mockReturnValue('Soil')
    screen.put(hotbar(0), 'dirt', 4)
    screen.left(screen.harness.makeSlot('hotbar', 0), true)
    screen.left(input(screen, 'output'))
    expect(screen.carried()).toEqual(['dirt', 4])
    expect(screen.harness.runtime.snapshotWorkstationItems()).toMatchObject([{ name: 'Soil', stack: { item: 'dirt', count: 4 } }])
    screen.harness.runtime.setInventoryOpen(false)
    expect(screen.at(hotbar(0))).toEqual(['dirt', 4, 'Soil'])
  })
  it('consumes the anvil inputs only when the output is taken', async () => {
    const screen = await openScreen('anvil')
    vi.spyOn(screen.harness.context, 'getTotalExperience').mockReturnValue(100)
    vi.spyOn(screen.harness.context, 'getAnvilName').mockReturnValue('Tool')
    screen.put(hotbar(0), 'iron_pickaxe')
    Effect.runSync(screen.inventory.damageAt(hotbar(0), 10))
    screen.put(hotbar(1), 'iron_ingot', 1)
    screen.left(screen.harness.makeSlot('hotbar', 0), true)
    screen.left(screen.harness.makeSlot('hotbar', 1), true)
    expect(screen.harness.runtime.snapshotWorkstationItems()).toHaveLength(2)
    screen.left(input(screen, 'output'))
    expect(screen.harness.runtime.snapshotWorkstationItems()).toMatchObject([{ name: 'Tool', stack: { item: 'iron_pickaxe' } }])
    expect(screen.carried()).toEqual(['iron_pickaxe', 1])
    expect(screen.harness.context.restoreVitalsAtExperience).toHaveBeenCalledOnce()
  })
})

describe('right-click in crafting grids', () => {
  it('returns the named input and carried stack on switching screens', async () => {
    const screen = await openScreen('player')
    screen.put(hotbar(0), 'dirt', 4, 'Soil')
    screen.left(screen.harness.makeSlot('hotbar', 0))
    screen.right(screen.harness.makeSlot('crafting-grid', 0))
    expect(screen.harness.runtime.snapshotWorkstationItems()?.map(({ stack, name }) => [stack.count, name])).toEqual([[1, 'Soil'], [3, 'Soil']])
    screen.harness.runtime.setInventoryOpen(true, 'craftingTable')
    expect(screen.at(hotbar(0))).toEqual(['dirt', 4, 'Soil'])
    expect(screen.harness.runtime.snapshotWorkstationItems()).toBeUndefined()
  })

  it('saves the grid and hand and keeps both in overflow on a full inventory', async () => {
    const screen = await openScreen('player')
    screen.put(hotbar(0), 'dirt', 2, 'Soil')
    screen.left(screen.harness.makeSlot('hotbar', 0))
    screen.right(screen.harness.makeSlot('crafting-grid', 0))
    const saved = screen.harness.runtime.snapshotWorkstationItems()
    expect(saved?.map(({ stack, name }) => [stack.count, name])).toEqual([[1, 'Soil'], [1, 'Soil']])
    for (let slotIndex = 0; slotIndex < 36; slotIndex += 1) screen.put({ _tag: 'Inventory', slotIndex }, 'stone', 64)
    screen.harness.runtime.setInventoryOpen(false)
    expect(screen.harness.runtime.takeOverflow().map(({ stack, name }) => [stack.count, name])).toEqual([[1, 'Soil'], [1, 'Soil']])

    const restored = await openScreen('player')
    for (let slotIndex = 0; slotIndex < 36; slotIndex += 1) restored.put({ _tag: 'Inventory', slotIndex }, 'stone', 64)
    expect(restored.harness.runtime.restoreWorkstationItems(saved)).toBe(true)
    expect(restored.harness.runtime.takeOverflow().map(({ stack, name }) => [stack.count, name])).toEqual([[1, 'Soil'], [1, 'Soil']])
  })

  it('returns crafting inputs before collecting death drops', async () => {
    const screen = await openScreen('player')
    screen.put(hotbar(0), 'dirt', 4, 'Soil')
    screen.left(screen.harness.makeSlot('hotbar', 0))
    screen.right(screen.harness.makeSlot('crafting-grid', 0))
    const spawnDroppedItems = vi.fn((_drops: Parameters<H4aDeathContext['spawnDroppedItems']>[0]) => [{ id: 'drop' }])
    handleLocalPlayerDeath({
      closeInventory: () => screen.harness.runtime.setInventoryOpen(false),
      getPlayerPosition: () => position(PositionAxis(0), PositionAxis(64), PositionAxis(0)),
      getStorageSnapshot: () => Effect.runSync(screen.inventory.storageSnapshot),
      customNames: screen.names,
      getGameplayTick: () => 0,
      spawnDroppedItems,
      getPlayerDimension: () => 'overworld',
      droppedItemMetadataKey: (dimension, id) => `${dimension}:${id}`,
      droppedItemMetadata: new Map(),
      equipmentMetadataKey: (slot) => `equipment:${slot}`,
      restoreEmptyStorage: vi.fn(),
      getVitalsSnapshot: () => SPAWN_VITALS,
      restoreVitals: vi.fn(),
      setDeathDropDimension: vi.fn(),
      markSessionDirty: vi.fn(),
      recordDeathSite: vi.fn(),
      getExperienceLevel: () => 0,
      recordDeathSummary: vi.fn(),
    })
    expect(spawnDroppedItems).toHaveBeenCalledOnce()
    expect(spawnDroppedItems.mock.calls[0]?.[0]).toMatchObject([{ item: 'dirt', count: 4, customName: 'Soil' }])
    expect(screen.harness.runtime.snapshotWorkstationItems()).toBeUndefined()
  })

  it('keeps the crafting output after returning the remaining ingredients to inventory', async () => {
    const screen = await openScreen('player')
    screen.put(hotbar(0), 'oak_planks', 12)
    const source = screen.harness.makeSlot('hotbar', 0)
    screen.left(source)
    for (const index of [0, 1, 2, 3]) screen.right(screen.harness.makeSlot('crafting-grid', index))
    screen.left(source)
    screen.left(screen.harness.makeCraftingOutput())
    expect(screen.at(hotbar(0))).toEqual(['oak_planks', 8, undefined])
    expect(screen.at(hotbar(1))).toEqual(['crafting_table', 1, undefined])
  })

  it('uses grid materials and leaves matching inventory materials untouched', async () => {
    const screen = await openScreen('player')
    screen.put(hotbar(0), 'oak_planks', 4)
    screen.put(hotbar(1), 'oak_planks', 4)
    screen.left(screen.harness.makeSlot('hotbar', 0))
    screen.right(screen.harness.makeSlot('crafting-grid', 0))
    screen.right(screen.harness.makeSlot('crafting-grid', 0))
    screen.left(screen.harness.makeSlot('crafting-grid', 2))
    screen.left(screen.harness.makeCraftingOutput())
    expect(screen.at(hotbar(0))).toEqual(['stick', 4, undefined])
    expect(screen.at(hotbar(1))).toEqual(['oak_planks', 4, undefined])
    expect(screen.harness.runtime.inventoryInteraction.state().grid.cells[0]?.count).toBe(1)
    expect(screen.harness.runtime.inventoryInteraction.state().grid.cells[2]?.count).toBe(1)
    expect(screen.harness.runtime.inventoryInteraction.state().status?._tag).toBe('Crafted')
  })

  it('leaves both slots and inventory unchanged when dragging an empty slot', async () => {
    const screen = await openScreen('player')
    screen.put(hotbar(0), 'dirt', 4, 'Soil')
    screen.left(screen.harness.makeSlot('hotbar', 0))
    screen.left(screen.harness.makeSlot('crafting-grid', 0))
    screen.put(hotbar(1), 'stone', 3, 'Rock')
    const beforeInventory = Effect.runSync(screen.inventory.storageSnapshot)
    const beforeGrid = screen.harness.runtime.inventoryInteraction.state().grid
    const source = { kind: 'slot', region: 'crafting-grid', index: 1 } as const
    const gridTarget = { kind: 'slot', region: 'crafting-grid', index: 0 } as const
    const inventoryTarget = { kind: 'slot', region: 'hotbar', index: 1 } as const
    screen.harness.runtime.dispatchInventoryAction({ kind: 'drag', source, target: gridTarget })
    screen.harness.runtime.dispatchInventoryAction({ kind: 'drag', source, target: inventoryTarget })
    screen.harness.runtime.dispatchInventoryAction({ kind: 'drag', source: { kind: 'slot', region: 'hotbar', index: 0 }, target: gridTarget })
    expect(Effect.runSync(screen.inventory.storageSnapshot)).toEqual(beforeInventory)
    expect(screen.harness.runtime.inventoryInteraction.state().grid).toEqual(beforeGrid)
    expect(screen.at(hotbar(0))).toBeUndefined()
    expect(screen.at(hotbar(1))).toEqual(['stone', 3, 'Rock'])
    expect(screen.carried()).toBeUndefined()
  })

  it('drags a crafting stack to another cell and returns leftovers to its source', async () => {
    const screen = await openScreen('player')
    screen.put(hotbar(0), 'dirt', 4, 'Soil')
    screen.left(screen.harness.makeSlot('hotbar', 0))
    const first = screen.harness.makeSlot('crafting-grid', 0)
    screen.left(first)
    screen.harness.runtime.dispatchInventoryAction({
      kind: 'drag',
      source: { kind: 'slot', region: 'crafting-grid', index: 0 },
      target: { kind: 'slot', region: 'crafting-grid', index: 1 },
    })
    expect(screen.harness.runtime.inventoryInteraction.state().grid.cells[0]).toBeUndefined()
    expect(screen.harness.runtime.inventoryInteraction.state().grid.cells[1]?.count).toBe(4)
    screen.harness.runtime.setInventoryOpen(false)
    expect(screen.at(hotbar(0))).toEqual(['dirt', 4, 'Soil'])
  })

  it('keeps the grid unchanged when the output cannot fit', async () => {
    const screen = await openScreen('player')
    screen.put(hotbar(0), 'oak_planks', 4)
    screen.left(screen.harness.makeSlot('hotbar', 0))
    screen.right(screen.harness.makeSlot('crafting-grid', 0))
    screen.right(screen.harness.makeSlot('crafting-grid', 0))
    screen.left(screen.harness.makeSlot('crafting-grid', 2))
    for (let slotIndex = 0; slotIndex < 36; slotIndex += 1) screen.put({ _tag: 'Inventory', slotIndex }, 'dirt', 64)
    const before = Effect.runSync(screen.inventory.storageSnapshot)
    screen.left(screen.harness.makeCraftingOutput())
    expect(Effect.runSync(screen.inventory.storageSnapshot)).toEqual(before)
    expect(screen.harness.runtime.inventoryInteraction.state().grid.cells[0]?.count).toBe(2)
    expect(screen.harness.runtime.inventoryInteraction.state().grid.cells[2]?.count).toBe(2)
    expect(screen.harness.runtime.inventoryInteraction.state().status?._tag).toBe('NoRoom')
  })

  it('does not reserve the same multiplayer cell twice on right click', async () => {
    const screen = await openScreen('player')
    screen.put(hotbar(0), 'oak_planks', 4)
    screen.harness.state.multiplayer = true
    const before = Effect.runSync(screen.inventory.storageSnapshot)
    screen.left(screen.harness.makeSlot('hotbar', 0))
    const cell = screen.harness.makeSlot('crafting-grid', 0)
    screen.right(cell)
    expect(screen.harness.state.multiplayerInventorySelection?.remaining).toBe(3)
    screen.right(cell)
    expect(screen.harness.state.multiplayerInventorySelection?.remaining).toBe(3)
    expect(Effect.runSync(screen.inventory.storageSnapshot)).toEqual(before)
  })

  it('conserves named stacks across a deterministic sequence of clicks and screen changes', async () => {
    const screen = await openScreen('player')
    screen.put(hotbar(0), 'dirt', 16, 'Soil')
    screen.put(hotbar(1), 'iron_pickaxe', 1, 'Tool')
    let seed = 917
    for (let step = 0; step < 60; step += 1) {
      seed = (seed * 16807) % 2147483647
      const index = seed % 6
      if (index === 5) screen.harness.runtime.setInventoryOpen(true, screen.harness.state.inventoryMode === 'player' ? 'craftingTable' : 'player')
      else {
        const slot = index < 2 ? screen.harness.makeSlot('hotbar', index) : screen.harness.makeSlot('crafting-grid', index - 2)
        if (seed % 2 === 0) screen.left(slot)
        else screen.right(slot)
      }
      const stored = Effect.runSync(screen.inventory.storageSnapshot).inventory.slots
      const held = screen.harness.runtime.snapshotWorkstationItems() ?? []
      expect(stored.filter((stack) => stack?.item === 'dirt').reduce((sum, stack) => sum + (stack?.count ?? 0), 0)
        + held.filter(({ stack }) => stack.item === 'dirt').reduce((sum, { stack }) => sum + stack.count, 0)).toBe(16)
      expect(stored.filter((stack) => stack?.item === 'iron_pickaxe').length
        + held.filter(({ stack }) => stack.item === 'iron_pickaxe').length).toBe(1)
    }
    screen.harness.runtime.setInventoryOpen(false)
    expect(screen.harness.runtime.snapshotWorkstationItems()).toBeUndefined()
    const slots = Effect.runSync(screen.inventory.storageSnapshot).inventory.slots
    slots.forEach((stack, index) => {
      if (stack?.item === 'dirt') expect(screen.names.get(String(index))).toBe('Soil')
      if (stack?.item === 'iron_pickaxe') expect(screen.names.get(String(index))).toBe('Tool')
    })
  })

  it.each(['player', 'craftingTable'] as const)('places one item at a time and picks up half with an empty hand in %s', async (mode) => {
    const screen = await openScreen(mode)
    screen.put(hotbar(0), 'oak_planks', 4)
    const source = screen.harness.makeSlot('hotbar', 0)
    const first = screen.harness.makeSlot('crafting-grid', 0)
    const second = screen.harness.makeSlot('crafting-grid', 1)
    const state = () => screen.harness.runtime.inventoryInteraction.state()

    screen.left(source)
    screen.right(first)
    expect(state().grid.cells[0]).toMatchObject({ item: 'oak_planks', count: 1 })
    expect(screen.carried()).toEqual(['oak_planks', 3])
    screen.right(first)
    expect(state().grid.cells[0]).toMatchObject({ item: 'oak_planks', count: 2 })
    expect(screen.carried()).toEqual(['oak_planks', 2])
    screen.right(second)
    expect(state().grid.cells[1]).toMatchObject({ item: 'oak_planks', count: 1 })
    expect(screen.carried()).toEqual(['oak_planks', 1])

    screen.left(source)
    expect(screen.carried()).toBeUndefined()
    screen.right(first)
    expect(state().grid.cells[0]).toMatchObject({ item: 'oak_planks', count: 1 })
    expect(screen.carried()).toEqual(['oak_planks', 1])
  })
})

describe('equipment slots of the inventory screen', () => {
  it('restores saved workstation items once, including metadata', async () => {
    const screen = await openScreen('player')
    const stack = withEnchantments(Result.getOrThrow(itemStack('iron_sword', StackCount(1))), [{ id: 'sharpness', level: EnchantmentLevel(1) }])
    const item = { stack: { ...stack, durability: { current: 50, max: 250 } }, name: 'Sword' }
    expect(screen.harness.runtime.restoreWorkstationItems([item])).toBe(true)
    expect(screen.at(hotbar(0))).toEqual(['iron_sword', 1, 'Sword'])
    expect(Effect.runSync(screen.inventory.storageSnapshot).inventoryDurability[0]).toEqual(item.stack.durability)
    expect(enchantmentsOf(Effect.runSync(screen.inventory.storageSnapshot).inventory.slots[0])).toEqual(enchantmentsOf(stack))
    expect(screen.harness.runtime.snapshotWorkstationItems()).toBeUndefined()
    expect(screen.harness.runtime.takeOverflow()).toEqual([])
  })

  it('keeps saved workstation items in overflow when all slots are full', async () => {
    const screen = await openScreen('player')
    for (let slotIndex = 0; slotIndex < 36; slotIndex += 1) screen.put({ _tag: 'Inventory', slotIndex }, 'dirt', 64)
    const stack = { ...Result.getOrThrow(itemStack('iron_sword', StackCount(1))), durability: { current: 50, max: 250 } }
    expect(screen.harness.runtime.restoreWorkstationItems([{ stack, name: 'Sword' }])).toBe(true)
    expect(screen.harness.runtime.snapshotWorkstationItems()).toEqual([{ stack, name: 'Sword' }])
    expect(screen.harness.runtime.takeOverflow()).toEqual([{ stack, name: 'Sword' }])
    expect(screen.harness.runtime.takeOverflow()).toEqual([])
  })
  it('reloads a full inventory with an input only in overflow', async () => {
    const before = await openScreen('anvil')
    before.put(hotbar(0), 'iron_pickaxe', 1, 'Tool')
    before.left(before.harness.makeSlot('hotbar', 0), true)
    for (let slotIndex = 0; slotIndex < 36; slotIndex += 1) before.put({ _tag: 'Inventory', slotIndex }, 'dirt', 64)
    const saved = before.harness.runtime.snapshotWorkstationItems()
    expect(saved).toHaveLength(1)
    const after = await openScreen('player')
    for (let slotIndex = 0; slotIndex < 36; slotIndex += 1) after.put({ _tag: 'Inventory', slotIndex }, 'dirt', 64)
    expect(after.harness.runtime.restoreWorkstationItems(saved)).toBe(true)
    expect(Effect.runSync(after.inventory.storageSnapshot).inventory.slots.every((stack) => stack?.item === 'dirt')).toBe(true)
    expect(after.harness.runtime.takeOverflow()).toMatchObject([{ name: 'Tool', stack: { item: 'iron_pickaxe', count: 1 } }])
    expect(after.harness.runtime.snapshotWorkstationItems()).toBeUndefined()
  })
  it.each(['left', 'right'] as const)('puts on the carried armour with a %s click', async (button) => {
    const screen = await openScreen('player')
    screen.put(hotbar(0), 'iron_helmet', 1, 'Lid')

    screen.left(screen.harness.makeSlot('hotbar', 0))
    screen[button](screen.harness.makeSlot('armour', 0))

    expect(screen.at(worn('head'))).toEqual(['iron_helmet', 1, 'Lid'])
    expect(screen.at(hotbar(0))).toBeUndefined()
    expect(screen.carried()).toBeUndefined()
    expect(screen.harness.elements.body.getAttribute('data-equipment-action')).toBe('accepted')
  })

  it('exchanges armour of one kind when only the durability differs', async () => {
    const screen = await openScreen('player')
    screen.put(worn('head'), 'iron_helmet')
    Effect.runSync(screen.inventory.damageAt(worn('head'), 5))
    screen.put(hotbar(0), 'iron_helmet')

    screen.left(screen.harness.makeSlot('hotbar', 0))
    screen.left(screen.harness.makeSlot('armour', 0))

    expect(Effect.runSync(screen.inventory.equipmentSnapshot).slots.head?.durability).toEqual({ current: 165, max: 165 })
    expect(screen.harness.runtime.inventoryInteraction.state().inventoryCarried?.durability).toEqual({ current: 160, max: 165 })
  })

  it('hands over the armour on the cursor when the closing screen has no free slot for it', async () => {
    const screen = await openScreen('player')
    for (let slotIndex = 0; slotIndex < 36; slotIndex += 1) screen.put({ _tag: 'Inventory', slotIndex }, 'dirt', 64)
    screen.put(worn('head'), 'iron_helmet')

    screen.right(screen.harness.makeSlot('armour', 0))
    screen.harness.runtime.setInventoryOpen(false)

    expect(screen.carried()).toBeUndefined()
    expect(screen.harness.runtime.takeOverflow()).toMatchObject([{ stack: { item: 'iron_helmet', count: 1 } }])
    expect(screen.harness.runtime.takeOverflow()).toEqual([])
  })

  it('keeps both helmets of one kind when the screen closes with one on the cursor', async () => {
    const screen = await openScreen('player')
    const protection = [{ id: 'protection' as const, level: EnchantmentLevel(4) }]
    screen.put(hotbar(0), 'iron_helmet')
    Effect.runSync(screen.inventory.restoreStorage(withContentAt(
      Effect.runSync(screen.inventory.storageSnapshot),
      worn('head'),
      { stack: withEnchantments(Result.getOrThrow(itemStack('iron_helmet', StackCount(1))), protection), name: undefined },
    )))

    screen.right(screen.harness.makeSlot('armour', 0))
    screen.harness.runtime.setInventoryOpen(false)

    const helmets = Effect.runSync(screen.inventory.snapshot).slots.filter((stack) => stack?.item === 'iron_helmet')
    expect(helmets.map((stack) => enchantmentsOf(stack))).toEqual([[], protection])
    expect(screen.harness.runtime.takeOverflow()).toEqual([])
  })

  it('exchanges the carried armour with the worn one', async () => {
    const screen = await openScreen('player')
    screen.put(worn('head'), 'iron_helmet')
    screen.put(hotbar(0), 'diamond_helmet', 1, 'Better')

    screen.left(screen.harness.makeSlot('hotbar', 0))
    screen.left(screen.harness.makeSlot('armour', 0))

    expect(screen.at(worn('head'))).toEqual(['diamond_helmet', 1, 'Better'])
    expect(screen.carried()).toEqual(['iron_helmet', 1])

    screen.left(screen.harness.makeSlot('hotbar', 0))
    expect(screen.at(hotbar(0))).toEqual(['iron_helmet', 1, undefined])
  })

  it('keeps an item on the cursor that the slot does not take', async () => {
    const screen = await openScreen('player')
    screen.put(hotbar(0), 'dirt', 5)

    screen.left(screen.harness.makeSlot('hotbar', 0))
    screen.right(screen.harness.makeSlot('armour', 0))

    expect(screen.at(worn('head'))).toBeUndefined()
    expect(screen.carried()).toEqual(['dirt', 5])
    expect(screen.harness.elements.body.getAttribute('data-equipment-action')).toBe('rejected:Item cannot be equipped in head')
  })

  it('takes a worn item to the inventory with an empty hand', async () => {
    const screen = await openScreen('player')
    screen.put(worn('feet'), 'iron_boots')

    screen.left(screen.harness.makeSlot('armour', 3))

    expect(screen.at(worn('feet'))).toBeUndefined()
    expect(screen.at(hotbar(0))).toEqual(['iron_boots', 1, undefined])
  })

  it('equips the selected stack of a multiplayer player', async () => {
    const screen = await openScreen('player')
    screen.put(hotbar(2), 'iron_helmet')
    screen.harness.state.multiplayer = true

    screen.left(screen.harness.makeSlot('hotbar', 2))
    screen.left(screen.harness.makeSlot('armour', 0))

    expect(screen.harness.calls.sendInventoryCommand).toHaveBeenCalledExactlyOnceWith({
      _tag: 'equip-item', source: 2, equipmentSlot: 'head',
    })
    expect(screen.harness.state.multiplayerInventorySelection).toBeNull()
  })
})

describe('Shift-click in the inventory screen', () => {
  it('puts on armour, and moves it when the slot is taken', async () => {
    const screen = await openScreen('player')
    screen.put(hotbar(0), 'iron_helmet')
    screen.put(hotbar(1), 'diamond_helmet')

    screen.left(screen.harness.makeSlot('hotbar', 0), true)
    screen.left(screen.harness.makeSlot('hotbar', 1), true)

    expect(screen.at(worn('head'))).toEqual(['iron_helmet', 1, undefined])
    expect(screen.at(main(0))).toEqual(['diamond_helmet', 1, undefined])
  })

  it('moves a tool between the hotbar and the main slots, never to the off hand', async () => {
    const screen = await openScreen('player')
    screen.put(hotbar(3), 'iron_sword', 1, 'Edge')

    screen.left(screen.harness.makeSlot('hotbar', 3), true)
    expect(screen.at(worn('offhand'))).toBeUndefined()
    expect(screen.at(main(0))).toEqual(['iron_sword', 1, 'Edge'])

    screen.left(screen.harness.makeSlot('main', 0), true)
    expect(screen.at(hotbar(0))).toEqual(['iron_sword', 1, 'Edge'])
    expect(screen.names.size).toBe(1)
  })

  it('fills a matching stack before an empty slot', async () => {
    const screen = await openScreen('player')
    screen.put(hotbar(0), 'dirt', 10)
    screen.put(main(4), 'dirt', 60)

    screen.left(screen.harness.makeSlot('hotbar', 0), true)

    expect(screen.at(main(4))).toEqual(['dirt', 64, undefined])
    expect(screen.at(main(0))).toEqual(['dirt', 6, undefined])
    expect(screen.at(hotbar(0))).toBeUndefined()
  })
})

describe('number keys over a slot', () => {
  it('exchanges the slot with the hotbar slot of the key', async () => {
    const screen = await openScreen('player')
    screen.put(main(0), 'dirt', 7, 'Soil')
    screen.put(hotbar(4), 'stone', 3)

    screen.hover(screen.harness.makeSlot('main', 0))
    Effect.runSync(screen.harness.runtime.swapHoveredWithHotbar(4))

    expect(screen.at(main(0))).toEqual(['stone', 3, undefined])
    expect(screen.at(hotbar(4))).toEqual(['dirt', 7, 'Soil'])
  })

  it('puts armour on and takes it off', async () => {
    const screen = await openScreen('player')
    screen.put(hotbar(8), 'iron_chestplate')

    screen.hover(screen.harness.makeSlot('armour', 1))
    Effect.runSync(screen.harness.runtime.swapHoveredWithHotbar(8))
    expect(screen.at(worn('chest'))).toEqual(['iron_chestplate', 1, undefined])

    Effect.runSync(screen.harness.runtime.swapHoveredWithHotbar(2))
    expect(screen.at(worn('chest'))).toBeUndefined()
    expect(screen.at(hotbar(2))).toEqual(['iron_chestplate', 1, undefined])
  })

  it('does nothing after the pointer left, with a full hand, or for a wrong item', async () => {
    const screen = await openScreen('player')
    screen.put(hotbar(0), 'dirt', 7)
    const main0 = screen.harness.makeSlot('main', 0)

    screen.hover(main0)
    screen.leave()
    Effect.runSync(screen.harness.runtime.swapHoveredWithHotbar(0))
    expect(screen.at(hotbar(0))).toEqual(['dirt', 7, undefined])

    screen.hover(screen.harness.makeSlot('armour', 0))
    Effect.runSync(screen.harness.runtime.swapHoveredWithHotbar(0))
    expect(screen.at(hotbar(0))).toEqual(['dirt', 7, undefined])

    screen.put(hotbar(1), 'stone', 1)
    screen.left(screen.harness.makeSlot('hotbar', 0))
    screen.hover(main0)
    Effect.runSync(screen.harness.runtime.swapHoveredWithHotbar(1))
    expect(screen.at(hotbar(1))).toEqual(['stone', 1, undefined])
  })

  it('asks the server to equip a helmet into an empty slot', async () => {
    const screen = await openScreen('player')
    screen.put(hotbar(0), 'diamond_helmet')
    screen.harness.state.multiplayer = true

    screen.hover(screen.harness.makeSlot('armour', 0))
    Effect.runSync(screen.harness.runtime.swapHoveredWithHotbar(0))

    expect(screen.harness.calls.sendInventoryCommand.mock.calls).toEqual([[{ _tag: 'equip-item', source: 0, equipmentSlot: 'head' }]])
  })
})

describe('the number keys in multiplayer', () => {
  it('asks the server to exchange two stacks of the same item', async () => {
    const screen = await openScreen('player')
    screen.put(main(0), 'dirt', 10)
    screen.put(hotbar(0), 'dirt', 5)
    screen.harness.state.multiplayer = true

    screen.hover(screen.harness.makeSlot('main', 0))
    Effect.runSync(screen.harness.runtime.swapHoveredWithHotbar(0))

    expect(screen.harness.calls.sendInventoryCommand).toHaveBeenCalledExactlyOnceWith({
      _tag: 'swap-items', source: 9, destination: 0,
    })
  })

  it('exchanges worn armour through a free slot, one settled command at a time', async () => {
    const screen = await openScreen('player')
    screen.put(worn('head'), 'iron_helmet')
    screen.put(hotbar(0), 'diamond_helmet')
    screen.harness.state.multiplayer = true
    const send = screen.harness.calls.sendInventoryCommand
    const { runtime } = screen.harness

    screen.hover(screen.harness.makeSlot('armour', 0))
    Effect.runSync(runtime.swapHoveredWithHotbar(0))
    expect(send.mock.calls).toEqual([[{ _tag: 'unequip-item', equipmentSlot: 'head', destination: 1 }]])
    expect(screen.harness.elements.body.getAttribute('data-equipment-action')).toBe('pending')

    runtime.slotCommandSettled('facility', true)
    expect(send).toHaveBeenCalledTimes(1)

    screen.clear(worn('head'))
    screen.put(hotbar(1), 'iron_helmet')
    runtime.slotCommandSettled('inventory', true)
    expect(send).toHaveBeenLastCalledWith({ _tag: 'equip-item', source: 0, equipmentSlot: 'head' })

    screen.clear(hotbar(0))
    screen.put(worn('head'), 'diamond_helmet')
    runtime.slotCommandSettled('inventory', true)
    expect(send).toHaveBeenLastCalledWith({ _tag: 'swap-items', source: 1, destination: 0 })

    runtime.slotCommandSettled('inventory', true)
    expect(send).toHaveBeenCalledTimes(3)
  })

  it('leaves worn armour alone for an item that does not fit or with no free slot', async () => {
    const screen = await openScreen('player')
    screen.put(worn('head'), 'iron_helmet')
    screen.put(hotbar(0), 'dirt')
    screen.harness.state.multiplayer = true
    screen.hover(screen.harness.makeSlot('armour', 0))
    Effect.runSync(screen.harness.runtime.swapHoveredWithHotbar(0))
    expect(screen.harness.elements.body.getAttribute('data-equipment-action')).toBe('rejected:Item cannot be equipped in head')

    for (let slotIndex = 1; slotIndex < 36; slotIndex += 1) screen.put({ _tag: 'Inventory', slotIndex }, 'dirt', 64)
    screen.put(hotbar(0), 'diamond_helmet')
    Effect.runSync(screen.harness.runtime.swapHoveredWithHotbar(0))
    expect(screen.harness.elements.body.getAttribute('data-equipment-action')).toBe('rejected:Inventory is full')
    expect(screen.harness.calls.sendInventoryCommand).not.toHaveBeenCalled()
  })

  it('exchanges a chest stack through a free slot', async () => {
    const screen = await openScreen('chest')
    screen.putInChest(3, 'stone', 12)
    screen.put(hotbar(0), 'dirt', 5)
    screen.harness.state.multiplayer = true
    const { sendFacilityCommand, sendInventoryCommand } = screen.harness.calls
    const { runtime } = screen.harness

    screen.hover(screen.harness.makeChestSlot('chest', 3))
    Effect.runSync(runtime.swapHoveredWithHotbar(0))
    expect(sendFacilityCommand.mock.calls).toEqual([[{
      _tag: 'ContainerCommand',
      containerId: CHEST,
      action: {
        _tag: 'move-item',
        source: { _tag: 'container-slot', slot: 3 },
        destination: { _tag: 'player-slot', slot: 1 },
        count: 12,
      },
    }]])

    screen.put(hotbar(1), 'stone', 12)
    runtime.slotCommandSettled('facility', true)
    expect(sendFacilityCommand).toHaveBeenLastCalledWith({
      _tag: 'ContainerCommand',
      containerId: CHEST,
      action: {
        _tag: 'move-item',
        source: { _tag: 'player-slot', slot: 0 },
        destination: { _tag: 'container-slot', slot: 3 },
        count: 5,
      },
    })

    sendInventoryCommand.mockReturnValueOnce(false)
    runtime.slotCommandSettled('facility', true)
    runtime.slotCommandSettled('inventory', false)
    expect(sendInventoryCommand.mock.calls).toEqual(Array.from({ length: 2 }, () => [{ _tag: 'swap-items', source: 1, destination: 0 }]))
  })

  it.each(['named', 'enchanted'])('leaves a chest stack alone for a %s item in multiplayer', async (kind) => {
    const screen = await openScreen('chest')
    const sword = Result.getOrThrow(itemStack('diamond_sword', StackCount(1)))
    screen.putInChest(3, 'stone', 12)
    screen.put(hotbar(0), 'diamond_sword', 1, kind === 'named' ? 'Edge' : undefined)
    if (kind === 'enchanted') {
      Effect.runSync(screen.inventory.restoreStorage(withContentAt(Effect.runSync(screen.inventory.storageSnapshot), hotbar(0), {
        stack: withEnchantments(sword, [{ id: 'sharpness', level: EnchantmentLevel(1) }]),
        name: undefined,
      })))
    }
    screen.harness.state.multiplayer = true

    screen.hover(screen.harness.makeChestSlot('chest', 3))
    Effect.runSync(screen.harness.runtime.swapHoveredWithHotbar(0))

    expect(screen.harness.calls.sendFacilityCommand).not.toHaveBeenCalled()
  })
})

describe('the drop key over a slot', () => {
  it('takes one item or the whole stack with its name', async () => {
    const screen = await openScreen('player')
    screen.put(main(0), 'dirt', 7, 'Soil')
    screen.hover(screen.harness.makeSlot('main', 0))

    expect(Effect.runSync(screen.harness.runtime.takeHoveredItem('one'))).toMatchObject({ stack: { item: 'dirt', count: 1 }, name: 'Soil' })
    expect(screen.at(main(0))).toEqual(['dirt', 6, 'Soil'])
    expect(Effect.runSync(screen.harness.runtime.takeHoveredItem('stack'))).toMatchObject({ stack: { item: 'dirt', count: 6 }, name: 'Soil' })
    expect(screen.at(main(0))).toBeUndefined()
    expect(screen.names.size).toBe(0)
    expect(Effect.runSync(screen.harness.runtime.takeHoveredItem('one'))).toBeUndefined()
  })

  it('takes a worn item with its durability', async () => {
    const screen = await openScreen('player')
    screen.put(worn('head'), 'iron_helmet')
    screen.hover(screen.harness.makeSlot('armour', 0))

    expect(Effect.runSync(screen.harness.runtime.takeHoveredItem('one'))).toMatchObject({
      stack: { item: 'iron_helmet', count: 1, durability: durabilityForItem('iron_helmet') },
    })
    expect(screen.at(worn('head'))).toBeUndefined()
  })

  it('takes an item from a chest, but not while a stack is selected', async () => {
    const screen = await openScreen('chest')
    screen.putInChest(3, 'dirt', 5, 'Soil')
    const slot = screen.harness.makeChestSlot('chest', 3)
    screen.hover(slot)

    expect(Effect.runSync(screen.harness.runtime.takeHoveredItem('one'))).toMatchObject({ stack: { item: 'dirt', count: 1 }, name: 'Soil' })
    expect(screen.inChest(3)).toEqual(['dirt', 4, 'Soil'])

    screen.left(slot)
    expect(Effect.runSync(screen.harness.runtime.takeHoveredItem('one'))).toBeUndefined()
    expect(screen.inChest(3)).toEqual(['dirt', 4, 'Soil'])
  })

  it.each([['one', 1], ['stack', 7]] as const)('asks the server to drop %s from an inventory slot', async (request, count) => {
    const screen = await openScreen('player')
    screen.put(main(0), 'dirt', 7)
    screen.hover(screen.harness.makeSlot('main', 0))
    screen.harness.state.multiplayer = true

    expect(Effect.runSync(screen.harness.runtime.takeHoveredItem(request))).toBeUndefined()
    expect(screen.at(main(0))).toEqual(['dirt', 7, undefined])
    expect(screen.harness.calls.sendInventoryCommand).toHaveBeenCalledExactlyOnceWith({
      _tag: 'drop-item', source: 9, destination: 'world', count,
    })
  })

  it('drops worn armour and chest items through a free slot in multiplayer', async () => {
    const player = await openScreen('player')
    player.put(worn('head'), 'iron_helmet')
    player.hover(player.harness.makeSlot('armour', 0))
    player.harness.state.multiplayer = true
    Effect.runSync(player.harness.runtime.takeHoveredItem('one'))
    player.put(hotbar(0), 'iron_helmet')
    player.harness.runtime.slotCommandSettled('inventory', true)
    expect(player.harness.calls.sendInventoryCommand.mock.calls).toEqual([
      [{ _tag: 'unequip-item', equipmentSlot: 'head', destination: 0 }],
      [{ _tag: 'drop-item', source: 0, destination: 'world', count: 1 }],
    ])

    const chest = await openScreen('chest')
    chest.putInChest(3, 'dirt', 5)
    chest.hover(chest.harness.makeChestSlot('chest', 3))
    chest.harness.state.multiplayer = true
    Effect.runSync(chest.harness.runtime.takeHoveredItem('stack'))
    expect(chest.harness.calls.sendInventoryCommand).not.toHaveBeenCalled()
    chest.put(hotbar(0), 'dirt', 5)
    chest.harness.runtime.slotCommandSettled('facility', true)
    expect(chest.harness.calls.sendFacilityCommand).toHaveBeenCalledTimes(1)
    expect(chest.harness.calls.sendInventoryCommand).toHaveBeenCalledExactlyOnceWith({
      _tag: 'drop-item', source: 0, destination: 'world', count: 5,
    })
  })

  it('takes nothing after the screen closed', async () => {
    const screen = await openScreen('player')
    screen.put(hotbar(0), 'dirt', 7)
    screen.hover(screen.harness.makeSlot('hotbar', 0))
    screen.harness.runtime.setInventoryOpen(false)
    screen.harness.runtime.setInventoryOpen(true, 'player')
    expect(Effect.runSync(screen.harness.runtime.takeHoveredItem('one'))).toBeUndefined()
    expect(screen.at(hotbar(0))).toEqual(['dirt', 7, undefined])
  })
})

describe('chest screen', () => {
  it('does not send a chest command for a drag in multiplayer', async () => {
    const screen = await openScreen('chest')
    screen.put(hotbar(0), 'dirt', 5)
    screen.harness.state.multiplayer = true
    screen.drag(screen.harness.makeChestSlot('player', 0), screen.harness.makeChestSlot('chest', 2))
    expect(screen.harness.calls.sendFacilityCommand).not.toHaveBeenCalled()
    expect(screen.harness.state.selectedChest).toBeUndefined()
    expect(screen.at(hotbar(0))).toEqual(['dirt', 5, undefined])
  })

  it('still sends a chest command for two clicks in multiplayer', async () => {
    const screen = await openScreen('chest')
    screen.put(hotbar(0), 'dirt', 5)
    screen.harness.state.multiplayer = true
    screen.left(screen.harness.makeChestSlot('player', 0))
    screen.left(screen.harness.makeChestSlot('chest', 2))
    expect(screen.harness.calls.sendFacilityCommand).toHaveBeenCalledExactlyOnceWith({
      _tag: 'ContainerCommand', containerId: 'chest-42',
      action: { _tag: 'move-item', source: { _tag: 'player-slot', slot: 0 }, destination: { _tag: 'container-slot', slot: 2 }, count: 5 },
    })
  })
  it('drags a stack from the player to the chest', async () => {
    const screen = await openScreen('chest')
    screen.put(hotbar(0), 'dirt', 5)
    screen.drag(screen.harness.makeChestSlot('player', 0), screen.harness.makeChestSlot('chest', 2))
    expect(screen.at(hotbar(0))).toBeUndefined()
    expect(screen.inChest(2)).toEqual(['dirt', 5, undefined])
  })
  it('places one item for each right click and keeps the rest selected', async () => {
    const screen = await openScreen('chest')
    screen.put(hotbar(0), 'dirt', 5)
    const source = screen.harness.makeChestSlot('player', 0)

    screen.left(source)
    expect(screen.right(screen.harness.makeChestSlot('chest', 2)).defaultPrevented).toBe(true)

    expect(screen.inChest(2)).toEqual(['dirt', 1, undefined])
    expect(screen.at(hotbar(0))).toEqual(['dirt', 4, undefined])
    expect(screen.harness.state.selectedChest).toEqual({ region: 'player', slot: 0 })

    screen.left(source)
    expect(screen.harness.state.selectedChest).toBeUndefined()
    expect(screen.at(hotbar(0))).toEqual(['dirt', 4, undefined])
  })

  it('selects the larger half with a right click', async () => {
    const screen = await openScreen('chest')
    screen.putInChest(0, 'dirt', 5)

    screen.right(screen.harness.makeChestSlot('chest', 0))
    screen.left(screen.harness.makeChestSlot('player', 9))

    expect(screen.inChest(0)).toEqual(['dirt', 2, undefined])
    expect(screen.at(main(0))).toEqual(['dirt', 3, undefined])
    expect(screen.harness.state.selectedChest).toBeUndefined()
  })

  it('sends a Shift-clicked stack to the first chest slot', async () => {
    const screen = await openScreen('chest')
    screen.put(main(0), 'dirt', 20, 'Soil')

    screen.left(screen.harness.makeChestSlot('player', 9), true)

    expect(screen.inChest(0)).toEqual(['dirt', 20, 'Soil'])
    expect(screen.at(main(0))).toBeUndefined()
    expect(screen.names.size).toBe(1)
  })

  it('sends a Shift-clicked chest stack to matching stacks, then to the last hotbar slot', async () => {
    const screen = await openScreen('chest')
    screen.putInChest(0, 'dirt', 20)
    screen.put(main(3), 'dirt', 60)

    screen.left(screen.harness.makeChestSlot('chest', 0), true)

    expect(screen.at(main(3))).toEqual(['dirt', 64, undefined])
    expect(screen.at(hotbar(8))).toEqual(['dirt', 16, undefined])
    expect(screen.inChest(0)).toBeUndefined()
  })

  it('moves a whole stack to several slots with a Shift-click in multiplayer', async () => {
    const screen = await openScreen('chest')
    screen.putInChest(4, 'dirt', 60)
    screen.put(hotbar(0), 'dirt', 20)
    screen.harness.state.multiplayer = true
    const { sendFacilityCommand } = screen.harness.calls
    const sent = (): ReadonlyArray<unknown> => sendFacilityCommand.mock.calls.map(([{ action }]) => [action.destination.slot, action.count])

    screen.left(screen.harness.makeChestSlot('player', 0), true)
    expect(sent()).toEqual([[4, 4]])
    screen.harness.runtime.slotCommandSettled('facility', true)
    expect(sent()).toEqual([[4, 4], [0, 16]])
    screen.harness.runtime.slotCommandSettled('facility', true)
    expect(sent()).toHaveLength(2)

    screen.left(screen.harness.makeChestSlot('player', 0), true)
    screen.harness.runtime.slotCommandSettled('facility', false)
    screen.harness.runtime.slotCommandSettled('facility', true)
    expect(sent()).toHaveLength(3)
  })

  it('moves a whole stack inside the inventory with a Shift-click in multiplayer', async () => {
    const screen = await openScreen('player')
    screen.put(main(2), 'dirt', 60)
    screen.put(hotbar(0), 'dirt', 20)
    screen.harness.state.multiplayer = true

    screen.left(screen.harness.makeSlot('hotbar', 0), true)
    screen.harness.runtime.slotCommandSettled('inventory', true)

    expect(screen.harness.calls.sendInventoryCommand.mock.calls).toEqual([
      [{ _tag: 'move-item', source: 0, destination: 11, count: 4 }],
      [{ _tag: 'move-item', source: 0, destination: 9, count: 16 }],
    ])
  })

  it('sends one command for a Shift-click in multiplayer', async () => {
    const screen = await openScreen('chest')
    screen.put(hotbar(0), 'dirt', 20)
    screen.harness.state.multiplayer = true

    screen.left(screen.harness.makeChestSlot('player', 0), true)

    expect(screen.harness.calls.sendFacilityCommand).toHaveBeenCalledExactlyOnceWith({
      _tag: 'ContainerCommand',
      containerId: CHEST,
      action: {
        _tag: 'move-item',
        source: { _tag: 'player-slot', slot: 0 },
        destination: { _tag: 'container-slot', slot: 0 },
        count: 20,
      },
    })
  })

  it('exchanges a chest slot with the hotbar slot of a number key', async () => {
    const screen = await openScreen('chest')
    screen.putInChest(0, 'dirt', 20, 'Soil')
    screen.put(hotbar(1), 'stone', 4, 'Rock')
    screen.hover(screen.harness.makeChestSlot('chest', 0))

    Effect.runSync(screen.harness.runtime.swapHoveredWithHotbar(1))
    expect(screen.inChest(0)).toEqual(['stone', 4, 'Rock'])
    expect(screen.at(hotbar(1))).toEqual(['dirt', 20, 'Soil'])

    Effect.runSync(screen.harness.runtime.swapHoveredWithHotbar(5))
    expect(screen.inChest(0)).toBeUndefined()
    expect(screen.at(hotbar(5))).toEqual(['stone', 4, 'Rock'])

    Effect.runSync(screen.harness.runtime.swapHoveredWithHotbar(5))
    expect(screen.inChest(0)).toEqual(['stone', 4, 'Rock'])
  })

  it('keeps a shulker box out of a shulker box', async () => {
    const screen = await openScreen('chest', 'shulker_box')
    screen.putInChest(0, 'dirt', 20)
    screen.put(hotbar(1), 'shulker_box')
    screen.hover(screen.harness.makeChestSlot('chest', 0))

    Effect.runSync(screen.harness.runtime.swapHoveredWithHotbar(1))

    expect(screen.inChest(0)).toEqual(['dirt', 20, undefined])
    expect(screen.at(hotbar(1))).toEqual(['shulker_box', 1, undefined])
  })
})
