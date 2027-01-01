import type { GameplayCommitServices } from '../host-modules'
import type { HostBootFailure } from './host-boot'
import { restoreHostRespawnLocation } from './host-respawn'
import type { BedRespawnLocation } from '../sleep-runtime'
import type { PlayerUiRuntimeContext } from '../player-ui-runtime'
import { createMutableState, type MutableState } from '../mutable-state'
import {
  BlockAddressSchema,
  EntityIdSchema,
  getDisplayName,
  SimulationTickSchema,
  VANILLA_BREWING_RECIPES,
} from '@nerima-games/mc-kernel'
import { WorldCommitCoordinator, type BrewingState, type ItemStack, type makeBrewingService } from '@nerima-games/mc-sim'
import {
  BREWING_INGREDIENTS,
  GAMEPLAY_VILLAGER_TRADES_OWNER_ID,
  POTION_TYPES,
  potionItem,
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
import {
  applyUiLanguage,
  BrewingBottleColorSchema,
  brewingViewModel,
  createBrewingScreen,
  ScreenIndexSchema,
  UiMessageTextSchema,
  type BrewingIntent,
  type ChestStorageSlotTarget,
  type EquipmentSlotId,
  type FurnaceSlotId,
  type InventoryDragTarget,
  type InventoryInteractionTarget,
  type UiLanguage,
} from '@nerima-games/mx-ui'
import { Effect, Option, Ref, Result, Schema } from 'effect'

import { itemDisplayNameOptionsFor } from '../item-icons'
import { inventoryScreenModel } from '../stored-enchantments'
import type { ItemMetadataStore } from '../item-metadata-store'
import { type MultiplayerClientApi } from '../multiplayer-client'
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
  readonly metadataStore: Pick<ItemMetadataStore, 'customNames' | 'containerMetadataLocation'>
}

/** Restores the custom names of the stacks the loaded session still holds. */
export const restoreWorkstationMetadata = ({
  loadedSession,
  restoredWorkstations,
  metadataStore: { customNames, containerMetadataLocation },
}: WorkstationMetadataRestore): void => {
  const resolveMetadataStack = (key: string): ItemStack | null | undefined => {
    if (!Option.isSome(loadedSession)) return undefined
    const { storage, containerStorage } = loadedSession.value.state
    if (/^\d+$/.test(key)) return storage.inventory.slots[Number(key)]
    if (key.startsWith('equipment:')) {
      const slot = key.slice('equipment:'.length)
      return slot in storage.equipment.slots ? storage.equipment.slots[slot as EquipmentSlotId] : undefined
    }
    const location = containerMetadataLocation(key)
    return location === undefined
      ? undefined
      : containerStorage.containers.find((container) => container.id === location.containerId)?.slots[location.slot]
  }
  for (const [slot, name] of Object.entries(restoredWorkstations?.customNames ?? {})) {
    if (resolveMetadataStack(slot) != null) customNames.set(slot, name)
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
  readonly getLanguage: () => UiLanguage
  readonly canvas: HTMLCanvasElement
  readonly state: WorkstationUiState
  readonly isMultiplayer: () => boolean
  readonly readVillagerTrades: () => HostVillagerTrades
  readonly readBrewing: () => BrewingState
  readonly gameplayState: GameplayFrameState
  readonly inventory: Pick<OwnerBackedInventory, 'snapshot'>
  readonly playerApi: Pick<OwnerBackedPlayer, 'dimension'>
  readonly deferToFrameBoundary: (work: () => void) => void
  readonly sendVillagerTradeCommand: MultiplayerClientApi['sendVillagerTradeCommand']
  readonly requestBrewing: MultiplayerClientApi['requestBrewing']
  readonly isBrewingOpenPending: MultiplayerClientApi['isBrewingOpenPending']
  readonly setPendingBrewingUse: (requestId: string, pending: PendingBrewingUse) => void
  readonly playerIsDead: () => boolean
  readonly setInventoryOpen: (open: boolean) => void
  readonly renderCrosshair: () => void
  readonly syncTouchControls: () => void
  readonly renderPlayerUi: () => void
}

export type HostWorkstations = {
  readonly dispose: () => void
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
  const potion = POTION_TYPES.find((type) => potionItem[type] === item)
  return potion === undefined ? undefined : { potion }
}

const brewingIngredientFromItem = (item: string): BrewingIngredient | undefined =>
  BREWING_INGREDIENTS.find((ingredient) => ingredient === item)

const POTION_COLORS: ReadonlyMap<string, string> = new Map([
  ['water_bottle', '#385dc6'],
  ['awkward_potion', '#6a5acd'],
  ['potion_of_swiftness', '#33ebff'],
  ['potion_of_swiftness_ii', '#33ebff'],
  ['potion_of_swiftness_long', '#33ebff'],
  ['potion_of_healing', '#f82423'],
  ['potion_of_healing_ii', '#f82423'],
  ['potion_of_poison', '#4e9331'],
  ['potion_of_regeneration', '#cd5cab'],
])

const uiMessageText = Schema.decodeUnknownSync(UiMessageTextSchema)

const itemNames = (item: string): Readonly<Record<UiLanguage, typeof UiMessageTextSchema.Type>> => {
  const name = (language: UiLanguage) =>
    uiMessageText(Result.getOrThrow(getDisplayName({ id: item, kind: 'item', language })))
  return { ja: name('ja'), en: name('en') }
}

const brewingScreenModel = (brewing: BrewingState) => {
  const recipe = VANILLA_BREWING_RECIPES.find((candidate) =>
    candidate.ingredient === brewing.ingredient?.item
    && brewing.bottles.some((bottle) => bottle?.item === candidate.input))
  const model = brewingViewModel(brewing)
  const bottleDetail = (bottle: (typeof model.bottles)[number]) => bottle.stack === undefined
    ? null
    : {
        color: Schema.decodeUnknownSync(BrewingBottleColorSchema)(POTION_COLORS.get(bottle.stack.item) ?? POTION_COLORS.get('water_bottle')),
        tooltip: itemNames(bottle.stack.item),
      }
  return {
    brewing: model,
    bottleDetails: [bottleDetail(model.bottles[0]), bottleDetail(model.bottles[1]), bottleDetail(model.bottles[2])] as const,
    // The screen reads the result only while a brew is in progress, which implies a recipe.
    resultName: recipe === undefined ? { ja: uiMessageText('-'), en: uiMessageText('-') } : itemNames(recipe.output),
    resultCount: Schema.decodeUnknownSync(ScreenIndexSchema)(
      brewing.bottles.filter((bottle) => bottle !== undefined && bottle.item === recipe?.input).length,
    ),
  }
}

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
  const tradeClick = (event: MouseEvent): void => {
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
  }
  tradeParent.addEventListener('click', tradeClick)

  let brewingView: {
    readonly host: HTMLElement
    readonly screen: ReturnType<typeof createBrewingScreen>
    readonly status: HTMLElement
  } | undefined

  // mx-ui's CollectBottle intent does not say which bottle slot was pressed.
  let pressedBottleIndex: number | undefined

  const mountBrewingView = (): NonNullable<typeof brewingView> => {
    const host = document.createElement('div')
    host.addEventListener('click', (event) => {
      const slots = [...host.querySelectorAll('[data-mx-ui="brewing-screen-slot"]')]
      const pressed = slots.findIndex((slot) => slot.contains(event.target as Node))
      // The fuel and ingredient slots precede the bottle slots.
      pressedBottleIndex = pressed >= 2 ? pressed - 2 : undefined
    }, { capture: true })
    const screen = createBrewingScreen(document, host, { brewing: { onIntent: (intent) => dispatchBrewing(intent) } })
    const status = document.createElement('p')
    status.className = 'brewing-status'
    status.setAttribute('role', 'status')
    // The status precedes the screen so a failure reason is not below a screen taller than the window.
    brewingParent.replaceChildren(status, host)
    Result.getOrThrow(applyUiLanguage(host, context.getLanguage()))
    return { host, screen, status }
  }

  const renderBrewingUi = (): void => {
    if (!state.brewingOpen.get()) {
      brewingParent.replaceChildren()
      brewingView = undefined
      return
    }
    brewingView ??= mountBrewingView()
    const { host, screen, status } = brewingView
    const brewing = context.readBrewing()
    const inventory = Effect.runSync(context.inventory.snapshot)
    Result.getOrThrow(screen.render({
      ...brewingScreenModel(brewing),
      inventory: inventoryScreenModel({
        inventory,
        selectedHotbarIndex: state.selectedHotbarIndex,
        durabilityBySlot: undefined,
        carried: undefined,
        armour: undefined,
        offhand: undefined,
        crafting: undefined,
        mergeableSlotIndices: undefined,
      }, itemDisplayNameOptionsFor(context.getLanguage())),
    }))
    const collect = host.querySelector<HTMLButtonElement>('[data-brewing-operation="collect-bottle"]')
    if (collect !== null) collect.disabled = brewing.brewProgressSecs > 0
      && !(context.isMultiplayer() && Effect.runSync(context.isBrewingOpenPending()))
    status.textContent = state.brewingStatus
  }

  let brewingSession = 0
  const setBrewingOpen = (open: boolean): void => {
    if (open && context.playerIsDead()) return
    brewingSession += 1
    if (open && state.tradeOpen.get()) setTradeOpen(false)
    if (open && state.inventoryOpen.get()) context.setInventoryOpen(false)
    state.brewingOpen.set(open)
    if (!open) {
      state.activeBrewingStandAt = undefined
    }
    state.brewingStatus = ''
    brewingParent.hidden = !open
    setHostBrewingDialogAttributes(brewingParent, open)
    if (open && context.isMultiplayer()) Effect.runSync(context.requestBrewing({ _tag: 'open' }))
    renderBrewingUi()
    context.renderCrosshair()
    context.syncTouchControls()
    if (open && document.pointerLockElement === canvas) document.exitPointerLock()
  }

  // Queue against the owners at the frame boundary; the stage alone consumes
  // storage, and the result drain presents the correlated outcome.
  const dispatchBrewing = ({ _tag: action }: BrewingIntent): void => {
    const requestedBottleIndex = pressedBottleIndex
    const session = brewingSession
    deferToFrameBoundary(() => {
      // The frame can close the stand before this runs.
      if (!state.brewingOpen.get() || session !== brewingSession) return
      if (action === 'Close') {
        setBrewingOpen(false)
        return
      }
      if (action === 'InsertSelectedItem') {
        const selected = Effect.runSync(context.inventory.snapshot).slots[state.selectedHotbarIndex]
        if (selected === undefined) {
          state.brewingStatus = 'Select brewing fuel, a bottle, or an ingredient'
          renderBrewingUi()
          return
        }
        const bottle = brewingBottleFromItem(selected.item)
        const ingredient: BrewingIngredient | undefined = brewingIngredientFromItem(selected.item)
        if (selected.item !== 'blaze_powder' && bottle === undefined && ingredient === undefined) {
          state.brewingStatus = 'That item cannot be used for brewing'
          renderBrewingUi()
          return
        }
        let bottleIndex = bottle === undefined ? undefined
          : context.readBrewing().bottles.findIndex((slot) => slot === undefined)
        if (bottleIndex === -1 && context.isMultiplayer() && Effect.runSync(context.isBrewingOpenPending())) {
          bottleIndex = 0
        }
        if (bottleIndex === -1) {
          state.brewingStatus = 'Cannot insert item: Occupied'
          renderBrewingUi()
          return
        }
        if (context.isMultiplayer()) {
          const slot = state.selectedHotbarIndex
          Effect.runSync(context.requestBrewing(selected.item === 'blaze_powder'
            ? { _tag: 'insert-fuel', slot }
            : bottleIndex !== undefined
              ? { _tag: 'insert-bottle', slot, bottleIndex }
              : { _tag: 'insert-ingredient', slot }))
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
      if (action === 'CollectBottle') {
        if (context.isMultiplayer()) {
          Effect.runSync(context.requestBrewing({ _tag: 'collect-selection', bottleIndex: requestedBottleIndex }))
          return
        }
        const brewing = context.readBrewing()
        if (brewing.brewProgressSecs > 0) {
          state.brewingStatus = 'Cannot collect bottle: Brewing'
          renderBrewingUi()
          return
        }
        const bottleIndex = requestedBottleIndex ?? brewing.bottles.findIndex((slot) => slot !== undefined)
        if (brewing.bottles[bottleIndex] === undefined) {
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
      if (action === 'DrinkPotion') {
        if (context.isMultiplayer()) {
          Effect.runSync(context.requestBrewing({ _tag: 'drink', slot: state.selectedHotbarIndex }))
          return
        }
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
  }

  return { renderTradeUi, setTradeOpen, renderBrewingUi, setBrewingOpen, dispose: () => tradeParent.removeEventListener('click', tradeClick) }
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

export const finishHostFurnaceBreak = (context: {
  readonly furnaceStates: Map<string, PersistedFurnaceState>
  readonly pendingFurnaceAdvances: Map<string, string>
  readonly deferredFurnaceAdvanceSecs: Map<string, number>
  readonly pendingFurnaceExperience: Array<NonNullable<PersistedFurnaceState['state']['output']>>
}, key: string, furnace: PersistedFurnaceState): void => {
  context.furnaceStates.delete(key)
  context.deferredFurnaceAdvanceSecs.delete(key)
  for (const [requestId, pendingKey] of context.pendingFurnaceAdvances) if (pendingKey === key) context.pendingFurnaceAdvances.delete(requestId)
  if (furnace.state.output !== undefined) context.pendingFurnaceExperience.push(furnace.state.output)
}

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
