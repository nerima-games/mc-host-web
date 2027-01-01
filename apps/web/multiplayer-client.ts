import { playAudioEvent, type AudioRuntime } from './audio-runtime'
import { type MutableState } from './mutable-state'
import type { SlotCommandChannel } from './slot-command-steps'
import { browserClock } from './clock'
import { Data, Effect, Option, Queue, Result, Schema, type Brand } from 'effect'
import type { YieldableError } from 'effect/Cause'
import {
  BlockAxis,
  blockIdOf,
  blockPosition,
  blockTypeOfId,
  EntityHealthPoints,
  InterpolationFraction,
  isBlockType,
  isDimension,
  isItemType,
  itemStackFromUnknown,
  position,
  PositionAxis,
  type BrewingState,
  type ItemStackFailure,
  type ItemType,
  type Position as Vec3,
} from '@nerima-games/mc-kernel'
import {
  CONTAINER_STORAGE_SNAPSHOT_VERSION,
  durabilityForItem,
  equipmentItem,
  EQUIPMENT_SLOTS,
  BrewingServiceStateSchema,
  emptyBrewingState,
  HungerPoints,
  makeTimeService,
  makeVehicleService,
  makeWeatherService,
  OccupantId,
  TotalExperience,
  validateContainerStorageSnapshot,
  validatePlayerStorageSnapshot,
  validateWeatherState,
  type ContainerStorageSnapshot,
  type ContainerSlot,
  type ContainerStorageValidationError,
  type EquipmentItemFailure,
  type ItemStack,
  type PlayerStorage,
  type PlayerStorageValidationError,
  type Vehicle,
  type WeatherValidationFailure,
  type BrewingFailure,
  type WorldCommitCoordinatorError,
} from '@nerima-games/mc-sim'
import {
  BrewingCommand,
  DrinkPotionCommand,
  brewingStateFromWire,
  CommandId,
  EntityId,
  furnaceStateFromWire,
  makeMultiplayerHostWithClientSync,
  type makeMultiplayerHost,
  type TransportError,
  type ReplicatedOwnerRegistry,
  AuthoritativeClientState,
  createReplicatedOwnerRegistry,
  SnapshotTransferReceiver,
  PlayerId,
  PlayerName,
  TransportPort,
  WorldId,
  type AuthoritativeEntityState,
  type BrewingAction,
  type BrewingWireConversionFailure,
  type FurnaceWireConversionFailure,
  type MultiplayerHost,
  type NetworkMessage,
} from '@nerima-games/mx-multiplayer'
import {
  GAMEPLAY_BREWING_OWNER_ID,
  GAMEPLAY_VILLAGER_TRADES_OWNER_ID,
  GameplayVillagerTradeSnapshotSchema,
  type GeneratedWorld,
  restoreStatusEffects,
  StatusEffectStateSchema,
  type EnchantedItem,
  type GameplayFrameState,
  type MobBehaviour,
  type WeatherState,
} from '@nerima-games/mx-gameplay'
import { PICKUP_RETRY_TICKS } from './dropped-item-pickup'
import { enchantedItemWithLevels, withEnchantments } from './enchanted-item-state'
import type { GameplayCommitServices } from './host-modules'
import { validateMultiplayerUrl } from './multiplayer-url'
import type { ServerBlockOverlay } from './server-block-overlay'
import type { DropRequest } from './tick/basic-controls'
import { namespacedKey } from './storage-namespace'
import type { OwnerBackedWorld, UpdatePlayerStorage } from './owner-backed-services'
import {
  initialSleepRuntimeState,
  enterSleep,
  sleepRatioFromPercentage,
} from './sleep-runtime'
import {
  applySleepCommandResult,
  applySleepEvents,
  type AnvilCommand,
  type AnvilCommandResult,
  type CraftingCommand,
  type CraftingCommandResult,
  type EnchantingCommand,
  type EnchantingCommandResult,
  type PlayerDamageCommand,
  type PlayerDamageCommandResult,
  sleepClientFromSnapshot,
  restoreWitherRuntime,
  type SleepClientState,
} from '@nerima-games/mc-server/shared'
import {
  launchRuntimeEyeOfEnder,
  initialEyeOfEnderRuntimeState,
} from './eye-of-ender-runtime'
import {
  type PersistedFurnaceState,
  type PersistedLeverState,
  type SessionState,
} from './session-persistence'

import {
  makeBrowserWebSocketTransport,
  type BrowserWebSocketTransport,
} from './multiplayer-websocket'

export type MultiplayerQuery = {
  readonly url: string
  readonly player: PlayerId
  readonly name: PlayerName
}

export type RemotePlayer = {
  readonly name: PlayerName
  readonly world: WorldId
  readonly at: { readonly x: number; readonly y: number; readonly z: number }
  readonly facing: { readonly yawRadians: number; readonly pitchRadians: number }
  readonly health?: number
}

export type MultiplayerRuntime = {
  readonly query: MultiplayerQuery
  readonly host: MultiplayerHost
  readonly transport: BrowserWebSocketTransport
  readonly players: Map<PlayerId, RemotePlayer>
}

export type WithoutAuthority<T> = T extends unknown
  ? Omit<T, 'commandId' | 'player' | 'world' | 'expectedRevision'>
  : never

export const readMultiplayerQuery = (search: string): MultiplayerQuery | undefined => {
  const query = new URLSearchParams(search)
  const url = query.get('multiplayer')
  const player = query.get('player')
  const name = query.get('multiplayerName')
  if (url === null || player === null || name === null || player.length === 0 || name.length === 0) {
    return undefined
  }
  try {
    const parsed = new URL(url)
    if (parsed.protocol !== 'ws:' && parsed.protocol !== 'wss:') return undefined
  } catch {
    return undefined
  }
  return { url, player: PlayerId.make(player), name: PlayerName.make(name) }
}

export const multiplayerReconnectTokenKey = (
  url: string,
  worldId: string,
  player: PlayerId,
): string => namespacedKey(`multiplayer-reconnect:${JSON.stringify([url, worldId, String(player)])}`)

export const multiplayerRegistrationTokenKey = (
  url: string,
  worldId: string,
  player: string,
): string => namespacedKey(`multiplayer-registration:${JSON.stringify([url, worldId, player])}`)

export type MultiplayerCommandIds<CommandIdValue> = Readonly<{
  commandIdFor: (scope: string, sequence: number) => CommandIdValue
  requestIdFor: (scope: string, sequence: number) => string
}>

export const makeMultiplayerCommandIds = <CommandIdValue>(
  sessionId: string,
  makeCommandId: (value: string) => CommandIdValue,
): MultiplayerCommandIds<CommandIdValue> => ({
  commandIdFor: (scope: string, sequence: number) =>
    makeCommandId(`${scope}-${sessionId}-${String(sequence)}`),
  requestIdFor: (scope: string, sequence: number) => `${scope}-${sessionId}-${String(sequence)}`,
})

export const makeMultiplayerChatCommand = (
  multiplayer: { readonly query: { readonly player: PlayerId } } | undefined,
  handshakeComplete: boolean,
  input: string,
): Extract<NetworkMessage, { readonly _tag: 'Chat' }> | undefined => {
  const text = input.trim()
  if (multiplayer === undefined || !handshakeComplete || text.length === 0) return undefined
  return {
    _tag: 'Chat',
    player: multiplayer.query.player,
    text: text.slice(0, 256),
  }
}

export const setMultiplayerChatVisibility = (
  multiplayerChat: Pick<HTMLElement, 'hidden'>,
  multiplayer: Pick<MultiplayerRuntime, 'query' | 'host'> | undefined,
): void => {
  multiplayerChat.hidden = multiplayer === undefined
}

type EffectValue<T> = T extends Effect.Effect<infer A, infer _E, infer _R> ? A : never
type Dimension = SessionState['dimension']
type World = GeneratedWorld<MobBehaviour>
type TimeService = EffectValue<ReturnType<typeof makeTimeService>>
type WeatherService = EffectValue<ReturnType<typeof makeWeatherService>>
type VehicleService = EffectValue<ReturnType<typeof makeVehicleService>>
type EnderDragonSnapshot = EffectValue<GameplayFrameState['enderDragonEncounter']['snapshot']>
type ClientChunkContext = Readonly<{
  dimension: Dimension
  chunkStore: World['chunkStore']
}>

export type MultiplayerInventorySelection = Readonly<{
  source: number
  remaining: number
  mode: 'all' | 'split'
}>

export type QueuedPlayerDamage = Readonly<{
  readonly amount: number
  readonly minimumHealthPoints: number
}>

export type MultiplayerConnectionContext = {
  readonly sessionId: string
  readonly search: string
  readonly href: string
  readonly getSessionStorage: () => Pick<Storage, 'getItem' | 'removeItem'>
  readonly getLocalStorage: () => Pick<Storage, 'getItem' | 'setItem'>
  readonly failBoot: (message: string) => void
}

export type MultiplayerClientContext = {
  readonly multiplayer: MultiplayerRuntime | undefined
  readonly ui: {
    readonly canvas: Pick<HTMLCanvasElement, 'setAttribute'>
    readonly multiplayerStatus: Pick<HTMLOutputElement, 'hidden' | 'textContent'>
    readonly multiplayerChat: Pick<HTMLElement, 'hidden'>
    readonly multiplayerChatLog: Pick<HTMLOListElement, 'append' | 'childElementCount' | 'firstElementChild'>
    /** Feeds the chat overlay's history. */
    readonly recordChat: (name: string, text: string) => void
  }
  readonly state: {
    readonly inventoryOpen: MutableState<boolean>
    inventoryMode: 'player' | 'creative' | 'craftingTable' | 'furnace' | 'chest' | 'anvil' | 'enchanting'
    readonly tradeOpen: MutableState<boolean>
    activeVillagerId: string | undefined
    readonly brewingOpen: MutableState<boolean>
    brewingStatus: string
    tradeStatus: string
    enchantmentSeed: number
    anvilName: string
    anvilStatus: string
    enchantingStatus: string
    readonly customNames: Map<string, string>
    eyeOfEnderRuntimeState: ReturnType<typeof initialEyeOfEnderRuntimeState>
    sleepRuntimeState: ReturnType<typeof initialSleepRuntimeState>
    witherRevision: number
    witherRuntimeState: ReturnType<typeof restoreWitherRuntime>
    authoritativeEnderDragonSnapshot: EnderDragonSnapshot
    enderDragonRevision: number
    redstoneDirty: boolean
    readonly leverStates: Map<string, PersistedLeverState>
    readonly poweredRails: Set<string>
    fishingResult: string
    networkFishingState: { readonly phase: 'idle' | 'waiting' | 'bite' | 'escaped'; readonly result: string }
    readonly furnaceStates: Map<string, PersistedFurnaceState>
    activeFurnaceKey: string | undefined
    activeChestId: string | undefined
    selectedHotbarIndex: number
    chestStatus: string
    furnaceStatus: string
    authoritativeLightning: Readonly<{ sequence: number; at: Vec3; expiresAtSecs: number }> | undefined
    readonly multiplayerEntities: Map<string, AuthoritativeEntityState>
    /** The drops whose pickup the server refused, with the first tick at which each may be asked for again. */
    readonly pickupRetryTicks: Map<string, number>
    multiplayerInventorySelection: MultiplayerInventorySelection | null
    queuedPlayerDamages: QueuedPlayerDamage[]
    pendingCrafting: { readonly commandId: string; readonly acceptedRevision: number | null } | null
    activeBrewingStandAt: { readonly x: number; readonly y: number; readonly z: number } | undefined
    closeChestOnFacilityIdle: boolean
    networkSleepState: SleepClientState
    nextSleepRequest: number
    appliedNightSkipRevision: number | null
    multiplayerRejection: string
    multiplayerHandshakeComplete: boolean
    multiplayerClosed: boolean
    lastPlayerMoveSentAt: number
    lastPlayerMoveSent: {
      readonly world: WorldId
      readonly at: { readonly x: number; readonly y: number; readonly z: number }
      readonly facing: { readonly yawRadians: number; readonly pitchRadians: number }
    } | undefined
  }
  readonly services: {
    /** Runs `work` at the next frame boundary, for DOM events that read the world. */
    readonly deferToFrameBoundary: (work: () => void) => void
    readonly ticksTotal: () => number
    readonly world: Pick<OwnerBackedWorld, 'inventory' | 'vitals'>
    readonly updatePlayerStorage: UpdatePlayerStorage
    /** The stack in the player's inventory slot, undefined when it is empty. */
    readonly playerSlotStack: (slot: number) => Readonly<{ item: string; count: number }> | undefined
    readonly gameplayState: GameplayFrameState
    /** The gameplay owners' commit services; server deltas for owner state are committed through them. */
    readonly gameplayCommit: GameplayCommitServices
    readonly playerApi: OwnerBackedWorld['player']
    readonly time: TimeService
    readonly weather: WeatherService
    readonly currentChunkContext: () => ClientChunkContext
    readonly getEnchantingTable: () => { readonly at: { readonly x: number; readonly y: number; readonly z: number }; readonly bookshelfCount: number } | undefined
    readonly getOrCreateDimensionChunkContext: (dimension: Dimension) => ClientChunkContext
    /** Keeps a server block for chunks that load later; the chunk store drops writes to them. */
    readonly rememberServerBlock: ServerBlockOverlay['record']
    readonly leverKeyOf: (lever: Pick<PersistedLeverState, 'dimension' | 'position'>) => string
    readonly vehicleById: (id: string) => Vehicle | undefined
    readonly vehicleService: VehicleService
    readonly applyAuthoritativeVehicle: (vehicle: DecodedVehicle) => void
    readonly alignActiveDimension: (dimension: Dimension) => void
    readonly resetSimState: (reset: boolean) => void
    readonly presentWeather: (state: WeatherState) => void
    readonly queueEndAudio: (cue: 'eyeThrow' | 'dragonHurt', position: Vec3) => void
    readonly playEnchantCueAtPlayer: () => void
    readonly audio: Pick<AudioRuntime, 'play'>
    readonly endDragonPosition: () => MultiplayerPosition
    readonly craftingStaleRetryLimit: number
  }
  readonly callbacks: {
    /** Runs when the pending inventory or facility command is accepted and applied, or rejected for good. */
    readonly slotCommandSettled: (channel: SlotCommandChannel, accepted: boolean) => void
    readonly getInventoryInteraction: () => {
      readonly state: () => {
        readonly grid: {
          readonly width: number
          readonly height: number
          readonly cells: ReadonlyArray<{ readonly item: ItemStack['item'] } | undefined>
        }
      }
      readonly confirmCraftOnce: () => Effect.Effect<unknown, import('@nerima-games/mc-sim').ItemStackFailure>
    }
    readonly renderPlayerUi: () => void
    readonly renderTradeUi: () => void
    readonly renderBrewingUi: () => void
    readonly setInventoryOpen: (open: boolean) => void
  }
}

type MultiplayerPosition = Readonly<{ x: number; y: number; z: number }>

type UnknownNetworkNameFields = {
  readonly kind: 'block' | 'item'
  readonly name: string
}

/** A server message named a block or item this client does not know. */
type UnknownNetworkName = YieldableError &
  UnknownNetworkNameFields & { readonly _tag: 'UnknownNetworkName' }

const UnknownNetworkName: new (fields: UnknownNetworkNameFields) => UnknownNetworkName =
  Data.TaggedError('UnknownNetworkName')

type InvalidFurnaceIdFields = {
  readonly furnaceId: string
}

/** A server furnace id that this client does not know and that does not encode a location. */
type InvalidFurnaceId = YieldableError &
  InvalidFurnaceIdFields & { readonly _tag: 'InvalidFurnaceId' }

const InvalidFurnaceId: new (fields: InvalidFurnaceIdFields) => InvalidFurnaceId =
  Data.TaggedError('InvalidFurnaceId')

/** Why a server message's state cannot be represented in the local world. */
type InvalidServerStateFailure =
  | Brand.BrandError
  | UnknownNetworkName
  | InvalidFurnaceId
  | ItemStackFailure
  | EquipmentItemFailure
  | FurnaceWireConversionFailure
  | BrewingWireConversionFailure
  | Schema.SchemaError
  | PlayerStorageValidationError
  | ContainerStorageValidationError
  | WeatherValidationFailure

type InvalidServerStateFields = {
  readonly what: string
  readonly failure: InvalidServerStateFailure
}

/** A server message did not decode, so none of it was applied. */
type InvalidServerState = YieldableError &
  InvalidServerStateFields & { readonly _tag: 'InvalidServerState' }

const InvalidServerState: new (fields: InvalidServerStateFields) => InvalidServerState =
  Data.TaggedError('InvalidServerState')

type ClientServices = MultiplayerClientContext['services']
type ClientInventoryInteraction = ReturnType<MultiplayerClientContext['callbacks']['getInventoryInteraction']>

/** Why a local owner refused decoded server state. */
type ServerStateApplyFailure =
  | Effect.Error<ClientServices['world']['vitals']['snapshot']>
  | Effect.Error<ReturnType<ClientServices['world']['vitals']['restore']>>
  | Effect.Error<ClientServices['world']['inventory']['storageSnapshot']>
  | Effect.Error<ReturnType<ClientServices['world']['inventory']['restoreStorage']>>
  | Effect.Error<ReturnType<ClientServices['world']['inventory']['restoreContainerStorage']>>
  | Effect.Error<ReturnType<ClientServices['weather']['applyTransition']>>
  | Effect.Error<ReturnType<ClientServices['playerApi']['restore']>>
  | Effect.Error<ClientServices['playerApi']['dimension']>
  | Effect.Error<ReturnType<typeof restoreStatusEffects>>
  | BrewingFailure
  | Effect.Error<ReturnType<ClientChunkContext['chunkStore']['setBlock']>>
  | Effect.Error<ReturnType<ClientInventoryInteraction['confirmCraftOnce']>>
  | WorldCommitCoordinatorError

type ServerStateNotAppliedFields = {
  readonly what: string
  readonly failure: ServerStateApplyFailure
}

/** A local owner refused a decoded server message. */
type ServerStateNotApplied = YieldableError &
  ServerStateNotAppliedFields & { readonly _tag: 'ServerStateNotApplied' }

const ServerStateNotApplied: new (fields: ServerStateNotAppliedFields) => ServerStateNotApplied =
  Data.TaggedError('ServerStateNotApplied')

type ServerStateFailure = InvalidServerState | ServerStateNotApplied

type ServerProtocolVersionMismatchFields = {
  /** Frames dropped for their protocol version since the connection opened. */
  readonly droppedFrames: number
}

/**
 * The server sends frames at a protocol version other than this build's, so
 * mx-multiplayer drops each of them before the client sees it.
 */
type ServerProtocolVersionMismatch = YieldableError &
  ServerProtocolVersionMismatchFields & { readonly _tag: 'ServerProtocolVersionMismatch' }

const ServerProtocolVersionMismatch: new (fields: ServerProtocolVersionMismatchFields) => ServerProtocolVersionMismatch =
  Data.TaggedError('ServerProtocolVersionMismatch')

/** Re-sends of a brewing command the server refused because its revision had moved on. */
export const BREWING_STALE_RETRY_LIMIT = 4

const BREWING_WAITING_STATUS = 'Waiting for the multiplayer server...'
const BREWING_LOADING_STATUS = 'Loading brewing stand...'

const invalidServerState = (what: string) => (failure: InvalidServerStateFailure): InvalidServerState =>
  new InvalidServerState({ what, failure })

const appliedAs = <A>(
  what: string,
  effect: Effect.Effect<A, ServerStateApplyFailure>,
): Effect.Effect<A, ServerStateNotApplied> =>
  Effect.mapError(effect, (failure) => new ServerStateNotApplied({ what, failure }))

const networkPosition = (at: MultiplayerPosition): Result.Result<Vec3, Brand.BrandError> =>
  Result.gen(function* () {
    return position(
      yield* PositionAxis.result(at.x),
      yield* PositionAxis.result(at.y),
      yield* PositionAxis.result(at.z),
    )
  })

const networkItemType = (name: string): Result.Result<ItemType, UnknownNetworkName> =>
  isItemType(name) ? Result.succeed(name) : Result.fail(new UnknownNetworkName({ kind: 'item', name }))

const dimensionFromWorld = (worldId: WorldId): Dimension | undefined =>
  isDimension(worldId) ? worldId : undefined

type NetworkWorldSnapshot = Extract<NetworkMessage, { readonly _tag: 'WorldSnapshot' }>
type NetworkAuthoritativeSnapshot = Extract<NetworkMessage, { readonly _tag: 'AuthoritativeSnapshot' }>
type NetworkVitalsState = Extract<NetworkMessage, { readonly _tag: 'PlayerVitalsDelta' }>['state']
type NetworkInventoryState = Extract<NetworkMessage, { readonly _tag: 'PlayerInventoryDelta' }>['state']
type NetworkVillagerTradeState = Extract<NetworkMessage, { readonly _tag: 'VillagerTradeDelta' }>['state']
type NetworkTimeWeatherState = Extract<NetworkMessage, { readonly _tag: 'WorldTimeWeatherDelta' }>['state']
type NetworkContainerState = Extract<NetworkMessage, { readonly _tag: 'ContainerDelta' }>['state']
type NetworkFurnaceState = Extract<NetworkMessage, { readonly _tag: 'FurnaceDelta' }>['state']
type FurnaceLocation = Pick<PersistedFurnaceState, 'dimension' | 'position'>

// Every decoder below only reads: it turns one server value into a value the
// local owners accept, or fails without touching any state. A message is
// applied only after every part of it decoded.

/** The bounds mc-server encodes its replicated block frames within. */
export const MULTIPLAYER_REPLICATION_OWNERS: ReplicatedOwnerRegistry = Result.getOrThrow(createReplicatedOwnerRegistry([], {
  maxCollectionItems: 31_148,
  maxDeltaBlockChanges: 31_148,
  maxSnapshotBlockReads: 31_148,
  maxDepth: 13,
  maxDeltaFrameBytes: 4_194_304,
  maxSnapshotFrameBytes: 4_194_304,
  maxRegisteredOwners: 0,
  ownerStates: [],
}))

/**
 * The server reports block edits only as C4 replication frames, which a host
 * without client sync drops as malformed. Each call holds one connection's state.
 */
export const makeMultiplayerClientHost: typeof makeMultiplayerHost = Effect.suspend(() =>
  makeMultiplayerHostWithClientSync({
    owners: MULTIPLAYER_REPLICATION_OWNERS,
    state: new AuthoritativeClientState(),
    transfers: Result.getOrThrow(SnapshotTransferReceiver.make({
      maxChunkBytes: 262_144,
      maxChunkCount: 64,
      maxQueuedDeltaBytes: 4_194_304,
      maxQueuedDeltaCount: 256,
      maxTotalBytes: 4_194_304,
    })),
  }))

/** A block in a world this client does not host decodes to `undefined` and is skipped. */
const decodeNetworkBlock = (worldId: WorldId, at: MultiplayerPosition, block: string | null) => {
  const dimension = dimensionFromWorld(worldId)
  const blockName = block ?? 'air'
  return Result.mapError(Result.gen(function* () {
    if (dimension === undefined) return undefined
    const cell = blockPosition(
      yield* BlockAxis.result(at.x),
      yield* BlockAxis.result(at.y),
      yield* BlockAxis.result(at.z),
    )
    const id = isBlockType(blockName) ? blockIdOf(blockName) : Option.none()
    if (Option.isNone(id)) return yield* Result.fail(new UnknownNetworkName({ kind: 'block', name: blockName }))
    return { dimension, cell, id: id.value }
  }), invalidServerState('block'))
}

const decodeWorldSnapshot = (message: NetworkWorldSnapshot) =>
  Result.map(
    Result.all(message.blocks.map((block) => decodeNetworkBlock(block.world, block.at, block.block))),
    (blocks) => ({ message, blocks: blocks.filter((edit) => edit !== undefined) }),
  )

const decodeNetworkVitals = (state: NetworkVitalsState) =>
  Result.mapError(Result.gen(function* () {
    return {
      healthPoints: yield* EntityHealthPoints.result(state.health),
      hungerPoints: yield* HungerPoints.result(state.hunger),
      totalExperience: yield* TotalExperience.result(state.experience),
    }
  }), invalidServerState('vitals'))

const OLD_SHIELD_STACK_SIZE = 64

/**
 * A server on a kernel older than 0.23 stacks shields. Showing one per slot keeps
 * the rest of its state usable; the server still holds the others.
 */
const unstackShield = <Stack extends Readonly<{ item: string; count: number }>>(stack: Stack): Stack =>
  stack.item === 'shield' && Number.isInteger(stack.count) && stack.count > 1 && stack.count <= OLD_SHIELD_STACK_SIZE
    ? { ...stack, count: 1 }
    : stack

const networkItemStack = (stack: Readonly<{ item: string; count: number }>) => {
  const { item, count } = unstackShield(stack)
  return itemStackFromUnknown(item, count)
}

/** The server's inventory over the local storage, validated as `restoreStorage` validates it. */
const decodeNetworkInventory = (state: NetworkInventoryState, storage: PlayerStorage) =>
  Result.mapError(Result.gen(function* () {
    const slots: Array<ItemStack | undefined> = []
    for (const stack of state.slots) {
      slots.push(stack === null ? undefined : yield* networkItemStack(stack))
    }
    const equipmentSlots = { ...storage.equipment.slots }
    if (state.equipment !== undefined) {
      for (const slot of EQUIPMENT_SLOTS) {
        const stack = state.equipment[slot]
        if (stack === null) {
          equipmentSlots[slot] = null
          continue
        }
        const equipped = yield* itemStackFromUnknown(stack.item, stack.count)
        equipmentSlots[slot] = yield* equipmentItem(equipped, stack.durability ?? durabilityForItem(equipped.item))
      }
    }
    const validated = validatePlayerStorageSnapshot({
      inventory: { slots },
      inventoryDurability: slots.map((stack, index) => {
        const durability = state.slots[index]?.durability ?? state.durability?.[index] ?? undefined
        if (durability !== undefined) return durability
        const previous = storage.inventory.slots[index]
        return previous?.item === stack?.item
          ? storage.inventoryDurability[index]
          : stack === undefined ? null : durabilityForItem(stack.item)
      }),
      equipment: { slots: equipmentSlots },
    })
    if (validated._tag !== 'Valid') return yield* Result.fail(validated.error)
    return { storage: validated.storage, selectedSlot: state.selectedSlot }
  }), invalidServerState('inventory'))

const decodeNetworkVillagerTrade = (state: NetworkVillagerTradeState) =>
  Result.mapError(Result.gen(function* () {
    const offers = new Map<string, Readonly<{
      input: Readonly<{ item: ItemType; count: number }>
      output: Readonly<{ item: ItemType; count: number }>
      uses: number
      maxUses: number
    }>>()
    for (const offer of state.offers) {
      const input = offer.input[0]
      if (input === undefined) continue
      offers.set(offer.offerId, {
        input: { item: yield* networkItemType(input.item), count: input.count },
        output: { item: yield* networkItemType(offer.output.item), count: offer.output.count },
        uses: offer.uses,
        maxUses: offer.maxUses,
      })
    }
    return { villagerId: state.villagerId, offers }
  }), invalidServerState('villager trade'))

// The server counts tick 0 as sunrise; the host clock counts fraction 0 as midnight.
const SERVER_SUNRISE_ON_HOST_CLOCK = 0.25

const decodeNetworkTimeWeather = (state: NetworkTimeWeatherState) =>
  Result.gen(function* () {
    const serverDay = yield* Result.mapError(
      InterpolationFraction.result(state.timeOfDay / 24_000),
      invalidServerState('time of day'),
    )
    return {
      timeOfDay: yield* Result.mapError(
        InterpolationFraction.result((serverDay + SERVER_SUNRISE_ON_HOST_CLOCK) % 1),
        invalidServerState('time of day'),
      ),
      weather: yield* Result.mapError(
        validateWeatherState({ weather: state.weather, remainingSecs: 300 }),
        invalidServerState('weather'),
      ),
    }
  })

const decodeNetworkContainer = (state: NetworkContainerState) =>
  Result.mapError(Result.gen(function* () {
    const slots: Array<ContainerSlot> = []
    for (const stack of state.slots) {
      if (stack === null) {
        slots.push(null)
        continue
      }
      const held = yield* networkItemStack(stack)
      slots.push({ ...held, durability: stack.durability ?? durabilityForItem(held.item) })
    }
    return { id: state.containerId, kind: state.kind, slots }
  }), invalidServerState('container'))

/** The whole container storage, validated as `restoreContainerStorage` validates it. */
const decodeNetworkContainers = (
  containers: ReadonlyArray<unknown>,
): Result.Result<ContainerStorageSnapshot, InvalidServerState> => {
  const validated = validateContainerStorageSnapshot({ version: CONTAINER_STORAGE_SNAPSHOT_VERSION, containers })
  return validated._tag === 'Valid'
    ? Result.succeed({ version: CONTAINER_STORAGE_SNAPSHOT_VERSION, containers: validated.storage.containers })
    : Result.fail(new InvalidServerState({ what: 'container', failure: validated.error }))
}

/** A furnace id the client has not seen names its location as `[dimension, x, y, z]`. */
const furnaceLocationFromId = (furnaceId: string): Result.Result<FurnaceLocation, InvalidFurnaceId> => {
  const invalid = Result.fail(new InvalidFurnaceId({ furnaceId }))
  const parsed = Result.try((): unknown => JSON.parse(furnaceId))
  if (Result.isFailure(parsed) || !Array.isArray(parsed.success) || parsed.success.length !== 4) return invalid
  const [dimension, x, y, z]: ReadonlyArray<unknown> = parsed.success
  if (
    !isDimension(dimension)
    || typeof x !== 'number' || !Number.isFinite(x)
    || typeof y !== 'number' || !Number.isFinite(y)
    || typeof z !== 'number' || !Number.isFinite(z)
  ) return invalid
  return Result.succeed({ dimension, position: { x, y, z } })
}

type NetworkVehicleState = Extract<AuthoritativeEntityState, { readonly _tag: 'vehicle' }>

/** A server vehicle whose occupant is a valid local occupant id. */
export type DecodedVehicle = {
  readonly entity: NetworkVehicleState
  readonly occupant: OccupantId | undefined
}

// The wire PlayerId accepts a blank string, which OccupantId refuses.
const decodeNetworkVehicle = (entity: NetworkVehicleState): Result.Result<DecodedVehicle, InvalidServerState> =>
  Result.mapError(Result.gen(function* () {
    return { entity, occupant: entity.occupant === null ? undefined : yield* OccupantId.result(entity.occupant) }
  }), invalidServerState('vehicle occupant'))

const decodeNetworkVehicles = (
  entities: ReadonlyArray<AuthoritativeEntityState>,
): Result.Result<ReadonlyArray<DecodedVehicle>, InvalidServerState> =>
  Result.all(entities.flatMap((entity) => entity._tag === 'vehicle' ? [decodeNetworkVehicle(entity)] : []))

const decodeNetworkFurnace = (state: NetworkFurnaceState, known: FurnaceLocation | undefined) =>
  Result.mapError(Result.gen(function* () {
    const location = known ?? (yield* furnaceLocationFromId(state.furnaceId))
    const furnace: PersistedFurnaceState = {
      dimension: location.dimension,
      position: location.position,
      state: yield* furnaceStateFromWire({
        ...state,
        input: state.input === null ? null : unstackShield(state.input),
        fuel: state.fuel === null ? null : unstackShield(state.fuel),
        output: state.output === null ? null : unstackShield(state.output),
      }),
    }
    return { furnaceId: state.furnaceId, furnace }
  }), invalidServerState('furnace'))

/** Brewing stands are keyed by world and block position, as the server addresses them. */
const brewingStandKey = (world: WorldId, at: MultiplayerPosition): string =>
  JSON.stringify([world, at.x, at.y, at.z])

export type MultiplayerClientApi = Readonly<{
  enqueueMultiplayerPlayerMove: (nowSecs: number) => void
  drainMultiplayerInbound: () => Effect.Effect<void>
  /** Applies messages received before the client existed, in order. */
  applyServerMessages: (messages: ReadonlyArray<NetworkMessage>) => Effect.Effect<void>
  /** True once the local player's vitals are the server's; until then they are the client's own defaults. */
  serverVitalsApplied: () => boolean
  sendVitalsCommand: (action: Extract<NetworkMessage, { readonly _tag: 'PlayerVitalsCommand' }>['action']) => void
  sendPortalUseCommand: (portal: MultiplayerPosition, tag: 'EndPortalUseCommand' | 'NetherPortalUseCommand') => boolean
  sendEndProgressCommand: (
    command: { readonly _tag: 'ThrowEyeOfEnderCommand' }
      | { readonly _tag: 'InsertEyeIntoEndPortalFrameCommand'; readonly frame: MultiplayerPosition },
  ) => boolean
  sendToggleLeverCommand: (lever: MultiplayerPosition) => boolean
  sendInventoryCommand: (action: Extract<NetworkMessage, { readonly _tag: 'PlayerInventoryCommand' }>['action']) => boolean
  sendInventorySelection: (slot: number) => boolean
  /** Throws from a hotbar slot; a throw made while another inventory command is open waits for it. */
  sendItemThrow: (slot: number, request: DropRequest) => void
  sendVillagerTradeCommand: (villagerId: string, offerId: string) => boolean
  sendEntityCommand: (
    command: WithoutAuthority<Extract<NetworkMessage, {
      readonly _tag: 'PlayerAttackCommand' | 'EntityAttackCommand' | 'EntityPickupCommand' | 'BowUseCommand' | 'IgniteTntCommand' | 'EnderPearlCommand' | 'BucketUseCommand' | 'VehicleUseCommand' | 'FishingCommand' | 'VehicleCommand'
    }>>,
  ) => void
  sendFacilityCommand: (
    command: WithoutAuthority<Extract<NetworkMessage, { readonly _tag: 'ContainerCommand' | 'FurnaceCommand' }>>,
  ) => boolean
  pumpPlayerDamage: () => void
  drainPlayerDamageInbound: () => void
  requestCrafting: () => void
  drainCraftingInbound: () => void
  requestBrewing: (action: BrewingAction | { readonly _tag: 'drink'; readonly slot: number } | { readonly _tag: 'collect-selection'; readonly bottleIndex: number | undefined }) => Effect.Effect<boolean>
  isBrewingOpenPending: () => Effect.Effect<boolean>
  requestAnvil: () => boolean
  drainAnvilInbound: () => void
  requestEnchanting: (offer: 0 | 1 | 2) => boolean
  drainEnchantingInbound: () => void
  requestIdFor: (scope: string, sequence: number) => string
}>

export type MultiplayerConnectionResult =
  | {
      readonly status: 'started'
      readonly multiplayer: MultiplayerRuntime | undefined
      readonly multiplayerInboundStage: MultiplayerHost['stages'][number] | undefined
      readonly multiplayerOutboundStage: MultiplayerHost['stages'][number] | undefined
      readonly requiredSleepRatio: number
    }
  | { readonly status: 'failed' }

export const connectMultiplayer = (
  context: MultiplayerConnectionContext,
): Effect.Effect<MultiplayerConnectionResult, TransportError> => Effect.gen(function* (): Effect.fn.Return<MultiplayerConnectionResult, TransportError> {
  const multiplayerQuery = readMultiplayerQuery(context.search)
  const multiplayerUrlValidation = multiplayerQuery === undefined
    ? undefined
    : validateMultiplayerUrl(multiplayerQuery.url, context.href)
  if (multiplayerUrlValidation?.ok === false) {
    context.failBoot(multiplayerUrlValidation.message)
    return { status: 'failed' }
  }
  let registrationToken: string | undefined
  if (multiplayerQuery !== undefined && multiplayerUrlValidation?.ok === true) {
    const registrationTokenKey = multiplayerRegistrationTokenKey(
      multiplayerUrlValidation.url.href,
      context.sessionId,
      String(multiplayerQuery.player),
    )
    try {
      const sessionStorage = context.getSessionStorage()
      registrationToken = sessionStorage.getItem(registrationTokenKey) ?? undefined
      sessionStorage.removeItem(registrationTokenKey)
    } catch (error: unknown) {
      context.failBoot('Legacy registration token could not be read securely. Return to the title screen and try again.')
      console.error('[mc-compose] multiplayer registration token retrieval failed', error)
      return { status: 'failed' }
    }
  }
  const requiredSleepRatio = sleepRatioFromPercentage(
    new URLSearchParams(context.search).get('sleepPercentage'),
  )
  const multiplayer = multiplayerQuery === undefined
    ? undefined
    : yield* Effect.gen(function* () {
      const reconnectTokenKey = multiplayerReconnectTokenKey(
        multiplayerQuery.url,
        context.sessionId,
        multiplayerQuery.player,
      )
      let reconnectToken: string | undefined
      const transport = yield* makeBrowserWebSocketTransport({
        url: multiplayerUrlValidation?.url.href ?? multiplayerQuery.url,
        reconnectAuth: {
          playerId: String(multiplayerQuery.player),
          loadToken: () => {
            if (reconnectToken !== undefined) return reconnectToken
            try {
              reconnectToken = context.getLocalStorage().getItem(reconnectTokenKey) ?? undefined
            } catch {
              // Fall back to the latest token retained for this page lifetime.
            }
            return reconnectToken
          },
          saveToken: (token) => {
            reconnectToken = token
            context.getLocalStorage().setItem(reconnectTokenKey, token)
          },
          loadRegistrationToken: () => registrationToken,
          clearRegistrationToken: () => {
            registrationToken = undefined
          },
        },
      })
      const host = yield* makeMultiplayerClientHost.pipe(
        Effect.provideService(TransportPort, transport),
      )
      yield* host.transitionConnection({ _tag: 'ConnectRequested' })
      return {
        query: multiplayerQuery,
        host,
        transport,
        players: new Map<PlayerId, RemotePlayer>(),
      } satisfies MultiplayerRuntime
    })
  return {
    status: 'started',
    multiplayer,
    multiplayerInboundStage: multiplayer?.host.stages.find(
      (stage) => stage.id === 'multiplayer:inbound',
    ),
    multiplayerOutboundStage: multiplayer?.host.stages.find(
      (stage) => stage.id === 'multiplayer:outbound',
    ),
    requiredSleepRatio,
  }
})

const vehicleActionName = (action: Extract<NetworkMessage, { readonly _tag: 'VehicleCommand' }>['action']): string =>
  typeof action === 'string' ? action : action.direction

export const createMultiplayerClient = (clientContext: MultiplayerClientContext): MultiplayerClientApi => {
  // The server deduplicates commands across reconnects, so a fresh page must not reuse its counters.
  const multiplayerCommandSessionId = crypto.randomUUID()
  const { commandIdFor, requestIdFor } = makeMultiplayerCommandIds(multiplayerCommandSessionId, CommandId.make)

  let multiplayerRevision = 0
  let serverVitalsApplied = false
  let anvilNamesRevision: { world: string; revision: number } | undefined
  let enchantmentsRevision: { world: string; revision: number } | undefined
  // The server sends inventory stacks without their enchantments, which arrive in a message of their own.
  let serverEnchantments: ReadonlyMap<number, EnchantedItem> = new Map()
  const withServerEnchantments = (storage: PlayerStorage, enchanted = serverEnchantments): PlayerStorage => ({
    ...storage,
    inventory: {
      slots: storage.inventory.slots.map((stack, slot) => {
        if (stack === undefined) return undefined
        const item = enchanted.get(slot)
        const updated = withEnchantments(stack, item?.item === stack.item ? item.enchantments : [])
        return stack.item === 'enchanted_book'
          ? { ...updated, components: { ...updated.components, storedEnchantments: updated.components.enchantments, enchantments: undefined } }
          : updated
      }),
    },
  })
  let nextVitalsCommand = 0
  let nextEntityCommand = 0
  let nextFacilityCommand = 0
  let nextInventoryCommand = 0
  let nextPlayerDamageCommand = 0
  let nextCraftingCommand = 0
  let nextBrewingCommand = 0
  let pendingDrinkCommand: {
    readonly commandId: CommandId
    readonly slot: number
    readonly item: string | undefined
    readonly world: WorldId
    readonly retries: number
    readonly resyncRevision: number | null
  } | null = null
  type BrewingTarget = {
    readonly world: WorldId
    readonly at: { readonly x: number; readonly y: number; readonly z: number }
  }
  let pendingBrewingCommand: (BrewingTarget & {
    readonly commandId: CommandId
    readonly action: BrewingAction
    readonly staleRetries: number
  }) | null = null
  // A stand opened while another command was in flight; its open is sent once that one settles.
  let deferredBrewingOpen: BrewingTarget | null = null
  type DeferredBrewingOperation = BrewingTarget & (
    | { readonly kind: 'insert'; readonly action: Extract<BrewingAction, { readonly _tag: 'insert-bottle' | 'insert-fuel' | 'insert-ingredient' }>; readonly item: string | undefined }
    | { readonly kind: 'collect'; readonly action: Extract<BrewingAction, { readonly _tag: 'collect' }> }
    | { readonly kind: 'collect-selection'; readonly action: { readonly _tag: 'collect-selection'; readonly bottleIndex: number | undefined } }
    | { readonly kind: 'drink'; readonly action: { readonly _tag: 'drink'; readonly slot: number }; readonly item: string | undefined }
  )
  let deferredBrewingOperation: DeferredBrewingOperation | null = null
  // Set when a stand opened before the server described it; its first delta clears the loading status.
  let awaitingBrewingStand = false
  let reportedVersionMismatches = 0
  // Every stand the server has described, so opening one shows its state
  // before the reply to the open command arrives.
  const brewingStands = new Map<string, BrewingState>()
  let nextAnvilCommand = 0
  let nextEnchantingCommand = 0
  let nextVillagerTradeCommand = 0
  let pendingVitalsCommand: CommandId | null = null
  let pendingInventoryCommand: {
    readonly commandId: CommandId
    readonly action: Extract<NetworkMessage, { readonly _tag: 'PlayerInventoryCommand' }>['action']
    acceptedRevision: number | null
  } | null = null
  type RetryableEntityCommand = WithoutAuthority<Extract<NetworkMessage, {
    readonly _tag: 'PlayerAttackCommand' | 'EntityAttackCommand' | 'EntityPickupCommand' | 'VehicleCommand'
  }>>
  let pendingEntityCommand: { readonly commandId: CommandId; readonly command: RetryableEntityCommand } | null = null
  let queuedEntityCommands: ReadonlyArray<RetryableEntityCommand> = []
  let pendingInventoryRetry: Extract<NetworkMessage, { readonly _tag: 'PlayerInventoryCommand' }>['action'] | null = null
  let pendingVillagerTradeCommand: CommandId | null = null
  let queuedHotbarSelection: number | null = null
  /** `item` is what the slot held when the player asked for the throw. */
  type ItemThrow = { readonly slot: number; readonly item: string; readonly request: DropRequest }
  let queuedItemThrows: ReadonlyArray<ItemThrow> = []
  /** The throw behind the latest inventory command, or null when that command was not a queued throw. */
  let sentItemThrow: ItemThrow | null = null
  let pendingPlayerDamage: {
    readonly commandId: string
    readonly acceptedRevision: number | null
  } | null = null
  let playerDamageResyncPending = false
  let lastPlayerVitalsRevision = -1
  let lastCraftingInventoryRevision = -1
  let craftingStaleRetries = 0
  let pendingAnvilCommand: {
    readonly commandId: string
  } | null = null
  let pendingEnchantingCommand: {
    readonly commandId: string
  } | null = null
  // The first snapshot of a realm reports damage nobody here heard happen.
  let witherSnapshotReceived = false
  let enderDragonSnapshotReceived = false
  let pendingFacilityCommand: {
    readonly commandId: CommandId
    readonly facility: 'container' | 'furnace'
    readonly facilityId: string
    readonly expectsDelta: boolean
    acceptedRevision: number | null
    facilityDeltaRevision: number | null
    inventoryDeltaRevision: number | null
  } | null = null
  // Set when a chest close was requested while a facility command was
  // already in flight (`setInventoryOpen`'s guard below) — the close never
  // got sent, so it must be retried once that command clears rather than
  // silently dropped. See `clearPendingFacilityCommand`.
  let nextPortalCommand = 1
  let pendingPortalCommand: CommandId | null = null
  let nextLeverCommand = 1
  let pendingLeverCommand: CommandId | null = null

  const enqueueMultiplayerPlayerMove = (nowSecs: number): void => {
    if (
      clientContext.multiplayer === undefined
      || !clientContext.state.multiplayerHandshakeComplete
      || nowSecs - clientContext.state.lastPlayerMoveSentAt < 0.1
    ) return
    const pose = Effect.runSync(clientContext.services.playerApi.pose)
    const worldId = WorldId.make(Effect.runSync(clientContext.services.playerApi.dimension))
    const facing = { yawRadians: pose.yawRadians, pitchRadians: pose.pitchRadians }
    const changed = clientContext.state.lastPlayerMoveSent === undefined
      || clientContext.state.lastPlayerMoveSent.world !== worldId
      || clientContext.state.lastPlayerMoveSent.at.x !== pose.feetPosition.x
      || clientContext.state.lastPlayerMoveSent.at.y !== pose.feetPosition.y
      || clientContext.state.lastPlayerMoveSent.at.z !== pose.feetPosition.z
      || clientContext.state.lastPlayerMoveSent.facing.yawRadians !== facing.yawRadians
      || clientContext.state.lastPlayerMoveSent.facing.pitchRadians !== facing.pitchRadians
    if (!changed && nowSecs - clientContext.state.lastPlayerMoveSentAt < 1) return
    Effect.runSync(clientContext.multiplayer.host.enqueueOutbound({
      _tag: 'PlayerMove',
      player: clientContext.multiplayer.query.player,
      world: worldId,
      at: pose.feetPosition,
      facing,
    }))
    clientContext.state.lastPlayerMoveSent = { world: worldId, at: pose.feetPosition, facing }
    clientContext.state.lastPlayerMoveSentAt = nowSecs
  }

  const playWitherHits = (
    before: MultiplayerClientContext['state']['witherRuntimeState'],
    after: MultiplayerClientContext['state']['witherRuntimeState'],
  ): void => {
    const { dimension } = clientContext.services.currentChunkContext()
    for (const wither of before.withers) {
      if (wither.dimension !== dimension) continue
      const survivor = after.withers.find(({ id }) => id === wither.id)
      if (survivor !== undefined && survivor.state.healthPoints >= wither.state.healthPoints) continue
      playAudioEvent(clientContext.services.audio, { kind: 'attack' }, { position: wither.state.feetPosition })
    }
  }

  const playEnderDragonHit = (): void => {
    if (clientContext.services.currentChunkContext().dimension !== 'end') return
    const at = networkPosition(clientContext.services.endDragonPosition())
    if (Result.isFailure(at)) return
    clientContext.services.queueEndAudio('dragonHurt', at.success)
    playAudioEvent(clientContext.services.audio, { kind: 'attack' }, { position: at.success })
  }

  // Runs after the inbound stage: it applies what that stage decoded and
  // reports the frames it dropped for their protocol version.
  const drainMultiplayerInbound = (): Effect.Effect<void> => Effect.suspend(() => {
    if (clientContext.multiplayer === undefined) return Effect.void
    for (const message of Effect.runSync(Queue.clear(clientContext.multiplayer.transport.sleepInbound))) {
      if (message._tag === 'SleepSnapshot') clientContext.state.networkSleepState = sleepClientFromSnapshot(message.snapshot)
      else if (message._tag === 'SleepCommandResult') clientContext.state.networkSleepState = applySleepCommandResult(clientContext.state.networkSleepState, message.result)
      else if (message._tag === 'SleepEvents') clientContext.state.networkSleepState = applySleepEvents(clientContext.state.networkSleepState, message.revision, message.events)
      clientContext.state.sleepRuntimeState = initialSleepRuntimeState()
      for (const [player, location] of clientContext.state.networkSleepState.sleepers) {
        clientContext.state.sleepRuntimeState = enterSleep(clientContext.state.sleepRuntimeState, String(player), {
          dimension: 'overworld',
          position: location.bed,
          bedPosition: location.bed,
        })
      }
    }
    for (const message of Effect.runSync(Queue.clear(clientContext.multiplayer.transport.witherInbound))) {
      if (message._tag === 'RealmBoundary') witherSnapshotReceived = false
      else if (message._tag === 'WitherSnapshot') {
        const next = restoreWitherRuntime(message.snapshot)
        if (witherSnapshotReceived) playWitherHits(clientContext.state.witherRuntimeState, next)
        witherSnapshotReceived = true
        clientContext.state.witherRevision = message.revision
        clientContext.state.witherRuntimeState = next
      }
    }
    for (const message of Effect.runSync(Queue.clear(clientContext.multiplayer.transport.enderDragonInbound))) {
      if (message._tag === 'RealmBoundary') enderDragonSnapshotReceived = false
      else if (message._tag === 'EnderDragonSnapshot' && message.revision >= clientContext.state.enderDragonRevision) {
        const hit = enderDragonSnapshotReceived
          && message.snapshot.health < clientContext.state.authoritativeEnderDragonSnapshot.health
        enderDragonSnapshotReceived = true
        clientContext.state.enderDragonRevision = message.revision
        clientContext.state.authoritativeEnderDragonSnapshot = message.snapshot
        if (hit) playEnderDragonHit()
      }
    }
    const multiplayer = clientContext.multiplayer
    return Effect.flatMap(multiplayer.host.drainInbound, (messages) => Effect.forEach(messages, (message) => applyNetworkMessage(multiplayer, message), { discard: true })).pipe(
      Effect.andThen(Effect.suspend(() => pumpBrewing()).pipe(Effect.catch((failure) => Effect.sync(() => reportServerStateFailure(failure))))),
      Effect.andThen(multiplayer.host.countersSnapshot),
      Effect.map(({ versionMismatched }) => {
        if (versionMismatched > reportedVersionMismatches) {
          reportedVersionMismatches = versionMismatched
          reportProtocolVersionMismatch(new ServerProtocolVersionMismatch({ droppedFrames: versionMismatched }))
        }
      }),
    )
  })
  clientContext.ui.multiplayerStatus.hidden = clientContext.multiplayer === undefined
  clientContext.ui.multiplayerStatus.textContent = clientContext.multiplayer === undefined ? '' : 'Connecting to multiplayer server...'
  setMultiplayerChatVisibility(clientContext.ui.multiplayerChat, clientContext.multiplayer)
  clientContext.ui.canvas.setAttribute('data-multiplayer-connection', clientContext.multiplayer === undefined ? 'disabled' : 'connecting')
  clientContext.ui.canvas.setAttribute('data-multiplayer-player-count', '0')
  clientContext.ui.canvas.setAttribute('data-multiplayer-revision', '0')
  clientContext.ui.canvas.setAttribute('data-multiplayer-rejection', '')

  // A server message that does not decode, or that a local owner refuses, is
  // not applied; the failure is shown on the multiplayer status line like a
  // rejected mutation, and nothing later in the same message overwrites it.
  const reportServerStateFailure = (failure: ServerStateFailure): void => {
    console.error(`[mc-compose] multiplayer ${failure.what} from the server could not be applied`, failure.failure)
    if (failure._tag === 'InvalidServerState') {
      clientContext.state.multiplayerRejection = `invalid ${failure.what}`
      clientContext.ui.multiplayerStatus.textContent = `Invalid ${failure.what} from the multiplayer server was not applied.`
    } else {
      clientContext.state.multiplayerRejection = `unapplied ${failure.what}`
      clientContext.ui.multiplayerStatus.textContent = `The ${failure.what} from the multiplayer server could not be applied.`
    }
    clientContext.ui.multiplayerStatus.hidden = false
  }

  // The resume handshake is unversioned, so a server on another protocol
  // version still connects; only its dropped frames show the mismatch.
  const reportProtocolVersionMismatch = (failure: ServerProtocolVersionMismatch): void => {
    console.error('[mc-compose] multiplayer server frames were dropped for their protocol version', failure)
    clientContext.state.multiplayerRejection = 'protocol version mismatch'
    clientContext.ui.multiplayerStatus.textContent =
      'The multiplayer server and this client use different protocol versions; server updates are not applied.'
    clientContext.ui.multiplayerStatus.hidden = false
    clientContext.ui.canvas.setAttribute('data-multiplayer-rejection', clientContext.state.multiplayerRejection)
  }

  const sendVitalsCommand = (action: Extract<NetworkMessage, { readonly _tag: 'PlayerVitalsCommand' }>['action']): void => {
    if (clientContext.multiplayer === undefined || !clientContext.state.multiplayerHandshakeComplete || pendingVitalsCommand !== null) return
    nextVitalsCommand += 1
    const commandId = commandIdFor('vitals', nextVitalsCommand)
    pendingVitalsCommand = commandId
    Effect.runSync(clientContext.multiplayer.host.enqueueOutbound({
      _tag: 'PlayerVitalsCommand',
      commandId,
      player: clientContext.multiplayer.query.player,
      world: WorldId.make(Effect.runSync(clientContext.services.playerApi.dimension)),
      expectedRevision: multiplayerRevision,
      action,
    }))
  }

  const sendPortalUseCommand = (
    portal: { readonly x: number; readonly y: number; readonly z: number },
    tag: 'EndPortalUseCommand' | 'NetherPortalUseCommand',
  ): boolean => {
    if (clientContext.multiplayer === undefined || !clientContext.state.multiplayerHandshakeComplete || pendingPortalCommand !== null) return false
    nextPortalCommand += 1
    const commandId = commandIdFor(`${tag === 'EndPortalUseCommand' ? 'end' : 'nether'}-portal`, nextPortalCommand)
    pendingPortalCommand = commandId
    Effect.runSync(clientContext.multiplayer.host.enqueueOutbound({
      _tag: tag,
      commandId,
      player: clientContext.multiplayer.query.player,
      world: WorldId.make(Effect.runSync(clientContext.services.playerApi.dimension)),
      expectedRevision: multiplayerRevision,
      portal,
    }))
    return true
  }

  const sendEndProgressCommand = (
    command: { readonly _tag: 'ThrowEyeOfEnderCommand' }
      | { readonly _tag: 'InsertEyeIntoEndPortalFrameCommand'; readonly frame: { readonly x: number; readonly y: number; readonly z: number } },
  ): boolean => {
    if (clientContext.multiplayer === undefined || !clientContext.state.multiplayerHandshakeComplete || pendingPortalCommand !== null) return false
    nextPortalCommand += 1
    const commandId = commandIdFor('end-eye', nextPortalCommand)
    pendingPortalCommand = commandId
    const header = {
      commandId,
      player: clientContext.multiplayer.query.player,
      world: WorldId.make(Effect.runSync(clientContext.services.playerApi.dimension)),
      expectedRevision: multiplayerRevision,
    }
    Effect.runSync(clientContext.multiplayer.host.enqueueOutbound(
      command._tag === 'ThrowEyeOfEnderCommand'
        ? { _tag: command._tag, ...header }
        : { _tag: command._tag, ...header, frame: command.frame },
    ))
    return true
  }

  const sendToggleLeverCommand = (lever: { readonly x: number; readonly y: number; readonly z: number }): boolean => {
    if (clientContext.multiplayer === undefined || !clientContext.state.multiplayerHandshakeComplete || pendingLeverCommand !== null) return false
    nextLeverCommand += 1
    const commandId = commandIdFor('lever', nextLeverCommand)
    pendingLeverCommand = commandId
    Effect.runSync(clientContext.multiplayer.host.enqueueOutbound({
      _tag: 'ToggleLeverCommand',
      commandId,
      player: clientContext.multiplayer.query.player,
      world: WorldId.make(Effect.runSync(clientContext.services.playerApi.dimension)),
      expectedRevision: multiplayerRevision,
      lever,
    }))
    return true
  }

  const inventoryCommandUnsettled = (): boolean => pendingInventoryCommand !== null || pendingInventoryRetry !== null

  const sendInventoryCommand = (
    action: Extract<NetworkMessage, { readonly _tag: 'PlayerInventoryCommand' }>['action'],
  ): boolean => {
    if (clientContext.multiplayer === undefined || !clientContext.state.multiplayerHandshakeComplete || inventoryCommandUnsettled()) return false
    nextInventoryCommand += 1
    const commandId = commandIdFor('inventory', nextInventoryCommand)
    pendingInventoryCommand = { commandId, action, acceptedRevision: null }
    sentItemThrow = null
    Effect.runSync(clientContext.multiplayer.host.enqueueOutbound({
      _tag: 'PlayerInventoryCommand',
      commandId,
      player: clientContext.multiplayer.query.player,
      world: WorldId.make(Effect.runSync(clientContext.services.playerApi.dimension)),
      expectedRevision: multiplayerRevision,
      action,
    }))
    return true
  }

  const sendInventorySelection = (slot: number): boolean => {
    if (clientContext.multiplayer === undefined || !clientContext.state.multiplayerHandshakeComplete) return false
    if (inventoryCommandUnsettled()) {
      queuedHotbarSelection = slot
      return true
    }
    return sendInventoryCommand({ _tag: 'select-slot', slot })
  }

  const sendVillagerTradeCommand = (villagerId: string, offerId: string): boolean => {
    if (clientContext.multiplayer === undefined || !clientContext.state.multiplayerHandshakeComplete || pendingVillagerTradeCommand !== null) return false
    nextVillagerTradeCommand += 1
    const commandId = commandIdFor('villager-trade', nextVillagerTradeCommand)
    pendingVillagerTradeCommand = commandId
    Effect.runSync(clientContext.multiplayer.host.enqueueOutbound({
      _tag: 'VillagerTradeCommand',
      commandId,
      player: clientContext.multiplayer.query.player,
      world: WorldId.make(Effect.runSync(clientContext.services.playerApi.dimension)),
      expectedRevision: multiplayerRevision,
      villagerId,
      offerId,
      action: 'execute-trade',
    }))
    return true
  }

  const flushQueuedHotbarSelection = (): void => {
    if (inventoryCommandUnsettled() || queuedHotbarSelection === null) return
    const slot = queuedHotbarSelection
    queuedHotbarSelection = null
    sendInventorySelection(slot)
  }

  const flushQueuedItemThrows = (): void => {
    while (clientContext.state.multiplayerHandshakeComplete && !inventoryCommandUnsettled()) {
      const [next, ...remaining] = queuedItemThrows
      if (next === undefined) return
      queuedItemThrows = remaining
      const held = clientContext.services.playerSlotStack(next.slot)
      if (held?.item !== next.item) continue
      if (sendInventoryCommand({
        _tag: 'drop-item',
        count: next.request === 'stack' ? held.count : 1,
        destination: 'world',
        source: next.slot,
      })) sentItemThrow = next
    }
  }

  const flushQueuedInventoryCommands = (): void => {
    flushQueuedHotbarSelection()
    flushQueuedItemThrows()
  }

  const sendItemThrow = (slot: number, request: DropRequest): void => {
    if (
      clientContext.multiplayer === undefined
      || !clientContext.state.multiplayerHandshakeComplete
      || clientContext.state.multiplayerClosed
    ) return
    const item = clientContext.services.playerSlotStack(slot)?.item
    if (item === undefined) return
    queuedItemThrows = [...queuedItemThrows, { slot, item, request }]
    flushQueuedItemThrows()
  }

  /** Drops the waiting throws whose item an applied command took out of its slot. */
  const forgetThrowsOfMovedItems = (action: Extract<NetworkMessage, { readonly _tag: 'PlayerInventoryCommand' }>['action']): void => {
    if (action._tag !== 'swap-items' && action._tag !== 'equip-item') return
    const moved = action._tag === 'swap-items' ? [action.source, action.destination] : [action.source]
    queuedItemThrows = queuedItemThrows.filter(({ slot }) => !moved.includes(slot))
  }

  const replayPendingInventoryCommand = (): void => {
    if (pendingInventoryRetry === null || pendingInventoryCommand !== null) return
    const action = pendingInventoryRetry
    pendingInventoryRetry = null
    if (sentItemThrow !== null) queuedItemThrows = [sentItemThrow, ...queuedItemThrows]
    else sendInventoryCommand(action)
  }

  const repeatsEntityCommand = (earlier: RetryableEntityCommand, next: RetryableEntityCommand): boolean => {
    if (earlier._tag === 'PlayerAttackCommand' || next._tag === 'PlayerAttackCommand') {
      return earlier._tag === 'PlayerAttackCommand' && next._tag === 'PlayerAttackCommand' && earlier.target === next.target
    }
    if (earlier.entityId !== next.entityId) return false
    if (next._tag !== 'VehicleCommand') return earlier._tag === next._tag
    return earlier._tag === 'VehicleCommand'
      && vehicleActionName(earlier.action) === vehicleActionName(next.action)
  }

  const sendEntityCommand = (
    command: WithoutAuthority<Extract<NetworkMessage, { readonly _tag: 'PlayerAttackCommand' | 'EntityAttackCommand' | 'EntityPickupCommand' | 'BowUseCommand' | 'IgniteTntCommand' | 'EnderPearlCommand' | 'BucketUseCommand' | 'VehicleUseCommand' | 'FishingCommand' | 'VehicleCommand' }>>,
  ): void => {
    if (clientContext.multiplayer === undefined || !clientContext.state.multiplayerHandshakeComplete) return
    if (command._tag === 'PlayerAttackCommand' || command._tag === 'EntityAttackCommand' || command._tag === 'EntityPickupCommand' || command._tag === 'VehicleCommand') {
      if (
        (pendingEntityCommand !== null
          && command._tag !== 'EntityAttackCommand'
          && command._tag !== 'PlayerAttackCommand'
          && repeatsEntityCommand(pendingEntityCommand.command, command))
        || queuedEntityCommands.some((queued) => repeatsEntityCommand(queued, command))
      ) return
      if (pendingEntityCommand !== null) {
        queuedEntityCommands = [...queuedEntityCommands, command]
        return
      }
      nextEntityCommand += 1
      const commandId = commandIdFor('entity', nextEntityCommand)
      pendingEntityCommand = { commandId, command }
      Effect.runSync(clientContext.multiplayer.host.enqueueOutbound({
        ...command,
        commandId,
        player: clientContext.multiplayer.query.player,
        world: WorldId.make(Effect.runSync(clientContext.services.playerApi.dimension)),
        expectedRevision: multiplayerRevision,
      }))
      return
    }
    nextEntityCommand += 1
    Effect.runSync(clientContext.multiplayer.host.enqueueOutbound({
      ...command,
      commandId: commandIdFor('entity', nextEntityCommand),
      player: clientContext.multiplayer.query.player,
      world: WorldId.make(Effect.runSync(clientContext.services.playerApi.dimension)),
      expectedRevision: multiplayerRevision,
    }))
  }

  const pumpEntityCommands = (): void => {
    if (pendingEntityCommand !== null) return
    const [next, ...remaining] = queuedEntityCommands
    if (next === undefined) return
    queuedEntityCommands = remaining
    sendEntityCommand(next)
  }

  const resumeCommandsAfterResync = (): void => {
    const retrying = pendingInventoryRetry !== null
    replayPendingInventoryCommand()
    flushQueuedInventoryCommands()
    if (retrying && !inventoryCommandUnsettled()) clientContext.callbacks.slotCommandSettled('inventory', false)
    pumpEntityCommands()
  }

  const sendFacilityCommand = (
    command: WithoutAuthority<Extract<NetworkMessage, { readonly _tag: 'ContainerCommand' | 'FurnaceCommand' }>>,
  ): boolean => {
    if (clientContext.multiplayer === undefined || !clientContext.state.multiplayerHandshakeComplete || pendingFacilityCommand !== null) return false
    nextFacilityCommand += 1
    const commandId = commandIdFor('facility', nextFacilityCommand)
    pendingFacilityCommand = {
      commandId,
      facility: command._tag === 'ContainerCommand' ? 'container' : 'furnace',
      facilityId: command._tag === 'ContainerCommand' ? command.containerId : command.furnaceId,
      expectsDelta: command.action._tag !== 'open' && command.action._tag !== 'close',
      acceptedRevision: null,
      facilityDeltaRevision: null,
      inventoryDeltaRevision: null,
    }
    Effect.runSync(clientContext.multiplayer.host.enqueueOutbound({
      ...command,
      commandId,
      player: clientContext.multiplayer.query.player,
      world: WorldId.make(Effect.runSync(clientContext.services.playerApi.dimension)),
      expectedRevision: multiplayerRevision,
    }))
    return true
  }

  // Every site that clears `pendingFacilityCommand` must go through here,
  // so a close that was blocked by an in-flight command (the guard in
  // `setInventoryOpen`) gets retried the moment that command resolves,
  // instead of leaving the dialog open until the player notices and
  // presses again. `setInventoryOpen(false)` is itself a safe no-op if
  // the inventory already closed some other way in the meantime.
  const clearPendingFacilityCommand = (accepted: boolean): void => {
    pendingFacilityCommand = null
    clientContext.callbacks.slotCommandSettled('facility', accepted)
    if (pendingFacilityCommand === null && clientContext.state.closeChestOnFacilityIdle) {
      clientContext.state.closeChestOnFacilityIdle = false
      clientContext.callbacks.setInventoryOpen(false)
    }
  }

  const pumpPlayerDamage = (): void => {
    if (
      clientContext.multiplayer === undefined
      || !clientContext.state.multiplayerHandshakeComplete
      || playerDamageResyncPending
      || pendingPlayerDamage !== null
    ) return
    const next = clientContext.state.queuedPlayerDamages[0]
    if (next === undefined) return
    clientContext.state.queuedPlayerDamages = clientContext.state.queuedPlayerDamages.slice(1)
    nextPlayerDamageCommand += 1
    const commandId = requestIdFor('damage', nextPlayerDamageCommand)
    pendingPlayerDamage = { commandId, acceptedRevision: null }
    const command: PlayerDamageCommand = {
      _tag: 'PlayerDamageCommand',
      commandId,
      player: String(clientContext.multiplayer.query.player),
      world: String(WorldId.make(Effect.runSync(clientContext.services.playerApi.dimension))),
      expectedRevision: multiplayerRevision,
      amount: next.amount,
      ...(next.minimumHealthPoints === undefined ? {} : { minimumHealthPoints: next.minimumHealthPoints }),
    }
    Effect.runSync(clientContext.multiplayer.transport.sendPlayerDamage(command))
  }

  const settlePlayerDamageAfterVitals = (revision: number): void => {
    lastPlayerVitalsRevision = Math.max(lastPlayerVitalsRevision, revision)
    const pending = pendingPlayerDamage
    if (
      pending !== null
      && pending.acceptedRevision !== null
      && revision >= pending.acceptedRevision
    ) {
      pendingPlayerDamage = null
      pumpPlayerDamage()
    }
  }

  const applyPlayerDamageResult = (message: PlayerDamageCommandResult): void => {
    if (clientContext.multiplayer === undefined || pendingPlayerDamage?.commandId !== message.commandId) return
    multiplayerRevision = Math.max(multiplayerRevision, message.revision)
    if (message.accepted) {
      pendingPlayerDamage = { ...pendingPlayerDamage, acceptedRevision: message.revision }
      if (lastPlayerVitalsRevision >= message.revision) {
        pendingPlayerDamage = null
        pumpPlayerDamage()
      }
      return
    }
    pendingPlayerDamage = null
    playerDamageResyncPending = true
    Effect.runSync(clientContext.multiplayer.host.enqueueOutbound({
      _tag: 'AuthoritativeResyncRequest',
      world: WorldId.make(Effect.runSync(clientContext.services.playerApi.dimension)),
      lastKnownRevision: multiplayerRevision,
    }))
  }

  const drainPlayerDamageInbound = (): void => {
    if (clientContext.multiplayer === undefined) return
    for (const message of Effect.runSync(Queue.clear(clientContext.multiplayer.transport.playerDamageInbound))) {
      if (message._tag === 'PlayerDamageCommandResult') applyPlayerDamageResult(message)
    }
  }

  const requestCrafting = (): void => {
    if (
      clientContext.multiplayer === undefined
      || !clientContext.state.multiplayerHandshakeComplete
      || clientContext.state.pendingCrafting !== null
    ) return
    const grid = clientContext.callbacks.getInventoryInteraction().state().grid
    const dimensions = grid.width === 2 && grid.height === 2
      ? { width: 2 as const, height: 2 as const }
      : grid.width === 3 && grid.height === 3
        ? { width: 3 as const, height: 3 as const }
        : undefined
    if (dimensions === undefined) return
    nextCraftingCommand += 1
    const commandId = requestIdFor('craft', nextCraftingCommand)
    clientContext.state.pendingCrafting = { commandId, acceptedRevision: null }
    const command: CraftingCommand = {
      _tag: 'CraftingCommand',
      commandId,
      player: String(clientContext.multiplayer.query.player),
      world: String(WorldId.make(Effect.runSync(clientContext.services.playerApi.dimension))),
      expectedRevision: multiplayerRevision,
      grid: {
        ...dimensions,
        cells: grid.cells.map((cell) => cell?.item ?? null),
      },
    }
    Effect.runSync(clientContext.multiplayer.transport.sendCrafting(command))
  }

  const settleCraftingAfterInventory = (revision: number): Effect.Effect<void, ServerStateNotApplied> =>
    Effect.suspend(() => {
      lastCraftingInventoryRevision = Math.max(lastCraftingInventoryRevision, revision)
      const pending = clientContext.state.pendingCrafting
      if (
        pending === null
        || pending.acceptedRevision === null
        || revision < pending.acceptedRevision
      ) return Effect.void
      clientContext.state.pendingCrafting = null
      return appliedAs('crafting', Effect.asVoid(clientContext.callbacks.getInventoryInteraction().confirmCraftOnce()))
    })

  const applyCraftingResult = (message: CraftingCommandResult): void => {
    const pending = clientContext.state.pendingCrafting
    if (clientContext.multiplayer === undefined || pending?.commandId !== message.commandId) return
    multiplayerRevision = Math.max(multiplayerRevision, message.revision)
    if (!message.accepted) {
      clientContext.state.pendingCrafting = null
      Effect.runSync(clientContext.multiplayer.host.enqueueOutbound({
        _tag: 'AuthoritativeResyncRequest',
        world: WorldId.make(Effect.runSync(clientContext.services.playerApi.dimension)),
        lastKnownRevision: multiplayerRevision,
      }))
      // The server compares revisions for strict equality and advances its own
      // on any world activity, so a perfectly valid craft loses this race
      // whenever anything at all happens between reading the revision and the
      // server handling the command — another player, an entity tick, the
      // clock. The rejection carries the server's current revision, adopted
      // just above, so re-issuing sends a fresh one. Bounded, because a craft
      // rejected for any other reason must not spin.
      if (message.reason === 'stale-revision' && craftingStaleRetries < clientContext.services.craftingStaleRetryLimit) {
        craftingStaleRetries += 1
        requestCrafting()
        return
      }
      craftingStaleRetries = 0
      document.body.setAttribute('data-crafting-rejection', message.reason ?? 'unknown')
      return
    }
    craftingStaleRetries = 0
    document.body.removeAttribute('data-crafting-rejection')
    clientContext.state.pendingCrafting = { ...pending, acceptedRevision: message.revision }
    if (lastCraftingInventoryRevision >= message.revision) {
      clientContext.state.pendingCrafting = null
      Effect.runSync(clientContext.callbacks.getInventoryInteraction().confirmCraftOnce())
    }
  }

  const drainCraftingInbound = (): void => {
    if (clientContext.multiplayer === undefined) return
    for (const message of Effect.runSync(Queue.clear(clientContext.multiplayer.transport.craftingInbound))) {
      if (message._tag === 'CraftingCommandResult') applyCraftingResult(message)
    }
  }

  const activeBrewingStandKey = (world: WorldId): string | undefined =>
    clientContext.state.brewingOpen.get() && clientContext.state.activeBrewingStandAt !== undefined
      ? brewingStandKey(world, clientContext.state.activeBrewingStandAt)
      : undefined

  // The brewing owner holds the open stand, so the brewing UI reads the
  // server's stand exactly as it reads the single-player one.
  const applyBrewingStand = (state: BrewingState): Effect.Effect<void, ServerStateNotApplied> =>
    appliedAs('brewing stand', Effect.asVoid(clientContext.services.gameplayCommit.coordinator.commitFromSnapshot(
      GAMEPLAY_BREWING_OWNER_ID,
      BrewingServiceStateSchema,
      (snapshot) => Effect.succeed({
        expectedRevision: snapshot.revision,
        expectedDimensions: [],
        changes: [{ ownerId: GAMEPLAY_BREWING_OWNER_ID, state }],
      }),
    )))

  const showBrewingStatus = (status: string): void => {
    clientContext.state.brewingStatus = status
    clientContext.callbacks.renderBrewingUi()
  }

  const isOpeningBrewingStand = (world: WorldId, at: BrewingTarget['at']): boolean => {
    const target = brewingStandKey(world, at)
    return clientContext.state.multiplayerHandshakeComplete
      && ((pendingBrewingCommand?.action._tag === 'open' && target === brewingStandKey(pendingBrewingCommand.world, pendingBrewingCommand.at))
        || (deferredBrewingOpen !== null && target === brewingStandKey(deferredBrewingOpen.world, deferredBrewingOpen.at)))
  }

  const isBrewingOpenPending = (): Effect.Effect<boolean> => Effect.gen(function* () {
    const at = clientContext.state.activeBrewingStandAt
    if (clientContext.state.multiplayerClosed || !clientContext.state.brewingOpen.get() || at === undefined) return false
    const world = WorldId.make(yield* appliedAs('brewing stand', clientContext.services.playerApi.dimension))
    return isOpeningBrewingStand(world, at)
  }).pipe(Effect.catch(() => Effect.succeed(false)))

  const resolveCollectSelection = (target: BrewingTarget, requested: number | undefined): Extract<BrewingAction, { readonly _tag: 'collect' }> | undefined => {
    const stand = brewingStands.get(brewingStandKey(target.world, target.at))
    if (stand !== undefined && stand.brewProgressSecs > 0) {
      showBrewingStatus('Cannot collect bottle: Brewing')
      return undefined
    }
    const bottleIndex = requested ?? stand?.bottles.findIndex((bottle) => bottle !== undefined) ?? -1
    if (stand?.bottles[bottleIndex] === undefined) {
      showBrewingStatus('Cannot collect bottle: Empty')
      return undefined
    }
    return { _tag: 'collect', bottleIndex }
  }

  const sendBrewingCommand = (action: BrewingAction, target: BrewingTarget, staleRetries: number): Effect.Effect<boolean> =>
    Effect.gen(function* () {
      const multiplayer = clientContext.multiplayer
      if (multiplayer === undefined) return false
      if (!clientContext.state.multiplayerHandshakeComplete || pendingBrewingCommand !== null || pendingDrinkCommand !== null) {
        if (action._tag === 'open') deferredBrewingOpen = target
        showBrewingStatus(BREWING_WAITING_STATUS)
        return false
      }
      const { world, at } = target
      // The codec bounds slot and bottle indices; an out-of-range command is
      // refused here rather than dropped unencoded by the outbound stage.
      const command = Schema.decodeUnknownResult(BrewingCommand)({
        _tag: 'BrewingCommand',
        action,
        at: { x: at.x, y: at.y, z: at.z },
        commandId: commandIdFor('brewing', nextBrewingCommand + 1),
        expectedRevision: multiplayerRevision,
        player: multiplayer.query.player,
        world,
      })
      if (Result.isFailure(command)) {
        console.error('[mc-compose] multiplayer brewing command is invalid', command.failure)
        showBrewingStatus('Cannot send brewing command: invalid-command')
        return false
      }
      nextBrewingCommand += 1
      pendingBrewingCommand = { commandId: command.success.commandId, action, staleRetries, world, at }
      yield* multiplayer.host.enqueueOutbound(command.success)
      return true
    })

  const pumpBrewing = (): Effect.Effect<void, ServerStateNotApplied> => Effect.gen(function* () {
    if (clientContext.state.multiplayerClosed) {
      deferredBrewingOpen = null
      deferredBrewingOperation = null
      return
    }
    if (!clientContext.state.multiplayerHandshakeComplete || pendingBrewingCommand !== null || pendingDrinkCommand !== null) return
    if (deferredBrewingOpen === null && deferredBrewingOperation === null) return
    const world = WorldId.make(yield* appliedAs('brewing stand', clientContext.services.playerApi.dimension))
    const active = activeBrewingStandKey(world)
    const open = deferredBrewingOpen
    deferredBrewingOpen = null
    if (open !== null && active === brewingStandKey(open.world, open.at)) {
      yield* sendBrewingCommand({ _tag: 'open' }, open, 0)
      return
    }
    const operation = deferredBrewingOperation
    deferredBrewingOperation = null
    if (operation !== null && active === brewingStandKey(operation.world, operation.at)) {
      if (operation.kind === 'collect-selection') {
        const action = resolveCollectSelection(operation, operation.action.bottleIndex)
        if (action !== undefined) yield* sendBrewingCommand(action, operation, 0)
        return
      }
      if (operation.kind !== 'collect' && clientContext.services.playerSlotStack(operation.action.slot)?.item !== operation.item) {
        showBrewingStatus(operation.kind === 'drink' ? 'Cannot drink potion: inventory changed' : 'Cannot insert item: inventory changed')
        return
      }
      if (operation.kind === 'drink') {
        yield* requestBrewing(operation.action)
        return
      }
      const stand = brewingStands.get(brewingStandKey(operation.world, operation.at))
      const bottleIndex = operation.action._tag === 'insert-bottle' && stand !== undefined
        ? stand.bottles.findIndex((bottle) => bottle === undefined)
        : undefined
      if (bottleIndex === -1) {
        showBrewingStatus('Cannot insert item: Occupied')
        return
      }
      const action = operation.action._tag === 'insert-bottle' && bottleIndex !== undefined
        ? { ...operation.action, bottleIndex }
        : operation.action
      yield* sendBrewingCommand(action, operation, 0)
    }
  }).pipe(Effect.tapError(() => Effect.sync(() => {
    deferredBrewingOpen = null
    deferredBrewingOperation = null
  })))

  const finishDrink = (status: string): Effect.Effect<void, ServerStateNotApplied> =>
    Effect.gen(function* () {
      pendingDrinkCommand = null
      showBrewingStatus(status)
      yield* pumpBrewing()
    })

  const retryDrinkAfterSnapshot = (decoded: DecodedAuthoritativeSnapshot): Effect.Effect<void, ServerStateNotApplied> =>
    Effect.gen(function* () {
      const pending = pendingDrinkCommand
      if (pending === null || pending.resyncRevision === null) return
      const multiplayer = clientContext.multiplayer
      if (multiplayer === undefined || !clientContext.state.multiplayerHandshakeComplete
        || decoded.message.world !== pending.world || decoded.message.revision < pending.resyncRevision
        || decoded.inventory === undefined || pending.item === undefined
        || clientContext.services.playerSlotStack(pending.slot)?.item !== pending.item) {
        yield* finishDrink('Cannot drink potion: stale-revision')
        return
      }
      const command = Schema.decodeUnknownResult(DrinkPotionCommand)({
        _tag: 'DrinkPotionCommand', commandId: commandIdFor('brewing', nextBrewingCommand + 1),
        player: multiplayer.query.player, world: pending.world, expectedRevision: decoded.message.revision, slot: pending.slot,
      })
      if (Result.isFailure(command)) {
        yield* finishDrink('Cannot drink potion: invalid-command')
        return
      }
      nextBrewingCommand += 1
      pendingDrinkCommand = { ...pending, commandId: command.success.commandId, retries: pending.retries + 1, resyncRevision: null }
      yield* multiplayer.host.enqueueOutbound(command.success)
    })

  const requestBrewing: MultiplayerClientApi['requestBrewing'] = (action) =>
    Effect.gen(function* () {
      if (action._tag === 'drink') {
        const multiplayer = clientContext.multiplayer
        if (multiplayer === undefined) return false
        if (!clientContext.state.multiplayerHandshakeComplete || pendingBrewingCommand !== null || pendingDrinkCommand !== null) {
          const at = clientContext.state.activeBrewingStandAt
          if (!clientContext.state.multiplayerClosed && clientContext.state.multiplayerHandshakeComplete && at !== undefined && clientContext.state.brewingOpen.get()) {
            const world = WorldId.make(yield* appliedAs('brewing stand', clientContext.services.playerApi.dimension))
            const target = brewingStandKey(world, at)
            if (((pendingBrewingCommand?.action._tag === 'open' && target === brewingStandKey(pendingBrewingCommand.world, pendingBrewingCommand.at))
              || (deferredBrewingOpen !== null && target === brewingStandKey(deferredBrewingOpen.world, deferredBrewingOpen.at)))
              && deferredBrewingOperation === null) {
              deferredBrewingOperation = { kind: 'drink', action, world, at: { ...at }, item: clientContext.services.playerSlotStack(action.slot)?.item }
              showBrewingStatus(BREWING_WAITING_STATUS)
              return true
            }
          }
          showBrewingStatus(BREWING_WAITING_STATUS)
          return false
        }
        const world = WorldId.make(yield* appliedAs('potion', clientContext.services.playerApi.dimension))
        const command = Schema.decodeUnknownResult(DrinkPotionCommand)({
          _tag: 'DrinkPotionCommand', commandId: commandIdFor('brewing', nextBrewingCommand + 1),
          player: multiplayer.query.player, world, expectedRevision: multiplayerRevision, slot: action.slot,
        })
        if (Result.isFailure(command)) {
          console.error('[mc-compose] multiplayer potion command is invalid', command.failure)
          showBrewingStatus('Cannot drink potion: invalid-command')
          return false
        }
        nextBrewingCommand += 1
        pendingDrinkCommand = { commandId: command.success.commandId, slot: action.slot, item: clientContext.services.playerSlotStack(action.slot)?.item, world, retries: 0, resyncRevision: null }
        yield* multiplayer.host.enqueueOutbound(command.success)
        return true
      }
      const at = clientContext.state.activeBrewingStandAt
      if (clientContext.multiplayer === undefined || clientContext.state.multiplayerClosed || !clientContext.state.brewingOpen.get() || at === undefined) return false
      const world = WorldId.make(yield* appliedAs('brewing stand', clientContext.services.playerApi.dimension))
      if (action._tag === 'open') {
        deferredBrewingOperation = null
        const known = brewingStands.get(brewingStandKey(world, at))
        // An undescribed stand shows as empty, never as the previously open one.
        yield* applyBrewingStand(known ?? (yield* appliedAs('brewing stand', Effect.fromResult(emptyBrewingState()))))
        awaitingBrewingStand = known === undefined
        if (awaitingBrewingStand) showBrewingStatus(BREWING_LOADING_STATUS)
        else clientContext.callbacks.renderBrewingUi()
      }
      const insert = action._tag === 'insert-bottle' || action._tag === 'insert-fuel' || action._tag === 'insert-ingredient'
      const opening = isOpeningBrewingStand(world, at)
      if (action._tag === 'collect-selection') {
        if (opening && (!clientContext.state.multiplayerHandshakeComplete || pendingBrewingCommand !== null || pendingDrinkCommand !== null)) {
          if (deferredBrewingOperation !== null) {
            showBrewingStatus('Cannot use brewing stand: another operation is waiting')
            return false
          }
          deferredBrewingOperation = { kind: 'collect-selection', action, world, at: { ...at } }
          showBrewingStatus(BREWING_WAITING_STATUS)
          return true
        }
        const resolved = resolveCollectSelection({ world, at }, action.bottleIndex)
        return resolved === undefined ? false : yield* sendBrewingCommand(resolved, { world, at }, 0)
      }
      if (action._tag !== 'open' && (insert || (action._tag === 'collect' && opening))
        && (!clientContext.state.multiplayerHandshakeComplete || pendingBrewingCommand !== null || pendingDrinkCommand !== null)) {
        if (deferredBrewingOperation !== null) {
          showBrewingStatus(deferredBrewingOperation.kind === 'insert'
            ? 'Cannot insert item: another insert is waiting'
            : 'Cannot use brewing stand: another operation is waiting')
          return false
        }
        deferredBrewingOperation = action._tag === 'collect'
          ? { kind: 'collect', action, world, at: { ...at } }
          : { kind: 'insert', action, world, at: { ...at }, item: clientContext.services.playerSlotStack(action.slot)?.item }
        showBrewingStatus(BREWING_WAITING_STATUS)
        return true
      }
      return yield* sendBrewingCommand(action, { world, at: { x: at.x, y: at.y, z: at.z } }, 0)
    }).pipe(Effect.catch((failure) => Effect.sync(() => {
      reportServerStateFailure(failure)
      return false
    })))

  const requestAnvil = (): boolean => {
    if (clientContext.multiplayer === undefined || !clientContext.state.multiplayerHandshakeComplete || pendingAnvilCommand !== null) return false
    nextAnvilCommand += 1
    const commandId = requestIdFor('anvil', nextAnvilCommand)
    pendingAnvilCommand = { commandId }
    const command: AnvilCommand = {
      _tag: 'AnvilCommand',
      commandId,
      player: String(clientContext.multiplayer.query.player),
      world: String(WorldId.make(Effect.runSync(clientContext.services.playerApi.dimension))),
      expectedRevision: multiplayerRevision,
      slot: clientContext.state.selectedHotbarIndex,
      name: clientContext.state.anvilName.trim(),
    }
    Effect.runSync(clientContext.multiplayer.transport.sendAnvil(command))
    return true
  }

  const requestEnchanting = (offer: 0 | 1 | 2): boolean => {
    if (clientContext.multiplayer === undefined || !clientContext.state.multiplayerHandshakeComplete || pendingEnchantingCommand !== null) return false
    const table = clientContext.services.getEnchantingTable()
    if (table === undefined) return false
    nextEnchantingCommand += 1
    const commandId = requestIdFor('enchanting', nextEnchantingCommand)
    pendingEnchantingCommand = { commandId }
    const command: EnchantingCommand = {
      _tag: 'EnchantingCommand',
      commandId,
      player: String(clientContext.multiplayer.query.player),
      world: String(WorldId.make(Effect.runSync(clientContext.services.playerApi.dimension))),
      expectedRevision: multiplayerRevision,
      slot: clientContext.state.selectedHotbarIndex,
      offer,
      at: table.at,
      bookshelfCount: table.bookshelfCount,
    }
    Effect.runSync(clientContext.multiplayer.transport.sendEnchanting(command))
    return true
  }

  const resyncAnvil = (): void => {
    if (clientContext.multiplayer === undefined) return
    Effect.runSync(clientContext.multiplayer.host.enqueueOutbound({
      _tag: 'AuthoritativeResyncRequest',
      world: WorldId.make(Effect.runSync(clientContext.services.playerApi.dimension)),
      lastKnownRevision: multiplayerRevision,
    }))
  }

  const applyAnvilResult = (message: AnvilCommandResult): void => {
    if (clientContext.multiplayer === undefined || pendingAnvilCommand?.commandId !== message.commandId) return
    multiplayerRevision = Math.max(multiplayerRevision, message.revision)
    pendingAnvilCommand = null
    if (message.accepted) return
    clientContext.state.anvilStatus = `Cannot use anvil: ${message.reason}`
    resyncAnvil()
    clientContext.callbacks.renderPlayerUi()
  }

  const drainAnvilInbound = (): void => {
    if (clientContext.multiplayer === undefined) return
    const currentWorld = String(WorldId.make(Effect.runSync(clientContext.services.playerApi.dimension)))
    for (const message of Effect.runSync(Queue.clear(clientContext.multiplayer.transport.anvilInbound))) {
      if (message._tag === 'AnvilCommandResult') {
        applyAnvilResult(message)
        continue
      }
      if (message._tag !== 'PlayerAnvilNamesDelta') continue
      if (
        message.world !== currentWorld
        || (anvilNamesRevision?.world === message.world && message.revision < anvilNamesRevision.revision)
        || message.player !== String(clientContext.multiplayer.query.player)
      ) continue
      multiplayerRevision = Math.max(multiplayerRevision, message.revision)
      for (const key of [...clientContext.state.customNames.keys()]) if (/^\d+$/u.test(key)) clientContext.state.customNames.delete(key)
      for (const { slot, name } of message.names) clientContext.state.customNames.set(String(slot), name)
      anvilNamesRevision = { world: message.world, revision: message.revision }
      clientContext.callbacks.renderPlayerUi()
    }
  }

  const applyEnchantingResult = (message: EnchantingCommandResult): void => {
    if (clientContext.multiplayer === undefined || pendingEnchantingCommand?.commandId !== message.commandId) return
    multiplayerRevision = Math.max(multiplayerRevision, message.revision)
    pendingEnchantingCommand = null
    if (message.accepted) {
      clientContext.services.playEnchantCueAtPlayer()
      return
    }
    clientContext.state.enchantingStatus = `Cannot enchant: ${message.reason}`
    resyncAnvil()
    clientContext.callbacks.renderPlayerUi()
  }

  const drainEnchantingInbound = (): void => {
    if (clientContext.multiplayer === undefined) return
    const currentWorld = String(WorldId.make(Effect.runSync(clientContext.services.playerApi.dimension)))
    for (const message of Effect.runSync(Queue.clear(clientContext.multiplayer.transport.enchantingInbound))) {
      if (message._tag === 'EnchantingCommandResult') {
        applyEnchantingResult(message)
        continue
      }
      if (message._tag !== 'PlayerEnchantmentsDelta') continue
      if (
        message.world !== currentWorld
        || (enchantmentsRevision?.world === message.world && message.revision < enchantmentsRevision.revision)
        || message.player !== String(clientContext.multiplayer.query.player)
      ) continue
      const items = Result.all(message.items.map(({ slot, item }) =>
        Result.map(enchantedItemWithLevels(item), (decoded) => ({ slot, item: decoded }))))
      if (Result.isFailure(items)) {
        reportServerStateFailure(invalidServerState('enchantments')(items.failure))
        continue
      }
      const enchanted = new Map(items.success.map(({ slot, item }) => [slot, item]))
      const applied = clientContext.services.updatePlayerStorage((storage) => withServerEnchantments(storage, enchanted))
      if (Result.isFailure(applied)) {
        reportServerStateFailure(new ServerStateNotApplied({ what: 'inventory', failure: applied.failure }))
        continue
      }
      serverEnchantments = enchanted
      enchantmentsRevision = { world: message.world, revision: message.revision }
      multiplayerRevision = Math.max(multiplayerRevision, message.revision)
      clientContext.state.enchantmentSeed = message.seed
      clientContext.callbacks.renderPlayerUi()
    }
  }

  document.addEventListener('mc-entity-command', (event) => {
    if (!(event instanceof CustomEvent)) return
    const decoded = Schema.decodeUnknownResult(Schema.Struct({
      entityId: Schema.String,
      action: Schema.Literals(['attack', 'pickup', 'mount', 'dismount', 'move']),
      direction: Schema.optionalKey(Schema.Literals(['forward', 'backward'])),
    }))(event.detail)
    if (Result.isFailure(decoded)) return
    const detail = decoded.success
    const entityId = EntityId.make(detail.entityId)
    // A command names the player's dimension, which is read from the world.
    clientContext.services.deferToFrameBoundary(() => {
      if (detail.action === 'attack') sendEntityCommand({ _tag: 'EntityAttackCommand', entityId, heldSlot: clientContext.state.selectedHotbarIndex })
      else if (detail.action === 'pickup') sendEntityCommand({ _tag: 'EntityPickupCommand', entityId })
      else if (detail.action !== 'move') sendEntityCommand({
        _tag: 'VehicleCommand',
        entityId,
        action: detail.action,
      })
      else if (detail.direction !== undefined) sendEntityCommand({ _tag: 'VehicleCommand', entityId, action: { _tag: 'move', direction: detail.direction } })
    })
  })

  // The apply steps below run only on fully decoded values. Each owner write
  // that can still fail comes before the revision update and the resolution
  // of pending commands, so a refused write leaves both untouched.

  type DecodedWorldSnapshot = Result.Result.Success<ReturnType<typeof decodeWorldSnapshot>>
  type DecodedBlockEdit = DecodedWorldSnapshot['blocks'][number]
  type DecodedVitals = Result.Result.Success<ReturnType<typeof decodeNetworkVitals>>
  type DecodedInventory = Result.Result.Success<ReturnType<typeof decodeNetworkInventory>>
  type DecodedVillagerTrade = Result.Result.Success<ReturnType<typeof decodeNetworkVillagerTrade>>
  type DecodedTimeWeather = Result.Result.Success<ReturnType<typeof decodeNetworkTimeWeather>>

  const decodeLocalInventory = (state: NetworkInventoryState): Effect.Effect<DecodedInventory, ServerStateFailure> =>
    Effect.flatMap(
      appliedAs('inventory', clientContext.services.world.inventory.storageSnapshot),
      (storage) => Effect.fromResult(decodeNetworkInventory(state, storage)),
    )

  const decodeAuthoritativeSnapshot = (message: NetworkAuthoritativeSnapshot, localPlayer: PlayerId) =>
    Effect.gen(function* () {
      const vitals = message.vitals.find(({ player }) => player === localPlayer)
      const inventory = message.inventories.find(({ player }) => player === localPlayer)
      return {
        message,
        vitals: vitals === undefined ? undefined : yield* Effect.fromResult(decodeNetworkVitals(vitals.state)),
        remoteVitals: yield* Effect.fromResult(Result.all(message.vitals.filter(({ player }) => player !== localPlayer).map(({ player, state }) =>
          Result.map(decodeNetworkVitals(state), (decoded) => ({ player, health: decoded.healthPoints }))))),
        inventory: inventory === undefined ? undefined : yield* decodeLocalInventory(inventory.state),
        villagerTrades: yield* Effect.fromResult(Result.all(message.villagerTrades.map(decodeNetworkVillagerTrade))),
        timeWeather: yield* Effect.fromResult(decodeNetworkTimeWeather(message.timeWeather)),
        containers: yield* Effect.fromResult(Result.flatMap(
          Result.all(message.containers.map(decodeNetworkContainer)),
          decodeNetworkContainers,
        )),
        // A snapshot replaces every furnace, so each location comes from its id.
        furnaces: yield* Effect.fromResult(Result.all(message.furnaces.map((furnace) => decodeNetworkFurnace(furnace, undefined)))),
        vehicles: yield* Effect.fromResult(decodeNetworkVehicles(message.entities ?? [])),
      }
    })

  type DecodedAuthoritativeSnapshot = Effect.Success<ReturnType<typeof decodeAuthoritativeSnapshot>>

  const applyNetworkBlockEdit = (edit: DecodedBlockEdit): Effect.Effect<void, ServerStateNotApplied> =>
    Effect.gen(function* () {
      const context = clientContext.services.getOrCreateDimensionChunkContext(edit.dimension)
      yield* appliedAs('block', context.chunkStore.setBlock(edit.cell, edit.id))
      const blockType = Result.getOrThrow(blockTypeOfId(edit.id))
      if (blockType !== 'furnace' && blockType !== 'smoker' && blockType !== 'blast_furnace') {
        clientContext.state.furnaceStates.delete(JSON.stringify([edit.dimension, edit.cell.x, edit.cell.y, edit.cell.z]))
      }
      yield* appliedAs('block', Effect.fromResult(
        clientContext.services.rememberServerBlock(edit.dimension, edit.cell, edit.id),
      ))
      if (edit.dimension === clientContext.services.currentChunkContext().dimension) clientContext.state.redstoneDirty = true
    })

  // Read before the edit lands. Scooping a fluid also arrives as BlockBreak and is not mining.
  const playBlockBreak = (edit: DecodedBlockEdit, at: MultiplayerPosition): Effect.Effect<void> =>
    Effect.gen(function* () {
      const context = clientContext.services.currentChunkContext()
      if (edit.dimension !== context.dimension) return
      const reading = yield* context.chunkStore.getBlock(edit.cell)
      if (reading._tag !== 'Block') return
      const blockType = Result.getOrThrow(blockTypeOfId(reading.block))
      if (blockType === 'air' || blockType === 'water' || blockType === 'lava') return
      const center = networkPosition({ x: at.x + 0.5, y: at.y + 0.5, z: at.z + 0.5 })
      if (Result.isSuccess(center)) {
        playAudioEvent(clientContext.services.audio, { kind: 'mining', blockType }, { position: center.success })
      }
    })

  const applyWorldSnapshot = (
    multiplayer: MultiplayerRuntime,
    { message, blocks }: DecodedWorldSnapshot,
  ): Effect.Effect<void, ServerStateNotApplied> =>
    Effect.gen(function* () {
      for (const edit of blocks) yield* applyNetworkBlockEdit(edit)
      multiplayerRevision = message.revision
      const previousPlayers = new Map(multiplayer.players)
      multiplayer.players.clear()
      for (const player of message.players) {
        if (player.player !== multiplayer.query.player) multiplayer.players.set(player.player, { ...previousPlayers.get(player.player), ...player })
      }
      const dimension = dimensionFromWorld(message.world)
      if (dimension !== undefined) {
        const dimensionKeyPrefix = `${JSON.stringify(dimension)},`
        for (const key of clientContext.state.poweredRails) {
          if (key.startsWith(dimensionKeyPrefix)) clientContext.state.poweredRails.delete(key)
        }
        for (const rail of message.poweredRails) {
          const key = clientContext.services.leverKeyOf({ dimension, position: rail.at })
          if (rail.powered) clientContext.state.poweredRails.add(key)
        }
        for (const [key, lever] of clientContext.state.leverStates) {
          if (lever.dimension === dimension) clientContext.state.leverStates.delete(key)
        }
        for (const lever of message.levers) {
          clientContext.state.leverStates.set(clientContext.services.leverKeyOf({ dimension, position: lever.at }), {
            dimension,
            position: { ...lever.at },
            active: lever.active,
          })
        }
        if (dimension === clientContext.services.currentChunkContext().dimension) clientContext.state.redstoneDirty = true
      }
      pendingLeverCommand = null
    })

  const applyNetworkVitals = (vitals: DecodedVitals): Effect.Effect<void, ServerStateNotApplied> =>
    Effect.gen(function* () {
      const current = yield* appliedAs('vitals', clientContext.services.world.vitals.snapshot)
      yield* appliedAs('vitals', clientContext.services.world.vitals.restore({ ...current, ...vitals }))
      if (current.healthPoints > 0 && vitals.healthPoints <= 0) {
        clientContext.callbacks.setInventoryOpen(false)
        if (document.pointerLockElement === clientContext.ui.canvas) document.exitPointerLock()
      }
      serverVitalsApplied = true
      clientContext.callbacks.renderPlayerUi()
    })

  const applyNetworkInventory = (inventory: DecodedInventory): Effect.Effect<void, ServerStateNotApplied> =>
    Effect.gen(function* () {
      yield* appliedAs('inventory', clientContext.services.world.inventory.restoreStorage(withServerEnchantments(inventory.storage)))
      clientContext.state.selectedHotbarIndex = inventory.selectedSlot
    })

  // The villager-trade owner is the store, so the server's offers are
  // committed to it on top of whatever the owner holds at commit time, all
  // villagers of one message in one commit.
  const applyNetworkVillagerTrades = (
    trades: ReadonlyArray<DecodedVillagerTrade>,
  ): Effect.Effect<void, ServerStateNotApplied> =>
    trades.length === 0
      ? Effect.void
      : appliedAs('villager trade', Effect.asVoid(clientContext.services.gameplayCommit.coordinator.commitFromSnapshot(
          GAMEPLAY_VILLAGER_TRADES_OWNER_ID,
          GameplayVillagerTradeSnapshotSchema,
          (snapshot) => Effect.sync(() => ({
            expectedRevision: snapshot.revision,
            expectedDimensions: [],
            changes: [{
              ownerId: GAMEPLAY_VILLAGER_TRADES_OWNER_ID,
              state: {
                ...snapshot.state,
                villagers: snapshot.state.villagers.map((villager) => trades
                  .filter((trade) => trade.villagerId === villager.id)
                  .reduce((current, trade) => ({
                    ...current,
                    offers: current.offers.map((offer) => {
                      const networkOffer = trade.offers.get(offer.id)
                      return networkOffer === undefined ? offer : { ...offer, ...networkOffer }
                    }),
                  }), villager)),
              },
            }],
          })),
        )))

  const applyNetworkTimeWeather = (timeWeather: DecodedTimeWeather): Effect.Effect<void, ServerStateNotApplied> =>
    Effect.gen(function* () {
      yield* appliedAs('weather', clientContext.services.weather.applyTransition(timeWeather.weather))
      yield* clientContext.services.time.setTimeOfDay(timeWeather.timeOfDay)
      clientContext.services.presentWeather(timeWeather.weather)
    })

  const applyAuthoritativeSnapshot = (multiplayer: MultiplayerRuntime, decoded: DecodedAuthoritativeSnapshot): Effect.Effect<void, ServerStateNotApplied> =>
    Effect.gen(function* () {
      const { message } = decoded
      if (decoded.vitals !== undefined) yield* applyNetworkVitals(decoded.vitals)
      if (decoded.inventory !== undefined) yield* applyNetworkInventory(decoded.inventory)
      yield* applyNetworkVillagerTrades(decoded.villagerTrades)
      yield* applyNetworkTimeWeather(decoded.timeWeather)
      yield* appliedAs('container', clientContext.services.world.inventory.restoreContainerStorage(decoded.containers))
      multiplayerRevision = message.revision
      const remoteHealth = new Map(decoded.remoteVitals.map(({ player, health }) => [player, health]))
      for (const [id, player] of multiplayer.players) {
        const health = remoteHealth.get(id)
        multiplayer.players.set(id, health === undefined
          ? { name: player.name, world: player.world, at: player.at, facing: player.facing }
          : { ...player, health })
      }
      if (decoded.vitals !== undefined) settlePlayerDamageAfterVitals(message.revision)
      clientContext.state.networkFishingState = { phase: 'idle', result: 'idle' }
      clientContext.state.furnaceStates.clear()
      for (const { furnaceId, furnace } of decoded.furnaces) clientContext.state.furnaceStates.set(furnaceId, furnace)
      if (
        clientContext.state.inventoryOpen.get()
        && clientContext.state.inventoryMode === 'chest'
        && clientContext.state.activeChestId !== undefined
        && !message.containers.some(({ containerId }) => containerId === clientContext.state.activeChestId)
      ) {
        clientContext.state.activeChestId = undefined
        clientContext.callbacks.setInventoryOpen(false)
      }
      if (
        clientContext.state.inventoryOpen.get()
        && clientContext.state.inventoryMode === 'furnace'
        && clientContext.state.activeFurnaceKey !== undefined
        && !clientContext.state.furnaceStates.has(clientContext.state.activeFurnaceKey)
      ) {
        clientContext.state.activeFurnaceKey = undefined
        clientContext.callbacks.setInventoryOpen(false)
      }
      clientContext.state.multiplayerEntities.clear()
      for (const entity of message.entities ?? []) clientContext.state.multiplayerEntities.set(entity.entityId, entity)
      for (const id of clientContext.state.pickupRetryTicks.keys()) {
        if (!clientContext.state.multiplayerEntities.has(id)) clientContext.state.pickupRetryTicks.delete(id)
      }
      for (const vehicle of decoded.vehicles) clientContext.services.applyAuthoritativeVehicle(vehicle)
      if (playerDamageResyncPending) {
        playerDamageResyncPending = false
        pendingPlayerDamage = null
        pumpPlayerDamage()
      }
      yield* retryDrinkAfterSnapshot(decoded)
      resumeCommandsAfterResync()
      pendingVillagerTradeCommand = null
    })

  let rejectedExcessPlayers = false
  const rejectExcessPlayers = (multiplayer: MultiplayerRuntime): Effect.Effect<void> =>
    Effect.sync(() => {
      rejectedExcessPlayers = true
      clientContext.ui.multiplayerStatus.textContent = 'Too many multiplayer players.'
      clientContext.ui.multiplayerStatus.hidden = false
      multiplayer.transport.rejectLimit('Too many multiplayer players.')
    })

  const handleNetworkMessage = (
    multiplayer: MultiplayerRuntime,
    message: NetworkMessage,
  ): Effect.Effect<void, ServerStateFailure> =>
    Effect.gen(function* () {
      if (rejectedExcessPlayers) return
      const localPlayer = multiplayer.query.player
      const snapshot = message._tag === 'WorldSnapshot' ? message : message._tag === 'RealmTransferSnapshot' && message.player === localPlayer ? message.worldSnapshot : undefined
      if (snapshot !== undefined && new Set(snapshot.players.filter((player) => player.player !== localPlayer).map((player) => player.player)).size > 256) {
        yield* rejectExcessPlayers(multiplayer)
        return
      }
      switch (message._tag) {
        case 'WorldSnapshot': {
          if (message.revision < multiplayerRevision) return
          const decoded = yield* Effect.fromResult(decodeWorldSnapshot(message))
          yield* applyWorldSnapshot(multiplayer, decoded)
          return
        }
        case 'AuthoritativeSnapshot': {
          if (message.revision < multiplayerRevision) {
            if (pendingDrinkCommand !== null && pendingDrinkCommand.resyncRevision !== null) yield* finishDrink('Cannot drink potion: stale-revision')
            resumeCommandsAfterResync()
            return
          }
          const decoded = yield* decodeAuthoritativeSnapshot(message, localPlayer)
          yield* applyAuthoritativeSnapshot(multiplayer, decoded)
          return
        }
        case 'RealmTransferSnapshot': {
          if (message.player !== localPlayer) return
          const dimension = dimensionFromWorld(message.destinationWorld)
          if (dimension === undefined) return
          const feet = yield* Effect.fromResult(
            Result.mapError(networkPosition(message.at), invalidServerState('realm transfer position')),
          )
          const worldSnapshot = yield* Effect.fromResult(decodeWorldSnapshot(message.worldSnapshot))
          const authoritativeSnapshot = yield* decodeAuthoritativeSnapshot(message.authoritativeSnapshot, localPlayer)
          // Each realm maintains its own revision sequence, so the destination's
          // world snapshot is adopted whatever the current revision.
          yield* applyWorldSnapshot(multiplayer, worldSnapshot)
          if (authoritativeSnapshot.message.revision < multiplayerRevision) resumeCommandsAfterResync()
          else yield* applyAuthoritativeSnapshot(multiplayer, authoritativeSnapshot)
          yield* appliedAs('realm transfer position', clientContext.services.playerApi.restore({
            feetPosition: feet,
            yawRadians: message.facing.yawRadians,
            pitchRadians: message.facing.pitchRadians,
          }, dimension))
          // A realm transfer carries no brewing stands; the destination's are learnt on open.
          brewingStands.clear()
          clientContext.services.alignActiveDimension(dimension)
          clientContext.services.resetSimState(true)
          clientContext.state.lastPlayerMoveSent = { world: message.destinationWorld, at: message.at, facing: message.facing }
          clientContext.state.lastPlayerMoveSentAt = yield* browserClock.monotonicSecs
          pendingPortalCommand = null
          clientContext.ui.multiplayerStatus.textContent = `Connected to multiplayer server (${dimension})`
          return
        }
        case 'EyeOfEnderThrown': {
          if (message.revision < multiplayerRevision) return
          const origin = yield* Effect.fromResult(
            Result.mapError(networkPosition(message.origin), invalidServerState('eye of ender position')),
          )
          multiplayerRevision = message.revision
          const dimension = dimensionFromWorld(message.world)
          if (dimension === undefined || dimension !== clientContext.services.currentChunkContext().dimension) return
          const dx = message.target.x - message.origin.x
          const dz = message.target.z - message.origin.z
          clientContext.ui.canvas.setAttribute('data-stronghold-direction', String(Math.atan2(dx, -dz)))
          clientContext.ui.canvas.setAttribute('data-stronghold-distance', String(Math.round(Math.hypot(dx, dz))))
          clientContext.state.eyeOfEnderRuntimeState = launchRuntimeEyeOfEnder(clientContext.state.eyeOfEnderRuntimeState, {
            dimension,
            position: message.origin,
            target: message.target,
            breaks: message.breaks,
          })
          clientContext.services.queueEndAudio('eyeThrow', origin)
          return
        }
        case 'EntitySpawnDelta':
        case 'EntityUpdateDelta': {
          if (message.revision < multiplayerRevision) return
          const vehicles = yield* Effect.fromResult(decodeNetworkVehicles([message.entity]))
          multiplayerRevision = message.revision
          clientContext.state.multiplayerEntities.set(message.entity.entityId, message.entity)
          for (const vehicle of vehicles) clientContext.services.applyAuthoritativeVehicle(vehicle)
          return
        }
        case 'EntityDespawnDelta': {
          if (message.revision < multiplayerRevision) return
          multiplayerRevision = message.revision
          clientContext.state.multiplayerEntities.delete(message.entityId)
          clientContext.state.pickupRetryTicks.delete(message.entityId)
          const existingVehicle = clientContext.services.vehicleById(String(message.entityId))
          if (existingVehicle !== undefined) Effect.runSync(clientContext.services.vehicleService.despawn(existingVehicle.id))
          return
        }
        case 'PlayerInventoryDelta': {
          if (message.revision < multiplayerRevision) return
          if (message.player !== localPlayer) {
            multiplayerRevision = message.revision
            return
          }
          const inventory = yield* decodeLocalInventory(message.state)
          yield* applyNetworkInventory(inventory)
          multiplayerRevision = message.revision
          yield* settleCraftingAfterInventory(message.revision)
          if (pendingFacilityCommand !== null) {
            pendingFacilityCommand.inventoryDeltaRevision = message.revision
            if (
              pendingFacilityCommand.acceptedRevision !== null
              && pendingFacilityCommand.facilityDeltaRevision !== null
              && message.revision >= pendingFacilityCommand.acceptedRevision
              && pendingFacilityCommand.facilityDeltaRevision >= pendingFacilityCommand.acceptedRevision
            ) clearPendingFacilityCommand(true)
          }
          if (
            pendingInventoryCommand !== null
            && pendingInventoryCommand.acceptedRevision !== null
            && message.revision >= pendingInventoryCommand.acceptedRevision
          ) {
            forgetThrowsOfMovedItems(pendingInventoryCommand.action)
            pendingInventoryCommand = null
            clientContext.callbacks.slotCommandSettled('inventory', true)
            flushQueuedInventoryCommands()
          }
          return
        }
        case 'PlayerVitalsDelta': {
          if (message.revision < multiplayerRevision) return
          if (message.player !== localPlayer) {
            const player = multiplayer.players.get(message.player)
            if (player !== undefined) {
              const vitals = yield* Effect.fromResult(decodeNetworkVitals(message.state))
              multiplayer.players.set(message.player, { ...player, health: vitals.healthPoints })
            }
            multiplayerRevision = message.revision
            return
          }
          const vitals = yield* Effect.fromResult(decodeNetworkVitals(message.state))
          yield* applyNetworkVitals(vitals)
          multiplayerRevision = message.revision
          settlePlayerDamageAfterVitals(message.revision)
          return
        }
        case 'PlayerFishingDelta':
          if (message.revision < multiplayerRevision) return
          multiplayerRevision = message.revision
          if (message.player === localPlayer) {
            clientContext.state.networkFishingState = message.state
            clientContext.state.fishingResult = message.state.result
            document.body.setAttribute('data-fishing-result', message.state.result)
            document.body.setAttribute('data-fishing-phase', message.state.phase)
          }
          return
        case 'WorldTimeWeatherDelta': {
          if (message.revision < multiplayerRevision) return
          const timeWeather = yield* Effect.fromResult(decodeNetworkTimeWeather(message.state))
          yield* applyNetworkTimeWeather(timeWeather)
          multiplayerRevision = message.revision
          return
        }
        case 'LightningStrikeDelta': {
          if (message.revision < multiplayerRevision) return
          const strike = yield* Effect.fromResult(
            Result.mapError(networkPosition(message.at), invalidServerState('lightning position')),
          )
          multiplayerRevision = message.revision
          clientContext.state.authoritativeLightning = {
            sequence: message.revision,
            at: strike,
            expiresAtSecs: (yield* browserClock.monotonicSecs) + 0.35,
          }
          return
        }
        case 'ContainerDelta': {
          if (message.revision < multiplayerRevision) return
          const current = yield* clientContext.services.world.inventory.containerStorageSnapshot
          const container = yield* Effect.fromResult(decodeNetworkContainer(message.state))
          const containers = yield* Effect.fromResult(decodeNetworkContainers([
            ...current.containers.filter(({ id }) => id !== message.state.containerId),
            container,
          ]))
          yield* appliedAs('container', clientContext.services.world.inventory.restoreContainerStorage(containers))
          multiplayerRevision = message.revision
          if (
            pendingFacilityCommand?.facility === 'container'
            && pendingFacilityCommand.facilityId === message.state.containerId
          ) pendingFacilityCommand.facilityDeltaRevision = message.revision
          if (clientContext.state.inventoryOpen.get() && clientContext.state.inventoryMode === 'chest' && clientContext.state.activeChestId === message.state.containerId) clientContext.callbacks.renderPlayerUi()
          return
        }
        case 'FurnaceDelta': {
          if (message.revision < multiplayerRevision) return
          const { furnaceId, furnace } = yield* Effect.fromResult(
            decodeNetworkFurnace(message.state, clientContext.state.furnaceStates.get(message.state.furnaceId)),
          )
          multiplayerRevision = message.revision
          clientContext.state.furnaceStates.set(furnaceId, furnace)
          if (
            pendingFacilityCommand?.facility === 'furnace'
            && pendingFacilityCommand.facilityId === message.state.furnaceId
          ) pendingFacilityCommand.facilityDeltaRevision = message.revision
          if (clientContext.state.inventoryOpen.get() && clientContext.state.inventoryMode === 'furnace' && clientContext.state.activeFurnaceKey === message.state.furnaceId) clientContext.callbacks.renderPlayerUi()
          return
        }
        case 'BrewingStandDelta': {
          if (message.revision < multiplayerRevision) return
          const stand = yield* Effect.fromResult(
            Result.mapError(brewingStateFromWire(message.state), invalidServerState('brewing stand')),
          )
          const key = brewingStandKey(message.world, message.at)
          const world = WorldId.make(yield* appliedAs('brewing stand', clientContext.services.playerApi.dimension))
          const active = activeBrewingStandKey(world) === key
          if (active) yield* applyBrewingStand(stand)
          brewingStands.set(key, stand)
          multiplayerRevision = message.revision
          if (active && awaitingBrewingStand) {
            awaitingBrewingStand = false
            clientContext.state.brewingStatus = ''
          }
          if (active) clientContext.callbacks.renderBrewingUi()
          return
        }
        case 'PlayerStatusEffectsDelta': {
          if (message.revision < multiplayerRevision) return
          if (message.player === localPlayer) {
            // The wire may omit an amplifier the owner requires; such a state is refused.
            const effects = yield* Effect.fromResult(Result.mapError(
              Schema.decodeUnknownResult(StatusEffectStateSchema)(message.state),
              invalidServerState('status effects'),
            ))
            yield* appliedAs('status effects', restoreStatusEffects(
              clientContext.services.gameplayState,
              effects,
              clientContext.services.gameplayCommit,
            ))
          }
          multiplayerRevision = message.revision
          return
        }
        case 'BrewingCommandAccepted':
        case 'BrewingCommandRejected': {
          multiplayerRevision = Math.max(multiplayerRevision, message.revision)
          const pending = pendingBrewingCommand
          if (message.commandId !== pending?.commandId) return
          pendingBrewingCommand = null
          // The server advances its revision every tick while a stand brews or
          // an effect runs, so a valid command can arrive late. The rejection
          // carries the current revision, adopted above; a bounded re-send names
          // it, which succeeds when the round trip is shorter than a tick.
          if (
            message._tag === 'BrewingCommandRejected'
            && message.reason === 'stale-revision'
            && pending.staleRetries < BREWING_STALE_RETRY_LIMIT
          ) {
            if (yield* sendBrewingCommand(pending.action, pending, pending.staleRetries + 1)) return
          }
          const world = WorldId.make(yield* appliedAs('brewing stand', clientContext.services.playerApi.dimension))
          const openKey = activeBrewingStandKey(world)
          // The result of another stand's command is not this screen's status.
          if (openKey === undefined || openKey === brewingStandKey(pending.world, pending.at)) {
            showBrewingStatus(message._tag === 'BrewingCommandAccepted'
              ? (awaitingBrewingStand ? BREWING_LOADING_STATUS : '')
              : `Cannot use brewing stand: ${message.reason}`)
          }
          const operation = deferredBrewingOperation
          const waitingForNewOpen = operation !== null && operation.kind !== 'insert'
            && deferredBrewingOpen !== null
            && brewingStandKey(deferredBrewingOpen.world, deferredBrewingOpen.at) === brewingStandKey(operation.world, operation.at)
          if (message._tag === 'BrewingCommandRejected' && operation !== null && !waitingForNewOpen
            && brewingStandKey(pending.world, pending.at) === brewingStandKey(operation.world, operation.at)) {
            deferredBrewingOperation = null
          }
          yield* pumpBrewing()
          return
        }
        case 'DrinkPotionCommandAccepted':
        case 'DrinkPotionCommandRejected': {
          multiplayerRevision = Math.max(multiplayerRevision, message.revision)
          const pending = pendingDrinkCommand
          if (message.commandId !== pending?.commandId || pending.resyncRevision !== null) return
          if (message._tag === 'DrinkPotionCommandRejected' && message.reason === 'stale-revision' && pending.retries < 3 && pending.item !== undefined) {
            pendingDrinkCommand = { ...pending, resyncRevision: message.revision }
            showBrewingStatus(BREWING_WAITING_STATUS)
            yield* multiplayer.host.enqueueOutbound({ _tag: 'AuthoritativeResyncRequest', world: pending.world, lastKnownRevision: message.revision })
            return
          }
          yield* finishDrink(message._tag === 'DrinkPotionCommandAccepted' ? '' : `Cannot drink potion: ${message.reason}`)
          return
        }
        case 'VillagerTradeDelta': {
          if (message.revision < multiplayerRevision) return
          const trade = yield* Effect.fromResult(decodeNetworkVillagerTrade(message.state))
          yield* applyNetworkVillagerTrades([trade])
          multiplayerRevision = message.revision
          if (clientContext.state.activeVillagerId === message.state.villagerId) {
            clientContext.state.tradeStatus = 'Trade complete'
            clientContext.callbacks.renderTradeUi()
          }
          return
        }
        case 'AuthoritativeCommandAccepted':
          multiplayerRevision = Math.max(multiplayerRevision, message.revision)
          if (message.commandId === pendingVitalsCommand) pendingVitalsCommand = null
          if (message.commandId === pendingPortalCommand) pendingPortalCommand = null
          if (message.commandId === pendingInventoryCommand?.commandId) {
            pendingInventoryCommand.acceptedRevision = message.revision
          }
          if (message.commandId === pendingEntityCommand?.commandId) {
            if (pendingEntityCommand.command._tag === 'EntityPickupCommand') {
              playAudioEvent(clientContext.services.audio, { kind: 'pickup' })
            }
            pendingEntityCommand = null
            pumpEntityCommands()
          }
          if (message.commandId === pendingFacilityCommand?.commandId) {
            if (!pendingFacilityCommand.expectsDelta) clearPendingFacilityCommand(true)
            else if (
              pendingFacilityCommand.facilityDeltaRevision !== null
              && pendingFacilityCommand.inventoryDeltaRevision !== null
              && pendingFacilityCommand.facilityDeltaRevision >= message.revision
              && pendingFacilityCommand.inventoryDeltaRevision >= message.revision
            ) clearPendingFacilityCommand(true)
            else pendingFacilityCommand.acceptedRevision = message.revision
          }
          if (message.commandId === pendingVillagerTradeCommand) {
            pendingVillagerTradeCommand = null
            clientContext.state.tradeStatus = 'Trade complete'
            if (clientContext.state.tradeOpen.get()) clientContext.callbacks.renderTradeUi()
          }
          return
        case 'AuthoritativeCommandRejected':
          multiplayerRevision = Math.max(multiplayerRevision, message.revision)
          clientContext.state.multiplayerRejection = message.reason
          if (message.commandId === pendingPortalCommand) pendingPortalCommand = null
          if (message.commandId === pendingLeverCommand) pendingLeverCommand = null
          if (message.commandId === pendingVitalsCommand) pendingVitalsCommand = null
          if (message.commandId === pendingInventoryCommand?.commandId) {
            if (message.resyncRequired) pendingInventoryRetry = pendingInventoryCommand.action
            pendingInventoryCommand = null
            if (!message.resyncRequired) {
              clientContext.callbacks.slotCommandSettled('inventory', false)
              flushQueuedInventoryCommands()
            }
          }
          if (message.commandId === pendingEntityCommand?.commandId) {
            const command = pendingEntityCommand.command
            pendingEntityCommand = null
            if (message.resyncRequired) {
              queuedEntityCommands = [command, ...queuedEntityCommands.filter((queued) => !repeatsEntityCommand(queued, command))]
            } else {
              if (command._tag === 'EntityPickupCommand' && clientContext.state.multiplayerEntities.has(command.entityId)) {
                clientContext.state.pickupRetryTicks.set(command.entityId, clientContext.services.ticksTotal() + PICKUP_RETRY_TICKS)
              }
              pumpEntityCommands()
            }
          }
          if (message.commandId === pendingFacilityCommand?.commandId) {
            clearPendingFacilityCommand(false)
            clientContext.state.chestStatus = message.reason
            clientContext.state.furnaceStatus = message.reason
            if (clientContext.state.inventoryOpen.get()) clientContext.callbacks.renderPlayerUi()
          }
          if (message.resyncRequired) yield* multiplayer.host.enqueueOutbound({ _tag: 'AuthoritativeResyncRequest', world: message.world, lastKnownRevision: multiplayerRevision })
          return
        case 'PlayerJoin':
          if (message.player !== localPlayer) {
            if (!multiplayer.players.has(message.player) && multiplayer.players.size >= 256) {
              yield* rejectExcessPlayers(multiplayer)
              return
            }
            multiplayer.players.set(message.player, {
              ...multiplayer.players.get(message.player),
              name: message.name,
              world: WorldId.make(clientContext.services.currentChunkContext().dimension),
              at: message.at,
              facing: { yawRadians: 0, pitchRadians: 0 },
            })
          }
          return
        case 'PlayerMove': {
          if (message.player === localPlayer) {
            const worldId = message.world ?? WorldId.make(Effect.runSync(clientContext.services.playerApi.dimension))
            const dimension = dimensionFromWorld(worldId)
            if (dimension === undefined) return
            const feet = yield* Effect.fromResult(
              Result.mapError(networkPosition(message.at), invalidServerState('movement correction')),
            )
            yield* appliedAs('movement correction', clientContext.services.playerApi.restore({
              feetPosition: feet,
              yawRadians: message.facing.yawRadians,
              pitchRadians: message.facing.pitchRadians,
            }, dimension))
            clientContext.state.lastPlayerMoveSent = { world: worldId, at: message.at, facing: message.facing }
            clientContext.state.lastPlayerMoveSentAt = yield* browserClock.monotonicSecs
            clientContext.ui.multiplayerStatus.textContent = 'Movement corrected by server.'
            clientContext.ui.multiplayerStatus.hidden = false
            return
          }
          const previous = multiplayer.players.get(message.player)
          if (previous === undefined && multiplayer.players.size >= 256) {
            yield* rejectExcessPlayers(multiplayer)
            return
          }
          multiplayer.players.set(message.player, {
            ...previous,
            name: previous?.name ?? PlayerName.make(String(message.player)),
            world: message.world ?? previous?.world ?? WorldId.make(clientContext.services.currentChunkContext().dimension),
            at: message.at,
            facing: message.facing,
          })
          return
        }
        case 'PlayerLeave':
          multiplayer.players.delete(message.player)
          return
        // These carry the server's block revision, which is not the command revision.
        case 'ReplicatedWorldSnapshot':
          for (const { dimension, position, reading } of message.blocks) {
            if (reading._tag === 'Block') yield* applyNetworkBlockEdit({ dimension, cell: position, id: reading.block })
          }
          return
        case 'ReplicatedWorldDelta':
          for (const { dimension, position, after } of message.blockChanges) {
            const edit = { dimension, cell: position, id: after }
            const removed = Result.getOrThrow(blockTypeOfId(after)) === 'air'
            if (removed) yield* playBlockBreak(edit, position)
            yield* applyNetworkBlockEdit(edit)
            if (removed) clientContext.state.leverStates.delete(clientContext.services.leverKeyOf({ dimension, position }))
          }
          return
        case 'BlockPlace': {
          const worldId = message.world ?? WorldId.make(clientContext.services.currentChunkContext().dimension)
          const edit = yield* Effect.fromResult(decodeNetworkBlock(worldId, message.at, message.block))
          if (edit !== undefined) yield* applyNetworkBlockEdit(edit)
          multiplayerRevision += 1
          return
        }
        case 'BlockBreak': {
          const worldId = message.world ?? WorldId.make(clientContext.services.currentChunkContext().dimension)
          const edit = yield* Effect.fromResult(decodeNetworkBlock(worldId, message.at, null))
          if (edit !== undefined) {
            yield* playBlockBreak(edit, message.at)
            yield* applyNetworkBlockEdit(edit)
            clientContext.state.leverStates.delete(clientContext.services.leverKeyOf({ dimension: edit.dimension, position: message.at }))
          }
          multiplayerRevision += 1
          return
        }
        case 'BlockMutationRejected':
          multiplayerRevision = Math.max(multiplayerRevision, message.revision)
          clientContext.state.multiplayerRejection = `${message.operation}: ${message.reason}`
          clientContext.ui.multiplayerStatus.textContent = clientContext.state.multiplayerRejection
          clientContext.ui.multiplayerStatus.hidden = false
          return
        case 'Chat': {
          const row = document.createElement('li')
          const sender = message.player === localPlayer
            ? multiplayer.query.name
            : multiplayer.players.get(message.player)?.name ?? message.player
          row.textContent = `<${String(sender).slice(0, 64)}> ${message.text}`
          clientContext.ui.multiplayerChatLog.append(row)
          clientContext.ui.recordChat(String(sender).slice(0, 64), message.text)
          while (clientContext.ui.multiplayerChatLog.childElementCount > 50) {
            clientContext.ui.multiplayerChatLog.firstElementChild?.remove()
          }
          return
        }
        default:
          return
      }
    })

  const applyNetworkMessage = (multiplayer: MultiplayerRuntime, message: NetworkMessage): Effect.Effect<void> =>
    Effect.map(Effect.result(handleNetworkMessage(multiplayer, message)), (handled) => {
      if (Result.isFailure(handled)) reportServerStateFailure(handled.failure)
      clientContext.ui.canvas.setAttribute('data-multiplayer-player-count', String(multiplayer.players.size + 1))
      clientContext.ui.canvas.setAttribute('data-multiplayer-revision', String(multiplayerRevision))
      clientContext.ui.canvas.setAttribute('data-multiplayer-rejection', clientContext.state.multiplayerRejection)
    })

  const applyServerMessages = (messages: ReadonlyArray<NetworkMessage>): Effect.Effect<void> => {
    const multiplayer = clientContext.multiplayer
    return multiplayer === undefined
      ? Effect.void
      : Effect.forEach(messages, (message) => applyNetworkMessage(multiplayer, message), { discard: true })
  }

  return {
    enqueueMultiplayerPlayerMove,
    drainMultiplayerInbound,
    applyServerMessages,
    serverVitalsApplied: () => serverVitalsApplied,
    sendVitalsCommand,
    sendPortalUseCommand,
    sendEndProgressCommand,
    sendToggleLeverCommand,
    sendInventoryCommand,
    sendInventorySelection,
    sendItemThrow,
    sendVillagerTradeCommand,
    sendEntityCommand,
    sendFacilityCommand,
    pumpPlayerDamage,
    drainPlayerDamageInbound,
    requestCrafting,
    drainCraftingInbound,
    requestBrewing,
    isBrewingOpenPending,
    requestAnvil,
    drainAnvilInbound,
    requestEnchanting,
    drainEnchantingInbound,
    requestIdFor,
  }
}
