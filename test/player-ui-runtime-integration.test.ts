import { afterEach, describe, expect, it, vi } from 'vitest'
import { Deferred, Effect, Fiber, Option, Result, Schema } from 'effect'
import {
  blockIdOf,
  EnchantmentLevel,
  EntityHealthPoints,
  PositionAxis,
  propertyOfBlockId,
  VANILLA_CRAFTING_RECIPES,
  WorldId,
  WorldWriteConflict,
} from '@nerima-games/mc-kernel'
import {
  advanceFurnace,
  emptyFurnaceState,
  itemStack,
  makeWorldCommitCoordinator,
  PlayerServiceSnapshotSchema,
  type InventoryServiceApi,
  type StorageLocation,
} from '@nerima-games/mc-sim'
import { advanceTouchLook, TOUCH_LOOK_CONTROLLER_IDLE } from '../apps/web/touch-input'
import {
  createPlayerUiRuntimeHarness,
  FakeElement,
  type PlayerUiRuntimeHarness,
} from './helpers/player-ui-runtime-harness'
import type { PlayerUiRuntimeContext } from '../apps/web/player-ui-runtime'
import {
  GAMEPLAY_ENTITIES_OWNER_ID,
  GAMEPLAY_PLAYER_OWNER_ID,
  GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
  GAMEPLAY_VITALS_OWNER_ID,
  applyStatusEffect,
  emptyStatusEffectState,
  gameplayOwnerRegistrations,
  makeInMemoryVitals,
  makeInMemoryWorld,
  type Damage,
  type MobBehaviour,
  type StatusEffectApplication,
  type ValidatedStatusEffectState,
  ValidatedStatusEffectStateSchema,
} from '@nerima-games/mx-gameplay'
import { enchantmentsOf, withEnchantments } from '../apps/web/enchanted-item-state'
import { makeOwnerBackedWorld } from '../apps/web/owner-backed-services'

afterEach(() => vi.unstubAllGlobals())

describe('H4b player UI runtime input paths', () => {
  // An error screen and a lost graphics context hold the game from DOM events.
  it('syncs the touch controls while a frame holds the world commit permit', async () => {
    const coordinator = await Effect.runPromise(makeWorldCommitCoordinator({
      world: WorldId('touch-controls-hold-test'),
      owners: gameplayOwnerRegistrations(),
    }))
    const view = await Effect.runPromise(makeOwnerBackedWorld({
      coordinator,
      world: await Effect.runPromise(makeInMemoryWorld<MobBehaviour>()),
      ownerIds: {
        player: GAMEPLAY_PLAYER_OWNER_ID,
        playerStorage: GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
        vitals: GAMEPLAY_VITALS_OWNER_ID,
        entities: GAMEPLAY_ENTITIES_OWNER_ID,
      },
    }))
    // The two health readers as main.ts wires them.
    const harness = createPlayerUiRuntimeHarness({
      getPlayerHealthPoints: () => Effect.runSync(view.vitals.view).healthPoints,
      getSyncedPlayerHealthPoints: () => Effect.runSync(view.syncedVitals).healthPoints,
    })
    const reached = Effect.runSync(Deferred.make<void>())
    const resume = Effect.runSync(Deferred.make<void>())
    const held = Effect.runFork(coordinator.commitFromSnapshot(
      GAMEPLAY_PLAYER_OWNER_ID,
      PlayerServiceSnapshotSchema,
      () => Effect.andThen(
        Deferred.succeed(reached, undefined),
        Effect.andThen(Deferred.await(resume), Effect.fail('released')),
      ),
    ))
    await Effect.runPromise(Deferred.await(reached))

    expect(() => harness.runtime.syncTouchControls()).not.toThrow()

    Effect.runSync(Deferred.succeed(resume, undefined))
    await Effect.runPromise(Fiber.await(held))
  })

  it('clears active touch look and held input when the window loses focus', () => {
    const harness = createPlayerUiRuntimeHarness()
    const started = advanceTouchLook(TOUCH_LOOK_CONTROLLER_IDLE, 'start', { identifier: 7, clientX: 100, clientY: 80 })
    const moved = advanceTouchLook(started, 'move', { identifier: 7, clientX: 112, clientY: 75 })
    harness.context.touchLookState.set(moved)
    expect(harness.context.touchLookState.get().pending).toStrictEqual({ positionX: 12, positionY: -5 })

    harness.runtime.resetTouchInput('blur')

    expect(harness.context.touchLookState.get()).toEqual(TOUCH_LOOK_CONTROLLER_IDLE)
    expect(harness.context.resetPrimaryAttackGesture).toHaveBeenCalledOnce()
    expect(harness.context.clearHeldInput).toHaveBeenCalledOnce()
  })

  it('opens and closes the player inventory through the main-owned state callbacks', () => {
    const harness = createPlayerUiRuntimeHarness()

    harness.runtime.setInventoryOpen(true, 'player')

    expect(harness.state.inventoryOpen).toBe(true)
    expect(harness.state.inventoryMode).toBe('player')
    expect(harness.elements.inventoryParent.hidden).toBe(false)
    expect(harness.elements.inventoryParent.getAttribute('aria-hidden')).toBe('false')
    expect(harness.elements.inventoryParent.getAttribute('aria-label')).toBe('Player inventory')
    expect(harness.elements.body.getAttribute('data-inventory-open')).toBe('true')

    harness.runtime.setInventoryOpen(false)

    expect(harness.state.inventoryOpen).toBe(false)
    expect(harness.elements.inventoryParent.hidden).toBe(true)
    expect(harness.elements.inventoryParent.getAttribute('aria-hidden')).toBe('true')
    expect(harness.elements.body.getAttribute('data-inventory-open')).toBe('false')
    expect(harness.views.inventoryView.render).toHaveBeenCalledTimes(2)
  })

  it('shows the recipes of the session in the inventory and at the crafting table', () => {
    const recipes = VANILLA_CRAFTING_RECIPES.slice(0, 1)
    const harness = createPlayerUiRuntimeHarness({ recipeTable: recipes })

    harness.runtime.setInventoryOpen(true, 'player')
    expect(harness.views.inventoryView.render).toHaveBeenLastCalledWith(expect.objectContaining({ recipes }), expect.anything())

    harness.runtime.setInventoryOpen(true, 'craftingTable')
    expect(harness.views.craftingTableView.render).toHaveBeenLastCalledWith(
      expect.objectContaining({ recipes: { craftable: [], uncraftable: [expect.objectContaining({ recipe: recipes[0] })] } }),
      expect.anything(),
    )
  })

  it('moves a fixed stack between slots from click input and emits the inventory command', () => {
    const harness = createPlayerUiRuntimeHarness()
    harness.addPlayerStack(0, 'iron_ingot', 2)
    harness.runtime.installInventoryListeners()
    harness.runtime.setInventoryOpen(true, 'player')
    const source = harness.makeSlot('hotbar', 0)
    const destination = harness.makeSlot('main', 0)

    harness.elements.inventoryParent.dispatch('click', source)

    expect(harness.state.multiplayerInventorySelection).toEqual({ source: 0, remaining: 2, mode: 'all' })
    expect(harness.elements.body.getAttribute('data-equipment-action')).toBe('selecting')
    expect(harness.calls.sendInventoryCommand).not.toHaveBeenCalled()

    harness.elements.inventoryParent.dispatch('click', destination)

    expect(harness.calls.sendInventoryCommand).toHaveBeenCalledExactlyOnceWith({
      _tag: 'move-item',
      source: 0,
      destination: 9,
      count: 2,
    })
    expect(harness.state.multiplayerInventorySelection).toBeNull()
    expect(harness.elements.body.getAttribute('data-equipment-action')).toBe('pending')
  })

  it('routes a shift-click on an armour stack to an equip command', () => {
    const harness = createPlayerUiRuntimeHarness()
    harness.addPlayerStack(0, 'iron_helmet', 1)
    harness.runtime.installInventoryListeners()
    harness.runtime.setInventoryOpen(true, 'player')
    const helmet = harness.makeSlot('hotbar', 0)

    harness.elements.inventoryParent.dispatch('click', helmet, { shiftKey: true })

    expect(harness.calls.sendInventoryCommand).toHaveBeenCalledExactlyOnceWith({
      _tag: 'equip-item',
      source: 0,
      equipmentSlot: 'head',
    })
    expect(harness.elements.body.getAttribute('data-equipment-action')).toBe('pending')
  })

  it('moves a selected chest stack to the player inventory through the facility command', () => {
    const harness = createPlayerUiRuntimeHarness()
    harness.state.activeChestContainer = { kind: 'chest', slots: [Result.getOrThrow(itemStack('diamond', 2))] }
    harness.runtime.installInventoryListeners()
    harness.runtime.setInventoryOpen(true, 'chest')
    const chestSlot = harness.makeChestSlot('chest', 0)
    const playerSlot = harness.makeChestSlot('player', 0)

    harness.elements.inventoryParent.dispatch('click', chestSlot)

    expect(harness.state.selectedChest).toEqual({ region: 'chest', slot: 0 })
    expect(harness.state.chestStatus).toBe('Selected ダイヤモンド')

    harness.elements.inventoryParent.dispatch('click', playerSlot)

    expect(harness.calls.sendFacilityCommand).toHaveBeenCalledExactlyOnceWith({
      _tag: 'ContainerCommand',
      containerId: 'chest-42',
      action: {
        _tag: 'move-item',
        source: { _tag: 'container-slot', slot: 0 },
        destination: { _tag: 'player-slot', slot: 0 },
        count: 2,
      },
    })
    expect(harness.state.selectedChest).toBeUndefined()
    expect(harness.state.chestStatus).toBe('Move pending server approval')
    expect(harness.elements.body.getAttribute('data-inventory-open')).toBe('true')
  })

  it('closes a chest through the facility command and clears its main-owned state', () => {
    const harness = createPlayerUiRuntimeHarness()
    harness.runtime.installInventoryListeners()
    harness.runtime.setInventoryOpen(true, 'chest')

    harness.runtime.setInventoryOpen(false)

    expect(harness.calls.sendFacilityCommand).toHaveBeenCalledExactlyOnceWith({
      _tag: 'ContainerCommand',
      containerId: 'chest-42',
      action: { _tag: 'close' },
    })
    expect(harness.state.inventoryOpen).toBe(false)
    expect(harness.state.activeChestId).toBeUndefined()
    expect(harness.elements.inventoryParent.hidden).toBe(true)
    expect(harness.elements.body.getAttribute('data-inventory-open')).toBe('false')
  })

  it('sends furnace input, fuel, and output transfers from their corresponding slots', () => {
    const harness = createPlayerUiRuntimeHarness()
    harness.state.activeFurnaceKey = 'furnace-42'
    harness.state.furnaceState = {
      ...Result.getOrThrow(emptyFurnaceState()),
      output: Result.getOrThrow(itemStack('iron_ingot', 2)),
    }
    harness.addPlayerStack(0, 'raw_iron', 2)
    harness.runtime.installInventoryListeners()
    harness.runtime.setInventoryOpen(true, 'furnace')

    harness.elements.inventoryParent.dispatch('click', harness.makeFurnaceSlot('input'))
    harness.addPlayerStack(0, 'coal', 2)
    harness.elements.inventoryParent.dispatch('click', harness.makeFurnaceSlot('fuel'))
    harness.elements.inventoryParent.dispatch('click', harness.makeFurnaceSlot('output'))

    expect(harness.calls.sendFacilityCommand.mock.calls).toEqual([
      [{
        _tag: 'FurnaceCommand',
        furnaceId: 'furnace-42',
        action: {
          _tag: 'move-item',
          source: { _tag: 'player-slot', slot: 0 },
          destination: { _tag: 'furnace-slot', slot: 'input' },
          count: 1,
        },
      }],
      [{
        _tag: 'FurnaceCommand',
        furnaceId: 'furnace-42',
        action: {
          _tag: 'move-item',
          source: { _tag: 'player-slot', slot: 0 },
          destination: { _tag: 'furnace-slot', slot: 'fuel' },
          count: 1,
        },
      }],
      [{
        _tag: 'FurnaceCommand',
        furnaceId: 'furnace-42',
        action: {
          _tag: 'take-output',
          source: { _tag: 'furnace-slot', slot: 'output' },
          destination: { _tag: 'player-slot', slot: 0 },
          count: 2,
        },
      }],
    ])
    expect(harness.state.inventoryMode).toBe('furnace')
    expect(harness.elements.body.getAttribute('data-inventory-open')).toBe('true')
  })

  it('reports a failed furnace output transfer and keeps the furnace output', () => {
    const rejected = Result.getFailure(PositionAxis.result(Number.NaN))
    if (Option.isNone(rejected)) throw new Error('PositionAxis accepted NaN')
    const harness = createPlayerUiRuntimeHarness({ addInventoryItem: () => Effect.fail(rejected.value) })
    harness.state.multiplayer = false
    harness.state.activeFurnaceKey = 'furnace-42'
    const furnace = {
      ...Result.getOrThrow(emptyFurnaceState()),
      output: Result.getOrThrow(itemStack('iron_ingot', 2)),
    }
    harness.state.furnaceState = furnace
    harness.runtime.installInventoryListeners()
    harness.runtime.setInventoryOpen(true, 'furnace')

    harness.elements.inventoryParent.dispatch('click', harness.makeFurnaceSlot('output'))

    expect(harness.state.furnaceStatus).toBe('BrandError')
    expect(harness.state.furnaceState).toBe(furnace)
  })

  it('reports a failed furnace input removal and keeps the furnace input empty', () => {
    const rejected = Result.getFailure(PositionAxis.result(Number.NaN))
    if (Option.isNone(rejected)) throw new Error('PositionAxis accepted NaN')
    const harness = createPlayerUiRuntimeHarness({ removeInventoryAt: () => Effect.fail(rejected.value) })
    harness.state.multiplayer = false
    harness.state.activeFurnaceKey = 'furnace-42'
    const furnace = Result.getOrThrow(emptyFurnaceState())
    harness.state.furnaceState = furnace
    harness.addPlayerStack(0, 'raw_iron', 2)
    harness.runtime.installInventoryListeners()
    harness.runtime.setInventoryOpen(true, 'furnace')

    harness.elements.inventoryParent.dispatch('click', harness.makeFurnaceSlot('input'))

    expect(harness.state.furnaceStatus).toBe('BrandError')
    expect(harness.state.furnaceState).toBe(furnace)
  })

  it.each([
    ['beef', 'cooked_beef'],
    ['porkchop', 'cooked_porkchop'],
    ['mutton', 'cooked_mutton'],
    ['chicken', 'cooked_chicken'],
  ] as const)('cooks %s inserted through the furnace slots', (raw, cooked) => {
    const harness = createPlayerUiRuntimeHarness({
      removeInventoryAt: () => Effect.succeed({ _tag: 'Removed', removed: 1 }),
    })
    harness.state.multiplayer = false
    harness.state.activeFurnaceKey = 'furnace-42'
    harness.state.furnaceState = Result.getOrThrow(emptyFurnaceState())
    harness.runtime.installInventoryListeners()
    harness.runtime.setInventoryOpen(true, 'furnace')

    harness.addPlayerStack(0, raw, 1)
    harness.elements.inventoryParent.dispatch('click', harness.makeFurnaceSlot('input'))
    harness.addPlayerStack(0, 'charcoal', 1)
    harness.elements.inventoryParent.dispatch('click', harness.makeFurnaceSlot('fuel'))

    const loaded = harness.state.furnaceState
    if (loaded === undefined) throw new Error('furnace state was cleared')
    const advanced = Result.getOrThrow(advanceFurnace(loaded, 10))
    expect(advanced.state.output).toEqual(Result.getOrThrow(itemStack(cooked, 1)))
  })

  it('keeps the enchantments of a bow put into the fuel slot', () => {
    const harness = createPlayerUiRuntimeHarness({
      removeInventoryAt: () => Effect.succeed({ _tag: 'Removed', removed: 1 }),
    })
    const enchantments = [{ id: 'power' as const, level: EnchantmentLevel(3) }]
    const bow = withEnchantments(Result.getOrThrow(itemStack('bow', 1)), enchantments)
    harness.state.multiplayer = false
    harness.state.activeFurnaceKey = 'furnace-42'
    harness.state.furnaceState = Result.getOrThrow(emptyFurnaceState())
    harness.state.storage = {
      ...harness.state.storage,
      inventory: { slots: harness.state.storage.inventory.slots.map((stack, slot) => slot === 0 ? bow : stack) },
    }
    harness.runtime.installInventoryListeners()
    harness.runtime.setInventoryOpen(true, 'furnace')

    harness.elements.inventoryParent.dispatch('click', harness.makeFurnaceSlot('fuel'))

    const fuel = harness.state.furnaceState?.fuel
    expect(fuel).toMatchObject({ item: 'bow', count: 1 })
    expect(enchantmentsOf(fuel)).toEqual(enchantments)
  })

  it('rejects an unsupported furnace fuel item', () => {
    const removeInventoryAt = vi.fn(() => Effect.succeed({ _tag: 'Removed', removed: 1 } as const))
    const harness = createPlayerUiRuntimeHarness({ removeInventoryAt })
    harness.state.multiplayer = false
    harness.state.activeFurnaceKey = 'furnace-42'
    const furnace = Result.getOrThrow(emptyFurnaceState())
    harness.state.furnaceState = furnace
    harness.addPlayerStack(0, 'beef', 1)
    harness.runtime.installInventoryListeners()
    harness.runtime.setInventoryOpen(true, 'furnace')

    harness.elements.inventoryParent.dispatch('click', harness.makeFurnaceSlot('fuel'))

    expect(harness.state.furnaceStatus).toBe('Item is not a fuel')
    expect(harness.state.furnaceState).toBe(furnace)
    expect(removeInventoryAt).not.toHaveBeenCalled()
  })

  it.each([
    ['click', false], ['click', true], ['Enter', false], ['Enter', true], [' ', false], [' ', true],
  ] as const)('rejects non-smeltable %s input with a named stack: %s', (gesture, named) => {
    vi.stubGlobal('HTMLElement', FakeElement)
    const removeInventoryAt = vi.fn(() => Effect.succeed({ _tag: 'Removed', removed: 1 } as const))
    const harness = createPlayerUiRuntimeHarness({ removeInventoryAt })
    harness.state.multiplayer = false
    harness.state.activeFurnaceKey = 'furnace-42'
    const furnace = Result.getOrThrow(emptyFurnaceState())
    harness.state.furnaceState = furnace
    harness.addPlayerStack(0, 'dirt', 2)
    if (named) harness.context.customNames.set('0', 'Soil')
    harness.runtime.installInventoryListeners()
    harness.runtime.setInventoryOpen(true, 'furnace')
    const slot = harness.makeFurnaceSlot('input')
    if (gesture === 'click') harness.elements.inventoryParent.dispatch('click', slot)
    else harness.elements.inventoryParent.dispatch('keydown', slot, { key: gesture })
    expect(harness.state.furnaceStatus).toBe('Item cannot be smelted')
    expect(harness.state.furnaceState).toBe(furnace)
    expect(removeInventoryAt).not.toHaveBeenCalled()
    expect(Effect.runSync(harness.context.inventoryService.snapshot).slots[0]).toMatchObject({ item: 'dirt', count: 2 })
    expect(harness.context.customNames.get('0')).toBe(named ? 'Soil' : undefined)
  })

  it('reports a failed anvil experience spend and leaves the item name unchanged', () => {
    const rejected = Result.getFailure(PositionAxis.result(Number.NaN))
    if (Option.isNone(rejected)) throw new Error('PositionAxis accepted NaN')
    const restoreExperience = vi.fn(() => Result.fail(rejected.value))
    const harness = createPlayerUiRuntimeHarness({
      getTotalExperience: () => 1000,
      getAnvilName: () => 'Fixture Sword',
      restoreVitalsAtExperience: restoreExperience,
    })
    harness.state.multiplayer = false
    harness.addPlayerStack(0, 'iron_sword', 1)
    harness.runtime.installInventoryListeners()
    harness.runtime.setInventoryOpen(true, 'anvil')
    harness.elements.inventoryParent.dispatch('click', harness.makeSlot('hotbar', 0), { shiftKey: true })
    const before = harness.runtime.snapshotWorkstationItems()
    expect(before).toMatchObject([{ name: null, stack: { item: 'iron_sword', count: 1 } }])
    vi.mocked(harness.context.markSessionDirty).mockClear()
    const output = new FakeElement()
    output.setAttribute('data-operation-target', 'output')
    harness.elements.inventoryParent.append(output)

    harness.elements.inventoryParent.dispatch('click', output)

    expect(restoreExperience).toHaveBeenCalledOnce()
    expect(harness.context.setAnvilStatus).toHaveBeenLastCalledWith('BrandError')
    expect(harness.runtime.snapshotWorkstationItems()).toEqual(before)
    expect(harness.runtime.inventoryInteraction.state().inventoryCarried).toBeUndefined()
    expect(harness.context.customNames.has('0')).toBe(false)
    expect(harness.context.markSessionDirty).not.toHaveBeenCalled()
  })

  it('opens the crafting table and routes output activation to the crafting request', () => {
    const harness = createPlayerUiRuntimeHarness()
    harness.addPlayerStack(0, 'oak_planks', 4)
    harness.runtime.installInventoryListeners()
    harness.runtime.setInventoryOpen(true, 'craftingTable')
    const output = harness.makeCraftingOutput()

    harness.elements.inventoryParent.dispatch('click', output)

    expect(harness.state.inventoryOpen).toBe(true)
    expect(harness.state.inventoryMode).toBe('craftingTable')
    expect(harness.elements.inventoryParent.getAttribute('aria-label')).toBe('Crafting')
    expect(harness.elements.body.getAttribute('data-inventory-open')).toBe('true')
    expect(harness.calls.requestCrafting).toHaveBeenCalledOnce()
  })

  it('clears a rejected right-click status on the next successful right-click', () => {
    const harness = createPlayerUiRuntimeHarness()
    harness.state.multiplayer = false
    // itemStack rejects a zero count, which yields a real ItemStackFailure for the click.
    const failure = Result.getOrThrow(Result.flip(itemStack('diamond', 0)))
    harness.state.inventoryClickFailure = failure
    harness.runtime.installInventoryListeners()
    harness.runtime.setInventoryOpen(true, 'player')
    const slot = harness.makeSlot('hotbar', 0)

    // A right-click reaches activateInventoryTarget directly, without the status reset
    // that dispatchInventoryAction applies to left clicks.
    harness.elements.inventoryParent.dispatch('contextmenu', slot)

    expect(harness.state.equipmentActionStatus).toBe(failure._tag)
    expect(harness.views.inventoryView.render).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.objectContaining({ status: failure._tag }),
    )

    harness.state.inventoryClickFailure = undefined
    harness.elements.inventoryParent.dispatch('contextmenu', slot)

    expect(harness.state.equipmentActionStatus).toBe('')
    expect(harness.views.inventoryView.render).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.objectContaining({ status: '' }),
    )
    expect(harness.elements.body.getAttribute('data-equipment-action')).toBeNull()
  })
})

// The kernel block registry always contains these vocabulary blocks.
const AIR = Option.getOrThrow(blockIdOf('air'))
const STONE = Option.getOrThrow(blockIdOf('stone'))
const BEDROCK = Option.getOrThrow(blockIdOf('bedrock'))
const END_PORTAL_FRAME = Option.getOrThrow(blockIdOf('end_portal_frame'))
const OBSIDIAN = Option.getOrThrow(blockIdOf('obsidian'))
const EXPLOSION_CENTER = { x: 100.5, y: 64.5, z: 100.5 }
const cellKey = (cell: { readonly x: number; readonly y: number; readonly z: number }): string =>
  `${String(cell.x)},${String(cell.y)},${String(cell.z)}`

const fillStoneAroundExplosion = (blocks: Map<string, number>): void => {
  for (let x = 98; x <= 102; x += 1) {
    for (let y = 62; y <= 66; y += 1) {
      for (let z = 98; z <= 102; z += 1) blocks.set(cellKey({ x, y, z }), STONE)
    }
  }
}

describe('player UI runtime world writes', () => {
  it.each([
    ['end portal frame', END_PORTAL_FRAME, false],
    ['obsidian', OBSIDIAN, true],
  ])('handles %s during a blue skull explosion', (_name, block, destroyed) => {
    const harness = createPlayerUiRuntimeHarness()
    harness.state.blocks.set('100,64,100', block)

    const result = harness.runtime.applyWorldExplosion(EXPLOSION_CENTER, 1, 1, true)

    expect(Result.isSuccess(result)).toBe(true)
    const edits = harness.calls.writeBlocks.mock.calls.flatMap(([, batch]) => batch)
    expect(edits.some(({ position }) => cellKey(position) === '100,64,100')).toBe(destroyed)
  })

  it('leaves the second stone layer intact in a bed explosion', () => {
    const harness = createPlayerUiRuntimeHarness()
    fillStoneAroundExplosion(harness.state.blocks)
    harness.state.blocks.set('100,64,100', AIR)

    const result = harness.runtime.applyWorldExplosion(EXPLOSION_CENTER, 5, 1, false)

    expect(Result.isSuccess(result)).toBe(true)
    const edits = harness.calls.writeBlocks.mock.calls.flatMap(([, batch]) => batch)
    expect(edits.some(({ position }) => cellKey(position) === '101,64,100')).toBe(true)
    expect(edits.some(({ position }) => cellKey(position) === '102,64,100')).toBe(false)
  })

  it('submits the cells an explosion destroys as one batch of unique air edits', () => {
    const harness = createPlayerUiRuntimeHarness()
    harness.state.multiplayer = false
    fillStoneAroundExplosion(harness.state.blocks)

    const result = harness.runtime.applyWorldExplosion(EXPLOSION_CENTER, 2, 1, true)

    expect(Result.isSuccess(result)).toBe(true)
    expect(harness.calls.writeBlocks).toHaveBeenCalledOnce()
    const edits = harness.calls.writeBlocks.mock.calls.flatMap(([, batch]) => batch)
    expect(harness.calls.writeBlocks).toHaveBeenCalledWith('overworld', edits)
    expect(edits.length).toBeGreaterThan(0)
    expect(new Set(edits.map(({ position }) => cellKey(position))).size).toBe(edits.length)
    expect(edits.every(({ position, block }) =>
      block === AIR && harness.state.blocks.get(cellKey(position)) === STONE)).toBe(true)
    expect(harness.context.resolveExplosionEffects).toHaveBeenCalledOnce()
    expect(harness.calls.settleNetherPortals).toHaveBeenCalledExactlyOnceWith('overworld', edits.map(({ position }) => position))
    expect(harness.calls.settleNetherPortals).toHaveBeenCalledAfter(harness.calls.writeBlocks)
  })

  it('leaves the portals of a server alone when a blast runs in multiplayer', () => {
    const harness = createPlayerUiRuntimeHarness()
    harness.state.multiplayer = true
    fillStoneAroundExplosion(harness.state.blocks)

    const result = harness.runtime.applyWorldExplosion(EXPLOSION_CENTER, 2, 1, true)

    expect(Result.isSuccess(result)).toBe(true)
    expect(harness.calls.writeBlocks).toHaveBeenCalledOnce()
    expect(harness.calls.settleNetherPortals).not.toHaveBeenCalled()
    expect(harness.context.resolveExplosionEffects).toHaveBeenCalledOnce()
    expect(harness.context.markSessionDirty).toHaveBeenCalledOnce()
  })

  it('finishes an explosion whose blocks are gone before it returns a portal failure', () => {
    const harness = createPlayerUiRuntimeHarness()
    harness.state.multiplayer = false
    fillStoneAroundExplosion(harness.state.blocks)
    const failure = { _tag: 'PortalSettlementIncomplete' } as const
    harness.calls.settleNetherPortals.mockReturnValueOnce(Effect.fail(failure))

    const result = harness.runtime.applyWorldExplosion(EXPLOSION_CENTER, 2, 1, true)

    expect(Result.isFailure(result) ? result.failure : undefined).toBe(failure)
    expect(harness.context.resolveExplosionEffects).toHaveBeenCalledOnce()
    expect(harness.context.markSessionDirty).toHaveBeenCalledOnce()
  })

  it('keeps bedrock and the stone behind it intact during a normal explosion', () => {
    const harness = createPlayerUiRuntimeHarness()
    fillStoneAroundExplosion(harness.state.blocks)
    harness.state.blocks.set('100,64,100', BEDROCK)

    const result = harness.runtime.applyWorldExplosion(EXPLOSION_CENTER, 3, 1, false)

    expect(Result.isSuccess(result)).toBe(true)
    expect(harness.calls.writeBlocks).not.toHaveBeenCalled()
  })

  it('uses the kernel stone blast resistance when planning a normal explosion', () => {
    const harness = createPlayerUiRuntimeHarness()
    fillStoneAroundExplosion(harness.state.blocks)
    expect(Result.getOrThrow(propertyOfBlockId(STONE, 'blastResistance'))).toBe(6)

    const result = harness.runtime.applyWorldExplosion(EXPLOSION_CENTER, 3, 1, false)

    expect(Result.isSuccess(result)).toBe(true)
    const edits = harness.calls.writeBlocks.mock.calls.flatMap(([, batch]) => batch)
    expect(edits.map(({ position }) => cellKey(position))).toContain('100,64,100')
    expect(edits.map(({ position }) => cellKey(position))).not.toContain('101,64,100')
  })

  it('submits no batch when an explosion destroys no block', () => {
    const harness = createPlayerUiRuntimeHarness()

    const result = harness.runtime.applyWorldExplosion(EXPLOSION_CENTER, 2, 1, true)

    expect(Result.isSuccess(result)).toBe(true)
    expect(harness.calls.writeBlocks).not.toHaveBeenCalled()
  })

  it('returns the WorldWritePort failure and leaves the explosion effects unapplied', () => {
    const harness = createPlayerUiRuntimeHarness()
    fillStoneAroundExplosion(harness.state.blocks)
    // The literal satisfies the kernel codec; a decode failure would be a broken fixture.
    const conflict = Result.getOrThrow(Schema.decodeUnknownResult(WorldWriteConflict)({
      _tag: 'WorldWriteConflict',
      expectedWorldRevision: 0,
      currentWorldRevision: 1,
      expectedDimensionRevision: 0,
      currentDimensionRevision: 0,
    }))
    harness.state.worldWriteFailure = conflict

    const result = harness.runtime.applyWorldExplosion(EXPLOSION_CENTER, 2, 1, true)

    expect(Result.isFailure(result) ? result.failure : undefined).toBe(conflict)
    expect(harness.calls.settleNetherPortals).not.toHaveBeenCalled()
    expect(harness.context.resolveExplosionEffects).not.toHaveBeenCalled()
    expect(harness.context.markSessionDirty).not.toHaveBeenCalled()
  })
})

describe('player damage armour mitigation', () => {
  // Iron armour is 15 armour points with no toughness: 3 damage becomes
  // 3 * (1 - (15 - 4 * 3 / 8) / 25) = 1.38 under the vanilla 1.9+ formula.
  const IRON_ARMOUR_HIT = { amount: 3, cause: 'mob' } as const
  const ONE_HIT_AFTER_ARMOUR = 1.38

  const IRON_ARMOUR = {
    head: Result.getOrThrow(itemStack('iron_helmet', 1)),
    chest: Result.getOrThrow(itemStack('iron_chestplate', 1)),
    legs: Result.getOrThrow(itemStack('iron_leggings', 1)),
    feet: Result.getOrThrow(itemStack('iron_boots', 1)),
    offhand: null,
  }
  const DIAMOND_ARMOUR = {
    head: Result.getOrThrow(itemStack('diamond_helmet', 1)),
    chest: Result.getOrThrow(itemStack('diamond_chestplate', 1)),
    legs: Result.getOrThrow(itemStack('diamond_leggings', 1)),
    feet: Result.getOrThrow(itemStack('diamond_boots', 1)),
    offhand: null,
  }
  const ELYTRA = {
    ...DIAMOND_ARMOUR,
    chest: Result.getOrThrow(itemStack('elytra', 1)),
  }
  const NO_ARMOUR = { head: null, chest: null, legs: null, feet: null, offhand: null }

  const makeDamageHarness = (
    initialEffects: ValidatedStatusEffectState = emptyStatusEffectState(),
    slots: typeof IRON_ARMOUR | typeof DIAMOND_ARMOUR | typeof ELYTRA | typeof NO_ARMOUR = IRON_ARMOUR,
    multiplayer = false,
  ) => {
    const vitals = Effect.runSync(makeInMemoryVitals())
    const health = () => Effect.runSync(vitals.view).healthPoints
    let statusEffects = initialEffects
    const damageAt = vi.fn((_location: StorageLocation) => Effect.succeed({ _tag: 'Damaged' }))
    const harness = createPlayerUiRuntimeHarness({
      getMultiplayer: () => multiplayer,
      getPlayerHealthPoints: health,
      getVitalsDamageSnapshot: () => Effect.runSync(vitals.snapshot),
      applyVitalsDamage: vi.fn<PlayerUiRuntimeContext['applyVitalsDamage']>((damage) => { Effect.runSync(vitals.damage(damage)) }),
      restoreVitalsDamage: vi.fn<PlayerUiRuntimeContext['restoreVitalsDamage']>((state) => { Effect.runSync(vitals.restore(state)) }),
      getStatusEffects: () => statusEffects,
      setStatusEffects: vi.fn<PlayerUiRuntimeContext['setStatusEffects']>((state) => { statusEffects = state }),
      worldInventory: { equipmentSnapshot: Effect.succeed({ slots }), damageAt } as unknown as InventoryServiceApi,
    })
    return { harness, damageAt, health, absorptionLeft: () => statusEffects.absorptionHealthPoints }
  }

  const withEffect = (type: StatusEffectApplication['type'], amplifier = 0) =>
    Result.getOrThrow(applyStatusEffect(emptyStatusEffectState(), { type, amplifier, durationSecs: 60 })).state
  const withAbsorptionLeft = (points: number): ValidatedStatusEffectState =>
    Schema.decodeUnknownSync(ValidatedStatusEffectStateSchema)({
      ...withEffect('absorption'),
      absorptionHealthPoints: points,
    })

  it.each([
    ['lava', 'fire_resistance'],
    ['drowning', 'water_breathing'],
    ['fall', 'slow_falling'],
  ] as const)('takes no %s damage under %s', (cause, effect) => {
    const { harness, health } = makeDamageHarness(withEffect(effect))

    harness.runtime.applyPlayerDamage({ amount: 4, cause })

    expect(health()).toBe(20)
  })

  // The real vitals service refuses an amount of 0, and that refusal stops the game.
  it.each<Damage & { under: string; effects: ValidatedStatusEffectState; absorptionLeft?: number }>([
    { amount: 4, cause: 'lava', under: 'fire resistance', effects: withEffect('fire_resistance') },
    { amount: 2, cause: 'drowning', under: 'water breathing', effects: withEffect('water_breathing') },
    { amount: 5, cause: 'fall', under: 'slow falling', effects: withEffect('slow_falling') },
    { amount: 4, cause: 'lava', under: 'resistance V', effects: withEffect('resistance', 4) },
    { amount: 1, cause: 'cactus', under: '4 points of absorption', effects: withAbsorptionLeft(4), absorptionLeft: 3 },
    { amount: 4, cause: 'lava', under: '4 points of absorption', effects: withAbsorptionLeft(4), absorptionLeft: 0 },
    { amount: 4, cause: 'void', under: '4 points of absorption', effects: withAbsorptionLeft(4), absorptionLeft: 0 },
  ])('leaves the vitals alone when $under takes all $amount $cause damage', ({ amount, cause, effects, absorptionLeft }) => {
    const damaged = makeDamageHarness(effects, NO_ARMOUR)

    damaged.harness.runtime.applyPlayerDamage({ amount, cause })

    expect(damaged.health()).toBe(20)
    expect(damaged.absorptionLeft()).toBe(absorptionLeft)
    expect(damaged.harness.context.audio.play).not.toHaveBeenCalled()
  })

  it.each([
    { under: '2 points of absorption', effects: withAbsorptionLeft(2), health: 18, absorptionLeft: 0 },
    { under: 'no effect', effects: emptyStatusEffectState(), health: 16, absorptionLeft: undefined },
  ])('takes what $under leaves of 4 lava damage from the health', ({ effects, health, absorptionLeft }) => {
    const damaged = makeDamageHarness(effects, NO_ARMOUR)

    damaged.harness.runtime.applyPlayerDamage({ amount: 4, cause: 'lava' })

    expect(damaged.health()).toBe(health)
    expect(damaged.absorptionLeft()).toBe(absorptionLeft)
    expect(damaged.harness.context.audio.play).toHaveBeenCalledTimes(1)
  })

  it('reduces fall damage by resistance', () => {
    const unprotected = makeDamageHarness()
    unprotected.harness.runtime.applyPlayerDamage({ amount: 5, cause: 'fall' })
    const resistant = makeDamageHarness(withEffect('resistance'))
    resistant.harness.runtime.applyPlayerDamage({ amount: 5, cause: 'fall' })

    expect(20 - resistant.health()).toBeCloseTo((20 - unprotected.health()) * 0.8, 10)
  })

  it.each(['fall', 'drowning'] as const)('applies resistance once to multiplayer %s without consuming client absorption', (cause) => {
    const effects = Result.getOrThrow(applyStatusEffect(withAbsorptionLeft(4), { type: 'resistance', amplifier: 0, durationSecs: 60 })).state
    const { harness, absorptionLeft } = makeDamageHarness(effects, NO_ARMOUR, true)

    harness.runtime.applyPlayerDamage({ amount: 5, cause })

    expect(harness.context.queuePlayerDamage).toHaveBeenCalledExactlyOnceWith(4, 0)
    expect(harness.context.setStatusEffects).not.toHaveBeenCalled()
    expect(absorptionLeft()).toBe(4)
  })

  it('applies resistance once to multiplayer fall damage without absorption', () => {
    const { harness, absorptionLeft } = makeDamageHarness(withEffect('resistance'), NO_ARMOUR, true)
    harness.runtime.applyPlayerDamage({ amount: 5, cause: 'fall' })
    expect(harness.context.queuePlayerDamage).toHaveBeenCalledExactlyOnceWith(4, 0)
    expect(harness.context.setStatusEffects).not.toHaveBeenCalled()
    expect(absorptionLeft()).toBeUndefined()
  })

  it('does not reapply multiplayer effects to stage-applied damage', () => {
    const effects = Result.getOrThrow(applyStatusEffect(withAbsorptionLeft(4), { type: 'resistance', amplifier: 0, durationSecs: 60 })).state
    const { harness, absorptionLeft } = makeDamageHarness(effects, NO_ARMOUR, true)

    harness.runtime.applyPlayerDamage({ amount: 4, cause: 'fall' }, undefined, 'applied')

    expect(harness.context.queuePlayerDamage).toHaveBeenCalledExactlyOnceWith(4, 0)
    expect(harness.context.setStatusEffects).not.toHaveBeenCalled()
    expect(absorptionLeft()).toBe(4)
  })

  it('reports the applied fall damage after immunity and absorption', () => {
    const immune = makeDamageHarness(withEffect('slow_falling'), NO_ARMOUR)
    expect(immune.harness.runtime.applyPlayerDamage({ amount: 5, cause: 'fall' })).toBe(0)
    const absorbed = makeDamageHarness(withAbsorptionLeft(2), NO_ARMOUR)
    expect(absorbed.harness.runtime.applyPlayerDamage({ amount: 5, cause: 'fall' })).toBe(5)
  })

  it('takes void damage in full through resistance and armour', () => {
    const { harness, health } = makeDamageHarness(withEffect('resistance', 4))
    harness.runtime.applyPlayerDamage({ amount: 4, cause: 'void' })

    expect(health()).toBe(16)
  })

  it('spends absorption before health and stores what is left', () => {
    const { harness, health } = makeDamageHarness(withEffect('absorption'))

    harness.runtime.applyPlayerDamage({ amount: 3, cause: 'cactus' })

    expect(health()).toBe(20)
    expect(harness.context.setStatusEffects).toHaveBeenCalledTimes(1)
  })

  it('reduces host-raised damage by armour once and wears the armour', () => {
    const { harness, damageAt, health } = makeDamageHarness()

    harness.runtime.applyPlayerDamage(IRON_ARMOUR_HIT)

    expect(20 - health()).toBeCloseTo(ONE_HIT_AFTER_ARMOUR, 10)
    expect(damageAt).toHaveBeenCalledTimes(4)
    expect(harness.context.audio.play).toHaveBeenCalledTimes(1)
  })

  // 20 armour points and 8 toughness: 12 * (1 - (20 - 4 * 12 / (8 + 8)) / 25) = 3.84.
  // Without the toughness the same hit takes 5.28.
  it('counts the toughness of diamond armour', () => {
    const { harness, health } = makeDamageHarness(emptyStatusEffectState(), DIAMOND_ARMOUR)

    harness.runtime.applyPlayerDamage({ amount: 12, cause: 'mob' })

    expect(20 - health()).toBeCloseTo(3.84, 10)
  })

  it('wears the armour around an elytra but not the elytra', () => {
    const { harness, damageAt } = makeDamageHarness(emptyStatusEffectState(), ELYTRA)

    harness.runtime.applyPlayerDamage({ amount: 12, cause: 'mob' })

    expect(damageAt.mock.calls.map(([location]) => location)).toEqual([
      { _tag: 'Equipment', slot: 'head' },
      { _tag: 'Equipment', slot: 'legs' },
      { _tag: 'Equipment', slot: 'feet' },
    ])
  })

  // Diamond armour is 20 armour points with 8 toughness: 10 damage becomes
  // 10 * (1 - (20 - 4 * 10 / 16) / 25) = 3, and would be 4 without the toughness.
  it('counts the toughness of diamond armour against a heavy hit', () => {
    const { harness, health } = makeDamageHarness(emptyStatusEffectState(), DIAMOND_ARMOUR)

    harness.runtime.applyPlayerDamage({ amount: 10, cause: 'projectile' })

    expect(20 - health()).toBeCloseTo(3, 10)
  })

  it('subtracts already armour-mitigated damage without reducing or wearing it again', () => {
    const { harness, damageAt, health } = makeDamageHarness()

    harness.runtime.applyPlayerDamage(
      { amount: ONE_HIT_AFTER_ARMOUR, cause: 'generic' },
      undefined,
      'mitigated',
    )

    expect(20 - health()).toBeCloseTo(ONE_HIT_AFTER_ARMOUR, 10)
    expect(damageAt).not.toHaveBeenCalled()
    expect(harness.context.audio.play).toHaveBeenCalledTimes(1)
  })

  it('leaves damage the stage already subtracted from the vitals and only plays the hurt cue', () => {
    const { harness, damageAt, health } = makeDamageHarness()

    harness.runtime.applyPlayerDamage(
      { amount: ONE_HIT_AFTER_ARMOUR, cause: 'mob' },
      EntityHealthPoints(0),
      'applied',
    )

    expect(health()).toBe(20)
    expect(harness.context.applyVitalsDamage).not.toHaveBeenCalled()
    expect(damageAt).not.toHaveBeenCalled()
    expect(harness.context.audio.play).toHaveBeenCalledTimes(1)
  })
})

describe('session persistence status', () => {
  const flushWhile = async (duringSave: (runtime: PlayerUiRuntimeHarness['runtime']) => void) => {
    const harness: PlayerUiRuntimeHarness = createPlayerUiRuntimeHarness({
      // Like the save coordinator, publishes the generation it captured when the save began.
      saveSession: async () => {
        const captured = harness.state.dirtyGeneration
        duringSave(harness.runtime)
        harness.state.savedGeneration = captured
      },
    })
    harness.runtime.markSessionDirty()
    await harness.runtime.requestFlush()
    return harness.elements.body.getAttribute('data-session-persistence')
  }

  it('reports saved once the flush has caught up with the session', async () => {
    await expect(flushWhile(() => {})).resolves.toBe('saved')
  })

  it('stays dirty when the session changes while the flush is running', async () => {
    await expect(flushWhile((runtime) => { runtime.markSessionDirty() })).resolves.toBe('dirty')
  })

  it('reports saved when only the pose changed while the flush was running', async () => {
    await expect(flushWhile((runtime) => { runtime.markSessionDirty('continuous') })).resolves.toBe('saved')
  })

  it('stays dirty when the pose changes after another change during the flush', async () => {
    await expect(flushWhile((runtime) => {
      runtime.markSessionDirty()
      runtime.markSessionDirty('continuous')
    })).resolves.toBe('dirty')
  })
})
