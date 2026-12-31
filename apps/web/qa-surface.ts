import { standingEndCrystals } from './end-crystals'
import { type MutableState } from './mutable-state'
import { encodeAutopilotObservation } from './autopilot-observation-wire'
import { FIXED_TICK_SECS } from './tick/fixed-step-frame'
import { beginPressurePlateObservation } from './pressure-plate-observation'
import { experienceOrbs } from './experience-orbs'
import { enchantedItemOf, withSlotEnchantments } from './enchanted-item-state'
import { containerMetadataKey, equipmentMetadataKey } from './item-metadata-store'
/**
 * The QA surface, extracted out of `bootGame` so `main.ts` shrinks toward pure
 * assembly (the same job `host-modules.ts` already does for registration).
 *
 * `bootGame` still owns every piece of live state the QA commands read or
 * write. That state crosses the boundary as grouped, concretely-typed dep
 * sub-objects, and every mutable `let` the QA section mutates arrives as an
 * explicit getter/action closure rather than a snapshot, so a value reassigned
 * later in the frame loop stays visible here.
 *
 * The functions that are pure (imported module functions like `blockPosition`,
 * `surfaceHeightAt`, `snapshotVillagerTrades`) are re-imported from their
 * owning packages rather than threaded through `deps`; only what is
 * `bootGame`-local — the constructed services, the local helper closures, and
 * the live-state accessors — crosses the dep boundary.
 */
import { Data, Effect, Option, Ref, Result, Schema } from 'effect'
import type { YieldableError } from 'effect/Cause'
import {
  BlockId,
  blockIdOf as lookupBlockId,
  blockPosition as kernelBlockPosition,
  BlockAxis,
  PositionAxis,
  position,
  AngleRadians,
  EntityHealthPoints,
  EntityId,
  EntityKind,
  DimensionIdSchema,
  encodeBlockState,
  type QaOperation,
  type QaNamespaceName,
  type QaOperationName,
  QaNamespaceNameSchema,
  QaOperationNameSchema,
  type QaNamespace as ModuleQaNamespace,
  type WorldWriteChunkUnavailable,
  type WorldWriteConflict,
  type WorldWriteInvalidBatch,
  type BlockPosition,
  type ClockService,
  type Position as Vec3,
  EnchantmentLevel,
  SimulationTickSchema,
  WorldPositionSchema,
} from '@nerima-games/mc-kernel'
import {
  DEFAULT_TERRAIN_LEVELS,
  END_PORTAL_BLOCK,
  END_PORTAL_FRAME_OFFSETS,
  endPortalCenterForStronghold,
  nearestStrongholdSite,
  overworldToNether,
  surfaceHeightAt,
  terrainColumnAt,
  VILLAGE_REGION_SIZE,
  villageSiteForRegion,
  villageVillagerSpawnsForSite,
  NoiseSeed,
  type ChunkStoreApi,
  type ChunkStoreError,
  type Dimension,
} from '@nerima-games/mc-worldgen'
import {
  type WorldRenderer,
  type WorldRendererAttachment,
} from '@nerima-games/mc-render'
import {
  addExperience as addVitalsExperience,
  cropLocationKey,
  CropSnapshotSchema,
  isMatureCrop,
  totalExperienceAtLevel,
  POTATO_MATURITY_SECS,
  type CropLocation,
  type SimFrameState,
  type Vehicle,
  type VehicleServiceApi,
  type WeatherServiceApi,
  type WeatherState,
  ExperienceDelta,
  ExperienceLevel,
  VehicleVelocitySchema,
  WorldCommitCoordinator,
  EQUIPMENT_SLOTS,
  type BrewingServiceApi,
  type ContainerStorageSnapshot,
  type PlayerStorage,
  type WorldCommitCoordinatorApi,
  type WorldCommitCoordinatorError,
  type TimeServiceApi,
  ReplicatedPlayerPoseSchema,
  FoodSaturation,
  HungerPoints,
  PROJECTILE_REPLICATED_OWNER_ID,
  ProjectileServiceSnapshotSchema,
  TNT_REPLICATED_OWNER_ID,
  TntServiceSnapshotSchema,
} from '@nerima-games/mc-sim'
import {
  BLAZE_KIND,
  CREEPER_KIND,
  advanceVillagerRestock,
  ENDERMAN_KIND,
  EYE_LEVEL_OFFSET,
  MIN_SPAWN_DISTANCE_BLOCKS,
  PLAYER_HALF_WIDTH,
  ZOMBIE_KIND,
  emptyStatusEffectState,
  initialBehaviourOfKind,
  isDroppedItemBehaviour,
  isHostileMobSnapshot,
  requestBowShot,
  requestItemUse,
  requestMobSpawn,
  requestPotatoHarvest,
  requestTargetedBlockBreak,
  requestTargetedBlockUse,
  restoreStatusEffects,
  snapshotStatusEffects,
  weatherLightScale,
  SkyLightLevel,
  gameplayStages,
  GAMEPLAY_CROPS_OWNER_ID,
  GAMEPLAY_VILLAGER_TRADES_OWNER_ID,
  GameplayVillagerTradeSnapshotSchema,
  type Damage,
  type EnchantedItem,
  type EnvironmentalContact,
  type EnvironmentalContactDamageState,
  type EnderDragonEncounterSnapshot,
  type FishingSession,
  type GameplayFrameState,
  type HoeItemType,
  type IgnitionItemType,
  type MobDropEvent,
  type SurvivalHungerRuntimeApi,
  observeForAutopilot,
} from '@nerima-games/mx-gameplay'
import {
  WorldId,
  type MultiplayerHost,
  type PlayerId,
} from '@nerima-games/mx-multiplayer'
import { type WebAudioBackend } from '@nerima-games/mc-audio'
import { type RedstoneWorldRuntimeService } from '@nerima-games/mx-redstone'
import {
  type ChestStorageSlotTarget,
  type InventoryInteractionTarget,
} from '@nerima-games/mx-ui'
import {
  QaBridge,
  type ComposeOptionsError,
  type DuplicateModuleContract,
  type InvalidModuleContract,
  type QaBridgeApi,
  QaOperationNotFound,
  QA_GLOBAL_KEY,
  type StageOrderError,
} from '@nerima-games/mc-compose'
import { isReadOnlyQa } from './qa-read-only'
import { observeLoadedChunks } from './qa-world-observation'
import type { PlayerUiRuntime } from './player-ui-runtime'
import {
  FARMLAND_BLOCK_ID,
  KNOWN_TARGET_BLOCK,
  NETHER_PORTAL_BLOCK_ID,
  OBSIDIAN_BLOCK_ID,
  POTATO_CROP_BLOCK_ID,
  QA_CACTUS_APPROACH_POSE,
  QA_ENVIRONMENT_CONTACT_CELLS,
  QA_ENVIRONMENT_FLOOR_CELLS,
  QA_ENVIRONMENT_OVERLAP_POSE,
  QA_FALL_CENTER,
  QA_FALL_FLOOR_Y,
  QA_FALL_START_Y,
  QA_FARM_CROP_BLOCK,
  QA_FARM_POSE,
  QA_IGNITION_CELL,
  QA_IGNITION_FLOOR_BLOCK,
  QA_IGNITION_HIT_BLOCK,
  QA_IGNITION_POSE,
  QA_IGNITION_PORTAL_LAYOUT,
  QA_IGNITION_SUPPORT_BLOCK,
  QA_LONG_WALK_POSE,
  QA_PISTON,
  QA_PISTON_FAR,
  QA_PISTON_LEVER,
  QA_PISTON_NEAR,
  QA_PORTAL_ANCHOR,
  QA_PORTAL_LAYOUT,
  QA_PORTAL_POSE,
  QA_POSE,
  QA_RAIL_POSE,
  QA_RAIL_TRACK_CELLS,
  QA_RAIL_TRACK_HEIGHT,
  QA_RAIL_TRACK_ORIGIN,
  QA_RAIL_TRACK_WIDTH,
  QA_REDSTONE_BRANCH_BUTTON,
  QA_REDSTONE_BRANCH_WIRE,
  QA_REDSTONE_BUTTON,
  QA_REDSTONE_COMPARATOR,
  QA_REDSTONE_DISPENSER,
  QA_REDSTONE_DOOR,
  QA_REDSTONE_HOPPER,
  QA_REDSTONE_LAMP,
  QA_REDSTONE_OBSERVER,
  QA_REDSTONE_OBSERVER_INPUT,
  QA_REDSTONE_OBSERVER_LAMP,
  QA_REDSTONE_PLATE,
  QA_REDSTONE_PLATE_FLOOR,
  QA_REDSTONE_PLATE_LAMP,
  QA_REDSTONE_PLATE_WIRE,
  QA_REDSTONE_RAIL,
  QA_REDSTONE_REPEATER,
  QA_VILLAGER_RESTOCK_ELAPSED_SECS,
  QA_WATER_CELLS,
  QA_WATER_ORIGIN,
  QA_WATER_PLACEMENT_POSE,
  QA_WATER_SIZE,
} from './qa-fixtures'
import { REDSTONE_ROW_POSE } from './qa-redstone-row-stages'
import { makeQaRedstoneRows } from './qa-redstone-rows'
import { qaHostileEncounterDespawnIds, qaNaturalHostileDespawnIds } from './qa-hostile-encounter'
import { type ChunkStreamingFailure } from './chunk-streaming'
import type { StructureChunkLoadFailure } from './structure-markers'
import { type RenderLightingSnapshot } from './render-lighting'
import {
  initialPlayerSwimmingRuntimeState,
  type PlayerSwimmingRuntimeState,
} from './player-swimming-runtime'
import { projectileRuntimeSnapshot, type ProjectileRuntimeState } from './projectile-runtime'
import { eyeOfEnderRuntimeSnapshot, type EyeOfEnderRuntimeState, type RuntimeEyeOfEnder } from './eye-of-ender-runtime'
import { snapshotWitherRuntime, type WitherRuntimeState } from '@nerima-games/mc-server/shared'
import {
  SESSION_FORMAT_VERSION,
  type PersistedEndPortalFrameState,
  type PersistedLeverState,
  type PersistedPortalState,
  type PersistedVillager,
  type SessionDifficulty,
  type SessionMetadata,
  type SessionPosition,
} from './session-persistence'
import type { OwnerBackedWorld, UpdatePlayerStorage } from './owner-backed-services'
import type { ObservedItemUse } from './observed-item-use'
import { type SessionSaveCoordinator } from './session-save-coordinator'
import { type AudioRuntime } from './audio-runtime'
import type { MusicFrameResult } from './music-runtime'
import type { TerrainObservation } from './entrypoints/host-qa-terrain'

/**
 * A QA command published by a module that owns it. Kept in sync with
 * `QaNamespace`/`QaCommand` in `src/domain/qa-api`; the host only authors the
 * namespace entries and lets compose validate and merge them.
 */
type QaSurfaceApi = {
  readonly install: () => void
}

/**
 * How far east of the player the pursuit fixture places its zombie. The simulation runs in
 * real time, so the zombie walks toward the player before the first snapshot reads it; the
 * offset keeps it clearly apart from the player at that first read.
 */
const PURSUIT_SPAWN_OFFSET = 10
// The world is 256 blocks tall, far above any terrain the seeds generate.
const CRAFTING_REFUGE_FLOOR_Y = 200

/** Every failure `composeGame` reports while the host builds the QA bridge. */
export type QaBridgeCompositionFailure =
  | DuplicateModuleContract
  | InvalidModuleContract
  | ComposeOptionsError
  | Schema.SchemaError
  | StageOrderError

/** The composed QA dispatcher and the namespace table it was built from. */
export type QaComposition = {
  readonly qaBridge: QaBridgeApi<unknown>
  readonly qaNamespaces: ReadonlyArray<ModuleQaNamespace>
}

/** The chunk context QA helpers stream around. Structurally identical to the
 * `DimensionChunkContext` `bootGame` builds, so the `streamAround` and
 * `getOrCreateDimensionChunkContext` closures accept it without a cast. */
type QaChunkContext = {
  readonly dimension: Dimension
  readonly chunkStore: ChunkStoreApi
  readonly worldgenChunkStore: ChunkStoreApi
  readonly renderAttachment: WorldRendererAttachment
  readonly lightingSnapshot: () => RenderLightingSnapshot
  readonly streamLoaded: Set<string>
}

type QaMultiplayerRuntime = {
  readonly query: { readonly player: PlayerId }
  readonly host: MultiplayerHost
}

type QaPose = {
  readonly feetPosition: { readonly x: number; readonly y: number; readonly z: number }
  readonly yawRadians: number
  readonly pitchRadians: number
}

type PendingItemUse =
  | {
      readonly kind: 'ignition'
      readonly slotIndex: number
      readonly heldItem: IgnitionItemType
      readonly dimension: Dimension
    }
  | { readonly kind: 'till'; readonly slotIndex: number; readonly heldItem: HoeItemType }
  | { readonly kind: 'plant'; readonly slotIndex: number; readonly dimension: Dimension }
  | {
      readonly kind: 'harvest'
      readonly dimension: Dimension
      readonly position: { readonly x: number; readonly y: number; readonly z: number }
    }
  | { readonly kind: 'eat'; readonly slotIndex: number }
  | { readonly kind: 'brewing'; readonly action: 'insert'; readonly item: string }
  | { readonly kind: 'brewing'; readonly action: 'collect' | 'drink' }

type PendingBlockUse = {
  readonly dimension: Dimension
  readonly position: { readonly x: number; readonly y: number; readonly z: number }
}

type EnvironmentalContactCell = EnvironmentalContact & {
  readonly position: { readonly x: number; readonly y: number; readonly z: number }
}

type InventoryMode = 'player' | 'creative' | 'craftingTable' | 'furnace' | 'chest' | 'anvil' | 'enchanting'

type PortalLayout = {
  readonly frame: ReadonlyArray<SessionPosition>
  readonly interior: ReadonlyArray<SessionPosition>
}

/**
 * The dependency bundle for the QA surface, grouped by namespace rather than
 * flattened. Each field is concrete: no `any`, no `unknown`, no `ReturnType`
 * over a factory. Mutable `let` bindings cross as getter/action closures.
 */
type QaSurfaceDeps = {
  readonly render: {
    readonly weather: WeatherServiceApi
    readonly getLightingSnapshot: () => RenderLightingSnapshot
  }
  readonly makeQaBridge: (namespaces: ReadonlyArray<ModuleQaNamespace>) => Result.Result<QaComposition, QaBridgeCompositionFailure>
  readonly ui: {
    readonly visibleText: () => ReadonlyArray<string>
  }
  readonly gameplay: {
    /** Seconds from world ready until hostile spawns are first allowed. */
    readonly spawnAllowedAtSecs: number
    readonly restoreAtInitialSpawn: () => void
    readonly commit: NonNullable<Parameters<typeof gameplayStages>[8]>
    readonly targetingEntitiesOwnerId: NonNullable<Parameters<typeof requestTargetedBlockBreak>[2]['entitiesOwnerId']>
    readonly brewingService: BrewingServiceApi
    readonly world: OwnerBackedWorld
    readonly updatePlayerStorage: UpdatePlayerStorage
    readonly worldRenderer: WorldRenderer
    readonly gameplayState: GameplayFrameState
    readonly shieldSnapshot: () => { readonly raised: boolean; readonly useHeld: boolean }
    readonly simState: SimFrameState
    readonly playerApi: OwnerBackedWorld['player']
    readonly currentChunkStore: ChunkStoreApi
    readonly weather: WeatherServiceApi
    readonly vehicleService: VehicleServiceApi
    readonly saveCoordinator: SessionSaveCoordinator
    readonly multiplayer: QaMultiplayerRuntime | undefined
    readonly customNames: Map<string, string>
    readonly villagerResidents: Map<string, PersistedVillager>
    readonly endPortalFrames: Map<string, PersistedEndPortalFrameState>
    readonly portalStates: Map<string, PersistedPortalState>
    readonly leverStates: Map<string, PersistedLeverState>
    readonly poweredRails: Set<string>
    readonly redstoneLampTransitionLog: Map<string, ReadonlyArray<import('./entrypoints/host-redstone').RedstoneTransitionRecord>>
    readonly pressurePlateObservation: import('./pressure-plate-observation').PressurePlateObservation
    readonly pressurePlateOccupancy: Map<string, { readonly dimension: Dimension; readonly position: SessionPosition; readonly occupied: boolean }>
    readonly pendingItemUses: Map<string, PendingItemUse>
    readonly pendingBlockUses: Map<string, PendingBlockUse>
    readonly observedMobDrops: ReadonlyArray<MobDropEvent & { readonly renderId: string }>
    readonly inventoryInteraction: { readonly reset: () => void }
    readonly redstoneRuntime: RedstoneWorldRuntimeService
    readonly sessionMetadata: SessionMetadata
    readonly isCreativeMode: boolean
    readonly portalLandingSearchBlocks: number
    readonly canvas: HTMLCanvasElement

    readonly respawnPlayer: () => void
    readonly resetSimState: (physicsEnabled: boolean) => void
    readonly alignActiveDimension: (dimension: Dimension) => boolean
    readonly markSessionDirty: () => void
    readonly renderPlayerUi: () => void
    readonly applyPlayerDamage: (damage: Damage) => void
    readonly streamAround: (context: QaChunkContext, x: number, z: number) => Effect.Effect<
      void,
      ChunkStreamingFailure
    >
    readonly getOrCreateDimensionChunkContext: (dimension: Dimension) => QaChunkContext
    readonly materializePortal: (dimension: Dimension, layout: PortalLayout) => Effect.Effect<
      void,
      | Schema.SchemaError
      | WorldWriteChunkUnavailable
      | WorldWriteConflict
      | ChunkStoreError
      | WorldWriteInvalidBatch
      | StructureChunkLoadFailure
    >
    readonly registerPortal: (portal: PersistedPortalState) => boolean
    readonly syncPortalCandidatesFor: (dimension: Dimension) => Effect.Effect<void>
    readonly portalKeyOf: (portal: Pick<PersistedPortalState, 'dimension' | 'position'>) => string
    readonly leverKeyOf: (lever: Pick<PersistedLeverState, 'dimension' | 'position'>) => string
    readonly endPortalFrameKey: (position: SessionPosition) => string
    readonly replaceVehicle: (vehicle: Vehicle) => void
    readonly playerIsDead: () => boolean
    readonly targetedBlock: () => Effect.Effect<{
      readonly position: SessionPosition
      readonly adjacentPosition: SessionPosition
      readonly block: number
    } | undefined, Effect.Error<ReturnType<PlayerUiRuntime['targetedBlock']>>>
    readonly presentWeather: (state: WeatherState) => void
    readonly environmentalContactCellsForPose: (pose: { readonly feetPosition: Vec3 }) => ReadonlyArray<EnvironmentalContactCell>
    readonly endDragonSnapshot: () => EnderDragonEncounterSnapshot
    readonly endCrystalsRemaining: () => number
    readonly endDragonPosition: () => SessionPosition
    readonly vehicleList: () => ReadonlyArray<Vehicle>
    readonly nearestVillagerForTrade: (position: SessionPosition, dimension: Dimension) => PersistedVillager | undefined
    readonly survivalHunger: Pick<SurvivalHungerRuntimeApi, 'eat'>
    readonly difficulty: () => SessionDifficulty
    readonly setTradeOpen: (open: boolean, villagerId?: string) => void
    readonly setBrewingOpen: (open: boolean) => void
    readonly setInventoryOpen: (open: boolean, mode?: InventoryMode) => void
    readonly setFishingResult: (result: string) => void
    readonly deleteItemMetadata: (key: string) => void

    readonly getActiveSeed: () => number
    readonly observeTerrain: () => TerrainObservation
    readonly getCurrentChunkContext: () => QaChunkContext
    readonly getSelectedHotbarIndex: () => number
    readonly setSelectedHotbarIndex: (index: number) => void
    readonly setInventoryFocus: (focus: InventoryInteractionTarget) => void
    readonly getNextBlockUseRequestId: () => number
    readonly setNextBlockUseRequestId: (id: number) => void
    readonly getNextItemUseRequestId: () => number
    readonly setNextItemUseRequestId: (id: number) => void
    readonly getLastObservedItemUse: () => ObservedItemUse | undefined
    readonly setLastObservedItemUse: (result: ObservedItemUse | undefined) => void
    readonly setRedstoneDirty: (dirty: boolean) => void
    readonly setFishingSession: (session: FishingSession | undefined) => void
    readonly setFishingWater: (water: { readonly dimension: Dimension; readonly position: SessionPosition } | undefined) => void
    readonly getSwimmingState: () => PlayerSwimmingRuntimeState
    readonly setSwimmingState: (state: PlayerSwimmingRuntimeState) => void
    readonly setNextEyeOfEnderBreaks: (breaks: boolean) => void
    readonly setEnchantmentSeed: (seed: number) => void
    readonly getEndPortalComplete: () => boolean
    readonly setEndPortalComplete: (complete: boolean) => void
    readonly getExitPortalMaterialized: () => boolean
    readonly getDragonEggRewarded: () => boolean
    readonly getProjectileRuntimeState: () => ProjectileRuntimeState
    readonly getEyeOfEnderRuntimeState: () => EyeOfEnderRuntimeState
    readonly getWitherRuntimeState: () => WitherRuntimeState
    readonly getEnvironmentalContactDamageState: () => EnvironmentalContactDamageState
    readonly getSimulationElapsedSecs: () => number
    readonly getDrawnFrames: () => number
    readonly time: Pick<TimeServiceApi, 'snapshot'>
    readonly inventoryOpen: MutableState<boolean>
    readonly getInventoryMode: () => InventoryMode
    readonly tradeOpen: MutableState<boolean>
    readonly getActiveVillagerId: () => string | undefined
    readonly getTradeStatus: () => string
    readonly getChestStatus: () => string
    readonly getActiveChestId: () => string | undefined
    readonly getChestFocus: () => ChestStorageSlotTarget
    readonly getChestSelected: () => ChestStorageSlotTarget | undefined
    readonly getMultiplayerHandshakeComplete: () => boolean
  }
  readonly persistence: {
    readonly requestFlush: () => Promise<void>
    readonly t1History?: () => unknown
  }
  readonly audio: {
    readonly audio: AudioRuntime
    readonly audioBackend: WebAudioBackend
    readonly browserClock: ClockService
    readonly musicScene: MutableState<MusicFrameResult['scene'] | null>
  }
  readonly lifecycle: {
    readonly registerQaTeardown: (dispose: () => void) => void
    readonly getStopBrowserPreview: () => (() => Promise<void>) | undefined
    readonly getPointerState: () => string
    readonly getProcessedFrames: () => number
    readonly getAppliedMovement: () => { readonly x: number; readonly y: number }
    /** State-changing commands an earlier transport already counted. */
    readonly initialStateChangingQaCommands?: number | undefined
    /** Runs queued `run` under the frame lock and settles with its result or what it threw. */
    readonly atFrameBoundary: <A>(run: () => A) => Promise<A>
    /** Runs queued `work` under the frame lock, keeping its typed failure. */
    readonly atFrameBoundaryEffect: <A, E>(work: Effect.Effect<A, E>) => Effect.Effect<A, E>
  }
}

// QA fixtures name blocks from the shipped registry; absence is an internal invariant violation.
const blockIdOf = (name: Parameters<typeof lookupBlockId>[0]): BlockId => Option.getOrThrow(lookupBlockId(name))
const blockPosition = (x: number, y: number, z: number): BlockPosition =>
  kernelBlockPosition(BlockAxis(x), BlockAxis(y), BlockAxis(z))
const qaPosition = (value: { readonly x: number; readonly y: number; readonly z: number }): Vec3 =>
  position(PositionAxis(value.x), PositionAxis(value.y), PositionAxis(value.z))

// Match the JSON transport's representation of void and omitted object fields.
export const jsonValue = (value: unknown): unknown => {
  if (value === undefined) return null
  if (Array.isArray(value)) return value.map(jsonValue)
  if (typeof value !== 'object' || value === null) return value
  if ('toJSON' in value && typeof value.toJSON === 'function') return jsonValue(value.toJSON())
  if (value instanceof Error) return jsonValue({
    ...value,
    _tag: '_tag' in value ? value._tag : value.name,
    message: value.message,
  })
  return Object.fromEntries(Object.entries(value)
    .filter(([, entry]) => entry !== undefined)
    .map(([key, entry]) => [key, jsonValue(entry)]))
}

export type QaDispatchTransport = {
  readonly stateChangingQaCommands: number
  readonly dispatch: (namespace: QaNamespaceName, operation: QaOperationName, inputJson: unknown) => Promise<
    | { readonly _tag: 'Success'; readonly value: unknown }
    | { readonly _tag: 'Failure'; readonly error: unknown }
  >
}

export const installQaDispatch = (
  target: object,
  bridge: QaBridgeApi<unknown>,
  // Commands counted by a transport this one replaces, so the count keeps rising across the swap.
  initialStateChangingQaCommands = 0,
): (() => void) => {
  let active = true
  let stateChangingQaCommands = initialStateChangingQaCommands
  const dispatch = (namespace: QaNamespaceName, operation: QaOperationName, inputJson: unknown) => {
    if (!isReadOnlyQa(namespace, operation)) stateChangingQaCommands += 1
    const effect = Effect.gen(function* () {
      if (!active) return yield* Effect.fail(new QaOperationNotFound({ namespace, operation }))
      const service = yield* QaBridge
      return yield* service.run(namespace, operation, inputJson)
    }).pipe(
      Effect.provideService(QaBridge, bridge),
      Effect.match({
        onFailure: (error) => ({ _tag: 'Failure' as const, error: jsonValue(error) }),
        onSuccess: (value) => ({ _tag: 'Success' as const, value }),
      }),
    )
    return Effect.runPromise(effect)
  }
  const transport: QaDispatchTransport = {
    dispatch,
    get stateChangingQaCommands() { return stateChangingQaCommands },
  }
  Object.defineProperty(target, QA_GLOBAL_KEY, { configurable: true, value: transport })
  return () => {
    active = false
    if (Reflect.get(target, QA_GLOBAL_KEY) === transport) Reflect.deleteProperty(target, QA_GLOBAL_KEY)
  }
}

export const installQaSurfaceDispatch = (
  target: object,
  bridge: QaBridgeApi<unknown>,
  lifecycle: Pick<QaSurfaceDeps['lifecycle'], 'registerQaTeardown' | 'initialStateChangingQaCommands'>,
): void => {
  lifecycle.registerQaTeardown(installQaDispatch(target, bridge, lifecycle.initialStateChangingQaCommands))
}

export const makeQaOperation = <Input extends Schema.Codec<unknown>>(
  name: string,
  input: Input,
  run: (input: Input['Type']) => unknown,
): QaOperation<Input, typeof Schema.Unknown, unknown> => ({
  name: Schema.decodeUnknownSync(QaOperationNameSchema)(name),
  input,
  output: Schema.Unknown,
  run: (value) => Effect.tryPromise({
    try: async () => jsonValue(await run(value)),
    catch: (error) => error,
  }),
})

export const makeQaNamespaces = (namespaces: ReadonlyArray<
  Omit<ModuleQaNamespace, 'name'> & { readonly namespace: string }
>): ReadonlyArray<ModuleQaNamespace> => namespaces.map(({ namespace, observe, command }) => ({
  name: Schema.decodeUnknownSync(QaNamespaceNameSchema)(namespace),
  observe,
  command,
}))

export const makeQaPersistenceNamespace = (
  getT1History: () => (() => unknown) | undefined,
  requestFlush: () => Promise<void>,
): ModuleQaNamespace => ({
  name: Schema.decodeUnknownSync(QaNamespaceNameSchema)('persistence'),
  get observe() {
    const t1History = getT1History()
    return t1History === undefined
      ? {}
      : { t1History: makeQaOperation('t1History', Schema.Null, () => t1History() ?? null) }
  },
  command: { flush: makeQaOperation('flush', Schema.Null, () => requestFlush()) },
})

export const makeQaRenderCommands = (render: QaSurfaceDeps['render']): {
  readonly snapshotLighting: () => RenderLightingSnapshot & { readonly weatherBrightness: number }
} => ({
  snapshotLighting: () => ({
    ...render.getLightingSnapshot(),
    weatherBrightness: weatherLightScale(Effect.runSync(render.weather.snapshot).weather),
  }),
})

export const makeQaWeatherCommand = <Snapshot>(context: {
  readonly weather: WeatherServiceApi
  readonly presentWeather: (state: WeatherState) => void
  readonly markSessionDirty: () => void
  readonly snapshot: () => Snapshot
}): (() => Snapshot) => () => {
  const qaWeather: WeatherState = { weather: 'thunder', remainingSecs: 300 }
  Effect.runSync(context.weather.applyTransition(qaWeather))
  context.presentWeather(qaWeather)
  context.markSessionDirty()
  return context.snapshot()
}

export const observeQaBrewing = (
  service: BrewingServiceApi,
  coordinator: WorldCommitCoordinatorApi,
): Effect.Effect<Effect.Success<BrewingServiceApi['snapshot']>, Effect.Error<BrewingServiceApi['snapshot']>> =>
  service.snapshot.pipe(Effect.provideService(WorldCommitCoordinator, coordinator))

/**
 * The autopilot's view of the host, in the wire form `decodeAutopilotObservation` reads.
 * The host has no source of goal signals, so `goals` reports none observed.
 */
export const observeHostAutopilot = (
  input: Pick<Parameters<typeof observeForAutopilot>[0], 'storage' | 'vitals' | 'time' | 'getBlock'> & {
    readonly simulationElapsedSecs: number
    readonly dimension: string
    readonly pose: { readonly feetPosition: Vec3; readonly yawRadians: number; readonly pitchRadians: number }
    readonly entities: ReadonlyArray<Pick<Parameters<typeof observeForAutopilot>[0]['entities'][number], 'id' | 'kind'> & {
      readonly feetPosition: Vec3
    }>
  },
): Effect.Effect<unknown, Schema.SchemaError> => Effect.gen(function* () {
  const { simulationElapsedSecs, dimension, pose, entities, ...observed } = input
  const decodedPose = yield* Schema.decodeUnknownEffect(ReplicatedPlayerPoseSchema)({
    ...pose,
    feetPosition: { ...pose.feetPosition, dimension },
  })
  const decodedEntities = yield* Effect.forEach(entities, ({ id, kind, feetPosition }) => Effect.map(
    Schema.decodeUnknownEffect(WorldPositionSchema)({ ...feetPosition, dimension }),
    (position) => ({ id, kind, position }),
  ))
  const observation = yield* observeForAutopilot({
    ...observed,
    pose: decodedPose,
    tick: SimulationTickSchema.make(Math.round(simulationElapsedSecs / FIXED_TICK_SECS)),
    entities: decodedEntities,
    goals: {},
  })
  return yield* encodeAutopilotObservation(observation)
})

const axisPosition = ({ x, y, z }: SessionPosition): Vec3 => position(PositionAxis(x), PositionAxis(y), PositionAxis(z))

/** Adds what the player can see but the entity roster does not hold; line of sight stays with `observeForAutopilot`. */
export const autopilotEntities = (
  dimension: string,
  roster: Parameters<typeof observeHostAutopilot>[0]['entities'],
  eyes: ReadonlyArray<RuntimeEyeOfEnder>,
  dragon: { readonly phase: EnderDragonEncounterSnapshot['phase']; readonly feetPosition: SessionPosition },
): Parameters<typeof observeHostAutopilot>[0]['entities'] => [
  ...roster,
  ...eyes
    .filter((eye) => eye.dimension === dimension)
    .map((eye) => ({ id: EntityId(eye.id), kind: EntityKind('eye_of_ender'), feetPosition: axisPosition(eye.position) })),
  ...(dimension === 'end' && dragon.phase !== 'dead'
    ? [{ id: EntityId('ender-dragon'), kind: EntityKind('ender_dragon'), feetPosition: axisPosition(dragon.feetPosition) }]
    : []),
]

/** Every fully qualified operation name in a composed namespace table. */
export const qaCatalogOf = (namespaces: ReadonlyArray<ModuleQaNamespace>): ReadonlyArray<string> =>
  namespaces.flatMap(({ name, observe, command }) =>
    [...Object.keys(observe), ...Object.keys(command)].map((operation) => `${name}.${operation}`))

/**
 * Composes `namespaces` plus the `runtime` namespace, whose `qaCatalog` lists
 * the composed table. The table includes every module registration that
 * `makeQaBridge` adds, so the catalog cannot drift from what dispatch serves.
 */
export const composeQaBridge = (
  makeQaBridge: QaSurfaceDeps['makeQaBridge'],
  namespaces: ReadonlyArray<ModuleQaNamespace>,
): Result.Result<QaBridgeApi<unknown>, QaBridgeCompositionFailure> => {
  const runtime = makeQaNamespaces([{
    namespace: 'runtime',
    observe: { qaCatalog: makeQaOperation('qaCatalog', Schema.Null, () => catalog) },
    command: {},
  }])
  const composition = makeQaBridge([...namespaces, ...runtime])
  if (Result.isFailure(composition)) return Result.fail(composition.failure)
  const catalog = qaCatalogOf(composition.success.qaNamespaces)
  return Result.succeed(composition.success.qaBridge)
}

type QaVillagerRestockNotFreshFields = {
  readonly restockElapsedSecs: number
}

/** The villager-trades owner's restock clock had already advanced before the fixture ran. */
export type QaVillagerRestockNotFresh = YieldableError &
  QaVillagerRestockNotFreshFields & { readonly _tag: 'QaVillagerRestockNotFresh' }

export const QaVillagerRestockNotFresh: new (fields: QaVillagerRestockNotFreshFields) => QaVillagerRestockNotFresh =
  Data.TaggedError('QaVillagerRestockNotFresh')

/**
 * Advances the production villager-trades owner from a zero restock clock by
 * QA_VILLAGER_RESTOCK_ELAPSED_SECS in one coordinator commit, so every other
 * owner and every villager offer keeps its state.
 */
/**
 * QA dimension travel keeps the coordinates, except that a return to the
 * overworld goes back to where it was left: each dimension has its own terrain,
 * so a fall in another one must not put the player underground on the way back.
 */
export const makeQaArrivalPose = <Pose>(): ((from: Dimension, to: Dimension, pose: Pose) => Pose) => {
  let leftOverworld: Pose | undefined
  return (from, to, pose) => {
    if (from === 'overworld') {
      leftOverworld = pose
      return pose
    }
    return to === 'overworld' ? leftOverworld ?? pose : pose
  }
}

export const seedQaVillagerRestock = <Snapshot>(context: {
  readonly coordinator: WorldCommitCoordinatorApi
  readonly markSessionDirty: () => void
  readonly snapshot: () => Snapshot
}): Effect.Effect<Snapshot, QaVillagerRestockNotFresh | WorldCommitCoordinatorError> =>
  context.coordinator.commitFromSnapshot(
    GAMEPLAY_VILLAGER_TRADES_OWNER_ID,
    GameplayVillagerTradeSnapshotSchema,
    (current) => current.state.restockElapsedSecs === 0
      ? Effect.succeed({
          expectedRevision: current.revision,
          expectedDimensions: [],
          changes: [{
            ownerId: GAMEPLAY_VILLAGER_TRADES_OWNER_ID,
            state: advanceVillagerRestock(current.state, QA_VILLAGER_RESTOCK_ELAPSED_SECS),
          }],
        })
      : Effect.fail(new QaVillagerRestockNotFresh({ restockElapsedSecs: current.state.restockElapsedSecs })),
  ).pipe(Effect.andThen(Effect.sync(() => {
    context.markSessionDirty()
    return context.snapshot()
  })))

const enchantedItemsBySlot = (
  { inventory, inventoryDurability, equipment }: PlayerStorage,
  { containers }: ContainerStorageSnapshot,
): Readonly<Record<string, EnchantedItem>> => {
  const items = [
    ...inventory.slots.map((stack, slot) => [String(slot), enchantedItemOf(stack, inventoryDurability[slot])] as const),
    ...EQUIPMENT_SLOTS.map((slot) =>
      [equipmentMetadataKey(slot), enchantedItemOf(equipment.slots[slot], equipment.slots[slot]?.durability)] as const),
    ...containers.flatMap(({ id, slots }) => slots.map((stack, slot) =>
      [containerMetadataKey(id, slot), enchantedItemOf(stack, stack?.durability)] as const)),
  ]
  return Object.fromEntries(items.flatMap(([key, item]) => item === undefined ? [] : [[key, item]]))
}

/** `shield` hands one over, `equip-shield` equips one, `clear` removes zombies, and the others spawn an attacker. */
const ShieldSceneSchema = Schema.Literals(['shield', 'equip-shield', 'clear', 'front', 'behind', 'axe'])
type ShieldScene = typeof ShieldSceneSchema.Type

export const makeQaSurface = (
  deps: QaSurfaceDeps,
):
  Result.Result<QaSurfaceApi, QaBridgeCompositionFailure> => {
  // An operation reads or writes the world, so it runs at the frame boundary and never
  // inside a frame that has yielded. `flush` and `stop` run directly: a save takes its
  // snapshot under the frame lock itself, and `stop` interrupts the loop, so it must not
  // run inside a frame.
  const frameOperation = <Input extends Schema.Codec<unknown>>(
    name: string,
    input: Input,
    run: (input: Input['Type']) => unknown,
  ): QaOperation<Input, typeof Schema.Unknown, unknown> => makeQaOperation(name, input, (value) => lifecycle.atFrameBoundary(() => run(value)))
  const enchantFirstSlot = (enchantments: EnchantedItem['enchantments']): void => {
    Result.getOrThrow(updatePlayerStorage((storage) => withSlotEnchantments(storage, 0, enchantments)))
  }
  // The player faces -z in a one-block-wide corridor, so the attacker cannot walk round to the other side.
  const clearZombies = Effect.gen(function* () {
    for (const { id, kind } of (yield* world.entities.snapshot).entities) {
      if (kind === ZOMBIE_KIND) yield* world.entities.despawn(id)
    }
    return gameplaySnapshot()
  })
  const seedShieldAttacker = (side: -1 | 1, heldItem?: 'iron_axe') => Effect.gen(function* () {
    respawnAtInitialSpawn()
    yield* clearZombies
    const { x, z } = QA_IGNITION_FLOOR_BLOCK
    // A write to a chunk that is not loaded does nothing, and the spawn point can be far from the corridor.
    yield* streamAround(getCurrentChunkContext(), x, z)
    for (let dz = -3; dz <= 3; dz += 1) {
      for (const dx of [-1, 0, 1]) {
        yield* currentChunkStore.setBlock(blockPosition(x + dx, 64, z + dz), blockIdOf('stone'))
        for (const y of [65, 66]) {
          const open = dx === 0 && Math.abs(dz) < 3
          yield* currentChunkStore.setBlock(blockPosition(x + dx, y, z + dz), blockIdOf(open ? 'air' : 'stone'))
        }
      }
    }
    yield* restorePlayer(QA_IGNITION_POSE, yield* playerApi.dimension)
    resetSimState(true)
    // Too hungry to heal, so the health lost is the damage taken.
    yield* world.vitals.restore({ ...(yield* world.vitals.snapshot), hungerPoints: HungerPoints(17), saturation: FoodSaturation(0) })
    const { feetPosition } = yield* playerApi.pose
    const zombie = initialBehaviourOfKind(ZOMBIE_KIND)
    yield* world.entities.spawn({
      kind: ZOMBIE_KIND,
      feetPosition: { ...feetPosition, z: PositionAxis(feetPosition.z + side) },
      healthPoints: EntityHealthPoints(20),
      behaviour: heldItem === undefined || !isHostileMobSnapshot(zombie) ? zombie : { ...zombie, heldItem },
    })
    markSessionDirty()
    return gameplaySnapshot()
  })
  const seedShieldScene = (scene: ShieldScene): Effect.Effect<unknown, unknown> => {
    switch (scene) {
      case 'equip-shield':
        return Effect.gen(function* () {
          yield* world.inventory.reset
          yield* world.inventory.add('shield', 1)
          const result = yield* world.inventory.equipFromInventory(0, 'offhand')
          if (result._tag !== 'Equipped') throw new Error(`failed to equip shield: ${result._tag}`)
          inventoryInteraction.reset()
          markSessionDirty()
          renderPlayerUi()
          return gameplaySnapshot()
        })
      case 'shield':
        return Effect.gen(function* () {
          yield* world.inventory.reset
          yield* world.inventory.add('shield', 1)
          yield* world.inventory.add('stone', 2)
          inventoryInteraction.reset()
          markSessionDirty()
          renderPlayerUi()
          return gameplaySnapshot()
        })
      case 'clear':
        return clearZombies
      case 'front':
        return seedShieldAttacker(-1)
      case 'behind':
        return seedShieldAttacker(1)
      case 'axe':
        return seedShieldAttacker(-1, 'iron_axe')
    }
  }
  // An operation whose body is an Effect run to completion at the frame boundary. The body
  // yields Effects (such as a spawn request) instead of running each with Effect.runSync.
  const frameEffectOperation = <Input extends Schema.Codec<unknown>>(
    name: string,
    input: Input,
    body: (value: Input['Type']) => Effect.Effect<unknown, unknown>,
  ) => ({
    name: Schema.decodeUnknownSync(QaOperationNameSchema)(name),
    input,
    output: Schema.Unknown,
    run: (value: Input['Type']) =>
      lifecycle.atFrameBoundaryEffect(Effect.suspend(() => body(value))).pipe(Effect.map(jsonValue)),
  })
  // Composition validates registrations without invoking handlers; acquire session state only on success.
  const moduleNamespaces = [
    ...makeQaNamespaces([
    {
      namespace: 'render',
      observe: { snapshotLighting: frameOperation('snapshotLighting', Schema.Null, () => renderCommands.snapshotLighting()) },
      command: {},
    },
    {
      namespace: 'gameplay',
      observe: {
        snapshot: frameEffectOperation('snapshot', Schema.NullOr(Schema.Literal('look')), (view) => Effect.gen(function* () {
          if (view === 'look') {
            const movement = lifecycle.getAppliedMovement()
            return { pose: yield* playerApi.pose, processedFrames: lifecycle.getProcessedFrames(), appliedMovementX: movement.x, appliedMovementY: movement.y }
          }
          const ownerProjectiles = yield* commit.coordinator.snapshot(PROJECTILE_REPLICATED_OWNER_ID, ProjectileServiceSnapshotSchema)
          const ownerTnt = yield* commit.coordinator.snapshot(TNT_REPLICATED_OWNER_ID, TntServiceSnapshotSchema)
          const orbs = yield* experienceOrbs(commit.coordinator)
          return { ...gameplaySnapshot(), ownerProjectiles: ownerProjectiles.state.projectiles, ownerTnt: ownerTnt.state.tnts, experienceOrbs: orbs, vehicles: vehicleList() }
        })),
        autopilotObservation: frameEffectOperation('autopilotObservation', Schema.Null, () => Effect.gen(function* () {
          const dimension = yield* playerApi.dimension
          return yield* observeHostAutopilot({
            simulationElapsedSecs: getSimulationElapsedSecs(),
            pose: yield* playerApi.pose,
            dimension,
            storage: yield* world.inventory.storageSnapshot,
            vitals: yield* world.vitals.snapshot,
            time: yield* time.snapshot,
            entities: autopilotEntities(
              dimension,
              (yield* world.entities.snapshot).entities,
              eyeOfEnderRuntimeSnapshot(getEyeOfEnderRuntimeState()),
              { phase: endDragonSnapshot().phase, feetPosition: endDragonPosition() },
            ),
            getBlock: currentChunkStore.getBlock,
          })
        })),
        stickyPistonSnapshot: frameOperation('stickyPistonSnapshot', Schema.Null, () => stickyPistonSnapshot()),
        redstoneFixturesSnapshot: frameOperation('redstoneFixturesSnapshot', Schema.Null, () => redstoneFixturesSnapshot()),
        redstoneRowSnapshot: frameEffectOperation('redstoneRowSnapshot', Schema.Null, () => redstoneRows.snapshot),
        railTrackSnapshot: frameOperation('railTrackSnapshot', Schema.Null, () => railTrackSnapshot()),
        boatWaterSnapshot: frameOperation('boatWaterSnapshot', Schema.Null, () => boatWaterSnapshot()),
        'spawn.allowedAt': frameOperation('spawn.allowedAt', Schema.Null, () => gameplay.spawnAllowedAtSecs),
      },
      command: {
        seedChestTransferMetadata: frameOperation('seedChestTransferMetadata', Schema.Null, () => {
          Effect.runSync(world.inventory.reset)
          for (const key of [...customNames.keys()]) {
            if (/^\d+$/.test(key)) deleteItemMetadata(key)
          }
          Effect.runSync(world.inventory.add('diamond_pickaxe', 1))
          enchantFirstSlot([{ id: 'efficiency', level: EnchantmentLevel(5) }])
          customNames.set('0', 'Silk Runner')
          markSessionDirty()
          renderPlayerUi()
          return gameplaySnapshot()
        }),
        seedChestTransferMetadataConflict: frameOperation('seedChestTransferMetadataConflict', Schema.Null, () => {
          Effect.runSync(world.inventory.add('diamond_pickaxe', 1))
          enchantFirstSlot([{ id: 'fortune', level: EnchantmentLevel(3) }])
          customNames.set('0', 'Fortune Runner')
          markSessionDirty()
          renderPlayerUi()
          return gameplaySnapshot()
        }),
        seedStaleCustomNames: frameOperation('seedStaleCustomNames', Schema.Null, () => {
          customNames.set('35', 'Stale inventory name')
          customNames.set('equipment:head', 'Stale equipment name')
          customNames.set('unknown:slot', 'Stale unknown name')
          markSessionDirty()
          return gameplaySnapshot()
        }),
        setWeather: frameOperation('setWeather', Schema.Null, () => qaWeatherCommand()),
        setPose: frameOperation('setPose', Schema.NullOr(Schema.Number), (targetBlock: number | null) => {
          Effect.runSync(restorePlayer(QA_POSE, Effect.runSync(playerApi.dimension)))
          if (targetBlock !== null) {
            Effect.runSync(currentChunkStore.setBlock(KNOWN_TARGET_BLOCK, BlockId(targetBlock)))
          }
          resetSimState(true)
          markSessionDirty()
          return gameplaySnapshot()
        }),
        seedSmokeGroundingEncounter: frameOperation('seedSmokeGroundingEncounter', Schema.Null, () => {
          const dimension = Effect.runSync(playerApi.dimension)
          Effect.runSync(streamAround(getCurrentChunkContext(), QA_POSE.feetPosition.x, QA_POSE.feetPosition.z))
          for (let x = -16; x <= 32; x += 1) {
            for (let z = -16; z <= 32; z += 1) {
              Effect.runSync(currentChunkStore.setBlock(blockPosition(x, 62, z), blockIdOf('stone')))
              Effect.runSync(currentChunkStore.setBlock(blockPosition(x, 63, z), blockIdOf('stone')))
              for (let y = 64; y <= 68; y += 1) {
                Effect.runSync(currentChunkStore.setBlock(blockPosition(x, y, z), blockIdOf('air')))
              }
            }
          }
          Effect.runSync(restorePlayer({
            ...QA_POSE,
            feetPosition: { ...QA_POSE.feetPosition, y: 66 },
          }, dimension))
          resetSimState(true)
          markSessionDirty()
          return gameplaySnapshot()
        }),
        seedLongWalkStart: frameEffectOperation('seedLongWalkStart', Schema.Null, () => Effect.gen(function* () {
          const { x, z } = QA_LONG_WALK_POSE.feetPosition
          yield* streamAround(getCurrentChunkContext(), x, z)
          yield* restorePlayer(QA_LONG_WALK_POSE, yield* playerApi.dimension)
          resetSimState(true)
          markSessionDirty()
          return gameplaySnapshot()
        })),
        setMultiplayerInvalidPose: frameOperation('setMultiplayerInvalidPose', Schema.Null, () => {
          const pose = Effect.runSync(playerApi.pose)
          Effect.runSync(restorePlayer({
            ...pose,
            feetPosition: { ...pose.feetPosition, x: pose.feetPosition.x + 100 },
          }, Effect.runSync(playerApi.dimension)))
          resetSimState(true)
          return gameplaySnapshot()
        }),
        seedCreativeBreakEncounter: frameOperation('seedCreativeBreakEncounter', Schema.Null, () => {
          Effect.runSync(restorePlayer(QA_POSE, Effect.runSync(playerApi.dimension)))
          resetSimState(true)
          Effect.runSync(world.inventory.reset)
          Effect.runSync(world.inventory.add('stone', 2))
          Effect.runSync(currentChunkStore.setBlock(KNOWN_TARGET_BLOCK, blockIdOf('stone')))
          setSelectedHotbarIndex(0)
          setInventoryFocus({ kind: 'slot', region: 'hotbar', index: getSelectedHotbarIndex() })
          inventoryInteraction.reset()
          markSessionDirty()
          renderPlayerUi()
          return gameplaySnapshot()
        }),
        seedCreativePlacementEncounter: frameOperation('seedCreativePlacementEncounter', Schema.Null, () => {
          Effect.runSync(restorePlayer(QA_IGNITION_POSE, Effect.runSync(playerApi.dimension)))
          resetSimState(true)
          Effect.runSync(world.inventory.reset)
          Effect.runSync(world.inventory.add('stone', 2))
          Effect.runSync(currentChunkStore.setBlock(QA_IGNITION_HIT_BLOCK, blockIdOf('stone')))
          Effect.runSync(currentChunkStore.setBlock(QA_IGNITION_CELL, blockIdOf('air')))
          Effect.runSync(currentChunkStore.setBlock(QA_IGNITION_SUPPORT_BLOCK, blockIdOf('stone')))
          // See QA_IGNITION_FLOOR_BLOCK's other call sites in this file:
          // fixtures that restore the player to QA_IGNITION_POSE without it
          // leave the player free-falling for the whole encounter.
          Effect.runSync(currentChunkStore.setBlock(QA_IGNITION_FLOOR_BLOCK, blockIdOf('stone')))
          setSelectedHotbarIndex(0)
          setInventoryFocus({ kind: 'slot', region: 'hotbar', index: getSelectedHotbarIndex() })
          inventoryInteraction.reset()
          markSessionDirty()
          renderPlayerUi()
          return gameplaySnapshot()
        }),
        requestMultiplayerBlockPlacement: frameOperation('requestMultiplayerBlockPlacement', Schema.Null, () => {
          if (multiplayer === undefined || !getMultiplayerHandshakeComplete()) return gameplaySnapshot()
          Effect.runSync(multiplayer.host.enqueueOutbound({
            _tag: 'BlockPlace',
            player: multiplayer.query.player,
            world: WorldId.make(Effect.runSync(playerApi.dimension)),
            at: QA_IGNITION_CELL,
            block: 'stone',
            state: Result.getOrThrow(encodeBlockState(blockIdOf('stone'), {})),
          }))
          return gameplaySnapshot()
        }),
        requestMultiplayerBlockBreak: frameOperation('requestMultiplayerBlockBreak', Schema.Null, () => {
          if (multiplayer === undefined || !getMultiplayerHandshakeComplete()) return gameplaySnapshot()
          Effect.runSync(multiplayer.host.enqueueOutbound({
            _tag: 'BlockBreak',
            player: multiplayer.query.player,
            world: WorldId.make(Effect.runSync(playerApi.dimension)),
            at: QA_IGNITION_CELL,
          }))
          return gameplaySnapshot()
        }),
        returnToCraftingTable: frameOperation('returnToCraftingTable', Schema.Null, () => {
          Effect.runSync(restorePlayer(QA_IGNITION_POSE, Effect.runSync(playerApi.dimension)))
          resetSimState(true)
          // See QA_IGNITION_FLOOR_BLOCK's other call sites in this file:
          // fixtures that restore the player to QA_IGNITION_POSE without it
          // leave the player free-falling for the whole encounter.
          Effect.runSync(currentChunkStore.setBlock(QA_IGNITION_FLOOR_BLOCK, blockIdOf('stone')))
          markSessionDirty()
          return gameplaySnapshot()
        }),
        enterNether: frameOperation('enterNether', Schema.Null, () => enterQaDimension('nether')),
        enterOverworld: frameOperation('enterOverworld', Schema.Null, () => enterQaDimension('overworld')),
        enterEnd: frameOperation('enterEnd', Schema.Null, () => enterQaDimension('end')),
        seedBedExplosionEncounter: frameOperation('seedBedExplosionEncounter', Schema.Null, () => seedBedExplosionEncounter()),
        seedBowProjectileEncounter: frameOperation('seedBowProjectileEncounter', Schema.Null, () => seedBowProjectileEncounter()),
        breakTarget: frameOperation('breakTarget', Schema.Null, () => {
          if (playerIsDead()) return null
          const target = Effect.runSync(
            requestTargetedBlockBreak(gameplayState, currentChunkStore, targetingContext),
          )
          if (Option.isSome(target)) markSessionDirty()
          return Option.isSome(target) ? target.value : null
        }),
        seedCraftingLog: frameOperation('seedCraftingLog', Schema.Null, () => {
          if (playerIsDead()) return gameplaySnapshot()
          Effect.runSync(world.inventory.reset)
          Effect.runSync(world.inventory.add('oak_log', 1))
          inventoryInteraction.reset()
          markSessionDirty()
          renderPlayerUi()
          return gameplaySnapshot()
        }),
        seedCraftingTableEncounter: frameOperation('seedCraftingTableEncounter', Schema.Null, () => seedCraftingTableEncounter()),
        seedStickyPistonEncounter: frameEffectOperation('seedStickyPistonEncounter', Schema.Null, () => seedStickyPistonEncounter),
        seedRedstoneFixtures: frameOperation('seedRedstoneFixtures', Schema.Null, () => seedRedstoneFixtures()),
        beginPressurePlateObservation: frameEffectOperation('beginPressurePlateObservation', Schema.Null, () =>
          Effect.map(playerApi.dimension, (dimension) => {
            beginPressurePlateObservation(pressurePlateObservation, dimension)
            return null
          })),
        finishPressurePlateObservation: frameOperation('finishPressurePlateObservation', Schema.Null, () => {
          pressurePlateObservation.active = false
          return { ...pressurePlateObservation, samples: [...pressurePlateObservation.samples] }
        }),
        pressRedstoneBranchButton: frameOperation('pressRedstoneBranchButton', Schema.Null, () => pressRedstoneBranchButton()),
        mutateObserverInput: frameOperation('mutateObserverInput', Schema.Null, () => mutateObserverInput()),
        seedRedstoneRow: frameEffectOperation('seedRedstoneRow', Schema.Number, (stage) => redstoneRows.seed(stage)),
        setRedstoneRowLever: frameEffectOperation('setRedstoneRowLever', Schema.Number, (input) => redstoneRows.setLever(input)),
        setRedstoneRowChestItems: frameEffectOperation('setRedstoneRowChestItems', Schema.Number, (count) => redstoneRows.setChestItems(count)),
        changeRedstoneRowWatchedBlocks: frameEffectOperation('changeRedstoneRowWatchedBlocks', Schema.Null, () => redstoneRows.changeWatchedBlocks),
        seedRailTrackEncounter: frameOperation('seedRailTrackEncounter', Schema.Null, () => seedRailTrackEncounter()),
        seedBoatWaterEncounter: frameOperation('seedBoatWaterEncounter', Schema.Null, () => seedBoatWaterEncounter()),
        seedFarmingEncounter: frameOperation('seedFarmingEncounter', Schema.Null, () => seedFarmingEncounter()),
        seedFishingEncounter: frameOperation('seedFishingEncounter', Schema.Null, () => seedFishingEncounter()),
        seedSubmergedSwimmingEncounter: frameOperation('seedSubmergedSwimmingEncounter', Schema.Null, () => seedSubmergedSwimmingEncounter()),
        leaveSubmergedSwimmingEncounter: frameOperation('leaveSubmergedSwimmingEncounter', Schema.Null, () => leaveSubmergedSwimmingEncounter()),
        seedVillageTradingEncounter: frameOperation('seedVillageTradingEncounter', Schema.Null, () => seedVillageTradingEncounter()),
        grantNearestVillagerTradeInput: frameOperation('grantNearestVillagerTradeInput', Schema.Null, () => grantNearestVillagerTradeInput()),
        // An Effect end to end, so the owner commit runs inside the frame boundary without a nested run.
        seedVillagerRestockPersistence: {
          name: Schema.decodeUnknownSync(QaOperationNameSchema)('seedVillagerRestockPersistence'),
          input: Schema.Null,
          output: Schema.Unknown,
          run: () => lifecycle.atFrameBoundaryEffect(seedQaVillagerRestock({
            coordinator: commit.coordinator,
            markSessionDirty,
            snapshot: gameplaySnapshot,
          })).pipe(Effect.map(jsonValue)),
        },
        harvestFarmingCrop: frameOperation('harvestFarmingCrop', Schema.Null, () => harvestFarmingCrop()),
        seedCactusApproach: frameOperation('seedCactusApproach', Schema.Null, () => seedEnvironmentalContactEncounter('cactus')),
        seedDuplicateLavaContact: frameOperation('seedDuplicateLavaContact', Schema.Null, () => seedEnvironmentalContactEncounter('duplicateLava')),
        seedLethalMixedContact: frameOperation('seedLethalMixedContact', Schema.Null, () => seedEnvironmentalContactEncounter('lethalMixed')),
        seedSafeFall: frameOperation('seedSafeFall', Schema.Null, () => seedFallEncounter('safe')),
        seedDamagingFall: frameOperation('seedDamagingFall', Schema.Null, () => seedFallEncounter('damaging')),
        seedLethalFall: frameOperation('seedLethalFall', Schema.Null, () => seedFallEncounter('lethal')),
        preparePotatoEating: frameOperation('preparePotatoEating', Schema.Null, () => {
          Effect.runSync(restorePlayer(QA_IGNITION_POSE, Effect.runSync(playerApi.dimension)))
          resetSimState(true)
          // See QA_IGNITION_FLOOR_BLOCK's other call sites in this file:
          // fixtures that restore the player to QA_IGNITION_POSE without it
          // leave the player free-falling for the whole encounter.
          Effect.runSync(currentChunkStore.setBlock(QA_IGNITION_FLOOR_BLOCK, blockIdOf('stone')))
          Effect.runSync(world.vitals.addExhaustion(36))
          markSessionDirty()
          return gameplaySnapshot()
        }),
        returnToFarmingPlot: frameOperation('returnToFarmingPlot', Schema.Null, () => {
          Effect.runSync(restorePlayer(QA_FARM_POSE, Effect.runSync(playerApi.dimension)))
          resetSimState(true)
          markSessionDirty()
          return gameplaySnapshot()
        }),
        seedPortalEncounter: frameOperation('seedPortalEncounter', Schema.Null, () => seedPortalEncounter()),
        seedPortalArrivalIntoSolidGround: frameEffectOperation('seedPortalArrivalIntoSolidGround', Schema.Null, () => seedPortalArrivalIntoSolidGround()),
        seedPortalIgnitionEncounter: frameOperation('seedPortalIgnitionEncounter', Schema.Null, () => seedPortalIgnitionEncounter()),
        seedWoodenPickaxeProgression: frameOperation('seedWoodenPickaxeProgression', Schema.Null, () => seedWoodenPickaxeProgression()),
        seedIronArmor: frameOperation('seedIronArmor', Schema.Null, () => {
          Effect.runSync(world.inventory.reset)
          const equipment = [
            ['iron_helmet', 'head'],
            ['iron_chestplate', 'chest'],
            ['iron_leggings', 'legs'],
            ['iron_boots', 'feet'],
          ] as const
          equipment.forEach(([item]) => Effect.runSync(world.inventory.add(item, 1)))
          equipment.forEach(([, slot], inventorySlot) => {
            const result = Effect.runSync(world.inventory.equipFromInventory(inventorySlot, slot))
            if (result._tag !== 'Equipped') {
              throw new Error(`failed to equip ${slot}: ${result._tag}`)
            }
          })
          Effect.runSync(world.inventory.add('iron_sword', 1))
          inventoryInteraction.reset()
          markSessionDirty()
          renderPlayerUi()
          return gameplaySnapshot()
        }),
        damage: frameOperation('damage', Schema.Null, () => {
          applyPlayerDamage({ amount: 4, cause: 'generic' })
          markSessionDirty()
          renderPlayerUi()
          return gameplaySnapshot()
        }),
        heal: frameOperation('heal', Schema.Null, () => {
          Effect.runSync(world.vitals.heal(4))
          markSessionDirty()
          renderPlayerUi()
          return gameplaySnapshot()
        }),
        eat: frameOperation('eat', Schema.Null, () => {
          Effect.runSync(survivalHunger.eat(4, 0.3))
          markSessionDirty()
          renderPlayerUi()
          return gameplaySnapshot()
        }),
        respawn: frameOperation('respawn', Schema.Null, () => {
          respawnPlayer()
          return gameplaySnapshot()
        }),
        shoot: frameOperation('shoot', Schema.Null, () => {
          if (playerIsDead()) return gameplaySnapshot()
          const currentPose = Effect.runSync(playerApi.pose)
          const horizontal = Math.cos(currentPose.pitchRadians)
          Effect.runSync(requestBowShot(gameplayState, {
            origin: {
              x: currentPose.feetPosition.x,
              y: PositionAxis(currentPose.feetPosition.y + EYE_LEVEL_OFFSET),
              z: currentPose.feetPosition.z,
            },
            dirX: -Math.sin(currentPose.yawRadians) * horizontal,
            dirY: Math.sin(currentPose.pitchRadians),
            dirZ: -Math.cos(currentPose.yawRadians) * horizontal,
            chargeSecs: 1,
            inventory: { mode: isCreativeMode ? 'creative' : 'survival', slotIndex: getSelectedHotbarIndex() },
          }))
          return gameplaySnapshot()
        }),
        seedZombiePursuitEncounter: frameEffectOperation('seedZombiePursuitEncounter', Schema.NullOr(ShieldSceneSchema), (scene) => scene !== null ? seedShieldScene(scene) : Effect.gen(function* () {
          respawnAtInitialSpawn()
          Effect.runSync(currentChunkStore.setBlock(QA_IGNITION_FLOOR_BLOCK, blockIdOf('stone')))
          Effect.runSync(currentChunkStore.setBlock(blockPosition(8, 65, 10), blockIdOf('air')))
          Effect.runSync(currentChunkStore.setBlock(blockPosition(8, 66, 10), blockIdOf('air')))
          Effect.runSync(restorePlayer(QA_IGNITION_POSE, Effect.runSync(playerApi.dimension)))
          resetSimState(true)
          const currentPose = Effect.runSync(playerApi.pose)
          // The QA spawn point is open ocean with one stone block under the player. Mob
          // pathfinding finds no route from a cell without a floor, and a mob with no route
          // neither walks nor falls, so give the zombie a floor and a walkable strip to the player.
          for (let x = 8; x <= Math.floor(currentPose.feetPosition.x + PURSUIT_SPAWN_OFFSET) + 1; x += 1) {
            for (let z = 9; z <= 11; z += 1) {
              yield* currentChunkStore.setBlock(blockPosition(x, 64, z), blockIdOf('stone'))
            }
          }
          yield* requestMobSpawn(gameplayState, {
            kind: ZOMBIE_KIND,
            feetPosition: {
              x: PositionAxis(currentPose.feetPosition.x + PURSUIT_SPAWN_OFFSET),
              y: PositionAxis(currentPose.feetPosition.y),
              z: currentPose.feetPosition.z,
            },
            candidate: {
              groundBlock: blockIdOf('stone'),
              footBlock: blockIdOf('air'),
              headBlock: blockIdOf('air'),
              blockLight: 0,
              skyLight: SkyLightLevel(0),
              biome: 'plains',
              timeOfDay: 0,
              // The mob stands near the player on purpose; the spawn rule only
              // sees this field, so report the nearest distance it accepts.
              distanceToPlayerBlocksXZ: MIN_SPAWN_DISTANCE_BLOCKS,
            },
          })
          markSessionDirty()
          return gameplaySnapshot()
        })),
        seedLethalZombieEncounter: frameEffectOperation('seedLethalZombieEncounter', Schema.Null, () => Effect.gen(function* () {
          respawnAtInitialSpawn()
          Effect.runSync(world.inventory.reset)
          Effect.runSync(world.inventory.add('stone_pickaxe', 1))
          Effect.runSync(world.inventory.add('potato', 2))
          Effect.runSync(world.inventory.add('torch', 8))
          Effect.runSync(world.inventory.add('oak_planks', 4))
          Effect.runSync(currentChunkStore.setBlock(QA_IGNITION_FLOOR_BLOCK, blockIdOf('stone')))
          Effect.runSync(currentChunkStore.setBlock(blockPosition(8, 65, 10), blockIdOf('air')))
          Effect.runSync(currentChunkStore.setBlock(blockPosition(8, 66, 10), blockIdOf('air')))
          Effect.runSync(restorePlayer(QA_IGNITION_POSE, Effect.runSync(playerApi.dimension)))
          resetSimState(true)
          const currentPose = Effect.runSync(playerApi.pose)
          yield* requestMobSpawn(gameplayState, {
            kind: ZOMBIE_KIND,
            feetPosition: {
              x: PositionAxis(currentPose.feetPosition.x + 0.5),
              y: PositionAxis(currentPose.feetPosition.y),
              z: currentPose.feetPosition.z,
            },
            candidate: {
              groundBlock: blockIdOf('stone'),
              footBlock: blockIdOf('air'),
              headBlock: blockIdOf('air'),
              blockLight: 0,
              skyLight: SkyLightLevel(0),
              biome: 'plains',
              timeOfDay: 0,
              // See seedZombiePursuitEncounter: the mob is placed beside the player.
              distanceToPlayerBlocksXZ: MIN_SPAWN_DISTANCE_BLOCKS,
            },
          })
          applyPlayerDamage({ amount: 20, cause: 'mob' })
          markSessionDirty()
          renderPlayerUi()
          return gameplaySnapshot()
        })),
        seedFoodUseEncounter: frameOperation('seedFoodUseEncounter', Schema.Null, () => {
          respawnAtInitialSpawn()
          Effect.runSync(restorePlayer(QA_IGNITION_POSE, Effect.runSync(playerApi.dimension)))
          resetSimState(true)
          // See QA_IGNITION_FLOOR_BLOCK's other call sites in this file:
          // fixtures that restore the player to QA_IGNITION_POSE without it
          // leave the player free-falling for the whole encounter.
          Effect.runSync(currentChunkStore.setBlock(QA_IGNITION_FLOOR_BLOCK, blockIdOf('stone')))
          Effect.runSync(world.inventory.reset)
          Effect.runSync(world.inventory.add('potato', 2))
          applyPlayerDamage({ amount: 4, cause: 'generic' })
          Effect.runSync(world.vitals.addExhaustion(36))
          setSelectedHotbarIndex(0)
          setInventoryFocus({ kind: 'slot', region: 'hotbar', index: getSelectedHotbarIndex() })
          inventoryInteraction.reset()
          markSessionDirty()
          renderPlayerUi()
          return gameplaySnapshot()
        }),
        seedFireChargeIgnition: frameOperation('seedFireChargeIgnition', Schema.Null, () => seedIgnitionEncounter('fire_charge')),
        seedFlintAndSteelIgnition: frameOperation('seedFlintAndSteelIgnition', Schema.Null, () => seedIgnitionEncounter('flint_and_steel')),
        seedRefusedFireChargeIgnition: frameOperation('seedRefusedFireChargeIgnition', Schema.Null, () => {
          seedIgnitionEncounter('fire_charge')
          Effect.runSync(currentChunkStore.setBlock(QA_IGNITION_CELL, blockIdOf('stone')))
          setNextItemUseRequestId(getNextItemUseRequestId() + 1)
          const requestId = `item-use-${String(getNextItemUseRequestId())}`
          Effect.runSync(
            requestItemUse(gameplayState, requestId, QA_IGNITION_CELL, 'fire_charge'),
          )
          pendingItemUses.set(requestId, {
            kind: 'ignition',
            slotIndex: getSelectedHotbarIndex(),
            heldItem: 'fire_charge',
            dimension: Effect.runSync(playerApi.dimension),
          })
          markSessionDirty()
          return gameplaySnapshot()
        }),
        seedMeleeDropEncounter: frameOperation('seedMeleeDropEncounter', Schema.Null, () => {
          respawnAtInitialSpawn()
          Effect.runSync(world.inventory.reset)
          Effect.runSync(world.inventory.add('wooden_sword', 1))
          inventoryInteraction.reset()
          setSelectedHotbarIndex(0)
          setInventoryFocus({
            kind: 'slot',
            region: 'hotbar',
            index: getSelectedHotbarIndex(),
          })
          const spawnPose = Effect.runSync(playerApi.pose)
          Effect.runSync(playerApi.look(-spawnPose.yawRadians, -spawnPose.pitchRadians))
          const currentPose = Effect.runSync(playerApi.pose)
          const distance = 2
          const horizontal = Math.cos(currentPose.pitchRadians)
          const direction = {
            x: -Math.sin(currentPose.yawRadians) * horizontal,
            y: Math.sin(currentPose.pitchRadians),
            z: -Math.cos(currentPose.yawRadians) * horizontal,
          }
          // The spawn column can be submerged, and water in the feet cell lifts the
          // player out of melee reach, so the feet row is cleared with the eye row.
          const feetY = Math.floor(currentPose.feetPosition.y)
          for (const eyeY of [feetY, Math.floor(currentPose.feetPosition.y + EYE_LEVEL_OFFSET)]) {
            for (let zOffset = 0; zOffset >= -3; zOffset -= 1) {
              Effect.runSync(currentChunkStore.setBlock(blockPosition(
                Math.floor(currentPose.feetPosition.x),
                eyeY,
                Math.floor(currentPose.feetPosition.z) + zOffset,
              ), blockIdOf('air')))
            }
          }
          Effect.runSync(
            world.entities.spawn({
              kind: CREEPER_KIND,
              feetPosition: {
                x: PositionAxis(currentPose.feetPosition.x + direction.x * distance),
                y: PositionAxis(currentPose.feetPosition.y
                  + EYE_LEVEL_OFFSET
                  + direction.y * distance
                  - 0.9),
                z: PositionAxis(currentPose.feetPosition.z + direction.z * distance),
              },
              healthPoints: EntityHealthPoints(1),
              behaviour: undefined,
            }),
          )
          markSessionDirty()
          renderPlayerUi()
          return gameplaySnapshot()
        }),
        seedBrewingEncounter: frameOperation('seedBrewingEncounter', Schema.Null, () => seedBrewingEncounter()),
        seedItemUpgradeEncounter: frameEffectOperation('seedItemUpgradeEncounter', Schema.Null, () => seedItemUpgradeEncounter()),
        switchItemUpgradeStationToAnvil: frameOperation('switchItemUpgradeStationToAnvil', Schema.Null, () => switchItemUpgradeStationToAnvil()),
        seedEndEyeCrafting: frameOperation('seedEndEyeCrafting', Schema.Null, () => seedEndEyeCrafting()),
        forceNextEyeOfEnderDrop: frameOperation('forceNextEyeOfEnderDrop', Schema.Null, () => {
          setNextEyeOfEnderBreaks(false)
          return gameplaySnapshot()
        }),
        forceNextEyeOfEnderBreak: frameOperation('forceNextEyeOfEnderBreak', Schema.Null, () => {
          setNextEyeOfEnderBreaks(true)
          return gameplaySnapshot()
        }),
        spawnFullHealthEnderman: frameEffectOperation('spawnFullHealthEnderman', Schema.Null, () => spawnFullHealthHostile(ENDERMAN_KIND, 40)),
        spawnFullHealthBlaze: frameEffectOperation('spawnFullHealthBlaze', Schema.Null, () => spawnFullHealthHostile(BLAZE_KIND, 20)),
        enterCraftingRefuge: frameEffectOperation('enterCraftingRefuge', Schema.Null, () => enterCraftingRefuge()),
        leaveCraftingRefuge: frameEffectOperation('leaveCraftingRefuge', Schema.Null, () => leaveCraftingRefuge()),
        targetNearestHostile: frameOperation('targetNearestHostile', Schema.Null, () => targetNearestHostile()),
        targetNearestDroppedItem: frameOperation('targetNearestDroppedItem', Schema.Null, () => targetNearestDroppedItem()),
        targetNearestStrongholdFrame: makeQaOperation('targetNearestStrongholdFrame', Schema.Null, () => targetNearestStrongholdFrame()),
        seedEndPortalFinalFrame: frameOperation('seedEndPortalFinalFrame', Schema.Null, () => seedEndPortalFinalFrame()),
        targetCompletedEndPortal: frameOperation('targetCompletedEndPortal', Schema.Null, () => targetCompletedEndPortal()),
        seedEndDragonFinalHit: frameEffectOperation('seedEndDragonFinalHit', Schema.Null, () => Effect.map(breakStandingEndCrystals, () => seedEndDragonFinalHit())),
        targetEndDragon: frameOperation('targetEndDragon', Schema.Null, () => targetEndDragon()),
        targetNearestEndCrystal: frameEffectOperation('targetNearestEndCrystal', Schema.Null, () => targetNearestEndCrystal),
        targetEndExitPortal: {
          name: Schema.decodeUnknownSync(QaOperationNameSchema)('targetEndExitPortal'),
          input: Schema.Null,
          output: Schema.Unknown,
          run: () => targetEndExitPortal().pipe(Effect.map(jsonValue)),
        },
      },
    },
    {
      namespace: 'world',
      observe: {
        terrain: frameOperation('terrain', Schema.Null, () => observeTerrain()),
        chunks: frameEffectOperation('chunks', Schema.Null, () => observeChunksAroundPlayer()),
      },
      command: {
        travel: frameEffectOperation('travel', Schema.Struct({
          x: Schema.Number,
          z: Schema.Number,
          /** Stands at this height facing this way instead of on the surface, to reach a block underground. */
          pose: Schema.optionalKey(Schema.Struct({ y: Schema.Finite, yawRadians: Schema.Finite, pitchRadians: Schema.Finite })),
        }), ({ x, z, pose }) => travelTo(x, z, pose)),
      },
    },
    {
      namespace: 'ui',
      observe: { visibleText: frameOperation('visibleText', Schema.Null, () => deps.ui.visibleText()) },
      command: {},
    },
    {
      namespace: 'audio',
      observe: {
        report: frameOperation('report', Schema.Null, () => Effect.runSync(audioBackend.report)),
        snapshot: frameOperation('snapshot', Schema.Null, () => audioRuntime.snapshot(Effect.runSync(browserClock.monotonicSecs))),
        scene: frameOperation('scene', Schema.Null, () => audio.musicScene.get()),
      },
      command: {},
    },
    {
      namespace: 'pointer',
      observe: { state: frameOperation('state', Schema.Null, () => lifecycle.getPointerState()) },
      command: {},
    },
    {
      namespace: 'lifecycle',
      observe: {},
      command: { stop: makeQaOperation('stop', Schema.Null, () => getStopBrowserPreview()?.()) },
    },
    ]),
    makeQaPersistenceNamespace(() => deps.persistence.t1History, () => requestFlush()),
  ]
  const bridge = composeQaBridge(deps.makeQaBridge, moduleNamespaces)
  if (Result.isFailure(bridge)) return Result.fail(bridge.failure)

  const { render, gameplay, persistence, audio, lifecycle } = deps
  const renderCommands = makeQaRenderCommands(render)
  const {
    world,
    updatePlayerStorage,
    commit,
    brewingService,
    worldRenderer,
    gameplayState,
    simState,
    playerApi,
    currentChunkStore,
    weather,
    vehicleService,
    saveCoordinator,
    multiplayer,
    customNames,
    villagerResidents,
    endPortalFrames,
    portalStates,
    leverStates,
    poweredRails,
    redstoneLampTransitionLog,
    pressurePlateObservation,
    pressurePlateOccupancy,
    pendingItemUses,
    pendingBlockUses,
    observedMobDrops,
    inventoryInteraction,
    redstoneRuntime,
    sessionMetadata,
    isCreativeMode,
    portalLandingSearchBlocks,
    canvas,
    respawnPlayer,
    resetSimState,
    alignActiveDimension,
    markSessionDirty,
    renderPlayerUi,
    applyPlayerDamage,
    streamAround,
    getOrCreateDimensionChunkContext,
    materializePortal,
    registerPortal,
    syncPortalCandidatesFor,
    portalKeyOf,
    leverKeyOf,
    endPortalFrameKey,
    replaceVehicle,
    playerIsDead,
    targetedBlock,
    presentWeather,
    environmentalContactCellsForPose,
    endDragonSnapshot,
    endCrystalsRemaining,
    endDragonPosition,
    vehicleList,
    nearestVillagerForTrade,
    survivalHunger,
    difficulty,
    setTradeOpen,
    setBrewingOpen,
    setInventoryOpen,
    setFishingResult,
    deleteItemMetadata,
    getActiveSeed,
    observeTerrain,
    getCurrentChunkContext,
    getSelectedHotbarIndex,
    setSelectedHotbarIndex,
    setInventoryFocus,
    getNextBlockUseRequestId,
    setNextBlockUseRequestId,
    getNextItemUseRequestId,
    setNextItemUseRequestId,
    getLastObservedItemUse,
    setLastObservedItemUse,
    setRedstoneDirty,
    setFishingSession,
    setFishingWater,
    getSwimmingState,
    setSwimmingState,
    setNextEyeOfEnderBreaks,
    setEnchantmentSeed,
    getEndPortalComplete,
    setEndPortalComplete,
    getExitPortalMaterialized,
    getDragonEggRewarded,
    getProjectileRuntimeState,
    getEyeOfEnderRuntimeState,
    getWitherRuntimeState,
    getEnvironmentalContactDamageState,
    getSimulationElapsedSecs,
    time,
    inventoryOpen,
    getInventoryMode,
    tradeOpen,
    getActiveVillagerId,
    getTradeStatus,
    getChestStatus,
    getActiveChestId,
    getChestFocus,
    getChestSelected,
    getMultiplayerHandshakeComplete,
  } = gameplay
  const { requestFlush } = persistence
  const { audio: audioRuntime, audioBackend, browserClock } = audio
  const { getStopBrowserPreview } = lifecycle

  // Fixtures read and write blocks around their pose right away, and it can be far from where the player was.
  // A move into another dimension loads nothing here: its chunks are not the current ones yet.
  const restorePlayer = (pose: QaPose, dimension: Dimension) => Effect.gen(function* () {
    const context = getCurrentChunkContext()
    if (context.dimension === dimension) yield* streamAround(context, pose.feetPosition.x, pose.feetPosition.z)
    yield* playerApi.restore({
      feetPosition: qaPosition(pose.feetPosition),
      yawRadians: AngleRadians(pose.yawRadians),
      pitchRadians: AngleRadians(pose.pitchRadians),
    }, dimension)
  })
  function respawnAtInitialSpawn(): void {
    respawnPlayer()
    deps.gameplay.restoreAtInitialSpawn()
  }

  const targetingContext = {
    coordinator: commit.coordinator,
    playerOwnerId: commit.playerOwnerId,
    entitiesOwnerId: deps.gameplay.targetingEntitiesOwnerId,
  }

  const gameplaySnapshot = () => {
    const pose = Effect.runSync(playerApi.pose)
    const dimension = Effect.runSync(playerApi.dimension)
    const reading = Effect.runSync(currentChunkStore.getBlock(KNOWN_TARGET_BLOCK))
    const ignitionReading = Effect.runSync(currentChunkStore.getBlock(QA_IGNITION_CELL))
    const bedExplosionProbeReading = Effect.runSync(
      currentChunkStore.getBlock(QA_IGNITION_HIT_BLOCK),
    )
    const farmSoilReading = Effect.runSync(currentChunkStore.getBlock(KNOWN_TARGET_BLOCK))
    const farmCropReading = Effect.runSync(currentChunkStore.getBlock(QA_FARM_CROP_BLOCK))
    const storage = Effect.runSync(world.inventory.storageSnapshot)
    const containerStorage = Effect.runSync(world.inventory.containerStorageSnapshot)
    const inventory = storage.inventory
    const vitals = Effect.runSync(world.vitals.snapshot)
    const entities = Effect.runSync(world.entities.snapshot).entities
    const { brewing, statusEffects, crops } = Effect.runSync(Effect.all({
      brewing: observeQaBrewing(brewingService, commit.coordinator),
      statusEffects: snapshotStatusEffects(gameplayState, commit),
      crops: commit.coordinator.snapshot(GAMEPLAY_CROPS_OWNER_ID, CropSnapshotSchema),
    }))
    const cropSnapshot = crops.state
    const farmCropKey = cropLocationKey({ dimension, position: QA_FARM_CROP_BLOCK })
    const farmCrop = cropSnapshot.crops.find((crop) => cropLocationKey(crop) === farmCropKey)
    const activePortal = [...portalStates.values()].find(
      (portal) => portal.dimension === dimension,
    )
    const activePortalReading = activePortal === undefined
      ? undefined
      : Effect.runSync(currentChunkStore.getBlock(blockPosition(activePortal.position.x, activePortal.position.y, activePortal.position.z)))
    const activePortalFramePosition = activePortal === undefined
      ? undefined
      : blockPosition(
          activePortal.position.x - 1,
          activePortal.position.y - 1,
          activePortal.position.z,
        )
    const activePortalFrameReading = activePortalFramePosition === undefined
      ? undefined
      : Effect.runSync(currentChunkStore.getBlock(activePortalFramePosition))
    const shield = deps.gameplay.shieldSnapshot()
    return {
      mode: sessionMetadata.mode,
      difficulty: difficulty(),
      pose,
      dimension,
      activeChunkDimension: getCurrentChunkContext().dimension,
      drawnFrames: deps.gameplay.getDrawnFrames(),
      environmentalContact: {
        simulationElapsedSecs: getSimulationElapsedSecs(),
        lastDamageElapsedSecs: getEnvironmentalContactDamageState().lastDamageElapsedSecs ?? null,
        cells: environmentalContactCellsForPose(pose),
      },
      fall: {
        grounded: Effect.runSync(Ref.get(simState.isGrounded)),
        accumulatedDistance: Effect.runSync(Ref.get(simState.accumulatedFallDistance)),
      },
      swimming: getSwimmingState(),
      projectiles: projectileRuntimeSnapshot(getProjectileRuntimeState()),
      eyesOfEnder: eyeOfEnderRuntimeSnapshot(getEyeOfEnderRuntimeState()),
      wither: snapshotWitherRuntime(getWitherRuntimeState()),
      weather: Effect.runSync(weather.snapshot),
      vitals,
      dead: vitals.healthPoints <= 0,
      shieldRaised: shield.raised,
      shieldUseHeld: shield.useHeld,
      shieldRaisedAtTick: Effect.runSync(Ref.get(gameplayState.shieldBlocking))?.raisedAt ?? null,
      gameplayTick: Effect.runSync(Ref.get(gameplayState.tickCount)),
      inventory: {
        slots: inventory.slots.map((slot) => slot ?? null),
        durability: storage.inventoryDurability,
        equipment: storage.equipment.slots,
      },
      containerStorage,
      itemMetadata: {
        customNames: Object.fromEntries(customNames),
        enchantedItems: enchantedItemsBySlot(storage, containerStorage),
      },
      chestUi: {
        open: inventoryOpen.get() && getInventoryMode() === 'chest',
        activeChestId: getActiveChestId() ?? null,
        selectedSlot: getChestSelected() ?? null,
        focusedSlot: getChestFocus(),
        status: getChestStatus(),
      },
      villagerUi: {
        open: tradeOpen.get(),
        activeVillagerId: getActiveVillagerId() ?? null,
        status: getTradeStatus(),
      },
      villagers: [...villagerResidents.values()],
      villagerTrades: Effect.runSync(commit.coordinator.snapshot(GAMEPLAY_VILLAGER_TRADES_OWNER_ID, GameplayVillagerTradeSnapshotSchema).pipe(Effect.map((snapshot) => snapshot.state))),
      brewing,
      statusEffects,
      end: {
        frames: [...endPortalFrames.values()],
        portalComplete: getEndPortalComplete(),
        dragon: endDragonSnapshot(),
        exitPortalMaterialized: getExitPortalMaterialized(),
        dragonEggRewarded: getDragonEggRewarded(),
        crystalsRemaining: endCrystalsRemaining(),
      },
      entityCount: entities.length,
      renderedEntities: Effect.runSync(worldRenderer.entitySnapshot),
      mobDrops: observedMobDrops.map(({ renderId: _, ...drop }) => drop),
      itemUse: getLastObservedItemUse() ?? null,
      entities: entities.map((entity) => {
        const dropped = isDroppedItemBehaviour(entity.behaviour) ? entity.behaviour : undefined
        return {
          id: entity.id,
          kind: entity.kind,
          feetPosition: entity.feetPosition,
          healthPoints: entity.healthPoints,
          behaviour: entity.behaviour,
          ...(dropped === undefined ? {} : {
            item: dropped.item,
            count: dropped.count,
            durability: dropped.durability,
          }),
        }
      }),
      target: {
        position: KNOWN_TARGET_BLOCK,
        reading: reading._tag,
        block: reading._tag === 'Block' ? reading.block : null,
      },
      ignitionTarget: {
        position: QA_IGNITION_CELL,
        reading: ignitionReading._tag,
        block: ignitionReading._tag === 'Block' ? ignitionReading.block : null,
      },
      bedExplosionProbe: {
        reading: bedExplosionProbeReading._tag,
        block: bedExplosionProbeReading._tag === 'Block' ? bedExplosionProbeReading.block : null,
      },
      farming: {
        soilBlock: farmSoilReading._tag === 'Block' ? farmSoilReading.block : null,
        cropBlock: farmCropReading._tag === 'Block' ? farmCropReading.block : null,
        crops: cropSnapshot.crops,
        cropStage: farmCrop === undefined ? 'empty' : isMatureCrop(farmCrop) ? 'mature' : 'growing',
      },
      portals: [...portalStates.values()],
      activePortal: activePortal === undefined
        || activePortalReading === undefined
        || activePortalFramePosition === undefined
        || activePortalFrameReading === undefined
        ? null
        : {
            anchor: activePortal.position,
            interiorBlock: activePortalReading._tag === 'Block'
              ? activePortalReading.block
              : null,
            framePosition: activePortalFramePosition,
            frameBlock: activePortalFrameReading._tag === 'Block'
              ? activePortalFrameReading.block
              : null,
          },
      persistence: {
        formatVersion: SESSION_FORMAT_VERSION,
        knownChunks: saveCoordinator.knownChunkCount(),
        retainedChunks: saveCoordinator.retainedChunkCount(),
      },
    }
  }

  const seedIgnitionEncounter = (heldItem: IgnitionItemType) => {
    respawnAtInitialSpawn()
    Effect.runSync(restorePlayer(QA_IGNITION_POSE, Effect.runSync(playerApi.dimension)))
    resetSimState(true)
    Effect.runSync(world.inventory.reset)
    Effect.runSync(world.inventory.add(heldItem, 2))
    Effect.runSync(currentChunkStore.setBlock(QA_IGNITION_HIT_BLOCK, blockIdOf('stone')))
    Effect.runSync(currentChunkStore.setBlock(QA_IGNITION_CELL, blockIdOf('air')))
    Effect.runSync(currentChunkStore.setBlock(QA_IGNITION_SUPPORT_BLOCK, blockIdOf('stone')))
    Effect.runSync(currentChunkStore.setBlock(QA_IGNITION_FLOOR_BLOCK, blockIdOf('stone')))
    setSelectedHotbarIndex(0)
    setInventoryFocus({ kind: 'slot', region: 'hotbar', index: getSelectedHotbarIndex() })
    inventoryInteraction.reset()
    pendingItemUses.clear()
    setLastObservedItemUse(undefined)
    markSessionDirty()
    renderPlayerUi()
    return gameplaySnapshot()
  }

  const stickyPistonSnapshot = () => {
    const dimension = Effect.runSync(playerApi.dimension)
    const readBlock = (position: { readonly x: number; readonly y: number; readonly z: number }) => {
      const reading = Effect.runSync(currentChunkStore.getBlock(blockPosition(position.x, position.y, position.z)))
      return reading._tag === 'Block' ? reading.block : null
    }
    return {
      active: leverStates.get(leverKeyOf({ dimension, position: QA_PISTON_LEVER }))?.active ?? false,
      lever: readBlock(QA_PISTON_LEVER),
      piston: readBlock(QA_PISTON),
      near: readBlock(QA_PISTON_NEAR),
      far: readBlock(QA_PISTON_FAR),
    }
  }

  const seedStickyPistonEncounter = Effect.gen(function* () {
    respawnAtInitialSpawn()
    const dimension = yield* playerApi.dimension
    yield* restorePlayer(QA_IGNITION_POSE, dimension)
    resetSimState(true)
    yield* world.inventory.reset
    yield* world.inventory.add('stone', 1)
    // The player spawns at QA_IGNITION_POSE, which sibling fixtures pin to
    // solid ground with QA_IGNITION_FLOOR_BLOCK — this fixture omitted it, so
    // the player fell through unset terrain for the whole encounter, shifting
    // eye height enough that a right-click landed several seconds apart could
    // miss the lever's raycast (see the sibling QA_IGNITION_FLOOR_BLOCK
    // fixtures for the same previously fixed bug).
    yield* currentChunkStore.setBlock(QA_IGNITION_FLOOR_BLOCK, blockIdOf('stone'))
    yield* currentChunkStore.setBlock(QA_PISTON_LEVER, blockIdOf('lever'))
    yield* currentChunkStore.setBlock(QA_PISTON, blockIdOf('sticky_piston'))
    yield* currentChunkStore.setBlock(QA_PISTON_NEAR, blockIdOf('stone'))
    yield* currentChunkStore.setBlock(QA_PISTON_FAR, blockIdOf('air'))
    leverStates.set(leverKeyOf({ dimension, position: QA_PISTON_LEVER }), {
      dimension,
      position: QA_PISTON_LEVER,
      active: false,
    })
    pendingBlockUses.clear()
    setSelectedHotbarIndex(0)
    setInventoryFocus({ kind: 'slot', region: 'hotbar', index: getSelectedHotbarIndex() })
    inventoryInteraction.reset()
    setRedstoneDirty(true)
    markSessionDirty()
    renderPlayerUi()
    return stickyPistonSnapshot()
  })

  const redstoneFixturesSnapshot = () => {
    const dimension = Effect.runSync(playerApi.dimension)
    const readBlock = (position: { readonly x: number; readonly y: number; readonly z: number }) => {
      const reading = Effect.runSync(currentChunkStore.getBlock(blockPosition(position.x, position.y, position.z)))
      return reading._tag === 'Block' ? reading.block : null
    }
    return {
      button: readBlock(QA_REDSTONE_BUTTON),
      repeater: readBlock(QA_REDSTONE_REPEATER),
      lamp: readBlock(QA_REDSTONE_LAMP),
      door: readBlock(QA_REDSTONE_DOOR),
      poweredRail: poweredRails.has(leverKeyOf({ dimension, position: QA_REDSTONE_RAIL })),
      dispenser: readBlock(QA_REDSTONE_DISPENSER),
      hopper: readBlock(QA_REDSTONE_HOPPER),
      observer: readBlock(QA_REDSTONE_OBSERVER),
      observerLamp: readBlock(QA_REDSTONE_OBSERVER_LAMP),
      observerLampTransitions: redstoneLampTransitionLog.get(
        leverKeyOf({ dimension, position: QA_REDSTONE_OBSERVER_LAMP }),
      ) ?? [],
      comparator: readBlock(QA_REDSTONE_COMPARATOR),
      trigger: canvas.getAttribute('data-redstone-trigger'),
      pressurePlate: pressurePlateOccupancy.get(
        leverKeyOf({ dimension, position: QA_REDSTONE_PLATE }),
      )?.occupied ?? false,
      pressurePlateLamp: readBlock(QA_REDSTONE_PLATE_LAMP),
      pressurePlateObservation: { ...pressurePlateObservation, samples: [...pressurePlateObservation.samples] },
    }
  }

  const seedRedstoneFixtures = () => {
    respawnAtInitialSpawn()
    const dimension = Effect.runSync(playerApi.dimension)
    Effect.runSync(restorePlayer(QA_IGNITION_POSE, dimension))
    resetSimState(true)
    // Every sibling seed*Encounter fixture (seedBoatWaterEncounter,
    // seedPortalEncounter, seedRailTrackEncounter, ...) streams its own
    // coordinates in before writing blocks there; this one did not. A caller
    // that teleports the player far away first (another fixture, a real
    // player wandering) evicts this area from `currentChunkContext`'s
    // `streamLoaded` set, and `currentChunkStore.setBlock` on an unloaded
    // chunk is a silent no-op — every fixture write below then does nothing,
    // and `redstoneFixturesSnapshot` reads back nulls. A real click on the
    // (never-placed) button then has nothing to act on: the input path is
    // fine, there is simply no button there.
    Effect.runSync(streamAround(getCurrentChunkContext(), QA_IGNITION_POSE.feetPosition.x, QA_IGNITION_POSE.feetPosition.z))
    // See QA_IGNITION_FLOOR_BLOCK's other call sites in this file: fixtures
    // that restore the player to QA_IGNITION_POSE without it leave the
    // player free-falling for the whole encounter.
    Effect.runSync(currentChunkStore.setBlock(QA_IGNITION_FLOOR_BLOCK, blockIdOf('stone')))
    Effect.runSync(world.inventory.reset)
    Effect.runSync(world.inventory.add('stone', 1))
    setSelectedHotbarIndex(0)
    setInventoryFocus({ kind: 'slot', region: 'hotbar', index: getSelectedHotbarIndex() })
    inventoryInteraction.reset()
    const fixtures: ReadonlyArray<readonly [BlockPosition, BlockId]> = [
      [QA_REDSTONE_BUTTON, blockIdOf('stone_button')],
      [QA_REDSTONE_REPEATER, blockIdOf('repeater')],
      [QA_REDSTONE_LAMP, blockIdOf('redstone_lamp')],
      [QA_REDSTONE_BRANCH_BUTTON, blockIdOf('stone_button')],
      [QA_REDSTONE_BRANCH_WIRE, blockIdOf('redstone_wire')],
      [QA_REDSTONE_DOOR, blockIdOf('door')],
      [QA_REDSTONE_RAIL, blockIdOf('powered_rail')],
      [QA_REDSTONE_DISPENSER, blockIdOf('dispenser')],
      [QA_REDSTONE_HOPPER, blockIdOf('hopper')],
      [QA_REDSTONE_OBSERVER, blockIdOf('observer')],
      [QA_REDSTONE_OBSERVER_INPUT, blockIdOf('stone')],
      [QA_REDSTONE_OBSERVER_LAMP, blockIdOf('redstone_lamp')],
      [QA_REDSTONE_COMPARATOR, blockIdOf('comparator')],
      // Walkway and support floor for QA_REDSTONE_PLATE, in the same spirit as
      // QA_IGNITION_FLOOR_BLOCK above — real WASD input needs solid ground the
      // whole way, not just at spawn, and the plate/wire/lamp each need their
      // own floor tile now that they sit a cell above it (qa-fixtures.ts).
      ...QA_REDSTONE_PLATE_FLOOR.map((position): readonly [BlockPosition, BlockId] =>
        [position, blockIdOf('stone')]),
      [QA_REDSTONE_PLATE, blockIdOf('pressure_plate')],
      [QA_REDSTONE_PLATE_WIRE, blockIdOf('redstone_wire')],
      [QA_REDSTONE_PLATE_LAMP, blockIdOf('redstone_lamp')],
    ]
    for (const [position, block] of fixtures) {
      Effect.runSync(currentChunkStore.setBlock(position, block))
    }
    poweredRails.delete(leverKeyOf({ dimension, position: QA_REDSTONE_RAIL }))
    redstoneLampTransitionLog.clear()
    pressurePlateObservation.active = false
    pressurePlateObservation.dimension = null
    pressurePlateObservation.samples = []
    pressurePlateObservation.overflow = false
    pressurePlateObservation.readFailure = false
    pressurePlateOccupancy.clear()
    canvas.removeAttribute('data-redstone-trigger')
    setRedstoneDirty(true)
    markSessionDirty()
    return redstoneFixturesSnapshot()
  }

  const pressRedstoneBranchButton = () => {
    Effect.runSync(redstoneRuntime.pressButton(
      Schema.decodeUnknownSync(DimensionIdSchema)(Effect.runSync(playerApi.dimension)),
      QA_REDSTONE_BRANCH_BUTTON,
    ))
    return redstoneFixturesSnapshot()
  }

  const mutateObserverInput = () => {
    Effect.runSync(currentChunkStore.setBlock(QA_REDSTONE_OBSERVER_INPUT, blockIdOf('dirt')))
    setRedstoneDirty(true)
    return redstoneFixturesSnapshot()
  }

  const redstoneRows = makeQaRedstoneRows({
    chunkStore: currentChunkStore,
    world,
    coordinator: commit.coordinator,
    redstone: { leverStates, transitionLog: redstoneLampTransitionLog },
    leverKeyOf,
    dimension: playerApi.dimension,
    projectiles: getProjectileRuntimeState,
    simulationElapsedSecs: getSimulationElapsedSecs,
    setRedstoneDirty,
    enterStage: Effect.gen(function* () {
      respawnAtInitialSpawn()
      yield* restorePlayer(REDSTONE_ROW_POSE, yield* playerApi.dimension)
      resetSimState(true)
      yield* world.inventory.reset
      pendingBlockUses.clear()
      setSelectedHotbarIndex(0)
      setInventoryFocus({ kind: 'slot', region: 'hotbar', index: getSelectedHotbarIndex() })
      inventoryInteraction.reset()
      markSessionDirty()
      renderPlayerUi()
    }),
  })

  const railTrackSnapshot = () => {
    const dimension = Effect.runSync(playerApi.dimension)
    const cart = vehicleList().find(
      (vehicle) => vehicle.type === 'minecart' && vehicle.dimension === dimension,
    )
    return {
      cart: cart === undefined ? null : { position: cart.position, velocity: cart.velocity },
    }
  }

  // Closes the testability gap left by the minecart-corners fix: that fix has
  // package-level proof (mx-gameplay's own closed-rectangle regression guard)
  // but nothing reachable from the running game, since the only production
  // path that spawns a minecart is a real right-click against a rail block,
  // and a fresh session's starter kit holds neither a minecart nor rail. This
  // fixture drives the cart through the SAME vehicleService and frame stage
  // (gameplayStages, wired during host module registration) production
  // play uses — it seeds track and a moving cart, not a hand-stepped
  // position, so what the browser observes afterward is the real simulation
  // turning the corners, not a QA-only substitute for it.
  const seedRailTrackEncounter = () => {
    respawnAtInitialSpawn()
    const dimension = Effect.runSync(playerApi.dimension)
    for (const vehicle of vehicleList()) {
      if (vehicle.type === 'minecart' && vehicle.dimension === dimension) {
        Effect.runSync(vehicleService.despawn(vehicle.id))
      }
    }
    Effect.runSync(streamAround(getCurrentChunkContext(), QA_RAIL_POSE.feetPosition.x, QA_RAIL_POSE.feetPosition.z))
    Effect.runSync(restorePlayer(QA_RAIL_POSE, dimension))
    resetSimState(true)
    // Flatten the loop's bounding box into a predictable floor one block
    // below track level and open air at track level and above — the same
    // terraforming seedSmokeGroundingEncounter uses so a purpose-built
    // fixture does not depend on whatever height generated terrain happens
    // to have here.
    const margin = 2
    for (let x = -margin; x <= QA_RAIL_TRACK_WIDTH + margin; x += 1) {
      for (let z = -margin; z <= QA_RAIL_TRACK_HEIGHT + margin; z += 1) {
        Effect.runSync(currentChunkStore.setBlock(
          blockPosition(QA_RAIL_TRACK_ORIGIN.x + x, QA_RAIL_TRACK_ORIGIN.y - 1, QA_RAIL_TRACK_ORIGIN.z + z),
          blockIdOf('stone'),
        ))
        for (let y = 0; y <= 3; y += 1) {
          Effect.runSync(currentChunkStore.setBlock(
            blockPosition(QA_RAIL_TRACK_ORIGIN.x + x, QA_RAIL_TRACK_ORIGIN.y + y, QA_RAIL_TRACK_ORIGIN.z + z),
            blockIdOf('air'),
          ))
        }
      }
    }
    for (const cell of QA_RAIL_TRACK_CELLS) {
      Effect.runSync(currentChunkStore.setBlock(cell, blockIdOf('powered_rail')))
      // Powered directly, the same way seedRedstoneFixtures and
      // seedStickyPistonEncounter pre-seed an already-active circuit rather
      // than requiring the player to build a power source — isPoweredRailAt
      // (wired during host module registration) reads this same
      // poweredRails set in production.
      poweredRails.add(leverKeyOf({ dimension, position: cell }))
    }
    const spawned = Effect.runSync(vehicleService.spawn(
      'minecart',
      dimension,
      qaPosition({
        x: QA_RAIL_TRACK_ORIGIN.x + 1.5,
        y: QA_RAIL_TRACK_ORIGIN.y,
        z: QA_RAIL_TRACK_ORIGIN.z + 0.5,
      }),
      AngleRadians(0),
    ))
    // A small nudge along the first leg's own direction, exactly as the real
    // placement path at this file's VehicleCommand handling gives a freshly
    // placed minecart a starting push — the powered loop takes it from there.
    replaceVehicle({ ...spawned, velocity: Schema.decodeUnknownSync(VehicleVelocitySchema)({ x: 1, y: 0, z: 0 }) })
    markSessionDirty()
    renderPlayerUi()
    // This loop is deliberately not wired into the interactive redstone
    // circuit graph — there is no lever anywhere behind it — so the resync
    // this function's own streamAround call marked pending
    // (syncRedstoneSnapshot, gated on redstoneDirty in the frame loop above)
    // would otherwise run on the very next frame, find no real power source
    // for any of these cells, and correct the poweredRails entries just
    // seeded above back to false — which is the redstone engine doing
    // exactly its job, just not the job this fixture needs it to do here.
    // Clearing the flag after seeding, rather than before, means every
    // OTHER effect of that resync (this fixture's own terraforming, any
    // unrelated component already in the loaded chunks) still ran once;
    // only the specific correction this fixture does not want is skipped.
    setRedstoneDirty(false)
    return railTrackSnapshot()
  }

  const boatWaterSnapshot = () => {
    const dimension = Effect.runSync(playerApi.dimension)
    const boat = vehicleList().find(
      (vehicle) => vehicle.type === 'boat' && vehicle.dimension === dimension,
    )
    return {
      boat: boat === undefined ? null : {
        position: boat.position,
        velocity: boat.velocity,
        yawRadians: boat.yawRadians,
        mounted: boat.occupant !== undefined,
      },
    }
  }

  // Closes the same testability gap seedRailTrackEncounter closes for
  // minecarts, for boats — but unlike that fixture, this one does NOT spawn
  // or mount the boat itself. Placement is real-click and boarding is
  // distance-gated (both in this file's VehicleCommand/`use` handling), and
  // whether a real placement onto water lands the boat where the frame
  // stage's own water check (mx-gameplay's vehicle-frame.ts `waterAt`,
  // which reads the boat's OWN cell and the one above it) actually finds
  // water is exactly the open question — a QA-only spawn at a hand-picked
  // height would silently decide that question instead of testing it. This
  // fixture only terraforms an open-water pool and equips the boat item;
  // placement, mounting and driving all go through the SAME
  // targetedBlock()-raycast placement, boarding-distance check and
  // vehicleService/frame stage (gameplayStages) production play uses.
  const seedBoatWaterEncounter = () => {
    respawnAtInitialSpawn()
    for (const vehicle of vehicleList()) {
      if (vehicle.type === 'boat' && vehicle.dimension === 'overworld') {
        Effect.runSync(vehicleService.despawn(vehicle.id))
      }
    }
    Effect.runSync(streamAround(getCurrentChunkContext(), QA_WATER_ORIGIN.x, QA_WATER_ORIGIN.z))
    // A stone floor one block below the water and open air well above it —
    // the same terraforming seedRailTrackEncounter and
    // seedSmokeGroundingEncounter use so a purpose-built fixture does not
    // depend on whatever height generated terrain happens to have here.
    const margin = 1
    for (let x = -margin; x <= QA_WATER_SIZE + margin; x += 1) {
      for (let z = -margin; z <= QA_WATER_SIZE + margin; z += 1) {
        Effect.runSync(currentChunkStore.setBlock(
          blockPosition(QA_WATER_ORIGIN.x + x, QA_WATER_ORIGIN.y - 1, QA_WATER_ORIGIN.z + z),
          blockIdOf('stone'),
        ))
        for (let y = 1; y <= 5; y += 1) {
          Effect.runSync(currentChunkStore.setBlock(
            blockPosition(QA_WATER_ORIGIN.x + x, QA_WATER_ORIGIN.y + y, QA_WATER_ORIGIN.z + z),
            blockIdOf('air'),
          ))
        }
      }
    }
    for (const cell of QA_WATER_CELLS) {
      Effect.runSync(currentChunkStore.setBlock(cell, blockIdOf('water')))
    }
    Effect.runSync(restorePlayer(QA_WATER_PLACEMENT_POSE, 'overworld'))
    alignActiveDimension('overworld')
    resetSimState(true)
    Effect.runSync(world.inventory.reset)
    Effect.runSync(world.inventory.add('oak_boat', 1))
    setSelectedHotbarIndex(0)
    setInventoryFocus({ kind: 'slot', region: 'hotbar', index: getSelectedHotbarIndex() })
    inventoryInteraction.reset()
    markSessionDirty()
    renderPlayerUi()
    return boatWaterSnapshot()
  }

  const seedWoodenPickaxeProgression = () => {
    respawnAtInitialSpawn()
    Effect.runSync(restorePlayer(QA_IGNITION_POSE, Effect.runSync(playerApi.dimension)))
    resetSimState(true)
    Effect.runSync(world.inventory.reset)
    Effect.runSync(world.inventory.add('oak_log', 3))
    Effect.runSync(currentChunkStore.setBlock(QA_IGNITION_HIT_BLOCK, blockIdOf('stone')))
    Effect.runSync(currentChunkStore.setBlock(QA_IGNITION_CELL, blockIdOf('air')))
    Effect.runSync(currentChunkStore.setBlock(QA_IGNITION_SUPPORT_BLOCK, blockIdOf('stone')))
    Effect.runSync(currentChunkStore.setBlock(QA_IGNITION_FLOOR_BLOCK, blockIdOf('stone')))
    setSelectedHotbarIndex(0)
    setInventoryFocus({ kind: 'slot', region: 'hotbar', index: getSelectedHotbarIndex() })
    inventoryInteraction.reset()
    pendingItemUses.clear()
    setLastObservedItemUse(undefined)
    markSessionDirty()
    renderPlayerUi()
    return gameplaySnapshot()
  }

  const seedCraftingTableEncounter = () => {
    respawnAtInitialSpawn()
    Effect.runSync(restorePlayer(QA_IGNITION_POSE, Effect.runSync(playerApi.dimension)))
    resetSimState(true)
    Effect.runSync(world.inventory.reset)
    Effect.runSync(world.inventory.add('crafting_table', 1))
    Effect.runSync(currentChunkStore.setBlock(QA_IGNITION_HIT_BLOCK, blockIdOf('stone')))
    Effect.runSync(currentChunkStore.setBlock(QA_IGNITION_CELL, blockIdOf('air')))
    Effect.runSync(currentChunkStore.setBlock(QA_IGNITION_SUPPORT_BLOCK, blockIdOf('stone')))
    Effect.runSync(currentChunkStore.setBlock(QA_IGNITION_FLOOR_BLOCK, blockIdOf('stone')))
    setSelectedHotbarIndex(0)
    setInventoryFocus({ kind: 'slot', region: 'hotbar', index: getSelectedHotbarIndex() })
    inventoryInteraction.reset()
    setNextBlockUseRequestId(getNextBlockUseRequestId() + 1)
    Effect.runSync(
      requestTargetedBlockUse(
        gameplayState,
        currentChunkStore,
        targetingContext,
        `block-use-${String(getNextBlockUseRequestId())}`,
        'crafting_table',
      ),
    )
    markSessionDirty()
    renderPlayerUi()
    return gameplaySnapshot()
  }

  const seedFarmingEncounter = () => {
    respawnAtInitialSpawn()
    const dimension = Effect.runSync(playerApi.dimension)
    Effect.runSync(restorePlayer(QA_FARM_POSE, dimension))
    resetSimState(true)
    Effect.runSync(world.inventory.reset)
    Effect.runSync(world.inventory.add('potato', 1))
    Effect.runSync(currentChunkStore.setBlock(KNOWN_TARGET_BLOCK, FARMLAND_BLOCK_ID))
    Effect.runSync(currentChunkStore.setBlock(QA_FARM_CROP_BLOCK, POTATO_CROP_BLOCK_ID).pipe(
      Effect.andThen(commit.coordinator.commitFromSnapshot(GAMEPLAY_CROPS_OWNER_ID, CropSnapshotSchema, (snapshot) =>
        Effect.succeed({
          expectedRevision: snapshot.revision,
          expectedDimensions: [],
          changes: [{
            ownerId: GAMEPLAY_CROPS_OWNER_ID,
            state: { crops: [{
              dimension,
              position: QA_FARM_CROP_BLOCK,
              crop: 'potato_crop',
              growthSecs: POTATO_MATURITY_SECS - 0.1,
            }] },
          }],
        }))),
    ))
    setSelectedHotbarIndex(0)
    setInventoryFocus({ kind: 'slot', region: 'hotbar', index: getSelectedHotbarIndex() })
    inventoryInteraction.reset()
    pendingItemUses.clear()
    setLastObservedItemUse(undefined)
    markSessionDirty()
    renderPlayerUi()
    return gameplaySnapshot()
  }

  const harvestFarmingCrop = () => {
    const dimension = Effect.runSync(playerApi.dimension)
    const location: CropLocation = { dimension, position: QA_FARM_CROP_BLOCK }
    const requestId = Effect.runSync(
      commit.coordinator.snapshot(GAMEPLAY_CROPS_OWNER_ID, CropSnapshotSchema).pipe(Effect.flatMap(({ state }) => {
        const crop = state.crops.find((candidate) => cropLocationKey(candidate) === cropLocationKey(location))
        if (crop === undefined || !isMatureCrop(crop)) return Effect.succeed(undefined)
        return Effect.sync(() => {
          setNextItemUseRequestId(getNextItemUseRequestId() + 1)
          return `item-use-${String(getNextItemUseRequestId())}`
        }).pipe(Effect.tap((id) => requestPotatoHarvest(gameplayState, id, QA_FARM_CROP_BLOCK, Math.random())))
      })),
    )
    if (requestId === undefined) return gameplaySnapshot()
    pendingItemUses.set(requestId, {
      kind: 'harvest',
      dimension,
      position: QA_FARM_CROP_BLOCK,
    })
    markSessionDirty()
    return gameplaySnapshot()
  }

  const seedEnvironmentalContactEncounter = (
    kind: 'cactus' | 'duplicateLava' | 'lethalMixed',
  ) => {
    respawnAtInitialSpawn()
    const dimension = Effect.runSync(playerApi.dimension)
    const encounterPose =
      kind === 'cactus' ? QA_CACTUS_APPROACH_POSE : QA_ENVIRONMENT_OVERLAP_POSE
    Effect.runSync(restorePlayer(encounterPose, dimension))
    Effect.runSync(
      streamAround(
        getCurrentChunkContext(),
        encounterPose.feetPosition.x,
        encounterPose.feetPosition.z,
      ),
    )
    const stone = blockIdOf('stone')
    const air = blockIdOf('air')
    for (const position of QA_ENVIRONMENT_FLOOR_CELLS) {
      Effect.runSync(currentChunkStore.setBlock(position, stone))
    }
    for (const position of QA_ENVIRONMENT_CONTACT_CELLS) {
      Effect.runSync(currentChunkStore.setBlock(position, air))
      Effect.runSync(currentChunkStore.setBlock(blockPosition(position.x, position.y + 1, position.z), air))
    }

    if (kind === 'cactus') {
      Effect.runSync(
        currentChunkStore.setBlock(QA_ENVIRONMENT_CONTACT_CELLS[1], blockIdOf('cactus')),
      )
    } else if (kind === 'duplicateLava') {
      for (const position of QA_ENVIRONMENT_CONTACT_CELLS) {
        Effect.runSync(currentChunkStore.setBlock(position, blockIdOf('lava')))
      }
    } else {
      Effect.runSync(
        currentChunkStore.setBlock(QA_ENVIRONMENT_CONTACT_CELLS[0], blockIdOf('lava')),
      )
      Effect.runSync(
        currentChunkStore.setBlock(QA_ENVIRONMENT_CONTACT_CELLS[1], blockIdOf('cactus')),
      )
      applyPlayerDamage({ amount: 16, cause: 'generic' })
    }

    resetSimState(true)
    markSessionDirty()
    renderPlayerUi()
    return gameplaySnapshot()
  }

  const seedFallEncounter = (kind: keyof typeof QA_FALL_START_Y) => {
    respawnAtInitialSpawn()
    const dimension = Effect.runSync(playerApi.dimension)
    Effect.runSync(
      streamAround(getCurrentChunkContext(), QA_FALL_CENTER.x + 0.5, QA_FALL_CENTER.z + 0.5),
    )
    const stone = blockIdOf('stone')
    const air = blockIdOf('air')
    for (let xOffset = -1; xOffset <= 1; xOffset += 1) {
      for (let zOffset = -1; zOffset <= 1; zOffset += 1) {
        const x = QA_FALL_CENTER.x + xOffset
        const z = QA_FALL_CENTER.z + zOffset
        Effect.runSync(currentChunkStore.setBlock(blockPosition(x, QA_FALL_FLOOR_Y, z), stone))
        for (let y = QA_FALL_FLOOR_Y + 1; y <= QA_FALL_START_Y.lethal + 2; y += 1) {
          Effect.runSync(currentChunkStore.setBlock(blockPosition(x, y, z), air))
        }
      }
    }
    Effect.runSync(restorePlayer({
      feetPosition: {
        x: QA_FALL_CENTER.x + 0.5,
        y: QA_FALL_START_Y[kind],
        z: QA_FALL_CENTER.z + 0.5,
      },
      yawRadians: 0,
      pitchRadians: 0,
    }, dimension))
    resetSimState(true)
    markSessionDirty()
    return gameplaySnapshot()
  }

  const seedPortalEncounter = () => {
    respawnAtInitialSpawn()
    Effect.runSync(restorePlayer(QA_PORTAL_POSE, 'overworld'))
    alignActiveDimension('overworld')
    resetSimState(true)
    Effect.runSync(materializePortal('overworld', QA_PORTAL_LAYOUT))
    registerPortal({ dimension: 'overworld', position: QA_PORTAL_ANCHOR })
    Effect.runSync(
      streamAround(
        getCurrentChunkContext(),
        QA_PORTAL_POSE.feetPosition.x,
        QA_PORTAL_POSE.feetPosition.z,
      ),
    )
    markSessionDirty()
    return gameplaySnapshot()
  }

  // Deterministic core for planSafePortalLanding: a QA harness that
  // reproduces "the Nether side of the crossing is solid rock" on demand
  // rather than hoping a live trial happens to land there. Leaving the
  // Nether side undiscovered would let stepPortalTravel plan a FRESH portal
  // at the scaled destination, and building that portal's own frame already
  // guarantees footing underneath it — safe by construction, which is
  // exactly the case that does NOT exercise this defect. Registering the
  // Nether destination up front makes resolveNetherTravel REUSE it instead,
  // so no frame gets built and the arrival lands on whatever this fixture
  // put there. The one cell of the destination keeps its portal block: the
  // host takes a portal that has gone out off the ledger and builds another.
  //
  // The fill is the SINGLE COLUMN planSafePortalLanding checks — same
  // x/z as the destination, nothing either side of it — because a wider
  // footprint check was tried and measured wrong: `e2e/persistence.e2e.ts`'s
  // portal round trip already exercises a REAL freshly built portal, whose
  // frame stands one block outside its own interior by construction, and a
  // footprint sized for open terrain reaches into that frame and reads a
  // perfectly good landing as obstructed. Two zones in the one column, not
  // one:
  //
  //   ABOVE the destination cell: solid through the whole vertical search
  //   band. This both embeds the body (satisfying planSafePortalLanding's
  //   own "is the body's own space clear" test the way real solid terrain
  //   would) and blocks every candidate the search would try ABOVE the
  //   destination.
  //   BELOW the destination: air through the same band, so there is no
  //   accidental floor for the search — or for unmodified moveTo — to
  //   rest on by coincidence. This is what makes the fixture discriminate:
  //   an EARLIER version of it also filled below solid, which let a body
  //   read "resting" the instant it arrived (mc-physics's `isSupported` is a
  //   pure position check, not a step-crossing one) whether or not the
  //   correction ran, so the assertion below would have passed unfixed too.
  //
  // With both zones exhausted, the search must fall back to carving a
  // landing at the arithmetic destination itself — the one outcome this
  // fixture can pin exactly — while an unfixed arrival is left embedded
  // with open air below it, which mc-physics's resolver (component-tested
  // separately) does not push a body out of on its own.
  const seedPortalArrivalIntoSolidGround = () => Effect.gen(function* () {
    respawnAtInitialSpawn()
    Effect.runSync(restorePlayer(QA_PORTAL_POSE, 'overworld'))
    alignActiveDimension('overworld')
    resetSimState(true)
    Effect.runSync(materializePortal('overworld', QA_PORTAL_LAYOUT))
    registerPortal({ dimension: 'overworld', position: QA_PORTAL_ANCHOR })

    const netherDestination = overworldToNether(QA_PORTAL_ANCHOR)
    registerPortal({ dimension: 'nether', position: netherDestination })
    const netherContext = getOrCreateDimensionChunkContext('nether')
    Effect.runSync(streamAround(netherContext, netherDestination.x, netherDestination.z))
    const baseY: number = netherDestination.y
    const minY = baseY - portalLandingSearchBlocks - 2
    const maxY = baseY + portalLandingSearchBlocks + 2
    for (let y = minY; y < baseY; y += 1) {
      Effect.runSync(netherContext.chunkStore.setBlock(blockPosition(netherDestination.x, y, netherDestination.z), blockIdOf('air')))
    }
    for (let y = baseY; y <= maxY; y += 1) {
      Effect.runSync(netherContext.chunkStore.setBlock(blockPosition(netherDestination.x, y, netherDestination.z), blockIdOf('stone')))
    }
    yield* netherContext.chunkStore.setBlock(netherDestination, NETHER_PORTAL_BLOCK_ID)

    Effect.runSync(
      streamAround(
        getCurrentChunkContext(),
        QA_PORTAL_POSE.feetPosition.x,
        QA_PORTAL_POSE.feetPosition.z,
      ),
    )
    markSessionDirty()
    return gameplaySnapshot()
  })

  const seedPortalIgnitionEncounter = () => {
    respawnAtInitialSpawn()
    Effect.runSync(restorePlayer(QA_IGNITION_POSE, 'overworld'))
    alignActiveDimension('overworld')
    resetSimState(true)
    // See QA_IGNITION_FLOOR_BLOCK's other call sites in this file: fixtures
    // that restore the player to QA_IGNITION_POSE without it leave the
    // player free-falling for the whole encounter.
    Effect.runSync(currentChunkStore.setBlock(QA_IGNITION_FLOOR_BLOCK, blockIdOf('stone')))
    Effect.runSync(world.inventory.reset)
    Effect.runSync(world.inventory.add('flint_and_steel', 1))
    portalStates.delete(portalKeyOf({
      dimension: 'overworld',
      position: QA_IGNITION_PORTAL_LAYOUT.interior[0] ?? QA_IGNITION_HIT_BLOCK,
    }))
    Effect.runSync(syncPortalCandidatesFor('overworld'))
    Effect.runSync(currentChunkStore.setBlock(QA_IGNITION_HIT_BLOCK, blockIdOf('stone')))
    for (const position of QA_IGNITION_PORTAL_LAYOUT.frame) {
      Effect.runSync(currentChunkStore.setBlock(position, OBSIDIAN_BLOCK_ID))
    }
    for (const position of QA_IGNITION_PORTAL_LAYOUT.interior) {
      Effect.runSync(currentChunkStore.setBlock(position, blockIdOf('air')))
    }
    setSelectedHotbarIndex(0)
    setInventoryFocus({ kind: 'slot', region: 'hotbar', index: getSelectedHotbarIndex() })
    inventoryInteraction.reset()
    pendingItemUses.clear()
    setLastObservedItemUse(undefined)
    markSessionDirty()
    renderPlayerUi()
    return gameplaySnapshot()
  }

  // A survival journey crafts for minutes with the inventory open, where the
  // player cannot fight. The refuge is out of reach of every ground mob: melee
  // and blasts measure distance in three dimensions, pursuit keeps a mob's own
  // height, and ranged attacks see at most 64 blocks.
  let craftingRefugeReturnPose: QaPose | undefined
  const enterCraftingRefuge = () => Effect.gen(function* () {
    const pose = yield* playerApi.pose
    craftingRefugeReturnPose = pose
    const x = Math.floor(pose.feetPosition.x)
    const z = Math.floor(pose.feetPosition.z)
    for (let dx = -1; dx <= 1; dx += 1) {
      for (let dz = -1; dz <= 1; dz += 1) {
        yield* currentChunkStore.setBlock(blockPosition(x + dx, CRAFTING_REFUGE_FLOOR_Y, z + dz), blockIdOf('stone'))
      }
    }
    yield* restorePlayer({
      ...pose,
      feetPosition: { x: x + 0.5, y: CRAFTING_REFUGE_FLOOR_Y + 1, z: z + 0.5 },
    }, yield* playerApi.dimension)
    resetSimState(true)
    markSessionDirty()
    return gameplaySnapshot()
  })

  const leaveCraftingRefuge = () => Effect.gen(function* () {
    const pose = craftingRefugeReturnPose
    if (pose === undefined) return yield* Effect.die(new Error('not in the crafting refuge'))
    craftingRefugeReturnPose = undefined
    // Mobs that walked under the refuge would otherwise be waiting at the return point.
    const { entities } = yield* world.entities.snapshot
    for (const entityId of qaNaturalHostileDespawnIds(entities, pose.feetPosition)) {
      yield* world.entities.despawn(entityId)
    }
    yield* restorePlayer(pose, yield* playerApi.dimension)
    resetSimState(true)
    markSessionDirty()
    return gameplaySnapshot()
  })

  const qaArrivalPose = makeQaArrivalPose<Effect.Success<typeof playerApi.pose>>()
  const enterQaDimension = (dimension: Dimension) => {
    const departure = gameplaySnapshot()
    const pose = qaArrivalPose(departure.dimension, dimension, Effect.runSync(playerApi.pose))
    Effect.runSync(restorePlayer(pose, dimension))
    alignActiveDimension(dimension)
    resetSimState(true)
    Effect.runSync(
      streamAround(getCurrentChunkContext(), pose.feetPosition.x, pose.feetPosition.z),
    )
    markSessionDirty()
    return gameplaySnapshot()
  }

  const seedBedExplosionEncounter = () => {
    respawnAtInitialSpawn()
    Effect.runSync(restorePlayer(QA_IGNITION_POSE, 'nether'))
    alignActiveDimension('nether')
    resetSimState(true)
    Effect.runSync(
      streamAround(
        getCurrentChunkContext(),
        QA_IGNITION_POSE.feetPosition.x,
        QA_IGNITION_POSE.feetPosition.z,
      ),
    )
    Effect.runSync(world.inventory.reset)
    // The player spawns at QA_IGNITION_POSE, which sibling QA_IGNITION_POSE
    // fixtures (e.g. seedZombiePursuitEncounter) pin to solid ground with
    // QA_IGNITION_FLOOR_BLOCK — this fixture omitted it, so the player fell
    // through unset Nether terrain onto whatever natural surface was below,
    // shifting eye height enough to move the bed outside
    // targetedRightClickRoute's raycast before the QA click landed.
    Effect.runSync(currentChunkStore.setBlock(QA_IGNITION_FLOOR_BLOCK, blockIdOf('stone')))
    Effect.runSync(currentChunkStore.setBlock(blockPosition(8, 65, 10), blockIdOf('air')))
    Effect.runSync(currentChunkStore.setBlock(blockPosition(8, 66, 10), blockIdOf('air')))
    Effect.runSync(currentChunkStore.setBlock(QA_IGNITION_CELL, blockIdOf('air')))
    Effect.runSync(currentChunkStore.setBlock(QA_IGNITION_HIT_BLOCK, blockIdOf('bed')))
    Effect.runSync(currentChunkStore.setBlock(
      blockPosition(QA_IGNITION_HIT_BLOCK.x, QA_IGNITION_HIT_BLOCK.y - 1, QA_IGNITION_HIT_BLOCK.z),
      blockIdOf('stone'),
    ))
    document.body.removeAttribute('data-bed-explosion-request')
    document.body.removeAttribute('data-sleep-result')
    markSessionDirty()
    renderPlayerUi()
    return gameplaySnapshot()
  }

  const seedBowProjectileEncounter = () => {
    respawnAtInitialSpawn()
    Effect.runSync(restorePlayer(QA_IGNITION_POSE, 'overworld'))
    alignActiveDimension('overworld')
    resetSimState(true)
    Effect.runSync(
      streamAround(
        getCurrentChunkContext(),
        QA_IGNITION_POSE.feetPosition.x,
        QA_IGNITION_POSE.feetPosition.z,
      ),
    )
    // See QA_IGNITION_FLOOR_BLOCK's other call sites in this file: fixtures
    // that restore the player to QA_IGNITION_POSE without it leave the
    // player free-falling for the whole encounter.
    Effect.runSync(currentChunkStore.setBlock(QA_IGNITION_FLOOR_BLOCK, blockIdOf('stone')))
    Effect.runSync(world.inventory.reset)
    Effect.runSync(world.inventory.add('bow', 1))
    Effect.runSync(world.inventory.add('arrow', 8))
    for (let x = 6; x <= 10; x += 1) {
      for (let y = 62; y <= 69; y += 1) {
        Effect.runSync(currentChunkStore.setBlock(blockPosition(x, y, 2), blockIdOf('stone')))
      }
    }
    setSelectedHotbarIndex(0)
    setInventoryFocus({ kind: 'slot', region: 'hotbar', index: getSelectedHotbarIndex() })
    inventoryInteraction.reset()
    markSessionDirty()
    renderPlayerUi()
    return gameplaySnapshot()
  }

  const seedVillageTradingEncounter = () => {
    // Walk whole village siting regions, nearest ring first. A per-chunk probe re-runs the
    // siting of every region the chunk overlaps, so scanning chunk by chunk out to the first
    // village (about 930 blocks from the origin for `WORLD_SEED`) blocked the frame boundary
    // for minutes. The search bound is the old 256 chunks, expressed in regions.
    const seed = NoiseSeed(getActiveSeed())
    const sampleTerrain = (x: BlockAxis, z: BlockAxis) => {
      const { biome, surfaceY } = terrainColumnAt(seed, x, z, DEFAULT_TERRAIN_LEVELS)
      return {
        biome,
        surfaceY,
        seaLevel: BlockAxis(DEFAULT_TERRAIN_LEVELS.seaLevel),
      }
    }
    const searchRadiusRegions = Math.ceil((256 * 16) / VILLAGE_REGION_SIZE)
    let villager: PersistedVillager | undefined
    for (let radius = 0; radius <= searchRadiusRegions && villager === undefined; radius += 1) {
      for (let regionX = -radius; regionX <= radius && villager === undefined; regionX += 1) {
        for (let regionZ = -radius; regionZ <= radius && villager === undefined; regionZ += 1) {
          if (Math.max(Math.abs(regionX), Math.abs(regionZ)) !== radius) continue
          // Loop coordinates are integer regions and the active session seed is validated at startup.
          const site = Result.getOrThrow(villageSiteForRegion(seed, regionX, regionZ, sampleTerrain))
          if (Option.isNone(site)) continue
          const spawn = villageVillagerSpawnsForSite(seed, site.value, sampleTerrain)[0]
          if (spawn === undefined) continue
          Effect.runSync(streamAround(getCurrentChunkContext(), spawn.x, spawn.z))
          villager = villagerResidents.get(spawn.id)
        }
      }
    }
    if (villager === undefined) throw new Error('no village villager found near the QA origin')
    Effect.runSync(restorePlayer({
      feetPosition: {
        x: villager.feetPosition.x + 1.5,
        y: villager.feetPosition.y,
        z: villager.feetPosition.z,
      },
      yawRadians: Math.PI / 2,
      pitchRadians: 0,
    }, 'overworld'))
    alignActiveDimension('overworld')
    resetSimState(true)
    Effect.runSync(world.inventory.reset)
    setTradeOpen(false)
    markSessionDirty()
    renderPlayerUi()
    return gameplaySnapshot()
  }

  const observeChunksAroundPlayer = () => Effect.gen(function* () {
    const { feetPosition } = yield* world.player.pose
    return yield* observeLoadedChunks(currentChunkStore, feetPosition)
  })

  // Stands the player above the surface (or the sea) of an overworld column and streams its chunks.
  const travelTo = (
    x: number,
    z: number,
    pose?: { readonly y: number; readonly yawRadians: number; readonly pitchRadians: number },
  ) => Effect.gen(function* () {
    yield* streamAround(getCurrentChunkContext(), x, z)
    const surfaceY = surfaceHeightAt(NoiseSeed(getActiveSeed()), BlockAxis(x), BlockAxis(z))
    yield* restorePlayer({
      feetPosition: { x: x + 0.5, y: pose?.y ?? Math.max(surfaceY, DEFAULT_TERRAIN_LEVELS.seaLevel) + 2, z: z + 0.5 },
      yawRadians: pose?.yawRadians ?? 0,
      pitchRadians: pose?.pitchRadians ?? 0,
    }, 'overworld')
    alignActiveDimension('overworld')
    resetSimState(true)
    markSessionDirty()
    return null
  })

  const seedBrewingEncounter = () => {
    respawnAtInitialSpawn()
    Effect.runSync(restorePlayer(QA_IGNITION_POSE, 'overworld'))
    alignActiveDimension('overworld')
    resetSimState(true)
    Effect.runSync(
      streamAround(
        getCurrentChunkContext(),
        QA_IGNITION_POSE.feetPosition.x,
        QA_IGNITION_POSE.feetPosition.z,
      ),
    )
    Effect.runSync(currentChunkStore.setBlock(QA_IGNITION_HIT_BLOCK, blockIdOf('brewing_stand')))
    Effect.runSync(currentChunkStore.setBlock(QA_IGNITION_CELL, blockIdOf('air')))
    Effect.runSync(currentChunkStore.setBlock(QA_IGNITION_SUPPORT_BLOCK, blockIdOf('stone')))
    // The player spawns at QA_IGNITION_POSE, which sibling fixtures pin to
    // solid ground with QA_IGNITION_FLOOR_BLOCK — this fixture omitted it, so
    // the player fell through unset terrain for the whole encounter, shifting
    // eye height enough that a right-click on the brewing stand could miss
    // its raycast (same bug class already fixed once for other
    // QA_IGNITION_FLOOR_BLOCK fixtures in this file).
    Effect.runSync(currentChunkStore.setBlock(QA_IGNITION_FLOOR_BLOCK, blockIdOf('stone')))
    Effect.runSync(world.inventory.reset)
    Effect.runSync(world.inventory.add('blaze_powder', 2))
    Effect.runSync(world.inventory.add('water_bottle', 1))
    Effect.runSync(world.inventory.add('nether_wart', 1))
    Effect.runSync(world.inventory.add('spider_eye', 1))
    setSelectedHotbarIndex(0)
    setInventoryFocus({ kind: 'slot', region: 'hotbar', index: getSelectedHotbarIndex() })
    inventoryInteraction.reset()
    Effect.runSync(brewingService.reset.pipe(Effect.provideService(WorldCommitCoordinator, commit.coordinator)))
    Effect.runSync(restoreStatusEffects(gameplayState, emptyStatusEffectState(), commit))
    setBrewingOpen(false)
    markSessionDirty()
    renderPlayerUi()
    return gameplaySnapshot()
  }

  const seedItemUpgradeEncounter = () => Effect.gen(function* () {
    respawnAtInitialSpawn()
    Effect.runSync(restorePlayer(QA_IGNITION_POSE, 'overworld'))
    alignActiveDimension('overworld')
    resetSimState(true)
    Effect.runSync(
      streamAround(
        getCurrentChunkContext(),
        QA_IGNITION_POSE.feetPosition.x,
        QA_IGNITION_POSE.feetPosition.z,
      ),
    )
    Effect.runSync(currentChunkStore.setBlock(
      QA_IGNITION_HIT_BLOCK,
      blockIdOf('enchanting_table'),
    ))
    Effect.runSync(currentChunkStore.setBlock(QA_IGNITION_CELL, blockIdOf('air')))
    Effect.runSync(currentChunkStore.setBlock(QA_IGNITION_SUPPORT_BLOCK, blockIdOf('stone')))
    // See QA_IGNITION_FLOOR_BLOCK's other call sites in this file: fixtures
    // that restore the player to QA_IGNITION_POSE without it leave the
    // player free-falling for the whole encounter.
    Effect.runSync(currentChunkStore.setBlock(QA_IGNITION_FLOOR_BLOCK, blockIdOf('stone')))
    Effect.runSync(world.inventory.reset)
    Effect.runSync(world.inventory.add('diamond_pickaxe', 1))
    Effect.runSync(world.inventory.add('lapis_lazuli', 3))
    yield* world.inventory.add('diamond', 1)
    const storage = Effect.runSync(world.inventory.storageSnapshot)
    const durability = [...storage.inventoryDurability]
    const pickaxeDurability = durability[0]
    if (pickaxeDurability === null || pickaxeDurability === undefined) {
      throw new Error('seeded diamond pickaxe has no durability')
    }
    durability[0] = { current: pickaxeDurability.max - Math.floor(pickaxeDurability.max / 4), max: pickaxeDurability.max }
    Effect.runSync(world.inventory.restoreStorage({ ...storage, inventoryDurability: durability }))
    for (const key of [...customNames.keys()]) {
      if (/^\d+$/.test(key)) deleteItemMetadata(key)
    }
    setEnchantmentSeed(0)
    const vitals = Effect.runSync(world.vitals.snapshot)
    Effect.runSync(world.vitals.restore(addVitalsExperience(
      vitals,
      ExperienceDelta(totalExperienceAtLevel(ExperienceLevel(30)) - vitals.totalExperience),
    )))
    setSelectedHotbarIndex(0)
    setInventoryFocus({ kind: 'slot', region: 'hotbar', index: getSelectedHotbarIndex() })
    inventoryInteraction.reset()
    setInventoryOpen(false)
    markSessionDirty()
    renderPlayerUi()
    return gameplaySnapshot()
  })

  const switchItemUpgradeStationToAnvil = () => {
    Effect.runSync(restorePlayer(QA_IGNITION_POSE, 'overworld'))
    alignActiveDimension('overworld')
    resetSimState(true)
    Effect.runSync(
      streamAround(
        getCurrentChunkContext(),
        QA_IGNITION_POSE.feetPosition.x,
        QA_IGNITION_POSE.feetPosition.z,
      ),
    )
    // See QA_IGNITION_FLOOR_BLOCK's other call sites in this file: fixtures
    // that restore the player to QA_IGNITION_POSE without it leave the
    // player free-falling for the whole encounter.
    Effect.runSync(currentChunkStore.setBlock(QA_IGNITION_FLOOR_BLOCK, blockIdOf('stone')))
    Effect.runSync(currentChunkStore.setBlock(QA_IGNITION_HIT_BLOCK, blockIdOf('anvil')))
    setInventoryOpen(false)
    markSessionDirty()
    renderPlayerUi()
    return gameplaySnapshot()
  }

  /** `centre` is on the vertical axis of the target, at its lowest point. An entity's feetPosition is already there. */
  const poseFacing = (centre: SessionPosition, distance: number): QaPose => ({
    feetPosition: {
      x: centre.x,
      y: centre.y + 0.5 - EYE_LEVEL_OFFSET,
      z: centre.z + distance,
    },
    yawRadians: 0,
    pitchRadians: 0,
  })
  const centreOfColumn = (cell: SessionPosition): SessionPosition => ({ x: cell.x + 0.5, y: cell.y, z: cell.z + 0.5 })
  const poseLookingAt = (cell: SessionPosition, distance: number): QaPose => poseFacing(centreOfColumn(cell), distance)

  // poseLookingAt centers the eye on the target's own middle, which for a
  // ground-level target drops the feet below the target's surface with
  // nothing guaranteed solid underneath — fine for a block the fixture
  // already terraformed (an end portal frame), but not for a
  // live entity's feetPosition. spawnFullHealthHostile and
  // targetNearestHostile both reposition the player next to a mob, so both
  // go through here instead of calling restorePlayer(poseLookingAt(...))
  // directly, and both get the same floor.
  //
  // Two things measured live rule out "just place a block under the
  // computed feet and let gravity settle it":
  //
  // 1. feet.y is never block-aligned (it's target.y + 0.5 -
  //    EYE_LEVEL_OFFSET, always ~0.88 below whatever integer y the target
  //    sits at), and mc-physics's collision here only resolves a boundary
  //    the player's AABB crosses DURING a step — an AABB that starts the
  //    frame already overlapping solid ground (teleported there, not
  //    swept there) never triggers it and free-falls straight through,
  //    confirmed by placing a block exactly at floor(feet.y) in an
  //    otherwise-empty shaft and watching the player fall through it onto
  //    the real floor two blocks further down regardless.
  // 2. Leaving a real gap above a floor for gravity to close DOES resolve
  //    correctly (measured landing exactly on the placed floor's top
  //    face), but takes ~500-600ms real time to fall the ~0.88 blocks —
  //    longer than the reach cylinder's own ~0.348-block tolerance, so the
  //    player still spends the first half-second outside melee/bow range,
  //    reproducing the reported symptom instead of fixing it.
  //
  // So the fix places the player already resting flush on a block boundary
  // — zero gap, zero overlap, no physics settling required — rather than
  // trying to preserve poseLookingAt's exact fractional y. That moves the
  // eye point by less than one block from the "ideal" aim math, which is
  // still well inside reach=3, and unlike either alternative above it holds
  // from frame zero.
  //
  // A single column is not enough either: a mob walks, so the pose taken from
  // it can land on a block boundary. The player's AABB extends PLAYER_HALF_WIDTH either
  // side of that point, so a boundary-aligned spawn straddles two columns
  // per axis — up to four — and filling only the one under the coordinate
  // leaves the other corners of the footprint over open air. Filling every
  // column the AABB's footprint can touch is the only way to guarantee
  // support regardless of where the fraction lands.
  //
  // The floor alone is not enough either: it is placed at a height derived
  // from the TARGET's y, but the player lands `distance` blocks away
  // horizontally, and real terrain is not flat — measured with
  // targetNearestHostile chasing a blaze across natural ground where the
  // floor this places is correct but the real surface a few blocks over
  // sits a block or two higher, embedding the player's own eye in solid
  // ground and making every attack resolve as a block hit at distance ~0
  // (mx-gameplay's own bow-shot.js: "A PLAYER WHOSE EYE IS INSIDE A
  // BLOCKING CELL CANNOT FIRE AT ALL"). Clearing the body-height column
  // above the floor — the same shape seedMeleeDropEncounter clears for its
  // own line-of-sight, just centered on the player's own footprint instead
  // of a fixed line to the target — removes whatever natural terrain might
  // otherwise be standing there regardless of its height.
  const restoreLookingAt = (
    centre: SessionPosition,
    distance: number,
    dimension: Dimension,
  ) => {
    const rawPose = poseFacing(centre, distance)
    // Rounding DOWN to the nearest block boundary costs the whole fractional
    // part (~0.88 of a block, itself already past the 0.348 reach-cylinder
    // tolerance — as bad as the original bug). Rounding UP costs only
    // 1 - 0.88 = ~0.12, comfortably inside tolerance, so the floor goes at
    // floor(feet.y) and the player rests on ITS top face rather than one
    // level below it.
    const floorY = Math.floor(rawPose.feetPosition.y)
    const pose = {
      ...rawPose,
      feetPosition: { ...rawPose.feetPosition, y: floorY + 1 },
    }
    for (
      let x = Math.floor(pose.feetPosition.x - PLAYER_HALF_WIDTH);
      x <= Math.floor(pose.feetPosition.x + PLAYER_HALF_WIDTH);
      x += 1
    ) {
      for (
        let z = Math.floor(centre.z);
        z <= Math.floor(pose.feetPosition.z + PLAYER_HALF_WIDTH);
        z += 1
      ) {
        Effect.runSync(currentChunkStore.setBlock(blockPosition(x, floorY, z), blockIdOf('stone')))
        // PLAYER_HALF_HEIGHT * 2 = 1.8 blocks tall, spanning at most two
        // integer cells above the feet; the eye (feet.y + EYE_LEVEL_OFFSET)
        // falls inside that same span, so two cleared cells cover both body
        // and sightline.
        Effect.runSync(currentChunkStore.setBlock(blockPosition(x, floorY + 1, z), blockIdOf('air')))
        Effect.runSync(currentChunkStore.setBlock(blockPosition(x, floorY + 2, z), blockIdOf('air')))
      }
    }
    Effect.runSync(restorePlayer(pose, dimension))
  }

  const seedFishingEncounter = () => {
    respawnAtInitialSpawn()
    const water = { x: QA_IGNITION_HIT_BLOCK.x, y: QA_IGNITION_HIT_BLOCK.y, z: QA_IGNITION_HIT_BLOCK.z }
    Effect.runSync(streamAround(getCurrentChunkContext(), water.x, water.z))
    restoreLookingAt(centreOfColumn(water), 3, 'overworld')
    for (let x = water.x - 2; x <= water.x + 2; x += 1) {
      for (let z = water.z - 2; z <= water.z + 2; z += 1) {
        Effect.runSync(currentChunkStore.setBlock(blockPosition(x, water.y, z), blockIdOf('water')))
        Effect.runSync(currentChunkStore.setBlock(blockPosition(x, water.y + 1, z), blockIdOf('air')))
      }
    }
    alignActiveDimension('overworld')
    resetSimState(true)
    Effect.runSync(world.inventory.reset)
    Effect.runSync(world.inventory.add('fishing_rod', 1))
    setSelectedHotbarIndex(0)
    setInventoryFocus({ kind: 'slot', region: 'hotbar', index: getSelectedHotbarIndex() })
    inventoryInteraction.reset()
    setFishingSession(undefined)
    setFishingWater(undefined)
    setFishingResult('idle')
    markSessionDirty()
    renderPlayerUi()
    return gameplaySnapshot()
  }

  const seedSubmergedSwimmingEncounter = () => {
    respawnAtInitialSpawn()
    const pool = {
      x: QA_IGNITION_HIT_BLOCK.x,
      y: QA_IGNITION_HIT_BLOCK.y,
      z: QA_IGNITION_HIT_BLOCK.z,
    }
    Effect.runSync(streamAround(getCurrentChunkContext(), pool.x, pool.z))
    for (let x = pool.x - 2; x <= pool.x + 2; x += 1) {
      for (let z = pool.z - 2; z <= pool.z + 2; z += 1) {
        Effect.runSync(currentChunkStore.setBlock(blockPosition(x, pool.y - 1, z), blockIdOf('stone')))
        Effect.runSync(currentChunkStore.setBlock(blockPosition(x, pool.y, z), blockIdOf('water')))
        for (let y = pool.y + 1; y <= pool.y + 12; y += 1) {
          Effect.runSync(currentChunkStore.setBlock(blockPosition(x, y, z), blockIdOf('water')))
        }
        Effect.runSync(currentChunkStore.setBlock(blockPosition(x, pool.y + 13, z), blockIdOf('air')))
      }
    }
    for (let y = pool.y - 1; y <= pool.y + 13; y += 1) {
      Effect.runSync(currentChunkStore.setBlock(blockPosition(pool.x + 3, y, pool.z), blockIdOf(
        y === pool.y - 1 ? 'stone' : 'air',
      )))
    }
    Effect.runSync(restorePlayer({
      feetPosition: { x: pool.x + 0.5, y: pool.y + 0.05, z: pool.z + 0.5 },
      yawRadians: 0,
      pitchRadians: 0,
    }, 'overworld'))
    alignActiveDimension('overworld')
    resetSimState(true)
    setSwimmingState({
      ...initialPlayerSwimmingRuntimeState(),
      oxygenSecs: 0.05,
      drowningElapsedSecs: 0.95,
    })
    markSessionDirty()
    renderPlayerUi()
    return gameplaySnapshot()
  }

  const leaveSubmergedSwimmingEncounter = () => {
    const pool = QA_IGNITION_HIT_BLOCK
    Effect.runSync(restorePlayer({
      feetPosition: { x: pool.x + 3.5, y: pool.y + 0.05, z: pool.z + 0.5 },
      yawRadians: 0,
      pitchRadians: 0,
    }, 'overworld'))
    resetSimState(true)
    return gameplaySnapshot()
  }

  const seedEndEyeCrafting = () => {
    respawnAtInitialSpawn()
    Effect.runSync(world.inventory.reset)
    Effect.runSync(world.inventory.add('ender_pearl', 1))
    Effect.runSync(world.inventory.add('blaze_powder', 1))
    inventoryInteraction.reset()
    setSelectedHotbarIndex(0)
    setInventoryFocus({ kind: 'slot', region: 'hotbar', index: getSelectedHotbarIndex() })
    markSessionDirty()
    renderPlayerUi()
    return gameplaySnapshot()
  }

  const seedEndPortalFinalFrame = () => {
    respawnAtInitialSpawn()
    const currentPose = Effect.runSync(playerApi.pose)
    const site = nearestStrongholdSite(NoiseSeed(getActiveSeed()), BlockAxis(Math.floor(currentPose.feetPosition.x)), BlockAxis(Math.floor(currentPose.feetPosition.z)))
    if (Option.isNone(site)) throw new Error('no stronghold found near the QA player')
    const center = endPortalCenterForStronghold(site.value)
    const finalOffset = END_PORTAL_FRAME_OFFSETS[0]
    if (finalOffset === undefined) throw new Error('End portal frame layout is empty')
    Effect.runSync(streamAround(getCurrentChunkContext(), center.x, center.z))
    endPortalFrames.clear()
    setEndPortalComplete(false)
    for (const offset of END_PORTAL_FRAME_OFFSETS) {
      const position = blockPosition(center.x + offset.dx, center.y, center.z + offset.dz)
      const isFinal = offset === finalOffset
      Effect.runSync(currentChunkStore.setBlock(
        position,
        isFinal ? END_PORTAL_BLOCK.FRAME_EMPTY : END_PORTAL_BLOCK.FRAME_FILLED,
      ))
      if (!isFinal) {
        endPortalFrames.set(endPortalFrameKey(position), {
          position,
          facing: offset.facing,
          eye: true,
        })
      }
    }
    const finalPosition = {
      x: center.x + finalOffset.dx,
      y: center.y,
      z: center.z + finalOffset.dz,
    }
    Effect.runSync(restorePlayer(poseLookingAt(finalPosition, 3), 'overworld'))
    alignActiveDimension('overworld')
    resetSimState(true)
    Effect.runSync(world.inventory.reset)
    Effect.runSync(world.inventory.add('eye_of_ender', 1))
    setSelectedHotbarIndex(0)
    setInventoryFocus({ kind: 'slot', region: 'hotbar', index: getSelectedHotbarIndex() })
    inventoryInteraction.reset()
    markSessionDirty()
    renderPlayerUi()
    return gameplaySnapshot()
  }

  const targetCompletedEndPortal = () => {
    const firstFrame = endPortalFrames.values().next()
    const frame: PersistedEndPortalFrameState | undefined = firstFrame.done ? undefined : firstFrame.value
    if (frame === undefined || !getEndPortalComplete()) throw new Error('End portal is not complete')
    const site = nearestStrongholdSite(NoiseSeed(getActiveSeed()), BlockAxis(frame.position.x), BlockAxis(frame.position.z))
    if (Option.isNone(site)) throw new Error('no stronghold found for the completed portal')
    const center = endPortalCenterForStronghold(site.value)
    Effect.runSync(restorePlayer({
      feetPosition: {
        x: center.x + 0.5,
        y: center.y + 3 - EYE_LEVEL_OFFSET,
        z: center.z + 0.5,
      },
      yawRadians: 0,
      pitchRadians: -Math.PI / 2 + 0.01,
    }, 'overworld'))
    resetSimState(true)
    markSessionDirty()
    return gameplaySnapshot()
  }

  const spawnFullHealthHostile = (kind: typeof ENDERMAN_KIND | typeof BLAZE_KIND, healthPoints: number) => Effect.gen(function* () {
    respawnAtInitialSpawn()
    // The respawn point is natural terrain that can bury the target or block the attack ray.
    yield* restorePlayer(QA_IGNITION_POSE, 'overworld')
    alignActiveDimension('overworld')
    for (let x = 6; x <= 10; x += 1) {
      for (let z = 5; z <= 11; z += 1) {
        yield* currentChunkStore.setBlock(blockPosition(x, QA_IGNITION_POSE.feetPosition.y - 1, z), blockIdOf('stone'))
      }
    }
    const inventory = Effect.runSync(world.inventory.snapshot)
    let swordSlot = inventory.slots.findIndex((slot) => slot?.item === 'diamond_sword')
    if (swordSlot < 0) {
      Effect.runSync(world.inventory.add('diamond_sword', 1))
      swordSlot = Effect.runSync(world.inventory.snapshot).slots.findIndex((slot) => slot?.item === 'diamond_sword')
    }
    if (swordSlot >= 0 && swordSlot < 9) setSelectedHotbarIndex(swordSlot)
    const pose = Effect.runSync(playerApi.pose)
    // Both fixture kinds go everywhere, plus every natural hostile inside the
    // spawn band: a leftover fixture mob would keep `targetNearestHostile`
    // aiming at it instead of the seeded one, and a natural creeper that
    // reaches the player would clear the drops this encounter produced. Natural
    // mobs still spawn afterwards, so later encounters face them again.
    for (const entityId of qaHostileEncounterDespawnIds(Effect.runSync(world.entities.snapshot).entities, pose.feetPosition)) {
      Effect.runSync(world.entities.despawn(entityId))
    }
    const target = {
      x: pose.feetPosition.x,
      y: pose.feetPosition.y,
      z: pose.feetPosition.z - 3,
    }
    Effect.runSync(world.entities.spawn({
      kind,
      feetPosition: qaPosition(target),
      healthPoints: EntityHealthPoints(healthPoints),
      behaviour: initialBehaviourOfKind(kind),
    }))
    restoreLookingAt(target, 2.5, Effect.runSync(playerApi.dimension))
    resetSimState(true)
    markSessionDirty()
    return gameplaySnapshot()
  })

  const targetNearestHostile = () => {
    const pose = Effect.runSync(playerApi.pose)
    const entities = Effect.runSync(world.entities.snapshot).entities
    const hostile = entities
      .filter((entity) => entity.kind === ENDERMAN_KIND || entity.kind === BLAZE_KIND)
      .sort((left, right) => {
        const distance = (position: typeof left.feetPosition) => Math.hypot(
          position.x - pose.feetPosition.x,
          position.y - pose.feetPosition.y,
          position.z - pose.feetPosition.z,
        )
        return distance(left.feetPosition) - distance(right.feetPosition)
      })[0]
    if (hostile === undefined) throw new Error('no hostile found')
    // This command teleports the player to the selected mob, so a natural
    // hostile already standing there would attack or explode during the settle
    // that follows. Clear the destination band; natural mobs still spawn
    // afterwards, so later calls still have a natural target.
    for (const entityId of qaNaturalHostileDespawnIds(entities, hostile.feetPosition)) {
      Effect.runSync(world.entities.despawn(entityId))
    }
    restoreLookingAt(hostile.feetPosition, 2.5, Effect.runSync(playerApi.dimension))
    resetSimState(true)
    return gameplaySnapshot()
  }

  const targetNearestDroppedItem = () => {
    const pose = Effect.runSync(playerApi.pose)
    const dropped = Effect.runSync(world.entities.snapshot).entities
      .filter((entity) => isDroppedItemBehaviour(entity.behaviour))
      .sort((left, right) => {
        const distance = (position: typeof left.feetPosition) => Math.hypot(
          position.x - pose.feetPosition.x,
          position.y - pose.feetPosition.y,
          position.z - pose.feetPosition.z,
        )
        return distance(left.feetPosition) - distance(right.feetPosition)
      })[0]
    if (dropped === undefined) throw new Error('no dropped item found')
    Effect.runSync(playerApi.moveTo(dropped.feetPosition))
    resetSimState(true)
    return gameplaySnapshot()
  }

  // The two phases run at separate frame boundaries so the frames between them
  // settle the restored pose before it is aimed.
  const targetNearestStrongholdFrame = async () => {
    const target = await lifecycle.atFrameBoundary(() => {
      const pose = Effect.runSync(playerApi.pose)
      const site = nearestStrongholdSite(NoiseSeed(getActiveSeed()), BlockAxis(Math.floor(pose.feetPosition.x)), BlockAxis(Math.floor(pose.feetPosition.z)))
      if (Option.isNone(site)) throw new Error('no stronghold found near the QA player')
      const center = endPortalCenterForStronghold(site.value)
      alignActiveDimension('overworld')
      Effect.runSync(streamAround(getCurrentChunkContext(), center.x, center.z))
      const targetOffset = END_PORTAL_FRAME_OFFSETS.find((offset) => {
        const position = blockPosition(center.x + offset.dx, center.y, center.z + offset.dz)
        const reading = Effect.runSync(currentChunkStore.getBlock(position))
        return reading._tag === 'Block' && reading.block === END_PORTAL_BLOCK.FRAME_EMPTY
      })
      if (targetOffset === undefined) throw new Error('no empty stronghold frame found')
      const target = { x: center.x + targetOffset.dx, y: center.y, z: center.z + targetOffset.dz }
      Effect.runSync(restorePlayer({
        feetPosition: { x: target.x + 0.5, y: target.y + 2, z: target.z + 0.5 },
        yawRadians: 0,
        pitchRadians: -Math.PI / 2 + 0.01,
      }, 'overworld'))
      resetSimState(true)
      return target
    })
    await new Promise<void>((resolve) => {
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
    })
    return lifecycle.atFrameBoundary(() => {
      const normalizedPose = Effect.runSync(playerApi.pose)
      const dx = target.x + 0.5 - normalizedPose.feetPosition.x
      const dy = target.y + 0.5 - (normalizedPose.feetPosition.y + EYE_LEVEL_OFFSET)
      const dz = target.z + 0.5 - normalizedPose.feetPosition.z
      const horizontalDistance = Math.hypot(dx, dz)
      resetSimState(false)
      Effect.runSync(restorePlayer({
        ...normalizedPose,
        yawRadians: Math.atan2(-dx, -dz),
        pitchRadians: Math.atan2(dy, horizontalDistance),
      }, 'overworld'))
      const aimedTarget = Effect.runSync(targetedBlock())
      if (aimedTarget?.block !== END_PORTAL_BLOCK.FRAME_EMPTY
        || aimedTarget.position.x !== target.x
        || aimedTarget.position.y !== target.y
        || aimedTarget.position.z !== target.z) {
        throw new Error(`failed to target empty stronghold frame: ${JSON.stringify(aimedTarget)}`)
      }
      return gameplaySnapshot()
    })
  }

  const targetEndDragon = () => {
    Effect.runSync(restorePlayer(poseLookingAt(endDragonPosition(), 5), 'end'))
    alignActiveDimension('end')
    resetSimState(true)
    return gameplaySnapshot()
  }

  const targetNearestEndCrystal = Effect.gen(function* () {
    const { feetPosition: from } = yield* playerApi.pose
    const nearest = (yield* standingEndCrystals(commit.coordinator))
      .map(({ position }) => ({ position, distance: Math.hypot(position.x - from.x, position.z - from.z) }))
      .sort((left, right) => left.distance - right.distance)[0]
    if (nearest === undefined) throw new Error('no End crystal is standing')
    const { x, y, z } = nearest.position
    // Every spike reaches at least two blocks from its middle, so this stands on obsidian.
    yield* restorePlayer({ feetPosition: { x, y, z: z + 2 }, yawRadians: 0, pitchRadians: 0 }, 'end')
    alignActiveDimension('end')
    resetSimState(true)
    yield* streamAround(getCurrentChunkContext(), x, z + 2)
    return gameplaySnapshot()
  })

  const breakStandingEndCrystals = Effect.gen(function* () {
    for (const { id } of yield* standingEndCrystals(commit.coordinator)) {
      const broken = yield* gameplayState.enderDragonEncounter.destroyEndCrystal(id)
      if (broken._tag === 'Rejected') throw new Error(`End crystal ${id} was not broken: ${broken.reason}`)
    }
  })

  const seedEndDragonFinalHit = () => {
    Effect.runSync(gameplayState.enderDragonEncounter.restore({
      phase: 'circling',
      phaseTimerSecs: 0,
      health: 1,
      rewardEmitted: false,
    }))
    const dragon = endDragonPosition()
    Effect.runSync(restorePlayer(poseLookingAt(dragon, 5), 'end'))
    alignActiveDimension('end')
    resetSimState(true)
    markSessionDirty()
    return gameplaySnapshot()
  }

  const targetEndExitPortal = () => Effect.gen(function* () {
    yield* lifecycle.atFrameBoundaryEffect(Effect.gen(function* () {
      if (!getExitPortalMaterialized()) throw new Error('End exit portal is not materialized')
      yield* restorePlayer({
        feetPosition: { x: 0.5, y: 65, z: 0.5 },
        yawRadians: 0,
        pitchRadians: 0,
      }, 'end')
      resetSimState(true)
    }))
    let previous: { frame: number; y: number } | undefined
    let stableFrames = 0
    while (stableFrames < 2) {
      yield* Effect.promise(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())))
      const current = yield* lifecycle.atFrameBoundaryEffect(Effect.sync(() => ({
        frame: Number(document.body.getAttribute('data-frames')),
        y: gameplaySnapshot().pose.feetPosition.y,
      })))
      if (previous !== undefined && current.frame === previous.frame + 1 && current.y === previous.y) stableFrames += 1
      else if (previous === undefined || current.frame !== previous.frame) stableFrames = 0
      previous = current
    }
    return yield* lifecycle.atFrameBoundaryEffect(Effect.gen(function* () {
      const pose = yield* playerApi.pose
      yield* restorePlayer({ ...pose, yawRadians: 0, pitchRadians: -Math.PI / 2 + 0.01 }, 'end')
      const target = yield* targetedBlock()
      if (target?.block !== END_PORTAL_BLOCK.PORTAL) throw new Error('failed to target End exit portal')
      markSessionDirty()
      return gameplaySnapshot()
    }))
  })

  const grantNearestVillagerTradeInput = () => {
    const pose = Effect.runSync(playerApi.pose)
    const villager = nearestVillagerForTrade(pose.feetPosition, 'overworld')
    const trade = Effect.runSync(commit.coordinator.snapshot(GAMEPLAY_VILLAGER_TRADES_OWNER_ID, GameplayVillagerTradeSnapshotSchema).pipe(Effect.map((snapshot) => snapshot.state))).villagers
      .find((candidate) => candidate.id === villager?.id)
    const offer = trade?.offers[0]
    if (offer === undefined) throw new Error('no nearby villager trade offer')
    Effect.runSync(world.inventory.add(offer.input.item, offer.input.count))
    markSessionDirty()
    renderPlayerUi()
    return gameplaySnapshot()
  }

  const qaWeatherCommand = makeQaWeatherCommand({ weather, presentWeather, markSessionDirty, snapshot: gameplaySnapshot })
  return Result.succeed({
    install: () => installQaSurfaceDispatch(globalThis, bridge.success, lifecycle),
  })
}
