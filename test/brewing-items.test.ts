import { afterEach, describe, expect, it, vi } from 'vitest'
import { Effect, Ref, Result } from 'effect'
import { itemStack, StackCount, type ItemType } from '@nerima-games/mc-kernel'
import { BrewingServiceStateSchema, INVENTORY_SLOT_COUNT } from '@nerima-games/mc-sim'
import { BREWING_INGREDIENTS, GAMEPLAY_BREWING_OWNER_ID, makeGameplayFrameState, POTION_TYPES, potionItem } from '@nerima-games/mx-gameplay'
import { WorldId, type BrewingStandState } from '@nerima-games/mx-multiplayer'
import type { BrewingIntent, BrewingScreenModel } from '@nerima-games/mx-ui'

import { createHostDialogState, createHostWorkstations, type HostWorkstationsContext } from '../apps/web/entrypoints/host-workstations'
import { makeMultiplayerClientHarness } from './helpers/multiplayer-client-harness'

const screen = vi.hoisted(() => ({
  press: undefined as ((intent: BrewingIntent) => void) | undefined,
  model: undefined as BrewingScreenModel | undefined,
}))

// The brewing screen needs a real DOM; these cases drive its intent and read its model.
vi.mock('@nerima-games/mx-ui', async (importOriginal) => {
  const { Result } = await import('effect')
  return {
    ...await importOriginal<typeof import('@nerima-games/mx-ui')>(),
    applyUiLanguage: () => Result.void,
    createBrewingScreen: (_document: Document, _host: HTMLElement, options: { brewing: { onIntent: (intent: BrewingIntent) => void } }) => {
      screen.press = options.brewing.onIntent
      return {
        render: (model: BrewingScreenModel) => {
          screen.model = model
          return Result.void
        },
      }
    },
  }
})

const collectButton = { disabled: false }
const element = () => ({
  hidden: false,
  textContent: '',
  className: '',
  dataset: {},
  addEventListener: () => {},
  setAttribute: () => {},
  removeAttribute: () => {},
  replaceChildren: () => {},
  querySelector: (selector: string) => selector === '[data-brewing-operation="collect-bottle"]' ? collectButton : null,
  querySelectorAll: () => [],
})

const openStand = async (held: ItemType | undefined, bottleItem?: string, multiplayer = false, pending = false, progress = 0, full = false, deferred?: Array<() => void>) => {
  const gameplayState = await Effect.runPromise(makeGameplayFrameState)
  const dialogs = createHostDialogState()
  vi.stubGlobal('document', { pointerLockElement: null, body: element(), createElement: element })
  const state = {
    inventoryOpen: dialogs.inventoryOpen,
    tradeOpen: dialogs.tradeOpen,
    brewingOpen: dialogs.brewingOpen,
    brewingStatus: '',
    activeBrewingStandAt: undefined as { x: number; y: number; z: number } | undefined,
    nextItemUseRequestId: 0,
    selectedHotbarIndex: 0,
  }
  const setPendingBrewingUse = vi.fn()
  const requestBrewing = vi.fn(() => Effect.succeed(true))
  const workstation = createHostWorkstations({
    tradeParent: element(),
    brewingParent: element(),
    canvas: {},
    state,
    gameplayState,
    deferToFrameBoundary: (work: () => void) => deferred === undefined ? work() : deferred.push(work),
    playerIsDead: () => false,
    getBrewingProtocolFailure: () => undefined,
    readBrewing: () => ({
      fuel: undefined,
      fuelCharges: 0,
      bottles: [bottleItem === undefined ? undefined : { item: bottleItem, count: 1 },
        full ? { item: 'water_bottle', count: 1 } : undefined,
        full ? { item: 'water_bottle', count: 1 } : undefined],
      ingredient: undefined,
      brewProgressSecs: progress,
    }),
    isMultiplayer: () => multiplayer,
    requestBrewing,
    isBrewingOpenPending: () => Effect.succeed(pending),
    getLanguage: () => 'en',
    inventory: {
      snapshot: Effect.succeed({ slots: held === undefined ? [] : [Result.getOrThrow(itemStack(held, StackCount(1)))] }),
    },
    setPendingBrewingUse,
    renderPlayerUi: () => {},
    renderCrosshair: () => {},
    syncTouchControls: () => {},
  } as unknown as HostWorkstationsContext)
  workstation.setBrewingOpen(true)
  return { gameplayState, setPendingBrewingUse, requestBrewing, state, workstation }
}

const insert = async (held: ItemType) => {
  const stand = await openStand(held)
  screen.press?.({ _tag: 'InsertSelectedItem' })
  return Effect.runPromise(Ref.get(stand.gameplayState.pendingItemUses))
}

const setupCachedFullMultiplayerStand = async () => {
  const harness = await makeMultiplayerClientHarness()
  const world = WorldId.make('overworld')
  const at = { x: 3, y: 64, z: 5 }
  const bottle = { item: 'water_bottle', count: 1 }
  const stand = (bottles: BrewingStandState['bottles']): BrewingStandState => ({
    bottles, ingredient: null, fuel: null, fuelCharges: 0, brewProgressSecs: 0,
  })
  let revision = 1
  const inventory = (item: string) => {
    harness.deliver({
      _tag: 'PlayerInventoryDelta', revision, world, player: harness.localPlayer,
      state: { selectedSlot: 0, slots: [{ item, count: 1 }, ...Array.from({ length: INVENTORY_SLOT_COUNT - 1 }, () => null)] },
    })
    revision = 3
  }
  inventory('water_bottle')
  harness.deliver({ _tag: 'BrewingStandDelta', revision: 2, world, at, state: stand([bottle, bottle, bottle]) })
  vi.stubGlobal('document', { pointerLockElement: null, body: element(), createElement: element })
  const state = Object.assign(harness.context.state, { activeBrewingStandAt: at, nextItemUseRequestId: 0 })
  const sent = vi.spyOn(harness.context.multiplayer!.host, 'enqueueOutbound')
  const workstation = createHostWorkstations({
    tradeParent: element(), brewingParent: element(), canvas: {}, state,
    gameplayState: harness.context.services.gameplayState,
    deferToFrameBoundary: (work: () => void) => work(),
    playerIsDead: () => false, getLanguage: () => 'en', isMultiplayer: () => true,
    readBrewing: () => Effect.runSync(harness.context.services.gameplayCommit.coordinator.snapshot(GAMEPLAY_BREWING_OWNER_ID, BrewingServiceStateSchema)).state,
    inventory: harness.world.inventory,
    requestBrewing: harness.client.requestBrewing,
    isBrewingOpenPending: harness.client.isBrewingOpenPending,
    renderPlayerUi: () => {}, renderCrosshair: () => {}, syncTouchControls: () => {},
  } as unknown as HostWorkstationsContext)
  workstation.setBrewingOpen(true)
  const accept = (bottles: BrewingStandState['bottles']) => {
    const actualRevision = harness.context.services.playerSlotStack(0)?.item === 'sugar' ? 3 : 2
    harness.deliver({ _tag: 'BrewingStandDelta', revision: actualRevision, world, at, state: stand(bottles) })
    harness.deliver({ _tag: 'BrewingCommandAccepted', commandId: harness.commandIds.commandIdFor('brewing', 1), revision: actualRevision })
  }
  return { harness, sent, state, bottle, inventory, accept }
}

afterEach(() => {
  vi.unstubAllGlobals()
  screen.press = undefined
  screen.model = undefined
  collectButton.disabled = false
})

describe('brewing stand items', () => {
  it('retains the UI bottle insert while a cached full stand opens and uses the actual empty slot', async () => {
    const { sent, bottle, accept } = await setupCachedFullMultiplayerStand()
    screen.press?.({ _tag: 'InsertSelectedItem' })
    expect(sent).toHaveBeenCalledTimes(1)
    accept([bottle, null, bottle])
    expect(sent).toHaveBeenCalledTimes(2)
    expect(sent).toHaveBeenLastCalledWith(expect.objectContaining({ action: { _tag: 'insert-bottle', slot: 0, bottleIndex: 1 }, expectedRevision: 2 }))
  })

  it('does not send the held UI insert if the actual stand is still full', async () => {
    const { sent, state, bottle, accept } = await setupCachedFullMultiplayerStand()
    screen.press?.({ _tag: 'InsertSelectedItem' })
    accept([bottle, bottle, bottle])
    expect(sent).toHaveBeenCalledTimes(1)
    expect(state.brewingStatus).toBe('Cannot insert item: Occupied')
  })

  it('does not send the held UI insert if the inventory item changes', async () => {
    const { sent, state, bottle, inventory, accept } = await setupCachedFullMultiplayerStand()
    screen.press?.({ _tag: 'InsertSelectedItem' })
    inventory('sugar')
    accept([bottle, null, bottle])
    expect(sent).toHaveBeenCalledTimes(1)
    expect(state.brewingStatus).toBe('Cannot insert item: inventory changed')
  })

  it('discards the held UI insert if the target stand changes', async () => {
    const { sent, state, bottle, accept } = await setupCachedFullMultiplayerStand()
    screen.press?.({ _tag: 'InsertSelectedItem' })
    state.activeBrewingStandAt = { x: -2, y: 70, z: 9 }
    accept([bottle, null, bottle])
    expect(sent).toHaveBeenCalledTimes(1)
  })

  it('rejects the second UI operation while the first insert is held', async () => {
    const { sent, state, bottle, accept } = await setupCachedFullMultiplayerStand()
    screen.press?.({ _tag: 'InsertSelectedItem' })
    screen.press?.({ _tag: 'InsertSelectedItem' })
    expect(state.brewingStatus).toBe('Cannot insert item: another insert is waiting')
    accept([bottle, null, bottle])
    expect(sent).toHaveBeenCalledTimes(2)
  })
  it('forwards collect while a newly opened multiplayer stand is still shown empty', async () => {
    const stand = await openStand(undefined, undefined, true)
    screen.press?.({ _tag: 'CollectBottle' })
    expect(stand.requestBrewing).toHaveBeenLastCalledWith({ _tag: 'collect-selection', bottleIndex: undefined })
  })

  it('allows collect while open is pending even if the cached stand was brewing', async () => {
    const stand = await openStand(undefined, 'water_bottle', true, true, 1)
    expect(collectButton.disabled).toBe(false)
    screen.press?.({ _tag: 'CollectBottle' })
    expect(stand.requestBrewing).toHaveBeenLastCalledWith({ _tag: 'collect-selection', bottleIndex: undefined })
  })

  it('still disables collect while the current stand is brewing', async () => {
    await openStand(undefined, 'water_bottle', true, false, 1)
    expect(collectButton.disabled).toBe(true)
  })
  it('still refuses insertion into a full stand when open is not pending', async () => {
    const stand = await openStand('water_bottle', 'water_bottle', true, false, 0, true)
    screen.press?.({ _tag: 'InsertSelectedItem' })
    expect(stand.requestBrewing).toHaveBeenCalledTimes(1)
    expect(stand.state.brewingStatus).toBe('Cannot insert item: Occupied')
  })
  it('discards the UI insert if the stand changes before the frame boundary', async () => {
    const deferred: Array<() => void> = []
    const stand = await openStand('water_bottle', 'water_bottle', true, true, 0, true, deferred)
    stand.state.activeBrewingStandAt = { x: 1, y: 2, z: 3 }
    screen.press?.({ _tag: 'InsertSelectedItem' })
    stand.state.activeBrewingStandAt = { x: 4, y: 5, z: 6 }
    stand.workstation.setBrewingOpen(true)
    deferred.forEach((work) => work())
    expect(stand.requestBrewing).toHaveBeenCalledTimes(2)
  })
  it('discards the UI insert if the same stand closes and reopens before the frame boundary', async () => {
    const deferred: Array<() => void> = []
    const stand = await openStand('water_bottle', 'water_bottle', true, true, 0, true, deferred)
    screen.press?.({ _tag: 'InsertSelectedItem' })
    stand.workstation.setBrewingOpen(false)
    stand.workstation.setBrewingOpen(true)
    deferred.forEach((work) => work())
    expect(stand.requestBrewing).toHaveBeenCalledTimes(2)
  })
  it.each(BREWING_INGREDIENTS)('inserts %s as an ingredient', async (ingredient) => {
    expect(await insert(ingredient)).toEqual([{ action: 'InsertBrewingIngredient', requestId: 'brewing-1', ingredient }])
  })

  it.each(POTION_TYPES)('inserts the %s potion back as a bottle', async (potion) => {
    expect(await insert(potionItem[potion])).toEqual([
      { action: 'InsertBrewingBottle', requestId: 'brewing-1', bottleIndex: 0, bottle: { potion } },
    ])
  })

  it.each(POTION_TYPES)('draws the %s potion in its own colour', async (potion) => {
    await openStand(undefined, 'water_bottle')
    const water = screen.model?.bottleDetails?.[0]?.color
    await openStand(undefined, potionItem[potion])
    expect(water).toBeDefined()
    expect(screen.model?.bottleDetails?.[0]?.color).not.toBe(water)
  })
})
