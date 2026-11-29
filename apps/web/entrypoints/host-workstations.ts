import type { GameplayCommitServices } from '../host-modules'
import type { HostBootFailure } from './host-boot'
import { restoreHostRespawnLocation } from './host-respawn'
import type { BedRespawnLocation } from '../sleep-runtime'
import type { PlayerUiRuntimeContext } from '../player-ui-runtime'
import { createMutableState, type MutableState } from '../mutable-state'
import {
  BlockAddressSchema,
  BREWING_TIME_SECS,
  EntityIdSchema,
  SimulationTickSchema,
} from '@nerima-games/mc-kernel'
import { WorldCommitCoordinator, type BrewingState, type makeBrewingService } from '@nerima-games/mc-sim'
import {
  GAMEPLAY_VILLAGER_TRADES_OWNER_ID,
  GameplayVillagerTradeSnapshotSchema,
  collectBrewingPotion,
  insertBrewingBottle,
  insertBrewingFuel,
  insertBrewingIngredient,
  requestVillagerTrade,
  useBrewingPotion,
  type BrewingBottle,
  type BrewingIngredient,
  type GameplayFrameState,
  type VillagerTradeResult,
} from '@nerima-games/mx-gameplay'
import type { ChestStorageSlotTarget, EquipmentSlotId, FurnaceSlotId, InventoryDragTarget, InventoryInteractionTarget } from '@nerima-games/mx-ui'
import { Effect, Option, Ref, Result, Schema } from 'effect'

import { decodeProjectedEnchantedItem } from '../enchanted-item-state'
import type { ItemMetadataStore } from '../item-metadata-store'
import { MULTIPLAYER_BREWING_UNSUPPORTED_MESSAGE, type MultiplayerClientApi } from '../multiplayer-client'
import type { OwnerBackedInventory, OwnerBackedPlayer } from '../owner-backed-services'
import type { PlatformAdapters } from '../platform-adapters'
import type { PersistedFurnaceState, PersistedVillager, SessionState } from '../session-persistence'

export const createHostDialogState = (): {
  readonly inventoryOpen: MutableState<boolean>
  readonly tradeOpen: MutableState<boolean>
  readonly brewingOpen: MutableState<boolean>
} => ({
  inventoryOpen: createMutableState(false),
  tradeOpen: createMutableState(false),
  brewingOpen: createMutableState(false),
})

// ---------------------------------------------------------------------------
// Workstation metadata restored from a loaded session
// ---------------------------------------------------------------------------

export type WorkstationMetadataRestore = {
  readonly loadedSession: PlatformAdapters['loadedSession']
  readonly restoredWorkstations: SessionState['workstations']
  readonly metadataStore: Pick<ItemMetadataStore, 'customNames' | 'enchantedItems' | 'containerMetadataLocation'>
}

/** Restores the custom names and enchantments of the stacks the loaded session still holds. */
export const restoreWorkstationMetadata = ({
  loadedSession,
  restoredWorkstations,
  metadataStore: { customNames, enchantedItems, containerMetadataLocation },
}: WorkstationMetadataRestore): void => {
  const resolveMetadataStack = (key: string) => {
    if (!Option.isSome(loadedSession)) return undefined
    const storage = loadedSession.value.state.storage
    if (/^\d+$/.test(key)) {
      const slot = Number(key)
      const stack = storage.inventory.slots[slot]
      if (stack === undefined) return undefined
      return { stack, durability: storage.inventoryDurability[slot] ?? undefined }
    }
    if (key.startsWith('equipment:')) {
      const slot = key.slice('equipment:'.length)
      if (!(slot in storage.equipment.slots)) return undefined
      const item = storage.equipment.slots[slot as EquipmentSlotId]
      if (item === null || item === undefined) return undefined
      return { stack: item, durability: item.durability }
    }
    const location = containerMetadataLocation(key)
    if (location === undefined) return undefined
    const stack = loadedSession.value.state.containerStorage.containers
      .find((container) => container.id === location.containerId)
      ?.slots[location.slot]
    return stack === null || stack === undefined
      ? undefined
      : { stack, durability: stack.durability ?? undefined }
  }
  for (const [slot, name] of Object.entries(restoredWorkstations?.customNames ?? {})) {
    if (resolveMetadataStack(slot) === undefined) continue
    customNames.set(slot, name)
  }
  for (const [slot, encoded] of Object.entries(restoredWorkstations?.enchantedItems ?? {})) {
    const resolved = resolveMetadataStack(slot)
    if (resolved === undefined) continue
    const restored = decodeProjectedEnchantedItem(encoded, resolved.stack, resolved.durability)
    if (restored !== null) enchantedItems.set(slot, restored)
  }
}

// ---------------------------------------------------------------------------
// Villager trade and brewing stand screens
// ---------------------------------------------------------------------------

type TradeOffer = {
  readonly id: string
  readonly uses: number
  readonly maxUses: number
  readonly input: { readonly item: string; readonly count: number }
  readonly output: { readonly item: string; readonly count: number }
}

export const setHostTradeDialogAttributes = (parent: HTMLElement, open: boolean): void => {
  parent.setAttribute('aria-hidden', String(!open))
  document.body.setAttribute('data-trade-open', String(open))
}

export const setHostBrewingDialogAttributes = (parent: HTMLElement, open: boolean): void => {
  parent.setAttribute('aria-hidden', String(!open))
  document.body.setAttribute('data-brewing-open', String(open))
}

export type HostVillagerTrades = {
  readonly villagers: ReadonlyArray<{
    readonly id: string
    readonly profession: string
    readonly offers: ReadonlyArray<TradeOffer>
  }>
}

export type PendingBrewingUse =
  | { readonly kind: 'brewing'; readonly action: 'insert'; readonly item: string }
  | { readonly kind: 'brewing'; readonly action: 'collect' | 'drink' }

/** The host-owned state the two screens read and write; each field is a live binding of `bootGame`. */
export type WorkstationUiState = {
  readonly tradeOpen: MutableState<boolean>
  activeVillagerId: string | undefined
  tradeStatus: string
  readonly brewingOpen: MutableState<boolean>
  brewingStatus: string
  activeBrewingStandAt: { readonly x: number; readonly y: number; readonly z: number } | undefined
  nextItemUseRequestId: number
  readonly inventoryOpen: MutableState<boolean>
  readonly selectedHotbarIndex: number
  readonly multiplayerHandshakeComplete: boolean
}

export type HostWorkstationsContext = {
  readonly tradeParent: HTMLElement
  readonly brewingParent: HTMLElement
  readonly canvas: HTMLCanvasElement
  readonly state: WorkstationUiState
  readonly isMultiplayer: () => boolean
  readonly getBrewingProtocolFailure: () => MultiplayerClientApi['brewingProtocolFailure']
  readonly readVillagerTrades: () => HostVillagerTrades
  readonly readBrewing: () => BrewingState
  readonly gameplayState: GameplayFrameState
  readonly inventory: Pick<OwnerBackedInventory, 'snapshot'>
  readonly playerApi: Pick<OwnerBackedPlayer, 'dimension'>
  readonly deferToFrameBoundary: (work: () => void) => void
  readonly sendVillagerTradeCommand: MultiplayerClientApi['sendVillagerTradeCommand']
  readonly requestBrewing: MultiplayerClientApi['requestBrewing']
  readonly setPendingBrewingUse: (requestId: string, pending: PendingBrewingUse) => void
  readonly playerIsDead: () => boolean
  readonly setInventoryOpen: (open: boolean) => void
  readonly renderCrosshair: () => void
  readonly syncTouchControls: () => void
  readonly renderPlayerUi: () => void
}

export type HostWorkstations = {
  readonly renderTradeUi: () => void
  readonly setTradeOpen: (open: boolean, villagerId?: string) => void
  readonly renderBrewingUi: () => void
  readonly setBrewingOpen: (open: boolean) => void
}

export const villagerTradeStatus = (result: VillagerTradeResult): string => {
  if (result._tag === 'Traded') return 'Trade complete'
  switch (result.reason) {
    case 'UnknownOffer': return 'That offer is no longer available'
    case 'OutOfStock': return 'This offer is out of stock'
    case 'InsufficientItems': return 'You do not have the required items'
    case 'InventoryFull': return 'Your inventory is full'
    default: return 'Trade rejected'
  }
}

const brewingBottleFromItem = (item: string): BrewingBottle | undefined => {
  if (item === 'water_bottle') return item
  if (item === 'awkward_potion') return { potion: 'awkward' }
  if (item === 'potion_of_swiftness') return { potion: 'speed' }
  if (item === 'potion_of_poison') return { potion: 'poison' }
  if (item === 'potion_of_regeneration') return { potion: 'regeneration' }
  return undefined
}

const brewingSlotLabel = (slot: BrewingState['fuel']): string =>
  slot === undefined ? 'Empty' : `${String(slot.count)} ${slot.item}`

export const createHostWorkstations = (context: HostWorkstationsContext): HostWorkstations => {
  const { tradeParent, brewingParent, canvas, state, deferToFrameBoundary } = context
  let nextVillagerTradeRequestId = 0

  const renderTradeUi = (): void => {
    const trades = context.readVillagerTrades()
    const villager = trades.villagers.find((candidate) => candidate.id === state.activeVillagerId)
    if (!state.tradeOpen.get() || villager === undefined) {
      tradeParent.replaceChildren()
      return
    }
    const title = document.createElement('h2')
    title.textContent = villager.profession === 'farmer' ? 'Farmer' : 'Toolsmith'
    const offers = document.createElement('div')
    offers.className = 'trade-offers'
    for (const offer of villager.offers) {
      const button = document.createElement('button')
      button.type = 'button'
      button.dataset['tradeOfferId'] = offer.id
      button.disabled = offer.uses >= offer.maxUses
      button.textContent = `${String(offer.input.count)} ${offer.input.item} -> ${String(offer.output.count)} ${offer.output.item} (${String(offer.uses)}/${String(offer.maxUses)})`
      offers.append(button)
    }
    const status = document.createElement('p')
    status.className = 'trade-status'
    status.setAttribute('role', 'status')
    status.textContent = state.tradeStatus
    const close = document.createElement('button')
    close.type = 'button'
    close.dataset['tradeClose'] = 'true'
    close.textContent = 'Close'
    tradeParent.replaceChildren(title, offers, status, close)
  }

  const setTradeOpen = (open: boolean, villagerId?: string): void => {
    if (open && (context.playerIsDead() || villagerId === undefined)) return
    if (open && state.brewingOpen.get()) setBrewingOpen(false)
    state.tradeOpen.set(open)
    state.activeVillagerId = open ? villagerId : undefined
    state.tradeStatus = ''
    tradeParent.hidden = !open
    setHostTradeDialogAttributes(tradeParent, open)
    renderTradeUi()
    context.renderCrosshair()
    context.syncTouchControls()
    if (open && document.pointerLockElement === canvas) document.exitPointerLock()
  }

  // The trade screen renders from the trades owner, so the click is handled at
  // the frame boundary.
  tradeParent.addEventListener('click', (event) => {
    if (!(event.target instanceof Element)) return
    if (event.target.closest('[data-trade-close]') !== null) {
      deferToFrameBoundary(() => setTradeOpen(false))
      return
    }
    const button = event.target.closest<HTMLElement>('[data-trade-offer-id]')
    const offerId = button?.dataset['tradeOfferId']
    if (offerId === undefined) return
    deferToFrameBoundary(() => {
      const activeVillagerId = state.activeVillagerId
      if (activeVillagerId === undefined) return
      if (context.isMultiplayer() && state.multiplayerHandshakeComplete) {
        if (context.sendVillagerTradeCommand(activeVillagerId, offerId)) {
          state.tradeStatus = 'Trading...'
          renderTradeUi()
        }
        return
      }
      nextVillagerTradeRequestId += 1
      Effect.runSync(requestVillagerTrade(context.gameplayState, {
        requestId: `villager-trade-${String(nextVillagerTradeRequestId)}`,
        villagerId: activeVillagerId,
        offerId,
      }))
      state.tradeStatus = 'Trading...'
      renderTradeUi()
    })
  })

  const renderBrewingUi = (): void => {
    if (!state.brewingOpen.get()) {
      brewingParent.replaceChildren()
      return
    }
    let summary = brewingParent.querySelector<HTMLElement>('[data-testid="brewing-state"]')
    let progress = brewingParent.querySelector<HTMLElement>('[data-testid="brewing-progress"]')
    let status = brewingParent.querySelector<HTMLElement>('.brewing-status')
    let collect = brewingParent.querySelector<HTMLButtonElement>('[data-brewing-action="collect"]')
    const protocolFailure = context.getBrewingProtocolFailure()
    if (summary === null || progress === null || status === null || collect === null) {
      const title = document.createElement('h2')
      title.textContent = 'Brewing Stand'
      summary = document.createElement('p')
      summary.dataset['testid'] = 'brewing-state'
      progress = document.createElement('p')
      progress.dataset['testid'] = 'brewing-progress'
      const insert = document.createElement('button')
      insert.type = 'button'
      insert.dataset['brewingAction'] = 'insert'
      insert.textContent = 'Insert selected item'
      insert.disabled = protocolFailure !== undefined
      collect = document.createElement('button')
      collect.type = 'button'
      collect.dataset['brewingAction'] = 'collect'
      collect.textContent = 'Collect bottle'
      collect.disabled = protocolFailure !== undefined
      const drink = document.createElement('button')
      drink.type = 'button'
      drink.dataset['brewingAction'] = 'drink'
      drink.textContent = 'Drink potion'
      drink.disabled = protocolFailure !== undefined
      const close = document.createElement('button')
      close.type = 'button'
      close.dataset['brewingAction'] = 'close'
      close.textContent = 'Close'
      status = document.createElement('p')
      status.className = 'brewing-status'
      status.setAttribute('role', 'status')
      brewingParent.replaceChildren(title, summary, progress, insert, collect, drink, close, status)
    }
    if (protocolFailure !== undefined) {
      switch (protocolFailure.reason) {
        case 'LegacySingleBottleState':
          summary.textContent = MULTIPLAYER_BREWING_UNSUPPORTED_MESSAGE
          progress.textContent = ''
          status.textContent = state.brewingStatus
      }
      return
    }
    const brewing = context.readBrewing()
    collect.disabled = brewing.brewProgressSecs > 0
    summary.textContent = `Fuel: ${brewingSlotLabel(brewing.fuel)} (${String(brewing.fuelCharges)} charges) | Bottles: ${brewing.bottles.map(brewingSlotLabel).join(', ')} | Ingredient: ${brewingSlotLabel(brewing.ingredient)}`
    progress.textContent = brewing.brewProgressSecs === 0
      ? 'Idle'
      : `Brewing: ${brewing.brewProgressSecs.toFixed(1)}s / ${BREWING_TIME_SECS.toFixed(1)}s`
    status.textContent = state.brewingStatus
  }

  const setBrewingOpen = (open: boolean): void => {
    if (open && context.playerIsDead()) return
    if (open && state.tradeOpen.get()) setTradeOpen(false)
    if (open && state.inventoryOpen.get()) context.setInventoryOpen(false)
    state.brewingOpen.set(open)
    if (!open) {
      state.activeBrewingStandAt = undefined
    }
    state.brewingStatus = ''
    brewingParent.hidden = !open
    setHostBrewingDialogAttributes(brewingParent, open)
    if (open && context.isMultiplayer()) context.requestBrewing()
    renderBrewingUi()
    context.renderCrosshair()
    context.syncTouchControls()
    if (open && document.pointerLockElement === canvas) document.exitPointerLock()
  }

  // Queue against the owners at the frame boundary; the stage alone consumes
  // storage, and the result drain presents the correlated outcome.
  brewingParent.addEventListener('click', (event) => {
    if (!(event.target instanceof Element)) return
    const action = event.target.closest<HTMLElement>('[data-brewing-action]')
      ?.dataset['brewingAction']
    if (action === undefined) return
    deferToFrameBoundary(() => {
      // The frame can close the stand before this runs.
      if (!state.brewingOpen.get()) return
      if (action === 'close') {
        setBrewingOpen(false)
        return
      }
      if (context.isMultiplayer()) {
        context.requestBrewing()
        renderBrewingUi()
        return
      }
      if (action === 'insert') {
        const selected = Effect.runSync(context.inventory.snapshot).slots[state.selectedHotbarIndex]
        if (selected === undefined) {
          state.brewingStatus = 'Select brewing fuel, a bottle, or an ingredient'
          renderBrewingUi()
          return
        }
        const bottle = brewingBottleFromItem(selected.item)
        const ingredient: BrewingIngredient | undefined = selected.item === 'nether_wart'
          || selected.item === 'sugar' || selected.item === 'spider_eye' || selected.item === 'ghast_tear'
          ? selected.item : undefined
        if (selected.item !== 'blaze_powder' && bottle === undefined && ingredient === undefined) {
          state.brewingStatus = 'That item cannot be used for brewing'
          renderBrewingUi()
          return
        }
        const bottleIndex = bottle === undefined ? undefined
          : context.readBrewing().bottles.findIndex((slot) => slot === undefined)
        if (bottleIndex === -1) {
          state.brewingStatus = 'Cannot insert item: Occupied'
          renderBrewingUi()
          return
        }
        state.nextItemUseRequestId += 1
        const requestId = `brewing-${String(state.nextItemUseRequestId)}`
        if (selected.item === 'blaze_powder') {
          Effect.runSync(insertBrewingFuel(context.gameplayState, requestId))
        } else if (bottle !== undefined && bottleIndex !== undefined) {
          Effect.runSync(insertBrewingBottle(context.gameplayState, requestId, bottleIndex, bottle))
        } else if (ingredient !== undefined) {
          Effect.runSync(insertBrewingIngredient(context.gameplayState, requestId, ingredient))
        }
        context.setPendingBrewingUse(requestId, { kind: 'brewing', action: 'insert', item: selected.item })
        state.brewingStatus = `Submitting ${selected.item}...`
        renderBrewingUi()
        context.renderPlayerUi()
        return
      }
      if (action === 'collect') {
        const brewing = context.readBrewing()
        if (brewing.brewProgressSecs > 0) {
          state.brewingStatus = 'Cannot collect bottle: Brewing'
          renderBrewingUi()
          return
        }
        const bottleIndex = brewing.bottles.findIndex((slot) => slot !== undefined)
        if (bottleIndex === -1) {
          state.brewingStatus = 'Cannot collect bottle: Empty'
          renderBrewingUi()
          return
        }
        const activeBrewingStandAt = state.activeBrewingStandAt
        if (activeBrewingStandAt === undefined) {
          state.brewingStatus = 'Brewing stand is unavailable'
          renderBrewingUi()
          return
        }
        state.nextItemUseRequestId += 1
        const requestId = `brewing-${String(state.nextItemUseRequestId)}`
        Effect.runSync(collectBrewingPotion(context.gameplayState, {
          requestId,
          actor: Schema.decodeUnknownSync(EntityIdSchema)('mx-gameplay:player-avatar'),
          tick: Schema.decodeUnknownSync(SimulationTickSchema)(Effect.runSync(Ref.get(context.gameplayState.tickCount))),
          address: Schema.decodeUnknownSync(BlockAddressSchema)({
            dimension: Effect.runSync(context.playerApi.dimension), position: activeBrewingStandAt,
          }),
          bottleIndex,
        }))
        context.setPendingBrewingUse(requestId, { kind: 'brewing', action: 'collect' })
        state.brewingStatus = 'Collecting bottle...'
        renderBrewingUi()
        context.renderPlayerUi()
        return
      }
      if (action === 'drink') {
        state.nextItemUseRequestId += 1
        const requestId = `brewing-${String(state.nextItemUseRequestId)}`
        Effect.runSync(useBrewingPotion(context.gameplayState, {
          requestId,
          actor: Schema.decodeUnknownSync(EntityIdSchema)('mx-gameplay:player-avatar'),
          tick: Schema.decodeUnknownSync(SimulationTickSchema)(Effect.runSync(Ref.get(context.gameplayState.tickCount))),
          slotIndex: state.selectedHotbarIndex,
        }))
        context.setPendingBrewingUse(requestId, { kind: 'brewing', action: 'drink' })
        state.brewingStatus = 'Drinking potion...'
        renderBrewingUi()
        context.renderPlayerUi()
      }
    })
  })

  return { renderTradeUi, setTradeOpen, renderBrewingUi, setBrewingOpen }
}

export const updateHostFurnaceState = (
  furnaceStates: Map<string, PersistedFurnaceState>,
  activeFurnaceKey: string | undefined,
  state: PersistedFurnaceState['state'],
): boolean => {
  if (activeFurnaceKey === undefined) return false
  const current = furnaceStates.get(activeFurnaceKey)
  if (current === undefined) return false
  furnaceStates.set(activeFurnaceKey, { ...current, state })
  return true
}

export const furnaceKeyOf = (
  furnace: Pick<PersistedFurnaceState, 'dimension' | 'position'>,
): string => JSON.stringify([
  furnace.dimension,
  furnace.position.x,
  furnace.position.y,
  furnace.position.z,
])
export const createFurnaceStates = (loadedSession: PlatformAdapters['loadedSession']): Map<string, PersistedFurnaceState> =>
  new Map<string, PersistedFurnaceState>(
    (Option.isSome(loadedSession) ? loadedSession.value.state.furnaces : [])
      .map((furnace) => [furnaceKeyOf(furnace), furnace]),
  )

export const hostActiveFurnaceState = (
  furnaceStates: ReadonlyMap<string, PersistedFurnaceState>,
  key: string | undefined,
): PersistedFurnaceState['state'] | undefined => key === undefined ? undefined : furnaceStates.get(key)?.state

export const removeHostInventoryAt = (
  inventory: OwnerBackedInventory,
  ...args: Parameters<PlayerUiRuntimeContext['removeInventoryAt']>
): ReturnType<PlayerUiRuntimeContext['removeInventoryAt']> => Effect.map(
  inventory.removeAt(...args),
  (result) => result._tag === 'Removed'
    ? { _tag: 'Removed', removed: result.removed }
    : { _tag: 'Unavailable' },
)

export const createHostVillagerResidents = (
  loadedSession: PlatformAdapters['loadedSession'],
): Map<string, PersistedVillager> => new Map(
  (Option.isSome(loadedSession) ? loadedSession.value.state.villagers.residents : [])
    .map((villager) => [villager.id, villager]),
)

export const restoreHostWorkstations = (
  loadedSession: PlatformAdapters['loadedSession'],
  metadataStore: WorkstationMetadataRestore['metadataStore'],
  failBoot: HostBootFailure,
): { readonly restoredWorkstations: SessionState['workstations']; readonly respawnLocation: BedRespawnLocation | null; readonly enchantmentSeed: (activeSeed: number) => number } | undefined => {
  const restoredWorkstations = Option.isSome(loadedSession) ? loadedSession.value.state.workstations : undefined
  restoreWorkstationMetadata({ loadedSession, restoredWorkstations, metadataStore })
  const restoredRespawnLocation = restoreHostRespawnLocation(restoredWorkstations?.respawn)
  if (Result.isFailure(restoredRespawnLocation)) {
    failBoot('respawn location decoding failed', restoredRespawnLocation.failure)
    return undefined
  }
  return { restoredWorkstations, respawnLocation: restoredRespawnLocation.success, enchantmentSeed: (activeSeed) => restoredWorkstations?.enchantmentSeed ?? activeSeed }
}

export const createHostInventoryInteractionState = (): {
  readonly selectedHotbarIndex: MutableState<number>
  readonly inventoryFocus: MutableState<InventoryInteractionTarget>
  readonly equipmentActionStatus: MutableState<string>
  readonly inventoryDragSource: MutableState<InventoryDragTarget | undefined>
} => ({
  selectedHotbarIndex: createMutableState(0),
  inventoryFocus: createMutableState<InventoryInteractionTarget>({ kind: 'slot', region: 'hotbar', index: 0 }),
  equipmentActionStatus: createMutableState(''),
  inventoryDragSource: createMutableState<InventoryDragTarget | undefined>(undefined),
})

export const createHostStorageFocusState = (): {
  readonly furnaceFocus: MutableState<FurnaceSlotId>
  readonly furnaceStatus: MutableState<string>
  readonly chestFocus: MutableState<ChestStorageSlotTarget>
  readonly chestSelected: MutableState<ChestStorageSlotTarget | undefined>
  readonly chestStatus: MutableState<string>
} => ({
  furnaceFocus: createMutableState<FurnaceSlotId>('input'),
  furnaceStatus: createMutableState(''),
  chestFocus: createMutableState<ChestStorageSlotTarget>({ region: 'chest', slot: 0 }),
  chestSelected: createMutableState<ChestStorageSlotTarget | undefined>(undefined),
  chestStatus: createMutableState(''),
})

export const createHostDialogPredicates = (
  dialogs: ReturnType<typeof createHostDialogState>,
  isPaused: () => boolean,
): { readonly allowsPointerLock: () => boolean; readonly uiModalOpen: () => boolean } => {
  const uiModalOpen = (): boolean => dialogs.inventoryOpen.get() || dialogs.tradeOpen.get() || dialogs.brewingOpen.get()
  return { allowsPointerLock: () => !uiModalOpen() && !isPaused(), uiModalOpen }
}

export const createHostWorkstationSnapshots = (
  coordinator: GameplayCommitServices['coordinator'],
  brewing: Effect.Success<ReturnType<typeof makeBrewingService>>,
): {
  readonly trades: Effect.Effect<typeof GameplayVillagerTradeSnapshotSchema.Type, unknown>
  readonly brewing: Effect.Effect<Effect.Success<typeof brewing.snapshot>, Effect.Error<typeof brewing.snapshot>>
} => ({
  trades: coordinator.snapshot(GAMEPLAY_VILLAGER_TRADES_OWNER_ID, GameplayVillagerTradeSnapshotSchema)
    .pipe(Effect.map(({ state }) => state)),
  brewing: brewing.snapshot.pipe(Effect.provideService(WorldCommitCoordinator, coordinator)),
})
