import { mutableState } from '../apps/web/mutable-state'
import { makeBrewingStands } from '../apps/web/brewing-stands'
import { AngleRadians, AttackRangeDistance, BlockAddressSchema, InterpolationFraction, SimulationTick, BlockAxis, BlockId, ClockPort, EntityHealthPoints, EntityId, EntityIdSchema, EpochMillis, fixedClock, FixedClockLayer, type BlockType, DimensionIdSchema, blockIdOf, blockTypeOfId, blockPosition as kernelBlockPosition, ChunkAxis, chunkCoord as kernelChunkCoord, DeltaTimeSecs, itemStack, MonotonicTimeSecs, position, PositionAxis, SimulationTickSchema, StackCount, StageId, WorldId, MAX_PORTAL_WIDTH, WorldWriteBatchSchema, WorldWriteChunkUnavailableSchema, WorldWriteConflict, WorldWriteInvalidBatch, type WorldWriteBatch, type WorldWritePort } from '@nerima-games/mc-kernel'
import { INITIAL_MOB_DEATH_MEMORY } from '../apps/web/experience-orbs'
import { makeHostGameplayBlockStateWorld } from '../apps/web/gameplay-block-state-world'
import {
  type InputSnapshot,
  defaultBindings,
  INITIAL_INPUT_SEQUENCE,
} from '@nerima-games/mc-render'
import { CropSnapshotSchema, DomainEventBus, EntityKind, DomainEventBusLayer, EventSubscriberCapacitySchema, PlayerServiceSnapshotSchema, PlayerStorageSnapshotSchema, WorldCommitCoordinator, emptyBrewingState, emptyFurnaceState, makeBrewingService, makeTimeService, makeVehicleService, makeWeatherService, makeWorldCommitCoordinator, HungerPoints, POTATO_MATURITY_SECS, type CropSnapshot } from '@nerima-games/mc-sim'
import { CHUNK_SIZE_XZ, CHUNK_VOLUME, BIOMES, type ChunkSource } from '@nerima-games/mc-worldgen'
import { type ItemUseResult, type MobBehaviour } from '@nerima-games/mx-gameplay'
import { Context, Effect, Exit, Layer, Option, Ref, Result, Schema, Scope } from 'effect'
import { describe, expect, it, vi } from 'vitest'
import * as gameplay from '@nerima-games/mx-gameplay'
import { emptyFpsCounter, type CaptionLineView } from '@nerima-games/mx-ui'
import { AudioCaptionText, SoundCueId, type CaptionEvent } from '@nerima-games/mc-audio'

import { DEFAULT_PLAYER_SETTINGS } from '../apps/web/settings'
import { IDLE_BOW_USE } from '../apps/web/bow-use'
import { enterSleep, initialSleepRuntimeState, type BedRespawnLocation, type SleepLocation } from '../apps/web/sleep-runtime'
import { initialSleepClientState } from '@nerima-games/mc-server/shared'
import type { PersistedVillager, SessionPosition } from '../apps/web/session-persistence'
import { askServerForPortalTravel } from '../apps/web/multiplayer-portal-walk'
import { type H5aFrameInputResult, type H5aMovementResult, type H5aTickContext } from '../apps/web/tick/h5a-context'
import type { Eating } from '../apps/web/tick/eating'
import type { H5bPostFrameResult } from '../apps/web/tick/h5b-context'
import type { H5cTickContext } from '../apps/web/tick/h5c-context'
import { createHostNetworkVehicles } from '../apps/web/entrypoints/host-network-vehicles'
import { EntityId as NetworkEntityId, PlayerId, type AuthoritativeEntityState } from '@nerima-games/mx-multiplayer'
import { REDSTONE_LAMP_LOG_LIMIT, runFramePresentation, runTickPostFrameGameplay as runTickPostFrameGameplayEffect } from '../apps/web/tick/post-frame-gameplay'
import { makeOwnerBackedHost } from '../apps/web/owner-backed-services'
import { wrapContainerBreakCommit } from '../apps/web/container-break-commit'
import { createItemMetadataStore } from '../apps/web/item-metadata-store'
import { makeWorldWritePortFromCoordinator } from '../apps/web/world-write-port'
import { createPlayerUiRuntimeHarness } from './helpers/player-ui-runtime-harness'
import { suffocationAt } from './helpers/suffocation'
import { initialProjectileRuntimeState, launchRuntimeProjectile } from '../apps/web/projectile-runtime'
import { BlocksPerSecond } from '@nerima-games/mc-physics'
import { type ChunkStreamingFailure, type DimensionChunkContext } from '../apps/web/chunk-streaming'

const blockPosition = (x: number, y: number, z: number) => kernelBlockPosition(BlockAxis(x), BlockAxis(y), BlockAxis(z))
const chunkCoord = (cx: number, cz: number) => kernelChunkCoord(ChunkAxis(cx), ChunkAxis(cz))

const runTickPostFrameGameplay = (...args: Parameters<typeof runTickPostFrameGameplayEffect>) => Effect.runSync(runTickPostFrameGameplayEffect(...args))

const allAirChunkSource: ChunkSource = (coord) => Effect.succeed({
  coord,
  blocks: new Uint16Array(CHUNK_VOLUME).fill(Option.getOrThrow(blockIdOf('air'))),
  biomes: Array.from({ length: CHUNK_SIZE_XZ * CHUNK_SIZE_XZ }, () => BIOMES[0]),
})

const cell = <Value,>(initial: Value) => {
  let value = initial
  return {
    state: mutableState(() => value, (next) => { value = next }),
    get: () => value,
  }
}

const inputSnapshot: InputSnapshot = {
  sequence: INITIAL_INPUT_SEQUENCE,
  bindings: defaultBindings(),
  pressed: new Set(),
  justPressed: new Set(),
  heldActions: new Set(),
  justTriggeredActions: new Set(),
  uiClicks: new Set(),
  uiClickLandings: [],
  pointerDelta: { x: 0, y: 0 },
  wheelNotches: 0,
  wheelSteps: 0,
  pointerLocked: false,
  pointerLockState: 'unlocked',
  keyboardFocus: undefined,
  gamepadAxes: { leftX: 0, leftY: 0, rightX: 0, rightY: 0 },
}

const makeDocument = (attributes: Map<string, string>): Document => ({
  body: {
    setAttribute: (name: string, value: string) => attributes.set(name, value),
  },
  createElement: () => ({
    className: '',
    dataset: {},
    setAttribute: () => undefined,
    textContent: '',
  }),
} as unknown as Document)

type HarnessOptions = Readonly<{
  useTriggered?: boolean
  selectedItem?: 'eye_of_ender' | 'ender_pearl' | 'fishing_rod' | 'stone' | 'flint_and_steel' | 'wooden_hoe' | 'potato' | 'wheat_seeds' | 'nether_wart' | 'bread' | 'bone_meal' | 'blaze_powder' | 'potion_of_poison' | 'wooden_sword' | 'iron_sword' | 'bucket' | 'water_bucket' | 'piston' | 'sticky_piston' | 'repeater' | 'comparator' | 'observer' | 'dispenser' | 'dropper' | 'hopper' | 'door' | 'oak_stairs' | 'purpur_stairs' | 'wither_skeleton_skull' | 'oak_boat' | 'minecart'
  /** Durability points already worn off the selected item before the frame. */
  selectedItemWear?: number
  /** A zombie one block and a half in front of the player, at full health. */
  zombieAhead?: boolean
  brewingEventBusUnavailable?: boolean
  isCreativeMode?: boolean
  nearbyVillager?: PersistedVillager
  endFeatureResult?: boolean
  deadAfterFrame?: boolean
  targetedBlock?: Effect.Success<ReturnType<H5cTickContext['services']['targetedBlock']>>
  /** The empty bucket's aim, which passes through flows. */
  bucketTargetedBlock?: Effect.Success<ReturnType<H5cTickContext['services']['targetedBlock']>>
  fishingHasWater?: boolean
  fullInventory?: boolean
  hungry?: boolean
  crops?: CropSnapshot
  poweredComponentTransitions?: ReadonlyArray<{
    readonly dimension: string
    readonly position: SessionPosition
    readonly kind: 'door'
    readonly powered: boolean
  }>
  lampTransitions?: ReadonlyArray<{
    readonly dimension: string
    readonly position: SessionPosition
    readonly lit: boolean
  }>
  hopperEvents?: ReadonlyArray<{
    readonly dimension: string
    readonly position: SessionPosition
    readonly elapsedRedstoneTicks: number
    readonly powered: boolean
  }>
  dimension?: 'overworld' | 'end'
  /** Spawn through the coordinator-committing entity manager that main.ts wires. */
  ownerBackedEntities?: boolean
}>

const makeHarness = async (options: HarnessOptions = {}) => {
  const dirtyMarks: Array<'continuous' | undefined> = []
  const world = await Effect.runPromise(gameplay.makeGeneratedWorld<MobBehaviour>({
    dimension: options.dimension ?? 'overworld',
    chunkSource: allAirChunkSource,
    spawnX: 0.5,
    spawnZ: 0.5,
  }))
  if (options.fullInventory) {
    const slots = Effect.runSync(world.inventory.snapshot).slots.length
    expect(Effect.runSync(world.inventory.add('stone', slots * 64))).toBe(0)
  }
  if (options.selectedItem !== undefined) {
    Effect.runSync(world.inventory.add(options.selectedItem, 1))
    if (options.selectedItemWear !== undefined) {
      Effect.runSync(world.inventory.damageAt({ _tag: 'Inventory', slotIndex: 0 }, options.selectedItemWear))
    }
  }
  if (options.zombieAhead === true) {
    const pose = Effect.runSync(world.player.pose)
    Effect.runSync(world.entities.spawn({
      kind: EntityKind('zombie'),
      feetPosition: position(
        PositionAxis(pose.feetPosition.x),
        PositionAxis(pose.feetPosition.y),
        PositionAxis(pose.feetPosition.z - 1.5),
      ),
      healthPoints: EntityHealthPoints(20),
      behaviour: gameplay.hostileMobSnapshot(undefined),
    }))
  }
  if (options.hungry) Effect.runSync(world.vitals.restore({
    ...Effect.runSync(world.vitals.snapshot), hungerPoints: HungerPoints(10),
  }))
  const owners = await Effect.runPromise(Effect.fromResult(gameplay.gameplayOwnerRegistrations({
    playerPose: Effect.runSync(world.player.pose),
    dimension: options.dimension ?? 'overworld',
    playerStorage: Effect.runSync(world.inventory.storageSnapshot),
    vitals: Effect.runSync(world.vitals.snapshot),
    entities: Effect.runSync(world.entities.snapshot),
    crops: options.crops ?? { crops: [] },
  })))
  const coordinator = await Effect.runPromise(makeWorldCommitCoordinator({
    world: WorldId('tick-post-frame-gameplay-test'),
    owners,
    dimensions: ['overworld', 'nether', 'end'],
    chunkStores: { forDimension: () => world.chunkStore },
  }))
  const worldWriteBatches: Array<WorldWriteBatch> = []
  const worldWrite: WorldWritePort['Service'] = {
    applyBatch: (batch) => Effect.sync(() => {
      worldWriteBatches.push(batch)
      // This harness exercises the actual coordinator publication; adapter failure mapping is covered separately.
      const committed = Effect.runSync(coordinator.commit({
        expectedRevision: batch.expectedWorldRevision,
        expectedDimensions: [{ dimension: batch.dimension, expectedRevision: batch.expectedDimensionRevision }],
        changes: [],
        blockWrite: batch,
      }))
      return { worldRevision: committed.revision, dimensionRevision: Effect.runSync(coordinator.dimensionRevision(batch.dimension)) }
    }),
  }
  const targeting = {
    coordinator,
    playerOwnerId: gameplay.GAMEPLAY_PLAYER_OWNER_ID,
    entitiesOwnerId: gameplay.GAMEPLAY_ENTITIES_OWNER_ID,
  }
  const gameplayState = await Effect.runPromise(gameplay.makeGameplayFrameStateForOwner({
    coordinator,
    vitalsOwnerId: gameplay.GAMEPLAY_VITALS_OWNER_ID,
  }))
  const time = await Effect.runPromise(makeTimeService())
  const weather = await Effect.runPromise(makeWeatherService())
  const brewingService = Effect.runSync(makeBrewingService(gameplay.GAMEPLAY_BREWING_OWNER_ID))
  const appScope = Effect.runSync(Scope.make())
  const eventBusContext = Effect.runSync(Layer.buildWithScope(
    DomainEventBusLayer(Schema.decodeUnknownSync(EventSubscriberCapacitySchema)(256)),
    appScope,
  ))
  const eventBus = Context.get(eventBusContext, DomainEventBus)
  const weatherBeforeFrame = Effect.runSync(weather.snapshot)
  const commit = {
    coordinator,
    playerOwnerId: gameplay.GAMEPLAY_PLAYER_OWNER_ID,
    playerStorageOwnerId: gameplay.GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
    cropOwnerId: gameplay.GAMEPLAY_CROPS_OWNER_ID,
    droppedItemsOwnerId: gameplay.GAMEPLAY_DROPPED_ITEMS_OWNER_ID,
    vitalsOwnerId: gameplay.GAMEPLAY_VITALS_OWNER_ID,
    entitiesOwnerId: gameplay.GAMEPLAY_ENTITIES_OWNER_ID,
    brewingOwnerId: gameplay.GAMEPLAY_BREWING_OWNER_ID,
    brewingService,
    statusEffectsOwnerId: gameplay.GAMEPLAY_STATUS_EFFECTS_OWNER_ID,
    ...(options.brewingEventBusUnavailable === true ? {} : { eventBus }),
  }
  const stages = gameplay.gameplayStages(
    gameplayState, world.chunkStore, world.entities, world.inventory, world.player,
    time, undefined, {}, commit,
    // The host adapter, so stateful blocks and block state rules behave as they do in the app.
    makeHostGameplayBlockStateWorld({
      coordinator,
      chunkStores: { forDimension: () => world.chunkStore },
      dimensionIds: {
        overworld: Schema.decodeUnknownSync(DimensionIdSchema)('overworld'),
        nether: Schema.decodeUnknownSync(DimensionIdSchema)('nether'),
        end: Schema.decodeUnknownSync(DimensionIdSchema)('end'),
      },
    }),
  )
  const runStage = (id: string) => Effect.provideService(
    Option.getOrThrow(Option.fromNullishOr(stages.find((stage) => String(stage.id) === id))).run(DeltaTimeSecs(0.05)),
    ClockPort,
    fixedClock({ monotonicSecs: MonotonicTimeSecs(2), wallClockEpochMillis: EpochMillis(2000) }),
  )
  const runInteractions = () => runStage('gameplay:interactions')
  const runBlockStateRules = () => runStage('gameplay:block-state-rules')
  const runEntities = () => runStage('gameplay:entities')
  const syncPlayerOwner = () => Effect.gen(function* () {
    const registrations = yield* Effect.fromResult(gameplay.gameplayOwnerRegistrations({
      playerPose: yield* world.player.pose,
      dimension: yield* world.player.dimension,
    }))
    const player = Option.getOrThrow(Option.fromNullishOr(registrations.find(
      (entry) => entry.ownerId === gameplay.GAMEPLAY_PLAYER_OWNER_ID,
    )))
    yield* coordinator.commit({
      expectedRevision: yield* coordinator.revision,
      expectedDimensions: [],
      changes: [{ ownerId: player.ownerId, state: player.initialState }],
    })
  })
  const attributes = new Map<string, string>()
  const canvasAttributes = new Map<string, string>()
  const tradeOpenCalls: Array<{ readonly open: boolean; readonly villagerId?: string }> = []
  // The stand recorded when the brewing stand opens, which a multiplayer open command names.
  const brewingOpenCalls: Array<{ readonly open: boolean; readonly standAt: SessionPosition | undefined }> = []
  const fishingResults: string[] = []
  const streamCalls: Array<{ readonly dimension: string; readonly x: number; readonly z: number }> = []
  const hopperCalls: string[] = []
  const damageCalls: Array<unknown> = []
  const endAudioCalls: Array<{ readonly cue: string; readonly position: SessionPosition }> = []
  const endFeatureCalls = cell(0)
  const playerUiCalls = cell(0)
  const crosshairCalls: Array<MonotonicTimeSecs> = []
  const syncRenderedEntitiesCalls = cell(0)
  const weatherPresentations: Array<{ readonly weather: string; readonly nowSecs: MonotonicTimeSecs }> = []
  const captionRenders: ReadonlyArray<string>[] = []
  const playedCues: string[] = []
  const visibleCaptionEvents: CaptionEvent[] = []
  const debugOverlayUpdates: Array<number | undefined> = []
  const fpsValue = { textContent: '' }
  const projectileHud = { textContent: '', hidden: true }
  const launchArrow = (state: ReturnType<typeof initialProjectileRuntimeState>, dimension: 'overworld' | 'nether') =>
    launchRuntimeProjectile(state, {
      dimension,
      position: position(PositionAxis(0), PositionAxis(65), PositionAxis(0)),
      yawRadians: AngleRadians(0),
      pitchRadians: AngleRadians(0),
      speed: BlocksPerSecond(10),
      damage: 5,
      knockback: 1,
      shooterId: EntityId('player'),
    })
  const projectileRuntimeState = cell(launchArrow(launchArrow(initialProjectileRuntimeState(), 'overworld'), 'nether'))
  const previousDocument = Object.getOwnPropertyDescriptor(globalThis, 'document')

  const currentChunkContext = {
    dimension: options.dimension ?? 'overworld',
    chunkStore: world.chunkStore,
    streamLoaded: new Set<string>(),
  } as DimensionChunkContext
  const pose = {
    feetPosition: position(PositionAxis(12.346), PositionAxis(64.234), PositionAxis(-7.891)),
    yawRadians: AngleRadians(0.25),
    pitchRadians: AngleRadians(-0.1),
  }
  const frame: H5aFrameInputResult = {
    nowSecs: MonotonicTimeSecs(2),
    raw: 0.05,
    deltaSecs: DeltaTimeSecs(0.05),
    walk: inputSnapshot,
    dead: false,
    held: () => 0,
    attackTriggered: false,
    attackHeld: false,
    canUse: false,
    useTriggered: options.useTriggered ?? false,
    useHeld: false,
    dropRequest: undefined,
    hoveredHotbarIndex: undefined,
    hoveredDropRequest: undefined,
    canPick: false,
    looked: false,
  }
  const movement: H5aMovementResult = {
    poseBeforeFrame: pose,
    groundedBeforeFrame: true,
    dimensionBeforeFrame: 'overworld',
    weatherBeforeFrame,
    sprinting: false,
  }
  const postFrame: H5bPostFrameResult = {
    deadAfterFrame: options.deadAfterFrame ?? false,
    dimensionChanged: false,
    postFramePose: pose,
    dimensionAfterFrame: options.dimension ?? 'overworld',
    bowAdvance: { state: IDLE_BOW_USE, release: null, capturedUse: false },
    groundedAfterFrame: true,
    playerHeals: [],
  }
  const h5aState = {
    simulationElapsedSecs: cell(0).state,
    redstoneDirty: cell(false).state,
    inventoryOpen: cell(false).state,
    brewingOpen: cell(false).state,
    selectedHotbarIndex: cell(0).state,
    nextItemUseRequestId: cell(0).state,
    fishingSession: cell(undefined).state,
    fishingWater: cell(undefined).state,
    multiplayerHandshakeComplete: cell(false).state,
  }
  const entityManager = options.ownerBackedEntities === true
    ? (await Effect.runPromise(makeOwnerBackedHost({
        coordinator,
        world,
        ownerIds: {
          player: gameplay.GAMEPLAY_PLAYER_OWNER_ID,
          playerStorage: gameplay.GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
          vitals: gameplay.GAMEPLAY_VITALS_OWNER_ID,
          entities: gameplay.GAMEPLAY_ENTITIES_OWNER_ID,
        },
      }))).entityManager
    : world.entities
  const h5a = {
    world,
    entityManager,
    targeting,
    playerApi: world.player,
    eyeLevelOffset: 1.62,
    currentChunkStore: world.chunkStore,
    blockPosition,
    blockTypeOfId,
    gameplayState,
    multiplayer: undefined,
    isCreativeMode: options.isCreativeMode ?? false,
    survivalHunger: gameplayState.survivalHunger,
    setInventoryOpen: () => undefined,
    setBrewingOpen: (open: boolean) => brewingOpenCalls.push({ open, standAt: state.activeBrewingStandAt.get() }),
    setFishingResult: (result: string) => fishingResults.push(result),
    markSessionDirty: (change?: 'continuous') => { dirtyMarks.push(change) },
    renderCrosshair: (nowSecs: MonotonicTimeSecs) => { crosshairCalls.push(nowSecs) },
    playerSettings: { ...DEFAULT_PLAYER_SETTINGS, captionsEnabled: false },
    currentChunkContext: () => currentChunkContext,
    getOrCreateDimensionChunkContext: () => currentChunkContext,
    canvas: {
      setAttribute: (name: string, value: string) => canvasAttributes.set(name, value),
    },
    state: h5aState,
  } as unknown as H5aTickContext
  const h5b = {
    state: {
      activeChestId: cell<string | undefined>(undefined).state,
      activeFurnaceKey: cell<string | undefined>(undefined).state,
      witherRuntimeState: cell((await import('@nerima-games/mc-server/shared')).initialWitherRuntimeState()).state,
      projectileRuntimeState: projectileRuntimeState.state,
    },
    projectileHud,
    inventoryMode: () => 'player',
    applyPlayerDamage: (damage: unknown) => { damageCalls.push(damage) },
    applyWorldExplosion: () => Result.succeed(undefined),
    endDragonPosition: () => ({ x: 0, y: 64, z: 0 }),
    spawnDroppedItems: gameplay.spawnDroppedItems,
    containerIdAt: () => '',
    furnaceKeyOf: () => '',
    drainPlayerHeals: gameplay.drainPlayerHeals,
    renderPlayerUi: () => playerUiCalls.state.set(playerUiCalls.get() + 1),
    dimensionContexts: new Map([[options.dimension ?? 'overworld', currentChunkContext]]),
    isLegacyGameplayItemType: (item: string) => item === 'flint_and_steel',
  } as unknown as H5cTickContext['h5b']
  const emptyEvents = Effect.succeed([])
  const adapters = {
    audio: { visible: () => visibleCaptionEvents, play: (cueId: string) => { playedCues.push(cueId) } },
    endAudio: { update: () => undefined },
    getReadAudioListenerForward: () => ({ x: 0, y: 0, z: -1 }),
    drainEndAudioEvents: () => [],
    queueEndAudio: (cue: string, position: SessionPosition) => endAudioCalls.push({ cue, position }),
    placementAudio: { request: () => undefined, confirm: () => undefined },
  }
  const services = {
    pickBlock: { request: Effect.void, follow: Effect.void, settle: () => Effect.succeed(false) },
    heldItemUse: { useOnAnimal: () => Effect.succeed(false), useBoneMeal: Effect.succeed(false), settle: () => Effect.succeed(false) },
    observedMobDrops: [],
    nearestVillagerForTrade: () => options.nearbyVillager,
    setInventoryOpen: () => undefined,
    setTradeOpen: (open: boolean, villagerId?: string) => tradeOpenCalls.push({
      open,
      ...(villagerId === undefined ? {} : { villagerId }),
    }),
    targetedBlock: () => Effect.succeed(options.targetedBlock),
    bucketTargetedBlock: () => Effect.succeed(options.bucketTargetedBlock),
    fishingEnvironmentAt: () => Effect.succeed({
      hasWater: options.fishingHasWater ?? false,
      hasSkyAccess: false,
      isRaining: false,
      isOpenWater: false,
    }),
    networkFishingPhase: () => 'idle',
    vehicleService: {},
    vehicleList: () => [],
    networkVehicles: { ridden: () => undefined, board: () => false, leave: () => false, drive: () => undefined, settle: () => undefined },
    touchAvailable: false,
    localVehicleOccupant: 'player',
    replaceVehicle: () => undefined,
    multiplayerClient: {},
    playerSettings: () => ({ ...DEFAULT_PLAYER_SETTINGS, captionsEnabled: false }),
    endPortalComplete: () => false,
    useEndFeature: () => {
      endFeatureCalls.state.set(endFeatureCalls.get() + 1)
      return Effect.succeed(options.endFeatureResult ?? false)
    },
    renderBrewingUi: () => undefined,
    brewingService,
    brewingStands: makeBrewingStands(),
    time,
    weather,
    redstoneContainerRuntime: {
      containerIdForStorageBlock: () => undefined,
      applyHopperTransfer: (_dimension: string, _position: unknown, tick: { readonly powered: boolean }) => Effect.sync(() => { hopperCalls.push(`transfer:${String(tick.powered)}`) }),
      observeHopper: (_dimension: string, _position: unknown, powered: boolean) => { hopperCalls.push(`observe:${String(powered)}`) },
      applyDispenserTrigger: () => Effect.void,
      applyDropperTrigger: () => Effect.void,
      applyPoweredPistonTransition: () => undefined,
    },
    redstoneRuntime: {
      drainLampTransitions: Effect.succeed(options.lampTransitions ?? []),
      drainPistonTransitions: emptyEvents,
      drainTriggerEvents: emptyEvents,
      drainHopperTransferEvents: Effect.succeed(options.hopperEvents ?? []),
      drainPoweredComponentTransitions: Effect.succeed(options.poweredComponentTransitions ?? []),
    },
    leverKeyOf: () => '',
    asBlockPosition: (position: SessionPosition) => blockPosition(position.x, position.y, position.z),
    worldWrite,
    streamAround: (context: DimensionChunkContext, x: number, z: number) => {
      streamCalls.push({ dimension: context.dimension, x, z })
      return Effect.void
    },
    presentWeather: () => undefined,
    presentWeatherRuntime: (state: { readonly weather: string }, _pose: unknown, nowSecs: MonotonicTimeSecs) => Effect.sync(() => {
      weatherPresentations.push({ weather: state.weather, nowSecs })
    }),
    syncRenderedEntities: () => Effect.sync(() => syncRenderedEntitiesCalls.state.set(syncRenderedEntitiesCalls.get() + 1)),
    registerPortal: () => false,
    requiredSleepRatio: 1,
    overlays: { sleep: { update: () => undefined, refuse: () => undefined, confirmBedUse: () => true, takeWakeRequest: () => false }, travel: { portalWait: () => undefined, begin: () => undefined, pending: () => undefined, progress: () => undefined }, ending: { show: () => undefined, isOpen: () => false } },
    recordPlayTick: () => undefined,
    showFirstEnding: () => undefined,
    endDragonSnapshot: () => Effect.runSync(gameplayState.enderDragonEncounter.snapshot),
    adapters,
    fpsValue,
    captionView: {
      render: (lines: ReadonlyArray<CaptionLineView>) => {
        captionRenders.push(lines.map((line) => line.text))
        return Result.void
      },
    },
    pendingItemUses: new Map(),
    pendingBlockUses: new Map(),
    pendingBlockPlacements: new Map(),
    leverStates: new Map(),
    poweredRails: new Set(),
    redstoneLampTransitionLog: new Map(),
    isGameplayUseItemType: (item: string) => item === 'flint_and_steel' || item === 'potato' || item === 'bread',
    isGameplayHoeItem: () => false,
    isGameplayIgnitionItem: (item: string) => item === 'flint_and_steel',
    isPlaceableGameplayItem: (item: string) => item === 'stone',
  } as unknown as H5cTickContext['services']
  const state: H5cTickContext['state'] = {
    framesTotal: cell(41).state,
    fpsCounter: cell(emptyFpsCounter).state,
    nextFishingRoll: cell(0).state,
    mountedVehicleId: cell<string | undefined>(undefined).state,
    activeBrewingStandAt: cell<SessionPosition | undefined>(undefined).state,
    brewingStatus: cell('closed').state,
    sleepRuntimeState: cell(initialSleepRuntimeState()).state,
    respawnLocation: cell<BedRespawnLocation | null>(null).state,
    networkSleepState: cell(initialSleepClientState()).state,
    nextSleepRequest: cell(0).state,
    appliedNightSkipRevision: cell<number | null>(null).state,
    multiplayerRejection: cell('').state,
    nextBlockUseRequestId: cell(0).state,
    nextBlockPlacementRequestId: cell(0).state,
    placementsRequested: cell(0).state,
    dragonEggRewarded: cell(false).state,
    exitPortalMaterialized: cell(false).state,
    nextMobDropId: cell(0).state,
    mobDeathMemory: cell(INITIAL_MOB_DEATH_MEMORY).state,
    lastObservedItemUse: cell<ItemUseResult | undefined>(undefined).state,
    eating: cell<Eating | undefined>(undefined).state,
    useSpent: cell(false).state,
  }
  const context = { h5a, h5b, services, state } as H5cTickContext
  const presentationContext = {
    ...context,
    updateDebugOverlay: (rawDeltaSecs: number | undefined) => Effect.sync(() => { debugOverlayUpdates.push(rawDeltaSecs) }),
  }

  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: makeDocument(attributes),
  })

  const restoreDocument = (): void => {
    Effect.runSync(Scope.close(appScope, Exit.void))
    if (previousDocument === undefined) {
      Reflect.deleteProperty(globalThis, 'document')
    } else {
      Object.defineProperty(globalThis, 'document', previousDocument)
    }
  }

  return {
    dirtyMarks,
    context,
    coordinator,
    worldWriteBatches,
    runInteractions,
    runBlockStateRules,
    runEntities,
    syncPlayerOwner,
    damageCalls,
    frame,
    movement,
    postFrame,
    world,
    attributes,
    canvasAttributes,
    tradeOpenCalls,
    brewingOpenCalls,
    fishingResults,
    streamCalls,
    hopperCalls,
    endAudioCalls,
    endFeatureCalls,
    playerUiCalls,
    crosshairCalls,
    syncRenderedEntitiesCalls,
    weatherPresentations,
    captionRenders,
    playedCues,
    visibleCaptionEvents,
    debugOverlayUpdates,
    fpsValue,
    projectileHud,
    projectileRuntimeState,
    presentationContext,
    restoreDocument,
  }
}

type Harness = Awaited<ReturnType<typeof makeHarness>>

const withHarness = async (
  options: HarnessOptions,
  run: (harness: Harness) => void | Promise<void>,
): Promise<void> => {
  const harness = await makeHarness(options)
  try {
    await run(harness)
  } finally {
    harness.restoreDocument()
  }
}

const presentationFrame = {
  partialTick: InterpolationFraction(0),
  simulationTick: SimulationTick(0),
  raw: DeltaTimeSecs(0.016),
  nowSecs: MonotonicTimeSecs(2),
}

describe('tick post-frame gameplay processing', () => {
  it('collects a queued brewing bottle through the stage and presents the result', async () => {
    await withHarness({}, (harness) => {
      const state = harness.context.h5a.gameplayState
      const stand = blockPosition(0, 64, 1)
      Effect.runSync(harness.world.chunkStore.load(chunkCoord(0, 0)))
      Effect.runSync(harness.world.chunkStore.setBlock(stand, Option.getOrThrow(blockIdOf('brewing_stand'))))
      Effect.runSync(harness.context.services.brewingService.setBottle(
        0, Result.getOrThrow(itemStack('potion_of_poison', StackCount(1))),
      ).pipe(Effect.provideService(WorldCommitCoordinator, harness.coordinator)))
      Effect.runSync(gameplay.collectBrewingPotion(state, {
        requestId: 'brewing-collect-1',
        actor: Schema.decodeUnknownSync(EntityIdSchema)('mx-gameplay:player-avatar'),
        tick: Schema.decodeUnknownSync(SimulationTickSchema)(Effect.runSync(Ref.get(state.tickCount))),
        address: Schema.decodeUnknownSync(BlockAddressSchema)({ dimension: 'overworld', position: stand }),
        bottleIndex: 0,
      }))
      harness.context.services.pendingItemUses.set('brewing-collect-1', { kind: 'brewing', action: 'collect' })

      Effect.runSync(harness.runInteractions())

      expect({
        results: Effect.runSync(Ref.get(state.itemUseResults)),
        faults: Effect.runSync(gameplay.drainGameplayEntityStageFaults(state)),
        unsupported: Effect.runSync(Ref.get(state.unsupportedOperations)),
      }).toEqual({
        results: [{ action: 'CollectBrewingBottle', requestId: 'brewing-collect-1', success: true, outcome: { _tag: 'Collected', item: 'potion_of_poison', count: 1, remainingCount: 0 } }],
        faults: [],
        unsupported: [],
      })
      expect(Effect.runSync(harness.coordinator.snapshot(gameplay.GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema)).state.inventory.slots[0]?.item).toBe('potion_of_poison')
      expect(Effect.runSync(harness.context.services.brewingService.snapshot.pipe(Effect.provideService(WorldCommitCoordinator, harness.coordinator))).bottles[0]).toBeUndefined()

      runTickPostFrameGameplay(harness.context, { frame: harness.frame, movement: harness.movement, postFrame: harness.postFrame, nowSecs: MonotonicTimeSecs(2) })

      expect(harness.context.state.brewingStatus.get()).toBe('Collected potion_of_poison')
      expect(harness.context.services.pendingItemUses.has('brewing-collect-1')).toBe(false)
    })
  })

  it('advances an active brew by one frame delta', async () => {
    await withHarness({}, (harness) => {
      const service = harness.context.services.brewingService
      Effect.runSync(service.restore({
        bottles: [Result.getOrThrow(itemStack('water_bottle', StackCount(1))), undefined, undefined],
        ingredient: Result.getOrThrow(itemStack('nether_wart', StackCount(1))),
        fuel: undefined,
        fuelCharges: 2,
        brewProgressSecs: 5,
      }).pipe(Effect.provideService(WorldCommitCoordinator, harness.coordinator)))

      runTickPostFrameGameplay(harness.context, { frame: harness.frame, movement: harness.movement, postFrame: harness.postFrame, nowSecs: MonotonicTimeSecs(2) })

      const brewing = Effect.runSync(service.snapshot.pipe(Effect.provideService(WorldCommitCoordinator, harness.coordinator)))
      expect(brewing.brewProgressSecs).toBeCloseTo(5.05)
      expect(brewing.fuelCharges).toBe(2)
      expect(brewing.bottles[0]?.item).toBe('water_bottle')
      expect(harness.dirtyMarks).toEqual(['continuous'])
    })
  })

  it('drinks a queued potion through the stage and commits its storage and effect together', async () => {
    await withHarness({ selectedItem: 'potion_of_poison' }, (harness) => {
      const state = harness.context.h5a.gameplayState
      const revision = Effect.runSync(harness.coordinator.revision)
      Effect.runSync(gameplay.useBrewingPotion(state, {
        requestId: 'brewing-drink-1',
        actor: Schema.decodeUnknownSync(EntityIdSchema)('mx-gameplay:player-avatar'),
        tick: Schema.decodeUnknownSync(SimulationTickSchema)(Effect.runSync(Ref.get(state.tickCount))),
        slotIndex: 0,
      }))
      harness.context.services.pendingItemUses.set('brewing-drink-1', { kind: 'brewing', action: 'drink' })

      Effect.runSync(harness.runInteractions())

      expect(Effect.runSync(Ref.get(state.itemUseResults))).toMatchObject([
        { action: 'DrinkPotion', requestId: 'brewing-drink-1', success: true, outcome: { _tag: 'Consumed', item: 'potion_of_poison' } },
      ])
      const storage = Effect.runSync(harness.coordinator.snapshot(gameplay.GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema))
      const effects = Effect.runSync(gameplay.snapshotStatusEffects(state, {
        coordinator: harness.coordinator,
        playerOwnerId: gameplay.GAMEPLAY_PLAYER_OWNER_ID,
        playerStorageOwnerId: gameplay.GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
        statusEffectsOwnerId: gameplay.GAMEPLAY_STATUS_EFFECTS_OWNER_ID,
      }))
      expect(storage.revision).toBe(revision + 1)
      expect(storage.state.inventory.slots[0]).toMatchObject({ item: 'glass_bottle', count: 1 })
      expect(effects.effects).toMatchObject([{ type: 'poison', remainingSecs: 45 }])
      expect(Effect.runSync(gameplay.drainGameplayEntityStageFaults(state))).toEqual([])
      expect(Effect.runSync(Ref.get(state.unsupportedOperations))).toEqual([])

      runTickPostFrameGameplay(harness.context, { frame: harness.frame, movement: harness.movement, postFrame: harness.postFrame, nowSecs: MonotonicTimeSecs(2) })

      expect(harness.context.state.brewingStatus.get()).toBe('Drank potion_of_poison')
      expect(harness.context.services.pendingItemUses.has('brewing-drink-1')).toBe(false)
      expect(Effect.runSync(harness.coordinator.snapshot(gameplay.GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema))).toEqual(storage)
    })
  })

  it('settles an unsupported brewing request without draining other request ids', async () => {
    await withHarness({ brewingEventBusUnavailable: true }, (harness) => {
      const state = harness.context.h5a.gameplayState
      const stand = blockPosition(0, 64, 1)
      Effect.runSync(harness.world.chunkStore.load(chunkCoord(0, 0)))
      Effect.runSync(harness.world.chunkStore.setBlock(stand, Option.getOrThrow(blockIdOf('brewing_stand'))))
      Effect.runSync(harness.context.services.brewingService.setBottle(
        0, Result.getOrThrow(itemStack('potion_of_poison', StackCount(1))),
      ).pipe(Effect.provideService(WorldCommitCoordinator, harness.coordinator)))
      const storage = Effect.runSync(harness.coordinator.snapshot(gameplay.GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema))
      Effect.runSync(gameplay.collectBrewingPotion(state, {
        requestId: 'brewing-unsupported-1',
        actor: Schema.decodeUnknownSync(EntityIdSchema)('mx-gameplay:player-avatar'),
        tick: Schema.decodeUnknownSync(SimulationTickSchema)(Effect.runSync(Ref.get(state.tickCount))),
        address: Schema.decodeUnknownSync(BlockAddressSchema)({ dimension: 'overworld', position: stand }),
        bottleIndex: 0,
      }))
      harness.context.services.pendingItemUses.set('brewing-unsupported-1', { kind: 'brewing', action: 'collect' })
      harness.context.services.pendingItemUses.set('harvest-unsupported', { kind: 'harvest', dimension: 'overworld', position: stand })
      type UnsupportedOperation = typeof state.unsupportedOperations extends Ref.Ref<ReadonlyArray<infer Operation>> ? Operation : never
      const unrelated: UnsupportedOperation = {
        _tag: 'Unsupported', action: 'Brewing', requestId: 'unmatched', reason: 'WorldCommitCoordinatorUnavailable',
      }
      const harvest: UnsupportedOperation = {
        _tag: 'Unsupported', action: 'HarvestPotato', requestId: 'harvest-unsupported', reason: 'WorldCommitCoordinatorUnavailable',
      }

      Effect.runSync(harness.runInteractions())
      expect(Effect.runSync(Ref.get(state.unsupportedOperations))).toEqual([
        { _tag: 'Unsupported', action: 'CollectBrewingBottle', requestId: 'brewing-unsupported-1', reason: 'OwnerRegistrationUnavailable' },
      ])
      Effect.runSync(Ref.update(state.unsupportedOperations, (operations) => [...operations, unrelated, harvest]))

      runTickPostFrameGameplay(harness.context, { frame: harness.frame, movement: harness.movement, postFrame: harness.postFrame, nowSecs: MonotonicTimeSecs(2) })

      expect(harness.context.state.brewingStatus.get()).toBe('Cannot collect brewing item: OwnerRegistrationUnavailable')
      expect(harness.context.services.pendingItemUses.has('brewing-unsupported-1')).toBe(false)
      expect(harness.context.services.pendingItemUses.has('harvest-unsupported')).toBe(true)
      expect(Effect.runSync(Ref.get(state.unsupportedOperations))).toEqual([unrelated, harvest])
      expect(Effect.runSync(harness.coordinator.snapshot(gameplay.GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema))).toEqual(storage)
      expect(Effect.runSync(harness.context.services.brewingService.snapshot.pipe(Effect.provideService(WorldCommitCoordinator, harness.coordinator))).bottles[0]?.item).toBe('potion_of_poison')
    })
  })

  it('drains a queued brewing fuel result without consuming storage twice', async () => {
    await withHarness({ selectedItem: 'blaze_powder' }, (harness) => {
      const state = harness.context.h5a.gameplayState
      harness.context.services.pendingItemUses.set('brewing-fuel-1', { kind: 'brewing', action: 'insert', item: 'blaze_powder' })
      Effect.runSync(gameplay.insertBrewingFuel(state, 'brewing-fuel-1'))
      expect(Effect.runSync(harness.coordinator.snapshot(gameplay.GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema)).state.inventory.slots[0]?.count).toBe(1)
      expect(harness.context.state.brewingStatus.get()).toBe('closed')

      Effect.runSync(harness.runInteractions())

      expect(Effect.runSync(Ref.get(state.itemUseResults))).toEqual([
        { action: 'InsertBrewingFuel', requestId: 'brewing-fuel-1', success: true, outcome: undefined },
      ])
      expect(Effect.runSync(harness.coordinator.snapshot(gameplay.GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema)).state.inventory.slots[0]).toBeUndefined()
      runTickPostFrameGameplay(harness.context, { frame: harness.frame, movement: harness.movement, postFrame: harness.postFrame, nowSecs: MonotonicTimeSecs(2) })

      expect(harness.context.state.brewingStatus.get()).toBe('Inserted blaze_powder')
      expect(harness.context.services.pendingItemUses.has('brewing-fuel-1')).toBe(false)
      expect(Effect.runSync(Ref.get(state.itemUseResults))).toEqual([])
      expect(harness.playerUiCalls.get()).toBe(1)
      const committedStorage = Effect.runSync(harness.coordinator.snapshot(gameplay.GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema)).state

      runTickPostFrameGameplay(harness.context, { frame: harness.frame, movement: harness.movement, postFrame: harness.postFrame, nowSecs: MonotonicTimeSecs(2) })

      expect(harness.context.state.brewingStatus.get()).toBe('Inserted blaze_powder')
      expect(harness.playerUiCalls.get()).toBe(1)
      expect(Effect.runSync(harness.coordinator.snapshot(gameplay.GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema)).state).toEqual(committedStorage)
    })
  })

  const brewingResults: ReadonlyArray<{
    readonly name: string
    readonly pending: Extract<H5cTickContext['services']['pendingItemUses'] extends Map<string, infer Pending> ? Pending : never, { kind: 'brewing' }>
    readonly result: ItemUseResult
    readonly status: string
  }> = [
    {
      name: 'missing insertion item',
      pending: { kind: 'brewing', action: 'insert', item: 'water_bottle' },
      result: { action: 'InsertBrewingBottle', requestId: 'brewing-1', success: false, failure: 'MissingItem' },
      status: 'Cannot insert item: MissingItem',
    },
    {
      name: 'collected bottle',
      pending: { kind: 'brewing', action: 'collect' },
      result: { action: 'CollectBrewingBottle', requestId: 'brewing-1', success: true, outcome: { _tag: 'Collected', item: 'awkward_potion', count: 1, remainingCount: 0 } },
      status: 'Collected awkward_potion',
    },
    {
      name: 'full collection inventory',
      pending: { kind: 'brewing', action: 'collect' },
      result: { action: 'CollectBrewingBottle', requestId: 'brewing-1', success: false, outcome: { _tag: 'InventoryFull', item: 'awkward_potion', count: 1 } },
      status: 'Inventory is full',
    },
    {
      name: 'empty collection slot',
      pending: { kind: 'brewing', action: 'collect' },
      result: { action: 'CollectBrewingBottle', requestId: 'brewing-1', success: false, outcome: { _tag: 'Empty' } },
      status: 'Cannot collect bottle: Empty',
    },
    {
      name: 'drunk potion',
      pending: { kind: 'brewing', action: 'drink' },
      result: { action: 'DrinkPotion', requestId: 'brewing-1', success: true, outcome: { _tag: 'ConsumedWithoutEffect', item: 'awkward_potion' } },
      status: 'Drank awkward_potion',
    },
    {
      name: 'dead player',
      pending: { kind: 'brewing', action: 'insert', item: 'water_bottle' },
      result: { requestId: 'brewing-1', success: false, outcome: 'PlayerDead' },
      status: 'Cannot insert brewing item: PlayerDead',
    },
  ]

  it.each(brewingResults)('updates brewing status for $name by request id', async ({ pending, result, status }) => {
    await withHarness({}, (harness) => {
      harness.context.services.pendingItemUses.set('brewing-1', pending)
      harness.context.services.pendingItemUses.set('brewing-2', { kind: 'brewing', action: 'insert', item: 'sugar' })
      Effect.runSync(gameplay.insertBrewingIngredient(harness.context.h5a.gameplayState, 'brewing-2', 'sugar'))
      Effect.runSync(Ref.set(harness.context.h5a.gameplayState.itemUseResults, [result]))

      runTickPostFrameGameplay(harness.context, { frame: harness.frame, movement: harness.movement, postFrame: harness.postFrame, nowSecs: MonotonicTimeSecs(2) })

      expect(harness.context.state.brewingStatus.get()).toBe(status)
      expect(harness.context.services.pendingItemUses.has('brewing-1')).toBe(false)
      expect(harness.context.services.pendingItemUses.has('brewing-2')).toBe(true)
      expect(Effect.runSync(Ref.get(harness.context.h5a.gameplayState.itemUseResults))).toEqual([])
    })
  })

  it('ignores brewing results without a matching pending request', async () => {
    await withHarness({}, (harness) => {
      harness.context.services.pendingItemUses.set('brewing-1', { kind: 'brewing', action: 'insert', item: 'blaze_powder' })
      Effect.runSync(gameplay.insertBrewingFuel(harness.context.h5a.gameplayState, 'brewing-1'))
      Effect.runSync(Ref.set(harness.context.h5a.gameplayState.itemUseResults, [
        { action: 'InsertBrewingFuel', requestId: 'unrelated', success: true, outcome: undefined },
      ]))

      runTickPostFrameGameplay(harness.context, { frame: harness.frame, movement: harness.movement, postFrame: harness.postFrame, nowSecs: MonotonicTimeSecs(2) })

      expect(harness.context.state.brewingStatus.get()).toBe('closed')
      expect(harness.context.services.pendingItemUses.has('brewing-1')).toBe(true)
    })
  })

  it.each([false, true])('settles mature harvest once with full inventory %s', async (fullInventory) => {
    const cropPosition = blockPosition(0, 64, 1)
    await withHarness({
      fullInventory,
      ownerBackedEntities: true,
      crops: { crops: [{ dimension: 'overworld', position: cropPosition, crop: 'potato_crop', growthSecs: POTATO_MATURITY_SECS }] },
    }, (harness) => {
      Effect.runSync(harness.world.chunkStore.load(chunkCoord(0, 0)))
      Effect.runSync(harness.world.chunkStore.setBlock(cropPosition, Option.getOrThrow(blockIdOf('potato_crop'))))
      const revision = Effect.runSync(harness.coordinator.revision)
      Effect.runSync(gameplay.requestPotatoHarvest(harness.context.h5a.gameplayState, 'harvest-1', cropPosition, 0.25))
      harness.context.services.pendingItemUses.set('harvest-1', { kind: 'harvest', dimension: 'overworld', position: cropPosition })
      expect(Effect.runSync(harness.world.chunkStore.getBlock(cropPosition))).toMatchObject({
        _tag: 'Block', block: Option.getOrThrow(blockIdOf('potato_crop')),
      })
      expect(Effect.runSync(harness.coordinator.revision)).toBe(revision)

      Effect.runSync(harness.runInteractions())

      const storage = Effect.runSync(harness.coordinator.snapshot(gameplay.GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema))
      const crops = Effect.runSync(harness.coordinator.snapshot(gameplay.GAMEPLAY_CROPS_OWNER_ID, CropSnapshotSchema))
      const dropped = Effect.runSync(harness.coordinator.snapshot(gameplay.GAMEPLAY_DROPPED_ITEMS_OWNER_ID, gameplay.DroppedItemOwnerSnapshotSchema))
      expect(crops.state.crops).toEqual([])
      expect(Effect.runSync(harness.world.chunkStore.getBlock(cropPosition))).toMatchObject({
        _tag: 'Block', block: Option.getOrThrow(blockIdOf('air')),
      })
      expect(storage.state.inventory.slots.filter((stack) => stack?.item === 'potato').reduce((total, stack) => total + (stack?.count ?? 0), 0)).toBe(0)
      expect(dropped.state.items).toHaveLength(1)
      expect(dropped.state.items[0]?.behaviour).toMatchObject({ item: 'potato', count: 3 })
      expect(Effect.runSync(gameplay.drainGameplayEntityStageFaults(harness.context.h5a.gameplayState))).toEqual([])

      runTickPostFrameGameplay(harness.context, { frame: harness.frame, movement: harness.movement, postFrame: harness.postFrame, nowSecs: MonotonicTimeSecs(2) })

      // The harvest lies in the world whether or not the inventory has room.
      expect(Effect.runSync(harness.context.h5a.entityManager.entities).map((entity) => entity.behaviour))
        .toMatchObject([{ _tag: 'DroppedItem', item: 'potato', count: 3 }])
      expect(Effect.runSync(harness.coordinator.snapshot(gameplay.GAMEPLAY_DROPPED_ITEMS_OWNER_ID, gameplay.DroppedItemOwnerSnapshotSchema)).state).toEqual(dropped.state)
      const committedRevision = Effect.runSync(harness.coordinator.revision)
      const liveStorage = Effect.runSync(harness.world.inventory.storageSnapshot)
      const liveEntities = Effect.runSync(harness.context.h5a.entityManager.snapshot)

      Effect.runSync(harness.runInteractions())
      runTickPostFrameGameplay(harness.context, { frame: harness.frame, movement: harness.movement, postFrame: harness.postFrame, nowSecs: MonotonicTimeSecs(2) })

      expect(Effect.runSync(harness.coordinator.revision)).toBe(committedRevision)
      expect(Effect.runSync(harness.world.inventory.storageSnapshot)).toEqual(liveStorage)
      expect(Effect.runSync(harness.context.h5a.entityManager.snapshot)).toEqual(liveEntities)
      expect(harness.context.services.pendingItemUses.size).toBe(0)
    })
  })

  it('keeps the wear and name of an item that enters the world from the dropped owner', async () => {
    await withHarness({ ownerBackedEntities: true }, (harness) => {
      Effect.runSync(harness.coordinator.commit({
        expectedRevision: Effect.runSync(harness.coordinator.revision),
        expectedDimensions: [],
        changes: [{
          ownerId: gameplay.GAMEPLAY_DROPPED_ITEMS_OWNER_ID,
          state: { items: [{
            id: 'drop-worn-hoe',
            feetPosition: { x: 0, y: 64, z: 1 },
            behaviour: { _tag: 'DroppedItem', item: 'wooden_hoe', count: 1, durability: { current: 7, max: 59 }, customName: 'Old hoe' },
          }] },
        }],
      }))

      runTickPostFrameGameplay(harness.context, { frame: harness.frame, movement: harness.movement, postFrame: harness.postFrame, nowSecs: MonotonicTimeSecs(2) })

      expect(Effect.runSync(harness.context.h5a.entityManager.entities).map((entity) => entity.behaviour))
        .toMatchObject([{ _tag: 'DroppedItem', item: 'wooden_hoe', count: 1, durability: { current: 7, max: 59 }, customName: 'Old hoe' }])
    })
  })

  it('lets an item the host spawned fall with the gameplay frame', async () => {
    await withHarness({ ownerBackedEntities: true }, (harness) => {
      Effect.runSync(harness.world.chunkStore.load(chunkCoord(0, 0)))
      const [spawned] = Effect.runSync(gameplay.spawnDroppedItems(harness.context.h5a.entityManager, [{
        item: 'dirt', count: 1, at: position(PositionAxis(4.5), PositionAxis(80), PositionAxis(4.5)),
      }]))
      runTickPostFrameGameplay(harness.context, { frame: harness.frame, movement: harness.movement, postFrame: harness.postFrame, nowSecs: MonotonicTimeSecs(2) })

      for (let tick = 0; tick < 10; tick += 1) Effect.runSync(harness.runEntities())

      const fallen = Effect.runSync(harness.context.h5a.entityManager.entities)
        .find(({ id }) => id === spawned?.id)
      expect(fallen?.feetPosition).toMatchObject({ x: 4.5, z: 4.5 })
      expect(fallen?.feetPosition.y).toBeLessThan(79)
    })
  })

  it.each(['till', 'plant', 'eat', 'ignite'])('does not repeat committed %s item-use effects', async (action) => {
    const selectedItem = action === 'till' ? 'wooden_hoe' : action === 'ignite' ? 'flint_and_steel' : 'potato'
    await withHarness({ selectedItem, hungry: action === 'eat' }, (harness) => {
      const ground = blockPosition(0, 64, 1)
      const above = blockPosition(0, 65, 1)
      Effect.runSync(harness.world.chunkStore.load(chunkCoord(0, 0)))
      Effect.runSync(harness.world.chunkStore.setBlock(ground, Option.getOrThrow(blockIdOf(action === 'plant' ? 'farmland' : 'dirt'))))
      const state = harness.context.h5a.gameplayState
      if (action === 'till') {
        Effect.runSync(gameplay.requestSoilTill(state, 'item-1', ground, 'wooden_hoe'))
        harness.context.services.pendingItemUses.set('item-1', { kind: 'till', slotIndex: 0, heldItem: 'wooden_hoe' })
      } else if (action === 'plant') {
        Effect.runSync(gameplay.requestPotatoPlanting(state, 'item-1', ground))
        harness.context.services.pendingItemUses.set('item-1', { kind: 'plant', slotIndex: 0, dimension: 'overworld' })
      } else if (action === 'eat') {
        Effect.runSync(gameplay.requestFoodUse(state, 'item-1', 'potato', Effect.runSync(harness.world.vitals.snapshot), { _tag: 'Inventory', slotIndex: 0 }))
        harness.context.services.pendingItemUses.set('item-1', { kind: 'eat', slotIndex: 0 })
      } else {
        for (const chunk of gameplay.chunkCoordsAround(above, MAX_PORTAL_WIDTH + 1)) {
          Effect.runSync(harness.world.chunkStore.load(chunk))
        }
        Effect.runSync(gameplay.requestItemUse(state, 'item-1', above, 'flint_and_steel'))
        harness.context.services.pendingItemUses.set('item-1', { kind: 'ignition', slotIndex: 0, heldItem: 'flint_and_steel', dimension: 'overworld' })
      }
      const revision = Effect.runSync(harness.coordinator.revision)

      Effect.runSync(harness.runInteractions())

      expect(Effect.runSync(Ref.get(state.itemUseResults))).toEqual([
        expect.objectContaining({ requestId: 'item-1', success: true }),
      ])
      expect(Effect.runSync(harness.coordinator.revision)).toBeGreaterThan(revision)
      expect(Effect.runSync(gameplay.drainGameplayEntityStageFaults(state))).toEqual([])
      const committedStorage = Effect.runSync(harness.coordinator.snapshot(gameplay.GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema))
      const committedCrops = Effect.runSync(harness.coordinator.snapshot(gameplay.GAMEPLAY_CROPS_OWNER_ID, CropSnapshotSchema))
      const committedVitals = Effect.runSync(harness.coordinator.snapshot(gameplay.GAMEPLAY_VITALS_OWNER_ID, gameplay.ExperienceOrbVitalsOwnerSnapshotSchema))
      const liveStorage = Effect.runSync(harness.world.inventory.storageSnapshot)
      const liveVitals = Effect.runSync(harness.world.vitals.snapshot)
      const committedRevision = Effect.runSync(harness.coordinator.revision)

      runTickPostFrameGameplay(harness.context, { frame: harness.frame, movement: harness.movement, postFrame: harness.postFrame, nowSecs: MonotonicTimeSecs(2) })
      runTickPostFrameGameplay(harness.context, { frame: harness.frame, movement: harness.movement, postFrame: harness.postFrame, nowSecs: MonotonicTimeSecs(2) })

      expect(Effect.runSync(harness.coordinator.revision)).toBe(committedRevision)
      expect(Effect.runSync(harness.coordinator.snapshot(gameplay.GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema))).toEqual(committedStorage)
      expect(Effect.runSync(harness.coordinator.snapshot(gameplay.GAMEPLAY_CROPS_OWNER_ID, CropSnapshotSchema))).toEqual(committedCrops)
      expect(Effect.runSync(harness.coordinator.snapshot(gameplay.GAMEPLAY_VITALS_OWNER_ID, gameplay.ExperienceOrbVitalsOwnerSnapshotSchema))).toEqual(committedVitals)
      expect(Effect.runSync(harness.world.inventory.storageSnapshot)).toEqual(liveStorage)
      expect(Effect.runSync(harness.world.vitals.snapshot)).toEqual(liveVitals)
      expect(harness.context.state.lastObservedItemUse.get()).toMatchObject({ requestId: 'item-1', success: true })
      expect(harness.context.services.pendingItemUses.size).toBe(0)
    })
  })

  const hoverWithOpenAirAhead = (harness: Harness) => {
    for (const cz of [-1, 0]) Effect.runSync(harness.world.chunkStore.load(chunkCoord(0, cz)))
    Effect.runSync(harness.world.player.restore({
      feetPosition: position(PositionAxis(8.5), PositionAxis(200), PositionAxis(14.5)),
      yawRadians: AngleRadians(0),
      pitchRadians: AngleRadians(0),
    }, 'overworld'))
    Effect.runSync(harness.syncPlayerOwner())
  }

  it('puts the thrower of a pearl in front of the wall it hits, clear of suffocation', async () => {
    await withHarness({ useTriggered: true, selectedItem: 'ender_pearl' }, (harness) => {
      hoverWithOpenAirAhead(harness)
      const { chunkStore } = harness.world
      for (const x of [7, 8, 9]) {
        for (const y of [200, 201, 202]) {
          Effect.runSync(chunkStore.setBlock(blockPosition(x, y, 11), Option.getOrThrow(blockIdOf('stone'))))
        }
      }

      runTickPostFrameGameplay(harness.context, { frame: harness.frame, movement: harness.movement, postFrame: harness.postFrame, nowSecs: MonotonicTimeSecs(2) })
      Effect.runSync(harness.runInteractions())

      const { feetPosition } = Effect.runSync(harness.coordinator.snapshot(gameplay.GAMEPLAY_PLAYER_OWNER_ID, PlayerServiceSnapshotSchema)).state.pose
      expect(feetPosition.z).toBeGreaterThanOrEqual(12.3 - 1e-9)
      expect(feetPosition.z).toBeLessThan(12.45)
      expect(suffocationAt(chunkStore, feetPosition)).toEqual([])
    })
  })

  it('settles a pearl consumption, displacement, and damage once', async () => {
    await withHarness({ useTriggered: true, selectedItem: 'ender_pearl' }, (harness) => {
      hoverWithOpenAirAhead(harness)
      const playerBefore = Effect.runSync(harness.coordinator.snapshot(gameplay.GAMEPLAY_PLAYER_OWNER_ID, PlayerServiceSnapshotSchema))
      const vitalsBefore = Effect.runSync(harness.coordinator.snapshot(gameplay.GAMEPLAY_VITALS_OWNER_ID, gameplay.ExperienceOrbVitalsOwnerSnapshotSchema))
      const revision = Effect.runSync(harness.coordinator.revision)
      runTickPostFrameGameplay(harness.context, { frame: harness.frame, movement: harness.movement, postFrame: harness.postFrame, nowSecs: MonotonicTimeSecs(2) })
      expect(Effect.runSync(harness.coordinator.revision)).toBe(revision)
      expect(Effect.runSync(harness.coordinator.snapshot(gameplay.GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema)).state.inventory.slots[0]?.count).toBe(1)

      Effect.runSync(harness.runInteractions())

      const playerAfter = Effect.runSync(harness.coordinator.snapshot(gameplay.GAMEPLAY_PLAYER_OWNER_ID, PlayerServiceSnapshotSchema))
      const vitalsAfter = Effect.runSync(harness.coordinator.snapshot(gameplay.GAMEPLAY_VITALS_OWNER_ID, gameplay.ExperienceOrbVitalsOwnerSnapshotSchema))
      expect(Effect.runSync(harness.coordinator.snapshot(gameplay.GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema)).state.inventory.slots[0]).toBeUndefined()
      expect(playerAfter.state.pose.feetPosition).not.toEqual(playerBefore.state.pose.feetPosition)
      expect(vitalsAfter.state.vitals.healthPoints).toBe(vitalsBefore.state.vitals.healthPoints - gameplay.ENDER_PEARL_DAMAGE)
      expect(Effect.runSync(gameplay.drainGameplayEntityStageFaults(harness.context.h5a.gameplayState))).toEqual([])
      const committedRevision = Effect.runSync(harness.coordinator.revision)
      const livePose = Effect.runSync(harness.world.player.pose)
      const liveStorage = Effect.runSync(harness.world.inventory.storageSnapshot)
      const frame = { ...harness.frame, useTriggered: false }

      runTickPostFrameGameplay(harness.context, { frame, movement: harness.movement, postFrame: harness.postFrame, nowSecs: MonotonicTimeSecs(2) })
      Effect.runSync(harness.runInteractions())
      runTickPostFrameGameplay(harness.context, { frame, movement: harness.movement, postFrame: harness.postFrame, nowSecs: MonotonicTimeSecs(2) })

      expect(Effect.runSync(harness.coordinator.revision)).toBe(committedRevision)
      expect(Effect.runSync(harness.world.player.pose)).toEqual(livePose)
      expect(Effect.runSync(harness.world.inventory.storageSnapshot)).toEqual(liveStorage)
      expect(harness.damageCalls).toEqual([])
    })
  })

  it('publishes fixed player pose and grounded state', async () => {
    await withHarness({}, (harness) => {
      runTickPostFrameGameplay(harness.context, {
        frame: harness.frame,
        movement: harness.movement,
        postFrame: harness.postFrame,
        nowSecs: MonotonicTimeSecs(2),
      })

      expect(harness.canvasAttributes.get('data-player-feet')).toBe('12.35,64.23,-7.89')
      expect(harness.canvasAttributes.get('data-player-grounded')).toBe('true')
    })
  })

  it('uses the end feature for an eye of ender and renders its UI route', async () => {
    await withHarness({
      useTriggered: true,
      selectedItem: 'eye_of_ender',
      endFeatureResult: true,
    }, (harness) => {
      expect(harness.frame.useTriggered).toBe(true)
      expect(Effect.runSync(harness.world.inventory.snapshot).slots[0]?.item).toBe('eye_of_ender')

      runTickPostFrameGameplay(harness.context, {
        frame: harness.frame,
        movement: harness.movement,
        postFrame: harness.postFrame,
        nowSecs: MonotonicTimeSecs(2),
      })

      expect(harness.endFeatureCalls.get()).toBe(1)
      expect(harness.playerUiCalls.get()).toBe(1)
    })
  })

  it.each([
    { from: 'end', shown: 1 },
    { from: 'nether', shown: 0 },
  ] as const)('shows the first ending $shown times to a player who walked out of the $from', async ({ from, shown }) => {
    await withHarness({}, (harness) => {
      const showFirstEnding = vi.fn()
      runTickPostFrameGameplay({ ...harness.context, services: { ...harness.context.services, showFirstEnding } }, {
        frame: harness.frame,
        movement: { ...harness.movement, dimensionBeforeFrame: from },
        postFrame: { ...harness.postFrame, dimensionChanged: true, dimensionAfterFrame: 'overworld' },
        nowSecs: MonotonicTimeSecs(2),
      })

      expect(showFirstEnding).toHaveBeenCalledTimes(shown)
    })
  })

  it('leaves the vehicle behind when a portal takes its rider to another dimension', async () => {
    await withHarness({}, (harness) => {
      const { h5a, services, state } = harness.context
      const vehicleService = Effect.runSync(makeVehicleService())
      const vehicles = () => Effect.runSync(vehicleService.vehicles)
      const { feetPosition } = Effect.runSync(harness.world.player.pose)
      const boat = Effect.runSync(vehicleService.spawn('boat', 'overworld', feetPosition, AngleRadians(0)))
      Effect.runSync(vehicleService.mount(boat.id, services.localVehicleOccupant))
      state.mountedVehicleId.set(String(boat.id))
      const context: H5cTickContext = {
        ...harness.context,
        h5a: { ...h5a, vehicleById: (id) => vehicles().find((vehicle) => String(vehicle.id) === id) },
        services: { ...services, vehicleService, vehicleList: vehicles },
      }
      const step = (dimensionChanged: boolean) => runTickPostFrameGameplay(context, {
        frame: harness.frame,
        movement: harness.movement,
        postFrame: { ...harness.postFrame, dimensionChanged, dimensionAfterFrame: dimensionChanged ? 'end' : 'overworld' },
        nowSecs: MonotonicTimeSecs(2),
      })

      step(false)
      expect(state.mountedVehicleId.get()).toBe(String(boat.id))
      step(true)
      expect(state.mountedVehicleId.get()).toBeUndefined()
      expect(vehicles().map(({ occupant }) => occupant)).toEqual([undefined])
    })
  })

  it('opens the nearby villager trade on a use trigger', async () => {
    const villager: PersistedVillager = {
      id: 'villager-7',
      profession: 'farmer',
      dimension: 'overworld',
      feetPosition: position(PositionAxis(12.346), PositionAxis(64.234), PositionAxis(-7.891)),
    }

    await withHarness({
      useTriggered: true,
      nearbyVillager: villager,
    }, (harness) => {
      expect(harness.frame.useTriggered).toBe(true)

      runTickPostFrameGameplay(harness.context, {
        frame: harness.frame,
        movement: harness.movement,
        postFrame: harness.postFrame,
        nowSecs: MonotonicTimeSecs(2),
      })

      expect(harness.tradeOpenCalls).toEqual([{ open: true, villagerId: 'villager-7' }])
    })
  })

  it.each([
    ['crafting_table', [[true, 'craftingTable']]],
    ['furnace', [[true, 'furnace']]],
    ['enchanting_table', [[true, 'enchanting', { x: 0, y: 54, z: -1 }]]],
    // The brewing stand opens through its own callback, not the inventory screen.
    ['brewing_stand', []],
  ] as const)('does not cast a rod aimed at a %s', async (block, screens) => {
    await withHarness({ useTriggered: true, selectedItem: 'fishing_rod', fishingHasWater: true }, (harness) => {
      const feet = Effect.runSync(harness.world.player.pose).feetPosition
      for (const cz of [-1, 0]) Effect.runSync(harness.world.chunkStore.load(chunkCoord(0, cz)))
      Effect.runSync(harness.world.chunkStore.setBlock(
        blockPosition(0, Math.floor(feet.y + 1.62), -1),
        Option.getOrThrow(blockIdOf(block)),
      ))

      const opened: Array<ReadonlyArray<unknown>> = []
      const services = { ...harness.context.services, setInventoryOpen: (...args: ReadonlyArray<unknown>) => { opened.push(args) } }

      const h5a = { ...harness.context.h5a, furnaceStates: new Map() }

      runTickPostFrameGameplay({ ...harness.context, h5a, services }, {
        frame: harness.frame,
        movement: harness.movement,
        // The fixture's post-frame pose is elsewhere; aim from where the player stands.
        postFrame: { ...harness.postFrame, postFramePose: Effect.runSync(harness.world.player.pose) },
        nowSecs: MonotonicTimeSecs(2),
      })

      expect(harness.fishingResults).toEqual([])
      expect(opened).toEqual(screens)
    })
  })

  it.each(['water_bucket', 'ender_pearl'] as const)('opens a furnace without using a held %s', async (selectedItem) => {
    const target = {
      position: position(PositionAxis(0), PositionAxis(54), PositionAxis(-1)),
      adjacentPosition: position(PositionAxis(0), PositionAxis(54), PositionAxis(0)),
      block: Option.getOrThrow(blockIdOf('furnace')),
    }
    await withHarness({ useTriggered: true, selectedItem, targetedBlock: target }, (harness) => {
      for (const cz of [-1, 0]) Effect.runSync(harness.world.chunkStore.load(chunkCoord(0, cz)))
      Effect.runSync(harness.world.chunkStore.setBlock(blockPosition(0, 54, -1), target.block))
      Effect.runSync(harness.syncPlayerOwner())
      const before = Effect.runSync(harness.world.inventory.storageSnapshot)
      const playerBefore = Effect.runSync(harness.world.player.pose)
      const opened: Array<ReadonlyArray<unknown>> = []
      const services = { ...harness.context.services, setInventoryOpen: (...args: ReadonlyArray<unknown>) => { opened.push(args) } }
      const h5a = { ...harness.context.h5a, furnaceStates: new Map() }
      runTickPostFrameGameplay({ ...harness.context, h5a, services }, {
        frame: harness.frame,
        movement: harness.movement,
        postFrame: { ...harness.postFrame, postFramePose: playerBefore },
        nowSecs: MonotonicTimeSecs(2),
      })
      Effect.runSync(harness.runInteractions())
      expect(opened).toEqual([[true, 'furnace']])
      expect(Effect.runSync(harness.world.inventory.storageSnapshot)).toEqual(before)
      expect(Effect.runSync(harness.world.player.pose)).toEqual(playerBefore)
      expect(Effect.runSync(harness.world.chunkStore.getBlock(blockPosition(0, 54, 0)))).toMatchObject({ _tag: 'Block', block: Option.getOrThrow(blockIdOf('air')) })
      expect(harness.attributes.has('data-bucket-result')).toBe(false)
    })
  })

  it.each((['water_bucket', 'ender_pearl'] as const).flatMap((selectedItem) =>
    (['door', 'door_open'] as const).map((block) => ({ selectedItem, block })),
  ))('sends $selectedItem use in multiplayer when targeting $block', async ({ selectedItem, block }) => {
    const target = {
      position: position(PositionAxis(0), PositionAxis(54), PositionAxis(-1)),
      adjacentPosition: position(PositionAxis(0), PositionAxis(55), PositionAxis(-1)),
      block: Option.getOrThrow(blockIdOf(block)),
    }
    await withHarness({ useTriggered: true, selectedItem, targetedBlock: target }, (harness) => {
      for (const cz of [-1, 0]) Effect.runSync(harness.world.chunkStore.load(chunkCoord(0, cz)))
      Effect.runSync(harness.world.chunkStore.setBlock(blockPosition(0, 54, -1), target.block))
      harness.context.h5a.state.multiplayerHandshakeComplete.set(true)
      const sendEntityCommand = vi.fn()
      const h5a = { ...harness.context.h5a, multiplayer: { query: { player: 'alice' }, players: new Map() } as unknown as NonNullable<H5aTickContext['multiplayer']> }
      const services = { ...harness.context.services, multiplayerClient: { ...harness.context.services.multiplayerClient, sendEntityCommand } }
      runTickPostFrameGameplay({ ...harness.context, h5a, services }, {
        frame: harness.frame, movement: harness.movement,
        postFrame: { ...harness.postFrame, postFramePose: Effect.runSync(harness.world.player.pose) },
        nowSecs: MonotonicTimeSecs(2),
      })
      expect(sendEntityCommand).toHaveBeenCalledWith({ _tag: selectedItem === 'water_bucket' ? 'BucketUseCommand' : 'EnderPearlCommand' })
    })
  })

  it.each(['water_bucket', 'ender_pearl'] as const)('does not send %s use when multiplayer routes to a furnace', async (selectedItem) => {
    const target = {
      position: position(PositionAxis(0), PositionAxis(54), PositionAxis(-1)),
      adjacentPosition: position(PositionAxis(0), PositionAxis(55), PositionAxis(-1)),
      block: Option.getOrThrow(blockIdOf('furnace')),
    }
    await withHarness({ useTriggered: true, selectedItem, targetedBlock: target }, (harness) => {
      for (const cz of [-1, 0]) Effect.runSync(harness.world.chunkStore.load(chunkCoord(0, cz)))
      Effect.runSync(harness.world.chunkStore.setBlock(blockPosition(0, 54, -1), target.block))
      harness.context.h5a.state.multiplayerHandshakeComplete.set(true)
      const sendEntityCommand = vi.fn()
      const h5a = { ...harness.context.h5a, furnaceStates: new Map(), multiplayer: { query: { player: 'alice' }, players: new Map() } as unknown as NonNullable<H5aTickContext['multiplayer']> }
      const services = { ...harness.context.services, multiplayerClient: { ...harness.context.services.multiplayerClient, sendEntityCommand } }
      runTickPostFrameGameplay({ ...harness.context, h5a, services }, {
        frame: harness.frame, movement: harness.movement,
        postFrame: { ...harness.postFrame, postFramePose: Effect.runSync(harness.world.player.pose) },
        nowSecs: MonotonicTimeSecs(2),
      })
      expect(sendEntityCommand).not.toHaveBeenCalled()
      expect(harness.context.state.multiplayerRejection.get()).toContain('Furnace is not present')
    })
  })

  it('opens a furnace when an empty bucket targets it', async () => {
    const target = {
      position: position(PositionAxis(0), PositionAxis(54), PositionAxis(-1)),
      adjacentPosition: position(PositionAxis(0), PositionAxis(54), PositionAxis(0)),
      block: Option.getOrThrow(blockIdOf('furnace')),
    }
    await withHarness({ useTriggered: true, selectedItem: 'bucket', bucketTargetedBlock: target }, (harness) => {
      const feet = Effect.runSync(harness.world.player.pose).feetPosition
      for (const cz of [-1, 0]) Effect.runSync(harness.world.chunkStore.load(chunkCoord(0, cz)))
      Effect.runSync(harness.world.chunkStore.setBlock(
        blockPosition(0, Math.floor(feet.y + 1.62), -1),
        Option.getOrThrow(blockIdOf('furnace')),
      ))
      Effect.runSync(harness.syncPlayerOwner())
      const opened: Array<ReadonlyArray<unknown>> = []
      const services = { ...harness.context.services, setInventoryOpen: (...args: ReadonlyArray<unknown>) => { opened.push(args) } }
      const h5a = { ...harness.context.h5a, furnaceStates: new Map() }
      runTickPostFrameGameplay({ ...harness.context, h5a, services }, {
        frame: harness.frame,
        movement: harness.movement,
        postFrame: { ...harness.postFrame, postFramePose: Effect.runSync(harness.world.player.pose) },
        nowSecs: MonotonicTimeSecs(2),
      })
      expect(harness.attributes.has('data-bucket-result')).toBe(false)
      expect(opened).toEqual([[true, 'furnace']])
      expect(Effect.runSync(harness.world.inventory.snapshot).slots[0]?.item).toBe('bucket')
    })
  })

  it.each(['water_bucket', 'ender_pearl'] as const)('uses a held %s on a furnace while sneaking', async (selectedItem) => {
    const target = {
      position: position(PositionAxis(0), PositionAxis(54), PositionAxis(-1)),
      adjacentPosition: position(PositionAxis(0), PositionAxis(54), PositionAxis(0)),
      block: Option.getOrThrow(blockIdOf('furnace')),
    }
    await withHarness({ useTriggered: true, selectedItem, targetedBlock: target }, (harness) => {
      for (const cz of [-1, 0]) Effect.runSync(harness.world.chunkStore.load(chunkCoord(0, cz)))
      Effect.runSync(harness.world.chunkStore.setBlock(blockPosition(0, 54, -1), target.block))
      Effect.runSync(harness.syncPlayerOwner())
      const opened: Array<ReadonlyArray<unknown>> = []
      const services = { ...harness.context.services, setInventoryOpen: (...args: ReadonlyArray<unknown>) => { opened.push(args) } }
      const h5a = { ...harness.context.h5a, furnaceStates: new Map() }
      runTickPostFrameGameplay({ ...harness.context, h5a, services }, {
        frame: { ...harness.frame, held: (action) => action === 'sneak' ? 1 : 0 },
        movement: harness.movement,
        postFrame: { ...harness.postFrame, postFramePose: Effect.runSync(harness.world.player.pose) },
        nowSecs: MonotonicTimeSecs(2),
      })
      Effect.runSync(harness.runInteractions())
      expect(opened).toEqual([])
      if (selectedItem === 'water_bucket') expect(harness.attributes.get('data-bucket-result')).toBe('Placed')
      else expect(Effect.runSync(harness.coordinator.snapshot(gameplay.GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema)).state.inventory.slots[0]).toBeUndefined()
    })
  })

  it.each(['oak_boat', 'minecart'] as const)('opens a furnace instead of placing a held %s', async (selectedItem) => {
    await withHarness({ useTriggered: true, selectedItem }, (harness) => {
      const feet = Effect.runSync(harness.world.player.pose).feetPosition
      for (const cz of [-1, 0]) Effect.runSync(harness.world.chunkStore.load(chunkCoord(0, cz)))
      Effect.runSync(harness.world.chunkStore.setBlock(
        blockPosition(0, Math.floor(feet.y + 1.62), -1),
        Option.getOrThrow(blockIdOf('furnace')),
      ))

      const opened: Array<ReadonlyArray<unknown>> = []
      const services = { ...harness.context.services, setInventoryOpen: (...args: ReadonlyArray<unknown>) => { opened.push(args) } }
      const h5a = { ...harness.context.h5a, furnaceStates: new Map() }

      runTickPostFrameGameplay({ ...harness.context, h5a, services }, {
        frame: harness.frame,
        movement: harness.movement,
        postFrame: { ...harness.postFrame, postFramePose: Effect.runSync(harness.world.player.pose) },
        nowSecs: MonotonicTimeSecs(2),
      })

      expect(opened).toEqual([[true, 'furnace']])
      expect(Effect.runSync(harness.world.inventory.snapshot).slots[0]?.item).toBe(selectedItem)
    })
  })

  it.each([
    { item: 'minecart', block: 'rail', sneak: false, expectedY: 54 },
    { item: 'oak_boat', block: 'furnace', sneak: true, expectedY: 55 },
  ] as const)('places $item while targeting $block with sneak=$sneak', async ({ item, block, sneak, expectedY }) => {
    const target = {
      position: position(PositionAxis(0), PositionAxis(54), PositionAxis(-1)),
      adjacentPosition: position(PositionAxis(0), PositionAxis(55), PositionAxis(-1)),
      block: Option.getOrThrow(blockIdOf(block)),
    }
    await withHarness({ useTriggered: true, selectedItem: item, targetedBlock: target }, (harness) => {
      for (const cz of [-1, 0]) Effect.runSync(harness.world.chunkStore.load(chunkCoord(0, cz)))
      Effect.runSync(harness.world.chunkStore.setBlock(blockPosition(0, 54, -1), target.block))
      const vehicleService = Effect.runSync(makeVehicleService())
      const services = { ...harness.context.services, vehicleService }
      const h5a = { ...harness.context.h5a, furnaceStates: new Map() }
      runTickPostFrameGameplay({ ...harness.context, h5a, services }, {
        frame: { ...harness.frame, held: (action) => action === 'sneak' && sneak ? 1 : 0 },
        movement: harness.movement,
        postFrame: { ...harness.postFrame, postFramePose: Effect.runSync(harness.world.player.pose) },
        nowSecs: MonotonicTimeSecs(2),
      })
      const vehicles = Effect.runSync(vehicleService.vehicles)
      expect(vehicles).toHaveLength(1)
      expect(vehicles[0]).toMatchObject({ type: item === 'minecart' ? 'minecart' : 'boat', position: { x: 0.5, y: expectedY, z: -0.5 } })
    })
  })

  it.each((['oak_boat', 'minecart'] as const).flatMap((selectedItem) =>
    (['door', 'door_open', 'repeater', 'stone_button'] as const).map((block) => ({ selectedItem, block })),
  ))('sends vehicle use in multiplayer when $selectedItem targets $block', async ({ selectedItem, block }) => {
    const target = {
      position: position(PositionAxis(0), PositionAxis(54), PositionAxis(-1)),
      adjacentPosition: position(PositionAxis(0), PositionAxis(55), PositionAxis(-1)),
      block: Option.getOrThrow(blockIdOf(block)),
    }
    await withHarness({ useTriggered: true, selectedItem, targetedBlock: target }, (harness) => {
      for (const cz of [-1, 0]) Effect.runSync(harness.world.chunkStore.load(chunkCoord(0, cz)))
      Effect.runSync(harness.world.chunkStore.setBlock(blockPosition(0, 54, -1), target.block))
      harness.context.h5a.state.multiplayerHandshakeComplete.set(true)
      const sendEntityCommand = vi.fn()
      const h5a = { ...harness.context.h5a, multiplayer: { query: { player: 'alice' }, players: new Map() } as unknown as NonNullable<H5aTickContext['multiplayer']> }
      const services = { ...harness.context.services, multiplayerClient: { ...harness.context.services.multiplayerClient, sendEntityCommand } }
      runTickPostFrameGameplay({ ...harness.context, h5a, services }, {
        frame: harness.frame,
        movement: harness.movement,
        postFrame: { ...harness.postFrame, postFramePose: Effect.runSync(harness.world.player.pose) },
        nowSecs: MonotonicTimeSecs(2),
      })
      expect(sendEntityCommand).toHaveBeenCalledWith({ _tag: 'VehicleUseCommand' })
    })
  })

  it('keeps bottles in the stand where they were placed', async () => {
    const target = (x: number) => ({
      position: position(PositionAxis(x), PositionAxis(64), PositionAxis(-6)),
      adjacentPosition: position(PositionAxis(x), PositionAxis(65), PositionAxis(-6)),
      block: Option.getOrThrow(blockIdOf('brewing_stand')),
    })
    await withHarness({ useTriggered: true }, (harness) => {
      const open = (x: number) => {
        const context = { ...harness.context, services: { ...harness.context.services, targetedBlock: () => Effect.succeed(target(x)) } }
        runTickPostFrameGameplay(context, { frame: harness.frame, movement: harness.movement, postFrame: harness.postFrame, nowSecs: MonotonicTimeSecs(2) })
      }
      const snapshot = () => Effect.runSync(harness.context.services.brewingService.snapshot.pipe(Effect.provideService(WorldCommitCoordinator, harness.coordinator)))
      open(4)
      Effect.runSync(harness.context.services.brewingService.setBottle(0, Result.getOrThrow(itemStack('water_bottle', StackCount(1)))).pipe(Effect.provideService(WorldCommitCoordinator, harness.coordinator)))
      open(5)
      expect(harness.brewingOpenCalls.at(-1)?.standAt?.x).toBe(5)
      expect(snapshot().bottles[0]).toBeUndefined()
      open(4)
      expect(snapshot().bottles[0]?.item).toBe('water_bottle')
    })
  })

  it('records the targeted brewing stand before opening it', async () => {
    const target = {
      position: position(PositionAxis(4), PositionAxis(64), PositionAxis(-6)),
      adjacentPosition: position(PositionAxis(4), PositionAxis(65), PositionAxis(-6)),
      block: Option.getOrThrow(blockIdOf('brewing_stand')),
    }
    await withHarness({ useTriggered: true, targetedBlock: target }, (harness) => {
      runTickPostFrameGameplay(harness.context, {
        frame: harness.frame,
        movement: harness.movement,
        postFrame: harness.postFrame,
        nowSecs: MonotonicTimeSecs(2),
      })

      expect(harness.brewingOpenCalls).toEqual([{ open: true, standAt: { x: 4, y: 64, z: -6 } }])
    })
  })

  it('opens another stand after a fuel insertion fails without a result', async () => {
    const target = (x: number) => ({
      position: position(PositionAxis(x), PositionAxis(64), PositionAxis(-6)),
      adjacentPosition: position(PositionAxis(x), PositionAxis(65), PositionAxis(-6)),
      block: Option.getOrThrow(blockIdOf('brewing_stand')),
    })
    await withHarness({ useTriggered: true, selectedItem: 'blaze_powder' }, (harness) => {
      const open = (x: number) => runTickPostFrameGameplay(
        { ...harness.context, services: { ...harness.context.services, targetedBlock: () => Effect.succeed(target(x)) } },
        { frame: harness.frame, movement: harness.movement, postFrame: harness.postFrame, nowSecs: MonotonicTimeSecs(2) },
      )
      open(4)
      const service = harness.context.services.brewingService
      Effect.runSync(service.restore({
        ...Result.getOrThrow(emptyBrewingState()),
        fuel: Result.getOrThrow(itemStack('blaze_powder', StackCount(64))),
      }).pipe(Effect.provideService(WorldCommitCoordinator, harness.coordinator)))
      Effect.runSync(gameplay.insertBrewingFuel(harness.context.h5a.gameplayState, 'fuel-stuck'))
      harness.context.services.pendingItemUses.set('fuel-stuck', { kind: 'brewing', action: 'insert', item: 'blaze_powder' })
      Effect.runSync(harness.runInteractions())
      expect(Effect.runSync(Ref.get(harness.context.h5a.gameplayState.pendingItemUses))).toEqual([])
      runTickPostFrameGameplay(harness.context, { frame: { ...harness.frame, useTriggered: false }, movement: harness.movement, postFrame: harness.postFrame, nowSecs: MonotonicTimeSecs(2) })
      open(5)
      expect(harness.brewingOpenCalls.map((call) => call.standAt?.x)).toEqual([4, 5])
      expect(harness.context.services.pendingItemUses.has('fuel-stuck')).toBe(false)
    })
  })

  it('reports a failed brewing stand binding without opening it', async () => {
    const target = {
      position: position(PositionAxis(4), PositionAxis(64), PositionAxis(-6)),
      adjacentPosition: position(PositionAxis(4), PositionAxis(65), PositionAxis(-6)),
      block: Option.getOrThrow(blockIdOf('brewing_stand')),
    }
    await withHarness({ useTriggered: true, targetedBlock: target }, (harness) => {
      const failure = new Error('binding failed')
      const warning = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
      try {
        const brewingStands = { ...harness.context.services.brewingStands, bind: () => Effect.fail(failure) }
        const context = { ...harness.context, services: { ...harness.context.services, brewingStands } }
        runTickPostFrameGameplay(context, { frame: harness.frame, movement: harness.movement, postFrame: harness.postFrame, nowSecs: MonotonicTimeSecs(2) })
        expect(harness.brewingOpenCalls).toEqual([])
        expect(warning).toHaveBeenCalledWith('Unable to open brewing stand', failure)
      } finally {
        warning.mockRestore()
      }
    })
  })

  it('settles a broken stand after a fuel insertion fails without a result', async () => {
    await withHarness({ selectedItem: 'blaze_powder' }, (harness) => {
      const at = blockPosition(1, 64, 1)
      const service = harness.context.services.brewingService
      const stands = harness.context.services.brewingStands
      Effect.runSync(harness.world.inventory.add('nether_wart', 1))
      Effect.runSync(harness.coordinator.commit({
        expectedRevision: Effect.runSync(harness.coordinator.revision), expectedDimensions: [],
        changes: [{ ownerId: gameplay.GAMEPLAY_PLAYER_STORAGE_OWNER_ID, state: Effect.runSync(harness.world.inventory.storageSnapshot) }],
      }))
      Effect.runSync(harness.world.chunkStore.load(chunkCoord(0, 0)))
      Effect.runSync(harness.world.chunkStore.setBlock(at, Option.getOrThrow(blockIdOf('brewing_stand'))))
      Effect.runSync(stands.bind('overworld', at, service, harness.coordinator))
      Effect.runSync(service.restore({
        ...Result.getOrThrow(emptyBrewingState()),
        fuel: Result.getOrThrow(itemStack('blaze_powder', StackCount(64))),
      }).pipe(Effect.provideService(WorldCommitCoordinator, harness.coordinator)))
      Effect.runSync(gameplay.insertBrewingFuel(harness.context.h5a.gameplayState, 'fuel-stuck'))
      harness.context.services.pendingItemUses.set('fuel-stuck', { kind: 'brewing', action: 'insert', item: 'blaze_powder' })
      Effect.runSync(harness.runInteractions())
      expect(Effect.runSync(Ref.get(harness.context.h5a.gameplayState.pendingItemUses))).toEqual([])
      expect(harness.context.services.pendingItemUses.has('fuel-stuck')).toBe(true)

      const batch = Schema.decodeUnknownSync(WorldWriteBatchSchema)({
        world: harness.coordinator.worldId,
        expectedWorldRevision: Effect.runSync(harness.coordinator.revision),
        dimension: 'overworld',
        expectedDimensionRevision: Effect.runSync(harness.coordinator.dimensionRevision('overworld')),
        edits: [{ position: at, block: Option.getOrThrow(blockIdOf('air')) }],
      })
      const wrapped = wrapContainerBreakCommit(harness.coordinator, {
        inventory: harness.world.inventory, metadata: createItemMetadataStore(), getTick: () => 5,
        markDirty: () => undefined, brewing: stands,
      })
      Effect.runSync(wrapped.commit({
        expectedRevision: batch.expectedWorldRevision,
        expectedDimensions: [{ dimension: batch.dimension, expectedRevision: batch.expectedDimensionRevision }],
        changes: [], blockWrite: batch,
      }))
      Effect.runSync(gameplay.insertBrewingIngredient(harness.context.h5a.gameplayState, 'ingredient-wait', 'nether_wart'))
      harness.context.services.pendingItemUses.set('ingredient-wait', { kind: 'brewing', action: 'insert', item: 'nether_wart' })
      Effect.runSync(service.setBottle(0, Result.getOrThrow(itemStack('water_bottle', StackCount(1)))).pipe(Effect.provideService(WorldCommitCoordinator, harness.coordinator)))
      runTickPostFrameGameplay(harness.context, { frame: harness.frame, movement: harness.movement, postFrame: harness.postFrame, nowSecs: MonotonicTimeSecs(2) })
      expect(harness.context.services.pendingItemUses.has('fuel-stuck')).toBe(false)
      expect(harness.context.services.pendingItemUses.has('ingredient-wait')).toBe(true)
      expect(stands.isBroken()).toBe(true)
      expect(Effect.runSync(stands.snapshot(service, harness.coordinator))).toEqual({ stands: [] })
      Effect.runSync(harness.runInteractions())
      runTickPostFrameGameplay(harness.context, { frame: harness.frame, movement: harness.movement, postFrame: harness.postFrame, nowSecs: MonotonicTimeSecs(2) })
      expect(harness.context.services.pendingItemUses.has('ingredient-wait')).toBe(false)
      expect(stands.isBroken()).toBe(false)
      expect(Effect.runSync(stands.snapshot(service, harness.coordinator))).toEqual({ stands: [] })
      const drops = Effect.runSync(harness.coordinator.snapshot(gameplay.GAMEPLAY_DROPPED_ITEMS_OWNER_ID, gameplay.DroppedItemOwnerSnapshotSchema)).state.items
      expect(drops.map((drop) => [drop.behaviour.item, drop.behaviour.count])).toEqual([['blaze_powder', 64], ['water_bottle', 1], ['nether_wart', 1]])
      const inventory = Effect.runSync(harness.coordinator.snapshot(gameplay.GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema)).state.inventory.slots
      expect(inventory.filter((stack) => stack !== undefined).map((stack) => [stack.item, stack.count])).toEqual([['blaze_powder', 1]])
    })
  })

  it('does not switch stands while a brewing insertion is pending', async () => {
    const target = (x: number) => ({
      position: position(PositionAxis(x), PositionAxis(64), PositionAxis(-6)),
      adjacentPosition: position(PositionAxis(x), PositionAxis(65), PositionAxis(-6)),
      block: Option.getOrThrow(blockIdOf('brewing_stand')),
    })
    await withHarness({ useTriggered: true }, (harness) => {
      const open = (x: number) => runTickPostFrameGameplay(
        { ...harness.context, services: { ...harness.context.services, targetedBlock: () => Effect.succeed(target(x)) } },
        { frame: harness.frame, movement: harness.movement, postFrame: harness.postFrame, nowSecs: MonotonicTimeSecs(2) },
      )
      open(4)
      harness.context.services.pendingItemUses.set('pending-bottle', { kind: 'brewing', action: 'insert', item: 'water_bottle' })
      open(5)
      expect(harness.brewingOpenCalls).toHaveLength(1)
      Effect.runSync(harness.context.services.brewingService.setBottle(0, Result.getOrThrow(itemStack('water_bottle', StackCount(1)))).pipe(Effect.provideService(WorldCommitCoordinator, harness.coordinator)))
      harness.context.services.pendingItemUses.delete('pending-bottle')
      open(5)
      open(4)
      expect(Effect.runSync(harness.context.services.brewingService.snapshot.pipe(Effect.provideService(WorldCommitCoordinator, harness.coordinator))).bottles[0]?.item).toBe('water_bottle')
    })
  })

  it('casts a local fishing rod into water and records the fishing session', async () => {
    const target = {
      position: position(PositionAxis(2), PositionAxis(64), PositionAxis(-3)),
      adjacentPosition: position(PositionAxis(2), PositionAxis(65), PositionAxis(-3)),
      block: Option.getOrThrow(blockIdOf('water')),
    }
    await withHarness({
      useTriggered: true,
      selectedItem: 'fishing_rod',
      targetedBlock: target,
      fishingHasWater: true,
    }, (harness) => {
      expect(harness.frame.useTriggered).toBe(true)
      expect(Effect.runSync(harness.world.inventory.snapshot).slots[0]?.item).toBe('fishing_rod')

      runTickPostFrameGameplay(harness.context, {
        frame: harness.frame,
        movement: harness.movement,
        postFrame: harness.postFrame,
        nowSecs: MonotonicTimeSecs(2),
      })

      expect(harness.fishingResults).toEqual(['cast'])
      expect(harness.context.h5a.state.fishingWater.get()).toEqual({
        dimension: 'overworld',
        position: target.position,
      })
    })
  })

  it('requests stone placement at the cell adjacent to the targeted block', async () => {
    await withHarness({ useTriggered: true, selectedItem: 'stone' }, (harness) => {
      const supportPosition = blockPosition(0, 65, -2)
      Effect.runSync(harness.world.worldgenChunkStore.load(chunkCoord(0, -1)))
      Effect.runSync(harness.world.player.restore({
        feetPosition: position(PositionAxis(0.5), PositionAxis(64), PositionAxis(0.5)),
        yawRadians: AngleRadians(0),
        pitchRadians: AngleRadians(0),
      }, 'overworld'))
      Effect.runSync(harness.syncPlayerOwner())
      Effect.runSync(harness.world.chunkStore.setBlock(supportPosition, Option.getOrThrow(blockIdOf('stone'))))
      expect(harness.frame.useTriggered).toBe(true)
      expect(Effect.runSync(harness.world.inventory.snapshot).slots[0]?.item).toBe('stone')
      expect(Effect.runSync(harness.world.chunkStore.getBlock(supportPosition))).toMatchObject({
        _tag: 'Block',
        block: Option.getOrThrow(blockIdOf('stone')),
      })

      runTickPostFrameGameplay(harness.context, {
        frame: harness.frame,
        movement: harness.movement,
        postFrame: harness.postFrame,
        nowSecs: MonotonicTimeSecs(2),
      })

      expect([...harness.context.services.pendingBlockPlacements.values()]).toEqual([{
        dimension: 'overworld',
        item: 'stone',
        position: { x: 0, y: 65, z: -1 },
      }])
      expect(harness.context.state.placementsRequested.get()).toBe(1)
    })
  })

  const blockTarget = (z: number) => ({
    position: position(PositionAxis(0), PositionAxis(65), PositionAxis(z)),
    adjacentPosition: position(PositionAxis(0), PositionAxis(65), PositionAxis(z + 1)),
    block: Option.getOrThrow(blockIdOf('water')),
  })

  it.each([
    // The empty bucket collects what its own aim found, behind the general target.
    { held: 'bucket', expected: { near: 'water', far: 'air' } },
    // A full bucket pours against the general target, not the bucket aim.
    { held: 'water_bucket', expected: { near: 'water', far: 'water' } },
  ] as const)('uses the matching aim for a $held', async ({ held, expected }) => {
    await withHarness({
      useTriggered: true,
      selectedItem: held,
      targetedBlock: blockTarget(-2),
      bucketTargetedBlock: blockTarget(-4),
    }, async (harness) => {
      const near = blockPosition(0, 65, -1)
      const far = blockPosition(0, 65, -4)
      Effect.runSync(harness.world.worldgenChunkStore.load(chunkCoord(0, -1)))
      Effect.runSync(harness.syncPlayerOwner())
      if (held === 'bucket') Effect.runSync(harness.world.chunkStore.setBlock(near, Option.getOrThrow(blockIdOf('water'))))
      Effect.runSync(harness.world.chunkStore.setBlock(far, Option.getOrThrow(blockIdOf('water'))))

      runTickPostFrameGameplay(harness.context, {
        frame: harness.frame, movement: harness.movement, postFrame: harness.postFrame, nowSecs: MonotonicTimeSecs(2),
      })

      expect({
        near: Effect.runSync(harness.world.chunkStore.getBlock(near)),
        far: Effect.runSync(harness.world.chunkStore.getBlock(far)),
      }).toMatchObject({
        near: { block: Option.getOrThrow(blockIdOf(expected.near)) },
        far: { block: Option.getOrThrow(blockIdOf(expected.far)) },
      })
    })
  })

  it.each([true, false])('keeps a door facing and half when redstone sets it open: %s', async (powered) => {
    const at = blockPosition(4, 70, -2)
    await withHarness({ poweredComponentTransitions: [{ dimension: 'overworld', position: at, kind: 'door', powered }] }, (harness) => {
      const kept = { facing: 'east', half: 'upper', hinge: 'right', powered: false } as const
      Effect.runSync(harness.world.worldgenChunkStore.load(chunkCoord(0, -1)))
      Effect.runSync(harness.world.chunkStore.setBlock(at, Option.getOrThrow(blockIdOf(powered ? 'door' : 'door_open')), powered ? { ...kept, open: false } : kept))

      runTickPostFrameGameplay(harness.context, {
        frame: harness.frame, movement: harness.movement, postFrame: harness.postFrame, nowSecs: MonotonicTimeSecs(2),
      })

      expect(Effect.runSync(harness.world.chunkStore.getBlockWithState(at))).toMatchObject({
        block: Option.getOrThrow(blockIdOf(powered ? 'door_open' : 'door')),
        state: powered ? kept : { ...kept, open: false },
      })
    })
  })

  it.each([
    { block: 'door', writes: 1, dirtyMarks: [undefined] },
    { block: 'door_open', writes: 0, dirtyMarks: [] },
  ] as const)('a powered $block is written $writes times', async ({ block, writes, dirtyMarks }) => {
    const at = blockPosition(4, 70, -2)
    await withHarness({ poweredComponentTransitions: [{ dimension: 'overworld', position: at, kind: 'door', powered: true }] }, (harness) => {
      Effect.runSync(harness.world.worldgenChunkStore.load(chunkCoord(0, -1)))
      Effect.runSync(harness.world.chunkStore.setBlock(at, Option.getOrThrow(blockIdOf(block))))

      runTickPostFrameGameplay(harness.context, {
        frame: harness.frame, movement: harness.movement, postFrame: harness.postFrame, nowSecs: MonotonicTimeSecs(2),
      })

      expect(harness.worldWriteBatches).toHaveLength(writes)
      expect(harness.dirtyMarks).toEqual(dirtyMarks)
      expect(Effect.runSync(harness.world.chunkStore.getBlock(at))).toMatchObject({ block: Option.getOrThrow(blockIdOf('door_open')) })
    })
  })

  const aimAtSupport = (harness: Harness, support: ReturnType<typeof blockPosition>, type: BlockType, yaw = 0) => {
    // Stairs take their shape from the neighbours, which cross into the adjacent chunks.
    for (const [cx, cz] of [[-1, -1], [0, -1], [-1, 0], [0, 0]] as const) {
      Effect.runSync(harness.world.worldgenChunkStore.load(chunkCoord(cx, cz)))
    }
    Effect.runSync(harness.world.player.restore({
      feetPosition: position(PositionAxis(0.5), PositionAxis(64), PositionAxis(0.5)),
      yawRadians: AngleRadians(yaw),
      pitchRadians: AngleRadians(0),
    }, 'overworld'))
    Effect.runSync(harness.syncPlayerOwner())
    Effect.runSync(harness.world.chunkStore.setBlock(support, Option.getOrThrow(blockIdOf(type))))
  }

  const useBlock = (harness: Harness) => {
    const services = { ...harness.context.services, isPlaceableGameplayItem: (item: string): item is gameplay.PlaceableItemType => item !== '' }
    runTickPostFrameGameplay({ ...harness.context, services }, {
      frame: harness.frame,
      movement: harness.movement,
      postFrame: harness.postFrame,
      nowSecs: MonotonicTimeSecs(2),
    })
  }

  // The player looks east, so that no expected facing is also the state's default.
  it.each([
    { item: 'piston', facing: 'west' },
    { item: 'sticky_piston', facing: 'west' },
    { item: 'repeater', facing: 'east' },
    { item: 'comparator', facing: 'east' },
    { item: 'observer', facing: 'east' },
    { item: 'dispenser', facing: 'west' },
    { item: 'dropper', facing: 'west' },
    { item: 'hopper', facing: 'east' },
    { item: 'door', facing: 'east' },
    { item: 'oak_stairs', facing: 'east' },
    { item: 'purpur_stairs', facing: 'east' },
  ] as const)('places $item through the use button facing $facing', async ({ item, facing }) => {
    await withHarness({ useTriggered: true, selectedItem: item }, async (harness) => {
      aimAtSupport(harness, blockPosition(2, 65, 0), 'stone', -Math.PI / 2)
      Effect.runSync(harness.world.chunkStore.setBlock(blockPosition(1, 64, 0), Option.getOrThrow(blockIdOf('stone'))))

      useBlock(harness)
      await Effect.runPromise(harness.runInteractions())

      expect(Effect.runSync(harness.world.chunkStore.getBlockWithState(blockPosition(1, 65, 0)))).toMatchObject({
        block: Option.getOrThrow(blockIdOf(item)),
        state: { facing },
      })
    })
  })

  const placeLastSkull = async (harness: Harness, body: ReadonlyArray<ReturnType<typeof blockPosition>>) => {
    aimAtSupport(harness, blockPosition(2, 65, 0), 'stone', -Math.PI / 2)
    for (const cell of body) Effect.runSync(harness.world.chunkStore.setBlock(cell, Option.getOrThrow(blockIdOf('soul_sand'))))
    for (const z of [-1, 1]) {
      Effect.runSync(harness.world.chunkStore.setBlock(blockPosition(1, 65, z), Option.getOrThrow(blockIdOf('wither_skeleton_skull'))))
    }

    useBlock(harness)
    await Effect.runPromise(harness.runInteractions())
    runTickPostFrameGameplay(harness.context, {
      frame: { ...harness.frame, useTriggered: false },
      movement: harness.movement,
      postFrame: harness.postFrame,
      nowSecs: MonotonicTimeSecs(2.05),
    })
  }
  const witherBody = [blockPosition(1, 63, 0), blockPosition(1, 64, -1), blockPosition(1, 64, 0), blockPosition(1, 64, 1)]
  const witherSkulls = [blockPosition(1, 65, -1), blockPosition(1, 65, 0), blockPosition(1, 65, 1)]
  const blocksAt = (harness: Harness, cells: ReadonlyArray<ReturnType<typeof blockPosition>>) => cells.map((cell) => {
    const reading = Effect.runSync(harness.world.chunkStore.getBlock(cell))
    return reading._tag === 'Block' ? Result.getOrThrow(blockTypeOfId(reading.block)) : reading._tag
  })

  it.each([true, false])('summons one wither when the last skull lands, in creative mode: %s', async (isCreativeMode) => {
    await withHarness({ useTriggered: true, selectedItem: 'wither_skeleton_skull', isCreativeMode }, async (harness) => {
      await placeLastSkull(harness, witherBody)

      expect(harness.context.h5b.state.witherRuntimeState.get().withers).toMatchObject([{ dimension: 'overworld' }])
      expect(blocksAt(harness, [...witherBody, ...witherSkulls])).toEqual(Array.from({ length: 7 }, () => 'air'))
    })
  })

  it('summons nothing when a body block is missing', async () => {
    await withHarness({ useTriggered: true, selectedItem: 'wither_skeleton_skull' }, async (harness) => {
      await placeLastSkull(harness, witherBody.slice(1))

      expect(harness.context.h5b.state.witherRuntimeState.get().withers).toEqual([])
      expect(blocksAt(harness, witherSkulls)).toEqual(Array.from({ length: 3 }, () => 'wither_skeleton_skull'))
    })
  })

  it.each([
    { block: 'repeater' as const, changed: { delay: 2 } },
    { block: 'comparator' as const, changed: { mode: 'subtract' } },
  ].flatMap((part) => (['stone', 'flint_and_steel', 'oak_boat', 'minecart', undefined] as const).map((selectedItem) => ({ ...part, selectedItem }))))(
    'clicking a $block while holding $selectedItem changes its state, places nothing and resyncs the circuit', async ({ block, changed, selectedItem }) => {
    await withHarness({ useTriggered: true, ...(selectedItem === undefined ? {} : { selectedItem }), targetedBlock: {
      position: position(PositionAxis(0), PositionAxis(65), PositionAxis(-2)),
      adjacentPosition: position(PositionAxis(0), PositionAxis(65), PositionAxis(-1)),
      block: Option.getOrThrow(blockIdOf(block)),
    } }, async (harness) => {
      const target = blockPosition(0, 65, -2)
      aimAtSupport(harness, target, block)

      useBlock(harness)
      expect(harness.context.services.pendingBlockPlacements.size).toBe(0)
      await Effect.runPromise(harness.runBlockStateRules())
      harness.context.h5a.state.redstoneDirty.set(false)
      runTickPostFrameGameplay(harness.context, {
        frame: { ...harness.frame, useTriggered: false },
        movement: harness.movement,
        postFrame: harness.postFrame,
        nowSecs: MonotonicTimeSecs(2.05),
      })

      expect(Effect.runSync(harness.world.chunkStore.getBlockWithState(target))).toMatchObject({ state: changed })
      expect(harness.context.h5a.state.redstoneDirty.get()).toBe(true)
      expect(Effect.runSync(harness.world.chunkStore.getBlock(blockPosition(0, 65, -1)))).toMatchObject({
        block: Option.getOrThrow(blockIdOf('air')),
      })
    })
  })

  it.each(['stone', 'flint_and_steel', 'oak_boat', 'minecart', undefined] as const)('asks for the aimed lever while holding %s', async (selectedItem) => {
    await withHarness({ useTriggered: true, ...(selectedItem === undefined ? {} : { selectedItem }), targetedBlock: {
      position: position(PositionAxis(0), PositionAxis(65), PositionAxis(-2)),
      adjacentPosition: position(PositionAxis(0), PositionAxis(65), PositionAxis(-1)),
      block: Option.getOrThrow(blockIdOf('lever')),
    } }, async (harness) => {
      const target = blockPosition(0, 65, -2)
      aimAtSupport(harness, target, 'lever')

      useBlock(harness)

      expect([...harness.context.services.pendingBlockUses.values()]).toEqual([{ dimension: 'overworld', position: target }])
      expect(harness.context.services.pendingBlockPlacements.size).toBe(0)
      expect(harness.context.services.pendingItemUses.size).toBe(0)
    })
  })

  it.each(['oak_boat', 'minecart'] as const)('presses the aimed button while holding %s', async (selectedItem) => {
    const target = blockPosition(0, 65, -2)
    await withHarness({ useTriggered: true, selectedItem, targetedBlock: {
      position: position(PositionAxis(0), PositionAxis(65), PositionAxis(-2)),
      adjacentPosition: position(PositionAxis(0), PositionAxis(65), PositionAxis(-1)),
      block: Option.getOrThrow(blockIdOf('stone_button')),
    } }, (harness) => {
      aimAtSupport(harness, target, 'stone_button')
      const pressButton = vi.fn(() => Effect.void)
      const redstoneRuntime = { ...harness.context.services.redstoneRuntime, pressButton }
      runTickPostFrameGameplay({ ...harness.context, services: { ...harness.context.services, redstoneRuntime } }, {
        frame: harness.frame,
        movement: harness.movement,
        postFrame: harness.postFrame,
        nowSecs: MonotonicTimeSecs(2),
      })
      expect(pressButton).toHaveBeenCalledWith('overworld', target)
    })
  })

  it('opens the crafting table and requests its block use', async () => {
    await withHarness({ useTriggered: true }, (harness) => {
      const tablePosition = blockPosition(0, 65, -2)
      Effect.runSync(harness.world.worldgenChunkStore.load(chunkCoord(0, -1)))
      Effect.runSync(harness.world.player.restore({
        feetPosition: position(PositionAxis(0.5), PositionAxis(64), PositionAxis(0.5)),
        yawRadians: AngleRadians(0),
        pitchRadians: AngleRadians(0),
      }, 'overworld'))
      Effect.runSync(harness.syncPlayerOwner())
      Effect.runSync(harness.world.chunkStore.setBlock(tablePosition, Option.getOrThrow(blockIdOf('crafting_table'))))

      const opened: Array<ReadonlyArray<unknown>> = []
      const services = { ...harness.context.services, setInventoryOpen: (...args: ReadonlyArray<unknown>) => { opened.push(args) } }

      runTickPostFrameGameplay({ ...harness.context, services }, {
        frame: harness.frame,
        movement: harness.movement,
        // The use route reads the post-frame pose, which the harness captured before the restore.
        postFrame: { ...harness.postFrame, postFramePose: Effect.runSync(harness.world.player.pose) },
        nowSecs: MonotonicTimeSecs(2),
      })

      expect(opened).toEqual([[true, 'craftingTable']])
      expect(Effect.runSync(Ref.get(harness.context.h5a.gameplayState.pendingBlockUses))).toEqual([{
        requestId: 'block-use-1',
        positionKey: '0,65,-2',
      }])
    })
  })

  it('queues flint-and-steel use at the targeted block cell', async () => {
    await withHarness({ useTriggered: true, selectedItem: 'flint_and_steel' }, (harness) => {
      const supportPosition = blockPosition(0, 65, -2)
      Effect.runSync(harness.world.worldgenChunkStore.load(chunkCoord(0, -1)))
      Effect.runSync(harness.world.player.restore({
        feetPosition: position(PositionAxis(0.5), PositionAxis(64), PositionAxis(0.5)),
        yawRadians: AngleRadians(0),
        pitchRadians: AngleRadians(0),
      }, 'overworld'))
      Effect.runSync(harness.syncPlayerOwner())
      Effect.runSync(harness.world.chunkStore.setBlock(supportPosition, Option.getOrThrow(blockIdOf('stone'))))
      expect(harness.frame.useTriggered).toBe(true)
      expect(Effect.runSync(harness.world.inventory.snapshot).slots[0]?.item).toBe('flint_and_steel')

      runTickPostFrameGameplay(harness.context, {
        frame: harness.frame,
        movement: harness.movement,
        postFrame: harness.postFrame,
        nowSecs: MonotonicTimeSecs(2),
      })

      expect([...harness.context.services.pendingItemUses.entries()]).toEqual([['item-use-1', {
        kind: 'ignition',
        slotIndex: 0,
        heldItem: 'flint_and_steel',
        dimension: 'overworld',
      }]])
      expect(Effect.runSync(Ref.get(harness.context.h5a.gameplayState.pendingItemUses))).toEqual([{
        requestId: 'item-use-1',
        positionKey: '0,65,-1',
        heldItem: 'flint_and_steel',
      }])
    })
  })

  it('keeps only the newest transitions of a lamp', async () => {
    const position = { x: 4, y: 70, z: -2 }
    const lit = Array.from({ length: REDSTONE_LAMP_LOG_LIMIT + 3 }, (_, index) => index % 3 === 0)
    await withHarness({
      lampTransitions: lit.map((value) => ({ dimension: 'overworld', position, lit: value })),
    }, (harness) => {
      Effect.runSync(harness.world.worldgenChunkStore.load(chunkCoord(0, -1)))
      runTickPostFrameGameplay(harness.context, {
        frame: harness.frame,
        movement: harness.movement,
        postFrame: harness.postFrame,
        nowSecs: MonotonicTimeSecs(2),
      })

      expect([...harness.context.services.redstoneLampTransitionLog.values()].map((log) => log.map((entry) => entry.lit)))
        .toEqual([lit.slice(-REDSTONE_LAMP_LOG_LIMIT)])
    })
  })

  it('writes a lit redstone lamp transition into the active chunk store', async () => {
    const position = { x: 4, y: 70, z: -2 }
    await withHarness({
      lampTransitions: [{ dimension: 'overworld', position, lit: true }],
    }, (harness) => {
      Effect.runSync(harness.world.worldgenChunkStore.load(chunkCoord(0, -1)))
      const initialRevision = Effect.runSync(harness.coordinator.revision)
      const initialDimensionRevision = Effect.runSync(harness.coordinator.dimensionRevision('overworld'))
      runTickPostFrameGameplay(harness.context, {
        frame: harness.frame,
        movement: harness.movement,
        postFrame: harness.postFrame,
        nowSecs: MonotonicTimeSecs(2),
      })

      expect(harness.worldWriteBatches).toEqual([{
        world: harness.coordinator.worldId,
        expectedWorldRevision: initialRevision,
        dimension: 'overworld',
        expectedDimensionRevision: initialDimensionRevision,
        edits: [{ position: blockPosition(position.x, position.y, position.z), block: Option.getOrThrow(blockIdOf('redstone_lamp_lit')) }],
      }])
      expect(Effect.runSync(harness.coordinator.revision)).toBe(initialRevision + 1)
      expect(Effect.runSync(harness.world.chunkStore.getBlock(blockPosition(position.x, position.y, position.z)))).toMatchObject({
        _tag: 'Block',
        block: Option.getOrThrow(blockIdOf('redstone_lamp_lit')),
      })
    })
  })

  it.each(['target', 'environment'])('propagates a fishing %s failure before casting', async (stage) => {
    await withHarness({
      useTriggered: true,
      selectedItem: 'fishing_rod',
      targetedBlock: {
        position: position(PositionAxis(2), PositionAxis(64), PositionAxis(-3)),
        adjacentPosition: position(PositionAxis(2), PositionAxis(65), PositionAxis(-3)),
        block: Option.getOrThrow(blockIdOf('water')),
      },
    }, (harness) => {
      const failure = {
        _tag: 'CoordinateConversionFailure', reason: 'block-axis-out-of-range', axis: 'x', kind: 'RangeError',
      } as const
      const context: H5cTickContext = {
        ...harness.context,
        services: {
          ...harness.context.services,
          ...(stage === 'target'
            ? { targetedBlock: () => Effect.fail(failure) }
            : { fishingEnvironmentAt: () => Effect.fail(failure) }),
        },
      }
      const result = Effect.runSync(Effect.result(runTickPostFrameGameplayEffect(context, {
        frame: harness.frame,
        movement: harness.movement,
        postFrame: harness.postFrame,
        nowSecs: MonotonicTimeSecs(2),
      })))

      expect(Result.isFailure(result)).toBe(true)
      if (Result.isFailure(result)) expect(result.failure).toBe(failure)
      expect(harness.fishingResults).toEqual([])
      expect(context.h5a.state.fishingSession.get()).toBeUndefined()
      expect(harness.streamCalls).toEqual([])
    })
  })

  it('reports an End feature failure and stops later use routing', async () => {
    await withHarness({ useTriggered: true, selectedItem: 'eye_of_ender' }, (harness) => {
      const failure = new RangeError('fixture End feature rejection')
      const context: H5cTickContext = {
        ...harness.context,
        services: { ...harness.context.services, useEndFeature: () => Effect.fail(failure) },
      }
      const warning = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
      try {
        const result = Effect.runSync(Effect.result(runTickPostFrameGameplayEffect(context, {
          frame: harness.frame,
          movement: harness.movement,
          postFrame: harness.postFrame,
          nowSecs: MonotonicTimeSecs(2),
        })))

        expect(Result.isFailure(result)).toBe(true)
        if (Result.isFailure(result)) expect(result.failure).toBe(failure)
        expect(warning).toHaveBeenCalledWith('Unable to use End feature', failure)
        expect(harness.playerUiCalls.get()).toBe(0)
        expect(harness.streamCalls).toEqual([])
      } finally {
        warning.mockRestore()
      }
    })
  })

  it.each([
    ['air', { _tag: 'Block', block: Option.getOrThrow(blockIdOf('air')) }, 'accepted'],
    ['stone', { _tag: 'Block', block: Option.getOrThrow(blockIdOf('stone')) }, 'obstructed'],
    ['unloaded', { _tag: 'ChunkNotLoaded' }, 'obstructed'],
  ] as const)('uses the block above the bed when it is %s', async (_name, reading, expected) => {
    await withHarness({ useTriggered: true }, (harness) => {
      Effect.runSync(harness.context.services.time.setTimeOfDay(InterpolationFraction(0.8)))
      const reads: Array<ReturnType<typeof blockPosition>> = []
      const store = {
        ...harness.world.chunkStore,
        getBlock: (at: ReturnType<typeof blockPosition>) => Effect.sync(() => { reads.push(at); return reading }),
      }
      const bedStore = {
        ...harness.world.chunkStore,
        getBlock: () => Effect.succeed({ _tag: 'Block' as const, block: Option.getOrThrow(blockIdOf('bed')) }),
      }
      const context: H5cTickContext = {
        ...harness.context,
        h5a: {
          ...harness.context.h5a,
          currentChunkStore: bedStore,
          getOrCreateDimensionChunkContext: () => ({
            ...harness.context.h5a.getOrCreateDimensionChunkContext('overworld'), chunkStore: bedStore,
          }),
        },
        h5b: { ...harness.context.h5b, isGameplayBlockSolid: gameplay.solidityFromStore(store) },
      }
      runTickPostFrameGameplay(context, {
        frame: harness.frame, movement: harness.movement, postFrame: harness.postFrame, nowSecs: MonotonicTimeSecs(2),
      })
      expect(harness.attributes.get('data-sleep-result')).toBe(expected)
      expect(reads).toHaveLength(1)
      expect(harness.context.state.sleepRuntimeState.get().sleepers).toHaveLength(expected === 'accepted' ? 1 : 0)
      if (expected === 'accepted') {
        const bed = harness.context.state.respawnLocation.get()?.bedPosition
        expect(bed).toBeDefined()
        expect(reads[0]).toEqual({ x: bed?.x, y: (bed?.y ?? 0) + 1, z: bed?.z })
      }
    })
  })

  it('settles a furnace destroyed by an exploding bed', async () => {
    await withHarness({ useTriggered: true, dimension: 'end' }, (harness) => {
      Effect.runSync(harness.world.chunkStore.load(chunkCoord(0, -1)))
      const furnaceStates = new Map<string, import('../apps/web/session-persistence').PersistedFurnaceState>()
      const metadata = createItemMetadataStore()
      const coordinator = wrapContainerBreakCommit(harness.coordinator, {
        inventory: harness.world.inventory, metadata, getTick: () => 0, markDirty: () => undefined, furnaceStates,
        finishFurnaceBreak: (key) => { furnaceStates.delete(key) },
      })
      const port = makeWorldWritePortFromCoordinator(coordinator)
      const at = blockPosition(13, 65, -9)
      const furnaceKey = JSON.stringify(['end', at.x, at.y, at.z])
      furnaceStates.set(furnaceKey, { dimension: 'end', position: at, state: {
        ...Result.getOrThrow(emptyFurnaceState()), input: Result.getOrThrow(itemStack('iron_ore', StackCount(2))),
      } })
      Effect.runSync(harness.world.chunkStore.setBlock(at, Option.getOrThrow(blockIdOf('furnace'))))
      const context: H5cTickContext = {
        ...harness.context,
        h5a: { ...harness.context.h5a, currentChunkStore: { ...harness.world.chunkStore,
          getBlock: () => Effect.succeed({ _tag: 'Block', block: Option.getOrThrow(blockIdOf('bed')) }) } },
        h5b: { ...harness.context.h5b, applyWorldExplosion: (center, radius, seed, destroysResistantBlocks, blockCenter) => {
          const ui = createPlayerUiRuntimeHarness({
            getMultiplayer: () => false,
            getPlayerDimension: () => Effect.succeed('end'),
            readBlockAt: (cell) => Effect.succeed({ _tag: 'Block', block: Option.getOrThrow(blockIdOf(
              cell.x === at.x && cell.y === at.y && cell.z === at.z ? 'furnace' : 'air',
            )) }),
            writeBlocks: (dimension, edits) => Effect.gen(function* () {
              const batch = Schema.decodeUnknownSync(WorldWriteBatchSchema)({ world: coordinator.worldId,
                expectedWorldRevision: yield* coordinator.revision, dimension,
                expectedDimensionRevision: yield* coordinator.dimensionRevision(dimension), edits })
              yield* port.applyBatch(batch)
            }),
          })
          return ui.runtime.applyWorldExplosion(center, radius, seed, destroysResistantBlocks, blockCenter)
        } },
      }
      runTickPostFrameGameplay(context, { frame: harness.frame, movement: harness.movement, postFrame: harness.postFrame, nowSecs: MonotonicTimeSecs(2) })
      expect(harness.attributes.get('data-sleep-result')).toBe('exploded')
      expect(furnaceStates.has(furnaceKey)).toBe(false)
      const drops = Effect.runSync(coordinator.snapshot(gameplay.GAMEPLAY_DROPPED_ITEMS_OWNER_ID, gameplay.DroppedItemOwnerSnapshotSchema)).state.items
      expect(drops.filter((drop) => drop.behaviour.item === 'iron_ore').map((drop) => drop.behaviour.count)).toEqual([2])
    })
  })

  it('reports a bed explosion failure before announcing its completion', async () => {
    await withHarness({ useTriggered: true, dimension: 'end' }, (harness) => {
      Effect.runSync(harness.world.chunkStore.load(chunkCoord(0, -1)))
      const failure = { _tag: 'ExplosionValidationFailure', path: 'power', reason: 'fixture rejection' } as const
      const context: H5cTickContext = {
        ...harness.context,
        h5a: {
          ...harness.context.h5a,
          currentChunkStore: {
            ...harness.world.chunkStore,
            getBlock: () => Effect.succeed({ _tag: 'Block', block: Option.getOrThrow(blockIdOf('bed')) }),
          },
        },
        h5b: { ...harness.context.h5b, applyWorldExplosion: () => Result.fail(failure) },
      }
      const warning = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
      try {
        const result = Effect.runSync(Effect.result(runTickPostFrameGameplayEffect(context, {
          frame: harness.frame,
          movement: harness.movement,
          postFrame: harness.postFrame,
          nowSecs: MonotonicTimeSecs(2),
        })))

        expect(Result.isFailure(result)).toBe(true)
        if (Result.isFailure(result)) expect(result.failure).toBe(failure)
        expect(warning).toHaveBeenCalledWith('Unable to apply bed explosion', failure)
        expect(harness.worldWriteBatches).toHaveLength(1)
        expect(harness.attributes.has('data-bed-explosion-request')).toBe(false)
        expect(harness.attributes.has('data-sleep-result')).toBe(false)
        expect(harness.streamCalls).toEqual([])
      } finally {
        warning.mockRestore()
      }
    })
  })

  it('returns an invalid targeted block registry entry as a typed failure', async () => {
    await withHarness({ useTriggered: true }, (harness) => {
      const context: H5cTickContext = {
        ...harness.context,
        h5a: {
          ...harness.context.h5a,
          currentChunkStore: {
            ...harness.world.chunkStore,
            getBlock: () => Effect.succeed({ _tag: 'Block', block: BlockId(65535) }),
          },
        },
      }
      const result = Effect.runSync(Effect.result(runTickPostFrameGameplayEffect(context, {
        frame: harness.frame,
        movement: harness.movement,
        postFrame: harness.postFrame,
        nowSecs: MonotonicTimeSecs(2),
      })))

      expect(result).toMatchObject({ _tag: 'Failure', failure: { _tag: 'UnknownTargetBlockId', blockId: 65535 } })
      expect(harness.streamCalls).toEqual([])
    })
  })

  it.each([
    { block: 'wheat_crop', resyncs: false },
    { block: 'sapling', resyncs: false },
    { block: 'door', resyncs: false },
    { block: 'repeater', resyncs: true },
    { block: 'comparator', resyncs: true },
  ] as const)('resyncs the circuit after a $block state change: $resyncs', async ({ block, resyncs }) => {
    await withHarness({}, (harness) => {
      Effect.runSync(Ref.set(harness.context.h5a.gameplayState.blockStateRuleResults, [{
        requestId: 'changed',
        outcome: {
          _tag: 'Applied',
          edits: [{ position: blockPosition(1, 64, 1), block: Option.getOrThrow(blockIdOf(block)), state: {} }],
        },
      }]))

      runTickPostFrameGameplay(harness.context, {
        frame: harness.frame, movement: harness.movement, postFrame: harness.postFrame, nowSecs: MonotonicTimeSecs(2),
      })

      expect(harness.context.h5a.state.redstoneDirty.get()).toBe(resyncs)
    })
  })

  it('drains block-state rule results every frame and reports only failures', async () => {
    await withHarness({}, (harness) => {
      const state = harness.context.h5a.gameplayState
      const failed: gameplay.BlockStateRuleResult = {
        requestId: 'crop-growth:overworld:1:64:1:1',
        outcome: { _tag: 'Unsupported', operation: 'writeState', position: blockPosition(1, 64, 1) },
      }
      Effect.runSync(Ref.set(state.blockStateRuleResults, [
        { requestId: 'applied', outcome: { _tag: 'Applied', edits: [] } },
        { requestId: 'no-change', outcome: { _tag: 'NoChange', reason: 'mature' } },
        { requestId: 'not-applicable', outcome: { _tag: 'NotApplicable', block: 'stone' } },
        failed,
      ]))
      const warning = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
      try {
        runTickPostFrameGameplay(harness.context, {
          frame: harness.frame,
          movement: harness.movement,
          postFrame: harness.postFrame,
          nowSecs: MonotonicTimeSecs(2),
        })

        expect(warning.mock.calls).toStrictEqual([['Unable to apply block-state rule', failed]])
        expect(Effect.runSync(Ref.get(state.blockStateRuleResults))).toStrictEqual([])
      } finally {
        warning.mockRestore()
      }
    })
  })

  it.each(['conflict', 'invalid', 'unavailable'])('propagates a %s port failure before confirming a lamp', async (kind) => {
    const at = blockPosition(4, 70, -2)
    await withHarness({ lampTransitions: [{ dimension: 'overworld', position: at, lit: true }] }, (harness) => {
      Effect.runSync(harness.world.worldgenChunkStore.load(chunkCoord(0, -1)))
      const worldRevision = Effect.runSync(harness.coordinator.revision)
      const dimensionRevision = Effect.runSync(harness.coordinator.dimensionRevision('overworld'))
      const failure = kind === 'conflict'
        ? new WorldWriteConflict({
          expectedWorldRevision: worldRevision, currentWorldRevision: worldRevision,
          expectedDimensionRevision: dimensionRevision, currentDimensionRevision: dimensionRevision,
        })
        : kind === 'invalid'
          ? Schema.decodeUnknownSync(WorldWriteInvalidBatch)({ _tag: 'WorldWriteInvalidBatch', reason: 'empty' })
          : Schema.decodeUnknownSync(WorldWriteChunkUnavailableSchema)({
            _tag: 'WorldWriteChunkUnavailable', dimension: 'overworld', chunk: '0,-1',
          })
      const context: H5cTickContext = {
        ...harness.context,
        services: { ...harness.context.services, worldWrite: { applyBatch: () => Effect.fail(failure) } },
      }
      const result = Effect.runSync(Effect.result(runTickPostFrameGameplayEffect(context, {
        frame: harness.frame,
        movement: harness.movement,
        postFrame: harness.postFrame,
        nowSecs: MonotonicTimeSecs(2),
      })))

      expect(result).toMatchObject({ _tag: 'Failure', failure })
      expect(Effect.runSync(harness.world.chunkStore.getBlock(at))).toMatchObject({
        _tag: 'Block', block: Option.getOrThrow(blockIdOf('air')),
      })
      expect(Effect.runSync(harness.coordinator.revision)).toBe(worldRevision)
      expect(context.services.redstoneLampTransitionLog.size).toBe(0)
      expect(harness.streamCalls).toEqual([])
    })
  })

  it.each([
    { kind: 'owner', failure: { _tag: 'WorldCommitCoordinatorInvalidOptions', value: 'stream failure' } },
    { kind: 'chunk store', failure: { _tag: 'DirtyChunkEvictionError', coord: chunkCoord(0, 0) } },
  ] satisfies ReadonlyArray<{ kind: string; failure: ChunkStreamingFailure }>)('propagates streaming $kind failures before presenting the frame', async ({ failure }) => {
    await withHarness({}, (harness) => {
      const context: H5cTickContext = {
        ...harness.context,
        services: { ...harness.context.services, streamAround: () => Effect.fail(failure) },
      }
      const result = Effect.runSync(Effect.result(runTickPostFrameGameplayEffect(context, {
        frame: harness.frame,
        movement: harness.movement,
        postFrame: harness.postFrame,
        nowSecs: MonotonicTimeSecs(2),
      })))

      expect(result).toEqual(Result.fail(failure))
      expect(harness.canvasAttributes.has('data-player-feet')).toBe(false)
    })
  })

  it.each([
    { powered: false, calls: ['observe:false', 'transfer:false'] },
    { powered: true, calls: ['observe:true', 'transfer:true'] },
  ])('observes every hopper event and hands it to the runtime with its signal (powered: $powered)', async ({ powered, calls }) => {
    const hopperEvents = [{ dimension: 'overworld', position: { x: 1, y: 63, z: 1 }, elapsedRedstoneTicks: 1, powered }]
    await withHarness({ hopperEvents }, (harness) => {
      runTickPostFrameGameplay(harness.context, {
        frame: harness.frame,
        movement: harness.movement,
        postFrame: harness.postFrame,
        nowSecs: MonotonicTimeSecs(2),
      })
      expect(harness.hopperCalls).toEqual(calls)
    })
  })

  it('streams chunks around the post-frame player position', async () => {
    await withHarness({}, (harness) => {
      runTickPostFrameGameplay(harness.context, {
        frame: harness.frame,
        movement: harness.movement,
        postFrame: harness.postFrame,
        nowSecs: MonotonicTimeSecs(2),
      })

      expect(harness.streamCalls).toEqual([{ dimension: 'overworld', x: 12.346, z: -7.891 }])
    })
  })

  it('returns a weather presentation failure as the frame failure', async () => {
    await withHarness({}, (harness) => {
      const rejected = PositionAxis.result(Number.NaN)
      if (Result.isSuccess(rejected)) throw new Error('PositionAxis accepted NaN')
      const context = {
        ...harness.presentationContext,
        services: { ...harness.presentationContext.services, presentWeatherRuntime: () => Effect.fail(rejected.failure) },
      }

      const result = Effect.runSync(Effect.result(runFramePresentation(context, presentationFrame)))

      expect(Result.isFailure(result)).toBe(true)
      if (Result.isFailure(result)) expect(result.failure).toBe(rejected.failure)
    })
  })

  it('removes the local sleeper after a death frame', async () => {
    const bed: SleepLocation = {
      dimension: 'overworld',
      position: { x: 3, y: 64, z: 3 },
      bedPosition: { x: 3, y: 64, z: 3 },
    }
    await withHarness({ deadAfterFrame: true }, (harness) => {
      harness.context.state.sleepRuntimeState.set(enterSleep(initialSleepRuntimeState(), 'local', bed))
      expect(harness.context.state.sleepRuntimeState.get().sleepers).toHaveLength(1)
      expect(harness.postFrame.deadAfterFrame).toBe(true)

      runTickPostFrameGameplay(harness.context, {
        frame: harness.frame,
        movement: harness.movement,
        postFrame: harness.postFrame,
        nowSecs: MonotonicTimeSecs(2),
      })

      expect(harness.context.state.sleepRuntimeState.get().sleepers).toEqual([])
      expect(harness.attributes.get('data-sleeping-players')).toBe('0')
    })
  })

  it('loads nonresident chunks before writing the exit portal in one batch', async () => {
    await withHarness({ dimension: 'end' }, (harness) => {
      const chunkContext = harness.context.h5a.currentChunkContext()
      for (const cx of [-1, 0]) {
        for (const cz of [-1, 0]) {
          Effect.runSync(harness.world.chunkStore.unload(chunkCoord(cx, cz)))
          expect(Effect.runSync(harness.world.chunkStore.getBlock(blockPosition(cx, 64, cz)))._tag).not.toBe('Block')
        }
      }
      Effect.runSync(harness.context.h5a.gameplayState.enderDragonEncounter.damageByPlayer(200))
      runTickPostFrameGameplay(harness.context, {
        frame: harness.frame,
        movement: harness.movement,
        postFrame: harness.postFrame,
        nowSecs: MonotonicTimeSecs(2),
      })
      expect(harness.worldWriteBatches).toHaveLength(1)
      const edits = harness.worldWriteBatches[0]?.edits
      expect(edits).toHaveLength(309)
      const expected = []
      for (let x = -2; x <= 2; x += 1) {
        for (let z = -2; z <= 2; z += 1) {
          for (let y = 65; y <= 76; y += 1) {
            expected.push({ position: blockPosition(x, y, z), block: Option.getOrThrow(blockIdOf('air')) })
          }
        }
      }
      for (let x = -1; x <= 1; x += 1) {
        for (let z = -1; z <= 1; z += 1) {
          expected.push({ position: blockPosition(x, 64, z), block: Option.getOrThrow(blockIdOf('end_portal')) })
        }
      }
      expect(edits).toEqual(expect.arrayContaining(expected))
      expect(chunkContext.streamLoaded).toEqual(new Set(['-1,-1', '-1,0', '0,-1', '0,0']))
      for (let x = -1; x <= 1; x += 1) {
        for (let z = -1; z <= 1; z += 1) {
          expect(Effect.runSync(harness.world.chunkStore.getBlock(blockPosition(x, 64, z)))).toMatchObject({
            _tag: 'Block', block: Option.getOrThrow(blockIdOf('end_portal')),
          })
        }
      }
      expect(harness.context.state.exitPortalMaterialized.get()).toBe(true)
    })
  })

  it.each(['mobDrops', 'mobExperience'] as const)('sounds the death of a casualty reported by %s', async (outbox) => {
    await withHarness({}, (harness) => {
      const state = harness.context.h5a.gameplayState
      const casualty = {
        source: 'mob:1',
        kind: EntityKind('zombie'),
        at: position(PositionAxis(1), PositionAxis(64), PositionAxis(1)),
      }
      Effect.runSync(outbox === 'mobDrops'
        ? Ref.set(state.mobDrops, [{ ...casualty, item: 'rotten_flesh', count: 1 }] as never)
        : Ref.set(state.mobExperience, [{ ...casualty, amount: 5 }] as never))

      runTickPostFrameGameplay(harness.context, {
        frame: harness.frame,
        movement: harness.movement,
        postFrame: harness.postFrame,
        nowSecs: MonotonicTimeSecs(2),
      })

      expect(harness.playedCues.filter((cue) => cue === 'mobDeath')).toHaveLength(1)
    })
  })

  const leaveOrb = (harness: Harness, source: string) => Effect.runSync(Effect.gen(function* () {
    yield* harness.coordinator.commit({
      expectedRevision: yield* harness.coordinator.revision,
      expectedDimensions: [],
      changes: [{
        ownerId: gameplay.GAMEPLAY_EXPERIENCE_ORBS_OWNER_ID,
        state: yield* Schema.decodeUnknownEffect(gameplay.ExperienceOrbOwnerSnapshotSchema)({
          orbs: [
            { id: `mx-gameplay:experience-orb/${source}/7/0/0`, value: 3, position: { dimension: 'overworld', x: 1, y: 64, z: 1 }, spawnedAt: 7 },
            { id: `mx-gameplay:experience-orb/${source}/7/0/1`, value: 1, position: { dimension: 'overworld', x: 1, y: 64, z: 1 }, spawnedAt: 7 },
          ],
        }),
      }],
    })
  }))
  const runFrame = (harness: Harness) => runTickPostFrameGameplay(harness.context, {
    frame: harness.frame,
    movement: harness.movement,
    postFrame: harness.postFrame,
    nowSecs: MonotonicTimeSecs(2),
  })
  const deathCues = (harness: Harness) => harness.playedCues.filter((cue) => cue === 'mobDeath')

  it('sounds once the death of a mob that left only experience orbs', async () => {
    await withHarness({}, (harness) => {
      leaveOrb(harness, 'mob:1')
      runFrame(harness)
      expect(deathCues(harness)).toHaveLength(1)
      runFrame(harness)
      expect(deathCues(harness)).toHaveLength(1)
    })
  })

  it('leaves queued experience to become orbs and sounds that death once', async () => {
    await withHarness({}, (harness) => {
      const { mobExperience } = harness.context.h5a.gameplayState
      const queued = [{
        source: EntityId('mob:1'),
        kind: EntityKind('zombie'),
        at: position(PositionAxis(1), PositionAxis(64), PositionAxis(1)),
        amount: 5,
      }]
      const vitals = Effect.runSync(harness.world.vitals.snapshot)
      Effect.runSync(Ref.set(mobExperience, queued))
      runFrame(harness)
      expect(Effect.runSync(Ref.get(mobExperience))).toEqual(queued)
      expect(Effect.runSync(harness.world.vitals.snapshot)).toEqual(vitals)

      Effect.runSync(Ref.set(mobExperience, []))
      leaveOrb(harness, 'mob:1')
      runFrame(harness)
      expect(deathCues(harness)).toHaveLength(1)
    })
  })

  it('stays silent for the orbs a newborn animal leaves', async () => {
    await withHarness({}, (harness) => {
      const newborn = Effect.runSync(harness.world.entities.spawn({
        kind: EntityKind('cow'),
        feetPosition: position(PositionAxis(1), PositionAxis(64), PositionAxis(1)),
        healthPoints: EntityHealthPoints(10),
        behaviour: gameplay.initialBehaviourOfKind(EntityKind('cow')),
      }))
      leaveOrb(harness, String(newborn.id))
      runFrame(harness)
      expect(deathCues(harness)).toEqual([])
    })
  })

  it('marks the session dirty when an orb is absorbed', async () => {
    await withHarness({}, (harness) => {
      const { experienceOrbAbsorptionExecutions } = harness.context.h5a.gameplayState
      const request = {
        actor: 'mx-gameplay:player-avatar',
        orb: 'mx-gameplay:experience-orb/mob:1/7/0/0',
        tick: 8,
        position: { dimension: 'overworld' as const, x: 1, y: 64, z: 1 },
      }
      Effect.runSync(Ref.set(experienceOrbAbsorptionExecutions, [
        { request, outcome: { _tag: 'Unsupported', reason: 'OwnerRegistrationUnavailable' } },
      ]))
      runFrame(harness)
      expect(harness.dirtyMarks).toEqual([])

      Effect.runSync(Ref.set(experienceOrbAbsorptionExecutions, [
        { request, outcome: { _tag: 'Completed' } } as never,
      ]))
      runFrame(harness)
      expect(harness.dirtyMarks).toEqual([undefined])
    })
  })

  it('marks the session dirty when the player was healed', async () => {
    await withHarness({}, (harness) => {
      runFrame(harness)
      expect(harness.dirtyMarks).toEqual([])

      runTickPostFrameGameplay(harness.context, {
        frame: harness.frame,
        movement: harness.movement,
        postFrame: { ...harness.postFrame, playerHeals: [{ _tag: 'StatusEffect', effect: 'regeneration', amount: 1, maximumHealthPoints: 20 }] },
        nowSecs: MonotonicTimeSecs(2),
      })
      expect(harness.dirtyMarks).toEqual([undefined])
    })
  })

  it('sounds a non-lethal dragon hit and stays silent for damage the defeated dragon ignores', async () => {
    await withHarness({ dimension: 'end' }, (harness) => {
      for (const cx of [-1, 0]) {
        for (const cz of [-1, 0]) Effect.runSync(harness.world.worldgenChunkStore.load(chunkCoord(cx, cz)))
      }
      const encounter = harness.context.h5a.gameplayState.enderDragonEncounter
      const damageAndRunFrame = (amount: number) => {
        const damage = Effect.runSync(encounter.damageByPlayer(amount))
        runTickPostFrameGameplay(harness.context, {
          frame: harness.frame,
          movement: harness.movement,
          postFrame: harness.postFrame,
          nowSecs: MonotonicTimeSecs(2),
        })
        return damage
      }
      const hits = () => harness.playedCues.filter((cue) => cue === 'entityHit')

      expect(damageAndRunFrame(10)).toMatchObject({ _tag: 'Applied', state: { health: 190 } })
      expect(hits()).toHaveLength(1)
      expect(damageAndRunFrame(200)).toMatchObject({ _tag: 'Applied', state: { phase: 'dead' } })
      expect(hits()).toHaveLength(2)
      expect(damageAndRunFrame(10)).toMatchObject({ _tag: 'Rejected', reason: 'dragon-defeated' })
      expect(hits()).toHaveLength(2)
    })
  })

  const standCrystal = (harness: Harness) => {
    const encounter = harness.context.h5a.gameplayState.enderDragonEncounter
    const crystal = { id: 'end-crystal:0:0', position: { dimension: 'end', x: 0.5, y: 70, z: 0.5 }, caged: false }
    expect(Effect.runSync(encounter.registerEndCrystals([crystal]))).toEqual({ _tag: 'Applied' })
    return { encounter, id: crystal.id }
  }
  const advanceEncounter = ({ stage }: ReturnType<typeof standCrystal>['encounter'], secs: number) =>
    Effect.runSync(Effect.provideService(
      stage.run(DeltaTimeSecs(secs)),
      ClockPort,
      fixedClock({ monotonicSecs: MonotonicTimeSecs(2), wallClockEpochMillis: EpochMillis(2000) }),
    ))
  const runEndFrame = (harness: Harness) => runTickPostFrameGameplay(harness.context, {
    frame: harness.frame, movement: harness.movement, postFrame: harness.postFrame, nowSecs: MonotonicTimeSecs(2),
  })

  it('tells the encounter where the dragon is, so a standing crystal heals it and hurts it when it breaks', async () => {
    await withHarness({ dimension: 'end' }, (harness) => {
      const { encounter, id } = standCrystal(harness)
      Effect.runSync(encounter.damageByPlayer(100))
      runEndFrame(harness)
      expect(harness.canvasAttributes.get('data-end-crystals-remaining')).toBe('1')
      harness.playedCues.length = 0
      harness.endAudioCalls.length = 0

      advanceEncounter(encounter, 0.5)
      expect(Effect.runSync(encounter.snapshot).health).toBe(101)

      expect(Effect.runSync(encounter.destroyEndCrystal(id))).toEqual({ _tag: 'Applied' })
      runEndFrame(harness)
      expect(Effect.runSync(encounter.snapshot).health).toBe(91)
      advanceEncounter(encounter, 0.5)
      expect(Effect.runSync(encounter.snapshot).health).toBe(91)
      expect(harness.endAudioCalls.map(({ cue }) => cue)).toEqual(['dragonHurt'])
      expect(harness.playedCues).toEqual(['entityHit'])
      expect(harness.canvasAttributes.get('data-end-crystals-remaining')).toBe('0')
    })
  })

  it('lets the breath of a dragon that lands beside the player hurt', async () => {
    await withHarness({ dimension: 'end' }, (harness) => {
      const { encounter } = standCrystal(harness)
      Effect.runSync(encounter.restore({ phase: 'perching', phaseTimerSecs: 1, health: 200, rewardEmitted: false }))
      Effect.runSync(encounter.setPlayerPosition({ dimension: 'end', x: 0, y: 64, z: 0 }))
      runEndFrame(harness)

      advanceEncounter(encounter, 0.5)

      expect(Effect.runSync(encounter.drainBreathDamage)).toBe(3)
    })
  })

  it('leaves the dragon out of the encounter outside the End', async () => {
    await withHarness({ dimension: 'overworld' }, (harness) => {
      const { encounter } = standCrystal(harness)
      Effect.runSync(encounter.damageByPlayer(100))
      runEndFrame(harness)
      advanceEncounter(encounter, 0.5)
      expect(Effect.runSync(encounter.snapshot).health).toBe(100)
    })
  })

  it('applies the dragon defeat events to the portal and reward state', async () => {
    await withHarness({ dimension: 'end' }, (harness) => {
      for (const cx of [-1, 0]) {
        for (const cz of [-1, 0]) Effect.runSync(harness.world.worldgenChunkStore.load(chunkCoord(cx, cz)))
      }
      const damage = Effect.runSync(harness.context.h5a.gameplayState.enderDragonEncounter.damageByPlayer(200))
      expect(damage).toMatchObject({ _tag: 'Applied', state: { phase: 'dead', health: 0 } })

      runTickPostFrameGameplay(harness.context, {
        frame: harness.frame,
        movement: harness.movement,
        postFrame: harness.postFrame,
        nowSecs: MonotonicTimeSecs(2),
      })

      expect(harness.context.state.dragonEggRewarded.get()).toBe(true)
      expect(harness.playedCues).toContain('entityHit')
      expect(harness.context.state.exitPortalMaterialized.get()).toBe(true)
      expect(harness.worldWriteBatches).toHaveLength(1)
      const edits = harness.worldWriteBatches[0]?.edits
      expect(edits).toHaveLength(309)
      const expected = []
      for (let x = -2; x <= 2; x += 1) {
        for (let z = -2; z <= 2; z += 1) {
          for (let y = 65; y <= 76; y += 1) {
            expected.push({ position: blockPosition(x, y, z), block: Option.getOrThrow(blockIdOf('air')) })
          }
        }
      }
      for (let x = -1; x <= 1; x += 1) {
        for (let z = -1; z <= 1; z += 1) {
          expected.push({ position: blockPosition(x, 64, z), block: Option.getOrThrow(blockIdOf('end_portal')) })
        }
      }
      expect(edits).toEqual(expect.arrayContaining(expected))
      for (let x = -1; x <= 1; x += 1) {
        for (let z = -1; z <= 1; z += 1) {
          expect(Effect.runSync(harness.world.chunkStore.getBlock(blockPosition(x, 64, z)))).toMatchObject({
            _tag: 'Block', block: Option.getOrThrow(blockIdOf('end_portal')),
          })
        }
      }
      expect(harness.canvasAttributes.get('data-end-dragon-phase')).toBe('dead')
      expect(Effect.runSync(harness.world.chunkStore.getBlock(blockPosition(0, 64, 0)))).toMatchObject({
        _tag: 'Block',
        block: Option.getOrThrow(blockIdOf('end_portal')),
      })
      expect(harness.endAudioCalls.map(({ cue }) => cue)).toEqual(['dragonHurt', 'dragonReward', 'exitPortal'])
    })
  })
})

describe('melee attack named by the selected slot', () => {
  const ZOMBIE_HEALTH = 20

  const attackSelectedSlot = (harness: Harness) => {
    const state = harness.context.h5a.gameplayState
    const pose = Effect.runSync(harness.world.player.pose)
    Effect.runSync(gameplay.requestMeleeAttack(state, {
      requestId: 'melee-attack-1',
      origin: position(
        PositionAxis(pose.feetPosition.x),
        PositionAxis(pose.feetPosition.y + 1.62),
        PositionAxis(pose.feetPosition.z),
      ),
      direction: position(PositionAxis(0), PositionAxis(0), PositionAxis(-1)),
      reach: AttackRangeDistance(3),
      damage: 1,
      toolLocation: { _tag: 'Inventory', slotIndex: 0 },
    }))
    Effect.runSync(harness.runInteractions())
    const results = Effect.runSync(gameplay.drainMeleeAttackResults(state))
    const roster = Effect.runSync(harness.coordinator.snapshot(
      gameplay.GAMEPLAY_ENTITIES_OWNER_ID,
      gameplay.GameplayEntityRosterSchema,
    )).state
    const zombie = roster.entities.find((entity) => entity.kind === 'zombie')
    const storage = Effect.runSync(harness.coordinator.snapshot(
      gameplay.GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
      PlayerStorageSnapshotSchema,
    )).state
    return { results, zombieHealth: Number(zombie?.healthPoints), storage }
  }

  it('hits for the held sword and wears it once', async () => {
    await withHarness({ selectedItem: 'iron_sword', zombieAhead: true }, (harness) => {
      const { results, zombieHealth, storage } = attackSelectedSlot(harness)

      expect(results).toMatchObject([{ requestId: 'melee-attack-1', success: true }])
      expect(zombieHealth).toBe(ZOMBIE_HEALTH - 6)
      expect(storage.inventory.slots[0]).toMatchObject({ item: 'iron_sword', count: 1 })
      expect(storage.inventoryDurability[0]).toEqual({ current: 249, max: 250 })
    })
  })

  it('hits for bare hands when the slot is empty and wears nothing', async () => {
    await withHarness({ zombieAhead: true }, (harness) => {
      const { results, zombieHealth, storage } = attackSelectedSlot(harness)

      expect(results).toMatchObject([{ requestId: 'melee-attack-1', success: true }])
      expect(zombieHealth).toBe(ZOMBIE_HEALTH - 1)
      expect(storage.inventory.slots[0]).toBeUndefined()
    })
  })

  it('hits for bare hands with a held block and leaves the stack intact', async () => {
    await withHarness({ selectedItem: 'stone', zombieAhead: true }, (harness) => {
      const { results, zombieHealth, storage } = attackSelectedSlot(harness)

      expect(results).toMatchObject([{ requestId: 'melee-attack-1', success: true }])
      expect(zombieHealth).toBe(ZOMBIE_HEALTH - 1)
      expect(storage.inventory.slots[0]).toMatchObject({ item: 'stone', count: 1 })
    })
  })

  it('lands the hit and breaks a sword that has one durability point left', async () => {
    await withHarness({ selectedItem: 'wooden_sword', selectedItemWear: 58, zombieAhead: true }, (harness) => {
      const { results, zombieHealth, storage } = attackSelectedSlot(harness)

      expect(results).toMatchObject([{ requestId: 'melee-attack-1', success: true }])
      expect(zombieHealth).toBe(ZOMBIE_HEALTH - 4)
      expect(storage.inventory.slots[0]).toBeUndefined()
      expect(storage.inventoryDurability[0]).toBeNull()
    })
  })
})

describe('frame presentation split from the tick', () => {
  const runTick = (harness: Harness) => runTickPostFrameGameplay(harness.context, {
    frame: harness.frame,
    movement: harness.movement,
    postFrame: harness.postFrame,
    nowSecs: MonotonicTimeSecs(2),
  })
  const simulationSnapshot = (harness: Harness) => ({
    revision: Effect.runSync(harness.coordinator.revision),
    playerOwner: Effect.runSync(harness.coordinator.snapshot(gameplay.GAMEPLAY_PLAYER_OWNER_ID, PlayerServiceSnapshotSchema)),
    storageOwner: Effect.runSync(harness.coordinator.snapshot(gameplay.GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema)),
    vitalsOwner: Effect.runSync(harness.coordinator.snapshot(gameplay.GAMEPLAY_VITALS_OWNER_ID, gameplay.ExperienceOrbVitalsOwnerSnapshotSchema)),
    cropsOwner: Effect.runSync(harness.coordinator.snapshot(gameplay.GAMEPLAY_CROPS_OWNER_ID, CropSnapshotSchema)),
    pose: Effect.runSync(harness.world.player.pose),
    dimension: Effect.runSync(harness.world.player.dimension),
    storage: Effect.runSync(harness.world.inventory.storageSnapshot),
    vitals: Effect.runSync(harness.world.vitals.snapshot),
    entities: Effect.runSync(harness.world.entities.snapshot),
    time: Effect.runSync(harness.context.services.time.snapshot),
    weather: Effect.runSync(harness.context.services.weather.snapshot),
    projectiles: harness.projectileRuntimeState.get(),
    sleep: harness.context.state.sleepRuntimeState.get(),
  })

  it('leaves entity sync, the final player UI, crosshair, captions, weather display and the frame count out of the tick', async () => {
    await withHarness({}, (harness) => {
      runTick(harness)

      expect(harness.syncRenderedEntitiesCalls.get()).toBe(0)
      expect(harness.playerUiCalls.get()).toBe(0)
      expect(harness.crosshairCalls).toEqual([])
      expect(harness.captionRenders).toEqual([])
      expect(harness.weatherPresentations).toEqual([])
      expect(harness.context.state.framesTotal.get()).toBe(41)
      expect(harness.attributes.has('data-frames')).toBe(false)
      expect(harness.fpsValue.textContent).toBe('')
      expect(harness.projectileHud).toEqual({ textContent: '', hidden: true })
      expect(harness.debugOverlayUpdates).toEqual([])
    })
  })

  it('renders the visible captions through the caption view', async () => {
    await withHarness({}, (harness) => {
      harness.visibleCaptionEvents.push({
        cueId: SoundCueId('blockBreak'),
        text: AudioCaptionText('Block breaks'),
        reason: 'audible',
        atSecs: MonotonicTimeSecs(2),
      })
      Effect.runSync(runFramePresentation({
        ...harness.presentationContext,
        services: {
          ...harness.presentationContext.services,
          playerSettings: () => ({ ...DEFAULT_PLAYER_SETTINGS, captionsEnabled: true }),
        },
      }, presentationFrame))
      Effect.runSync(runFramePresentation(harness.presentationContext, presentationFrame))

      // The second frame has captions disabled, which empties the view.
      expect(harness.captionRenders).toEqual([['Block breaks'], []])
    })
  })

  it('presents each per-frame output exactly once', async () => {
    await withHarness({}, (harness) => {
      Effect.runSync(runFramePresentation(harness.presentationContext, presentationFrame))

      expect(harness.syncRenderedEntitiesCalls.get()).toBe(1)
      expect(harness.playerUiCalls.get()).toBe(1)
      expect(harness.crosshairCalls).toEqual([MonotonicTimeSecs(2)])
      expect(harness.captionRenders).toEqual([[]])
      expect(harness.weatherPresentations).toEqual([{
        weather: Effect.runSync(harness.context.services.weather.snapshot).weather,
        nowSecs: MonotonicTimeSecs(2),
      }])
      expect(harness.context.state.framesTotal.get()).toBe(42)
      expect(harness.attributes.get('data-frames')).toBe('42')
      expect(harness.fpsValue.textContent).toMatch(/^\d+$/)
      // One arrow is in the player's dimension; the nether one is not counted.
      expect(harness.projectileHud).toEqual({ textContent: 'Arrows 1', hidden: false })
      expect(harness.debugOverlayUpdates).toEqual([0.016])
    })
  })

  it.each([
    { frameSecs: 0.2, frames: 5, shown: '5' },
    { frameSecs: 0.5, frames: 2, shown: '2' },
    { frameSecs: 0.02, frames: 51, shown: '50' },
  ])('shows $shown frames per second when each frame takes $frameSecs s', async ({ frameSecs, frames, shown }) => {
    await withHarness({}, (harness) => {
      const slowFrame = { ...presentationFrame, raw: DeltaTimeSecs(frameSecs) }
      for (let frame = 0; frame < frames; frame += 1) {
        Effect.runSync(runFramePresentation(harness.presentationContext, slowFrame))
      }

      expect(harness.fpsValue.textContent).toBe(shown)
    })
  })

  it('gives the debug overlay no timing on the first counted frame', async () => {
    await withHarness({}, (harness) => {
      harness.context.state.framesTotal.set(0)

      Effect.runSync(runFramePresentation(harness.presentationContext, presentationFrame))

      expect(harness.debugOverlayUpdates).toEqual([undefined])
    })
  })

  it('does not change simulation state', async () => {
    await withHarness({}, (harness) => {
      runTick(harness)
      const before = simulationSnapshot(harness)

      Effect.runSync(runFramePresentation(harness.presentationContext, presentationFrame))

      expect(simulationSnapshot(harness)).toEqual(before)
    })
  })
})

const lookingPose = {
  feetPosition: position(PositionAxis(0.5), PositionAxis(64), PositionAxis(0.5)),
  yawRadians: AngleRadians(0),
  pitchRadians: AngleRadians(0),
}

const useTick = (harness: Harness, useTriggered: boolean) => {
  runTickPostFrameGameplay(harness.context, {
    frame: { ...harness.frame, canUse: true, useHeld: true, useTriggered },
    movement: harness.movement,
    postFrame: { ...harness.postFrame, postFramePose: lookingPose },
    nowSecs: MonotonicTimeSecs(2),
  })
}

const lookAt = (harness: Harness, block: 'air' | 'stone' | 'farmland' | 'soul_sand' | 'door' | 'crafting_table' | 'lever') => {
  const target = blockPosition(0, 65, -2)
  Effect.runSync(harness.world.worldgenChunkStore.load(chunkCoord(0, -1)))
  Effect.runSync(harness.world.player.restore(lookingPose, 'overworld'))
  Effect.runSync(harness.syncPlayerOwner())
  Effect.runSync(harness.world.chunkStore.setBlock(target, Option.getOrThrow(blockIdOf(block))))
}

describe('spending the click that also raises a shield', () => {
  type Click = Readonly<{
    options: Parameters<typeof withHarness>[0]
    block: Parameters<typeof lookAt>[1]
    heldItemUse?: Partial<H5cTickContext['services']['heldItemUse']>
    capturedByBow?: boolean
  }>

  const spentBy = async ({ options, block, heldItemUse, capturedByBow = false }: Click): Promise<boolean> => {
    let spent: boolean | undefined
    await withHarness(options, (harness) => {
      lookAt(harness, block)
      Object.assign(harness.context.services.heldItemUse, heldItemUse)
      useTick({
        ...harness,
        postFrame: { ...harness.postFrame, bowAdvance: { ...harness.postFrame.bowAdvance, capturedUse: capturedByBow } },
      }, true)
      spent = harness.context.state.useSpent.get()
    })
    if (spent === undefined) throw new Error('the click was never processed')
    return spent
  }

  it.each<readonly [string, Click]>([
    ['places a block', { options: { selectedItem: 'stone' }, block: 'stone' }],
    ['feeds an animal', { options: { selectedItem: 'bread' }, block: 'air', heldItemUse: { useOnAnimal: () => Effect.succeed(true) } }],
    ['spreads bone meal', { options: { selectedItem: 'bone_meal' }, block: 'stone', heldItemUse: { useBoneMeal: Effect.succeed(true) } }],
    ['opens a workstation', { options: { selectedItem: 'wooden_sword' }, block: 'crafting_table' }],
    ['toggles a lever', { options: { selectedItem: 'wooden_sword' }, block: 'lever' }],
    ['eats', { options: { selectedItem: 'bread', hungry: true }, block: 'air' }],
    ['plants', { options: { selectedItem: 'potato' }, block: 'farmland' }],
    ['lights a block', { options: { selectedItem: 'flint_and_steel' }, block: 'stone' }],
    ['throws an ender pearl', { options: { selectedItem: 'ender_pearl' }, block: 'air' }],
    ['draws a bow', { options: { selectedItem: 'wooden_sword' }, block: 'air', capturedByBow: true }],
  ])('is spent when it %s', async (_name, click) => {
    expect(await spentBy(click)).toBe(true)
  })

  it.each<readonly [string, Click]>([
    ['a sword is held', { options: { selectedItem: 'wooden_sword' }, block: 'stone' }],
    ['a block has nowhere to go', { options: { selectedItem: 'stone' }, block: 'air' }],
    ['bone meal has no target', { options: { selectedItem: 'bone_meal' }, block: 'air' }],
    ['the player is too full to eat', { options: { selectedItem: 'bread' }, block: 'air' }],
  ])('stays free when %s', async (_name, click) => {
    expect(await spentBy(click)).toBe(false)
  })

  it('is free again on the next tick', async () => {
    await withHarness({ selectedItem: 'stone' }, (harness) => {
      lookAt(harness, 'stone')
      useTick(harness, true)
      expect(harness.context.state.useSpent.get()).toBe(true)
      useTick(harness, false)
      expect(harness.context.state.useSpent.get()).toBe(false)
    })
  })
})

describe('eating by holding the use button', () => {
  // 1.6 seconds of consumption at 0.05 seconds per tick.
  const TICKS_TO_EAT = 32

  const holdUse = (harness: Harness, ticks: number) => {
    for (let tick = 0; tick < ticks; tick += 1) useTick(harness, tick === 0)
  }

  const queuedItemUses = (harness: Harness) =>
    Effect.runSync(Ref.get(harness.context.h5a.gameplayState.pendingItemUses))

  it('eats bread once the hold reaches the consume time', async () => {
    await withHarness({ selectedItem: 'bread', hungry: true }, (harness) => {
      lookAt(harness, 'air')
      holdUse(harness, TICKS_TO_EAT - 1)
      expect(queuedItemUses(harness)).toEqual([])

      useTick(harness, false)
      expect(queuedItemUses(harness)).toMatchObject([{ action: 'EatFood', heldItem: 'bread' }])

      Effect.runSync(harness.runInteractions())
      expect(Effect.runSync(harness.coordinator.snapshot(gameplay.GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema)).state.inventory.slots[0]).toBeUndefined()
      expect(Effect.runSync(harness.coordinator.snapshot(gameplay.GAMEPLAY_VITALS_OWNER_ID, gameplay.ExperienceOrbVitalsOwnerSnapshotSchema)).state.vitals.hungerPoints).toBe(15)
    })
  })

  it('does not start on a full stomach', async () => {
    await withHarness({ selectedItem: 'bread' }, (harness) => {
      lookAt(harness, 'air')
      holdUse(harness, TICKS_TO_EAT)

      expect(queuedItemUses(harness)).toEqual([])
      expect(harness.context.state.eating.get()).toBeUndefined()
    })
  })

  it('drinks a potion on a full stomach once the hold reaches the consume time', async () => {
    await withHarness({ selectedItem: 'potion_of_poison' }, (harness) => {
      lookAt(harness, 'stone')
      holdUse(harness, TICKS_TO_EAT - 1)
      expect(queuedItemUses(harness)).toEqual([])

      useTick(harness, false)
      expect(queuedItemUses(harness)).toMatchObject([{ action: 'DrinkPotion', slotIndex: 0 }])

      Effect.runSync(harness.runInteractions())
      expect(Effect.runSync(Ref.get(harness.context.h5a.gameplayState.itemUseResults))).toMatchObject([
        { action: 'DrinkPotion', success: true, outcome: { _tag: 'Consumed', item: 'potion_of_poison' } },
      ])
      expect(Effect.runSync(harness.coordinator.snapshot(gameplay.GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema)).state.inventory.slots[0]?.item).toBe('glass_bottle')
    })
  })

  it('sends the held potion after the hold without consuming it locally in multiplayer', async () => {
    await withHarness({ selectedItem: 'potion_of_poison' }, (harness) => {
      lookAt(harness, 'stone')
      const requestBrewing = vi.fn(() => Effect.succeed(true))
      harness.context.h5a.state.multiplayerHandshakeComplete.set(true)
      const context: H5cTickContext = {
        ...harness.context,
        h5a: { ...harness.context.h5a, multiplayer: { query: { player: 'alice' }, players: new Map() } as unknown as NonNullable<H5aTickContext['multiplayer']> },
        services: { ...harness.context.services, multiplayerClient: { ...harness.context.services.multiplayerClient, requestBrewing } },
      }
      for (let tick = 0; tick < TICKS_TO_EAT; tick += 1) {
        runTickPostFrameGameplay(context, {
          frame: { ...harness.frame, canUse: true, useHeld: true, useTriggered: tick === 0 },
          movement: harness.movement, postFrame: { ...harness.postFrame, postFramePose: lookingPose }, nowSecs: MonotonicTimeSecs(2),
        })
        if (tick < TICKS_TO_EAT - 1) expect(requestBrewing).not.toHaveBeenCalled()
      }
      expect(requestBrewing).toHaveBeenCalledExactlyOnceWith({ _tag: 'drink', slot: 0 })
      expect(queuedItemUses(harness)).toEqual([])
      expect(Effect.runSync(harness.coordinator.snapshot(gameplay.GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema)).state.inventory.slots[0]?.item).toBe('potion_of_poison')
    })
  })

  it('eats a potato when the targeted block is not farmland', async () => {
    await withHarness({ selectedItem: 'potato', hungry: true }, (harness) => {
      lookAt(harness, 'stone')
      holdUse(harness, TICKS_TO_EAT)

      expect(queuedItemUses(harness)).toMatchObject([{ action: 'EatFood', heldItem: 'potato' }])
    })
  })

  it('does not eat food used on a door', async () => {
    await withHarness({ selectedItem: 'bread', hungry: true }, (harness) => {
      lookAt(harness, 'door')
      holdUse(harness, TICKS_TO_EAT)

      expect(queuedItemUses(harness)).toEqual([])
    })
  })

  it('plants a potato on farmland instead of eating it', async () => {
    await withHarness({ selectedItem: 'potato', hungry: true }, (harness) => {
      lookAt(harness, 'farmland')
      holdUse(harness, TICKS_TO_EAT)

      expect(queuedItemUses(harness)).toMatchObject([{ action: 'PlantCrop', heldItem: 'potato' }])
    })
  })

  it.each([
    ['potato', 'farmland', 'potato_crop'],
    ['wheat_seeds', 'farmland', 'wheat_crop'],
    ['nether_wart', 'soul_sand', 'nether_wart_crop'],
  ] as const)('plants %s on %s and uses it up', async (selectedItem, soil, crop) => {
    await withHarness({ selectedItem }, (harness) => {
      lookAt(harness, soil)
      useTick(harness, true)
      expect(harness.context.services.pendingItemUses.get('item-use-1')).toEqual({ kind: 'plant', slotIndex: 0, dimension: 'overworld' })

      Effect.runSync(harness.runInteractions())

      const planted = blockPosition(0, 66, -2)
      expect(Effect.runSync(harness.world.chunkStore.getBlock(planted))).toMatchObject({ block: Option.getOrThrow(blockIdOf(crop)) })
      expect(Effect.runSync(harness.coordinator.snapshot(gameplay.GAMEPLAY_CROPS_OWNER_ID, CropSnapshotSchema)).state.crops)
        .toMatchObject([{ dimension: 'overworld', position: planted, crop }])
      expect(Effect.runSync(harness.coordinator.snapshot(gameplay.GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema)).state.inventory.slots[0]).toBeUndefined()
    })
  })

  it.each([
    ['wheat_seeds', 'stone'],
    ['wheat_seeds', 'soul_sand'],
    ['nether_wart', 'farmland'],
  ] as const)('does nothing with %s on %s', async (selectedItem, soil) => {
    await withHarness({ selectedItem, hungry: true }, (harness) => {
      lookAt(harness, soil)
      holdUse(harness, TICKS_TO_EAT)

      expect(queuedItemUses(harness)).toEqual([])
      expect(harness.context.services.pendingItemUses.size).toBe(0)
      expect(harness.context.state.eating.get()).toBeUndefined()
    })
  })

  it('eats a potato on farmland with no room above it', async () => {
    await withHarness({ selectedItem: 'potato', hungry: true }, (harness) => {
      lookAt(harness, 'farmland')
      Effect.runSync(harness.world.chunkStore.setBlock(blockPosition(0, 66, -2), Option.getOrThrow(blockIdOf('stone'))))
      holdUse(harness, TICKS_TO_EAT)

      expect(queuedItemUses(harness)).toMatchObject([{ action: 'EatFood', heldItem: 'potato' }])
    })
  })
})

describe('leaving a vehicle', () => {
  const ride = async (
    options: HarnessOptions & {
      readonly touchAvailable?: boolean
      readonly mounted?: boolean
      /** Plays on a server, which receives the portal commands here. */
      readonly sendPortalUseCommand?: () => boolean
    },
    run: (rider: {
      readonly step: (input: { readonly sneak?: boolean; readonly use?: boolean }) => void
      readonly mountedVehicle: () => string | undefined
      readonly occupants: () => ReadonlyArray<string | undefined>
      readonly dirtyMarks: Harness['dirtyMarks']
      readonly boat: string
      readonly harness: Harness
    }) => void,
  ): Promise<void> => {
    await withHarness(options, (harness) => {
      const { h5a, services, state } = harness.context
      const vehicleService = Effect.runSync(makeVehicleService())
      const vehicleList = () => Effect.runSync(vehicleService.vehicles)
      const { feetPosition } = Effect.runSync(harness.world.player.pose)
      const boat = Effect.runSync(vehicleService.spawn('boat', 'overworld', feetPosition, AngleRadians(0)))
      // A second boat within reach, which must not be boarded from the first.
      Effect.runSync(vehicleService.spawn('boat', 'overworld', feetPosition, AngleRadians(0)))
      if (options.mounted !== false) {
        Effect.runSync(vehicleService.mount(boat.id, services.localVehicleOccupant))
        state.mountedVehicleId.set(String(boat.id))
      }
      const { sendPortalUseCommand } = options
      h5a.state.multiplayerHandshakeComplete.set(sendPortalUseCommand !== undefined)
      const context: H5cTickContext = {
        ...harness.context,
        h5a: {
          ...h5a,
          vehicleById: (id) => vehicleList().find((vehicle) => String(vehicle.id) === id),
          ...(sendPortalUseCommand === undefined ? {} : {
            multiplayer: { query: { player: 'player' }, players: new Map() } as unknown as NonNullable<H5aTickContext['multiplayer']>,
          }),
        },
        services: {
          ...services,
          vehicleService,
          vehicleList,
          touchAvailable: options.touchAvailable ?? false,
          multiplayerClient: { ...services.multiplayerClient, ...(sendPortalUseCommand === undefined ? {} : { sendPortalUseCommand }) },
        },
      }
      run({
        step: ({ sneak = false, use = false }) => runTickPostFrameGameplay(context, {
          frame: { ...harness.frame, held: (action) => action === 'sneak' && sneak ? 1 : 0, useTriggered: use },
          movement: harness.movement,
          postFrame: harness.postFrame,
          nowSecs: MonotonicTimeSecs(2),
        }),
        mountedVehicle: state.mountedVehicleId.get,
        occupants: () => vehicleList().map(({ occupant }) => occupant === undefined ? undefined : String(occupant)),
        dirtyMarks: harness.dirtyMarks,
        boat: String(boat.id),
        harness,
      })
    })
  }

  it('leaves with sneak, and saves the change', async () => {
    await ride({}, ({ step, mountedVehicle, occupants, dirtyMarks }) => {
      step({ sneak: true })
      expect(mountedVehicle()).toBeUndefined()
      expect(occupants()).toEqual([undefined, undefined])
      expect(dirtyMarks).toContain(undefined)
    })
  })

  it('keeps riding the same vehicle when use is pressed', async () => {
    await ride({}, ({ step, mountedVehicle, occupants, boat }) => {
      step({ use: true })
      expect(mountedVehicle()).toBe(boat)
      expect(occupants()).toEqual(['player', undefined])
    })
  })

  it('leaves to throw an ender pearl, so the vehicle does not take the player back', async () => {
    await ride({ selectedItem: 'ender_pearl' }, ({ step, mountedVehicle, occupants }) => {
      step({ use: true })
      expect(mountedVehicle()).toBeUndefined()
      expect(occupants()).toEqual([undefined, undefined])
    })
  })

  const endPortal = {
    position: position(PositionAxis(2), PositionAxis(64), PositionAxis(-3)),
    adjacentPosition: position(PositionAxis(2), PositionAxis(65), PositionAxis(-3)),
    block: Option.getOrThrow(blockIdOf('end_portal')),
  }

  it('leaves to enter an End portal, but not to throw an eye', async () => {
    const holdingEye = { selectedItem: 'eye_of_ender', endFeatureResult: true } as const
    await ride({ ...holdingEye, targetedBlock: endPortal }, ({ step, mountedVehicle, occupants }) => {
      step({ use: true })
      expect(mountedVehicle()).toBeUndefined()
      expect(occupants()).toEqual([undefined, undefined])
    })
    await ride(holdingEye, ({ step, mountedVehicle, boat }) => {
      step({ use: true })
      expect(mountedVehicle()).toBe(boat)
    })
  })

  it('leaves to enter a portal on a server, once the command is sent', async () => {
    await ride({ targetedBlock: endPortal, sendPortalUseCommand: () => true }, ({ step, mountedVehicle }) => {
      step({ use: true })
      expect(mountedVehicle()).toBeUndefined()
    })
    await ride({ targetedBlock: endPortal, sendPortalUseCommand: () => false }, ({ step, mountedVehicle, boat }) => {
      step({ use: true })
      expect(mountedVehicle()).toBe(boat)
    })
  })

  it('uses a portal on a server again only after stepping out of the one the player arrived in', async () => {
    let sent = 0
    const sendPortalUseCommand = () => {
      sent += 1
      return true
    }
    await ride({ mounted: false, targetedBlock: endPortal, sendPortalUseCommand }, ({ step, harness: { context, world } }) => {
      const pose = Effect.runSync(world.player.pose)
      const { x, y, z } = pose.feetPosition
      Effect.runSync(world.chunkStore.load(chunkCoord(Math.floor(x / 16), Math.floor(z / 16))))
      const placeAtFeet = (block: 'nether_portal' | 'air') => expect(Effect.runSync(world.chunkStore.setBlock(
        blockPosition(Math.floor(x), Math.floor(y), Math.floor(z)),
        Option.getOrThrow(blockIdOf(block)),
      ))).toMatchObject({ _tag: 'Written' })
      const useWithoutBoarding = { sneak: true, use: true }
      const walk = askServerForPortalTravel({ id: StageId('test:interactions'), run: () => Effect.void }, {
        state: context.h5a.gameplayState,
        player: world.player,
        store: world.chunkStore,
        sendPortalUse: () => true,
      })
      const tick = () => {
        Effect.runSync(Effect.provide(
          walk.run(DeltaTimeSecs(0.05)),
          FixedClockLayer({ monotonicSecs: MonotonicTimeSecs(0), wallClockEpochMillis: EpochMillis(0) }),
        ))
        step(useWithoutBoarding)
      }
      placeAtFeet('nether_portal')

      tick()
      expect(sent).toBe(1)
      Effect.runSync(world.player.restore(pose, 'nether'))
      tick()
      tick()
      expect(sent).toBe(1)

      placeAtFeet('air')
      tick()
      expect(sent).toBe(2)
    })
  })

  it('leaves with use on a touch device, which has no sneak button', async () => {
    await ride({ touchAvailable: true }, ({ step, mountedVehicle, occupants }) => {
      step({ use: true })
      expect(mountedVehicle()).toBeUndefined()
      expect(occupants()).toEqual([undefined, undefined])
    })
  })

  it('boards with use, but not while sneak is held', async () => {
    await ride({ mounted: false }, ({ step, mountedVehicle }) => {
      step({ sneak: true, use: true })
      expect(mountedVehicle()).toBeUndefined()
      step({ use: true })
      expect(mountedVehicle()).toBeDefined()
    })
  })

  it('stays mounted while the player is dead, whose respawn dismounts', async () => {
    await ride({ deadAfterFrame: true }, ({ step, mountedVehicle, boat }) => {
      step({ sneak: true })
      expect(mountedVehicle()).toBe(boat)
    })
  })
})

describe('riding a vehicle the server owns', () => {
  type Command = Parameters<H5cTickContext['services']['multiplayerClient']['sendEntityCommand']>[0]
  const sail = async (
    options: HarnessOptions & { readonly touchAvailable?: boolean; readonly riding?: boolean },
    run: (sailor: {
      readonly step: (input?: { readonly held?: ReadonlyArray<string>; readonly use?: boolean }) => void
      readonly sent: Array<Command>
      readonly occupy: (occupant: string | null) => void
    }) => void,
  ): Promise<void> => {
    await withHarness(options, (harness) => {
      const { h5a, services } = harness.context
      const { x, y, z } = Effect.runSync(harness.world.player.pose).feetPosition
      const entities = new Map<string, AuthoritativeEntityState>()
      const occupy = (occupant: string | null): void => {
        entities.set('boat', {
          _tag: 'vehicle', entityId: NetworkEntityId.make('boat'), vehicleType: 'boat',
          at: { x, y, z }, occupant: occupant === null ? null : PlayerId.make(occupant),
        })
      }
      occupy(options.riding === false ? null : 'alice')
      const sent: Array<Command> = []
      const sendEntityCommand = (command: Command): void => { sent.push(command) }
      h5a.state.multiplayerHandshakeComplete.set(true)
      const context: H5cTickContext = {
        ...harness.context,
        h5a: {
          ...h5a,
          multiplayer: { query: { player: 'alice' }, players: new Map() } as unknown as NonNullable<H5aTickContext['multiplayer']>,
        },
        services: {
          ...services,
          touchAvailable: options.touchAvailable ?? false,
          networkVehicles: createHostNetworkVehicles({ entities, player: () => 'alice', sendEntityCommand }),
          multiplayerClient: {
            ...services.multiplayerClient,
            sendEntityCommand,
          },
        },
      }
      run({
        step: ({ held = [], use = false } = {}) => runTickPostFrameGameplay(context, {
          frame: { ...harness.frame, held: (action) => held.includes(action) ? 1 : 0, useTriggered: use },
          movement: harness.movement,
          postFrame: harness.postFrame,
          nowSecs: MonotonicTimeSecs(2),
        }),
        sent,
        occupy,
      })
    })
  }
  const vehicle = (action: Extract<Command, { readonly _tag: 'VehicleCommand' }>['action']) =>
    ({ _tag: 'VehicleCommand', entityId: 'boat', action })

  it('boards with use, but not while sneak is held', async () => {
    await sail({ riding: false }, ({ step, sent }) => {
      step({ held: ['sneak'], use: true })
      expect(sent).toEqual([])
      step({ use: true })
      expect(sent).toEqual([vehicle('mount')])
    })
  })

  it('moves with the walking keys, and leaves with sneak instead of moving', async () => {
    await sail({}, ({ step, sent }) => {
      step()
      expect(sent).toEqual([])
      step({ held: ['moveBackward'] })
      expect(sent).toEqual([vehicle({ _tag: 'move', direction: 'backward' })])
      step({ held: ['moveForward', 'sneak'] })
      expect(sent.slice(1)).toEqual([vehicle('dismount')])
    })
  })

  it('leaves with use on a touch device, and stays with use elsewhere', async () => {
    await sail({ touchAvailable: true }, ({ step, sent }) => {
      step({ use: true })
      expect(sent).toEqual([vehicle('dismount')])
    })
    await sail({}, ({ step, sent }) => {
      step({ use: true })
      expect(sent).toEqual([])
    })
  })

  it('throws an ender pearl only after the server has freed the vehicle', async () => {
    await sail({ selectedItem: 'ender_pearl' }, ({ step, sent, occupy }) => {
      step({ use: true })
      step()
      step({ held: ['moveForward'] })
      expect(sent).toEqual([vehicle('dismount')])
      occupy(null)
      step()
      expect(sent).toEqual([vehicle('dismount'), { _tag: 'EnderPearlCommand' }])
    })
  })

  it('leaves when the player dies, so the respawn does not return to the vehicle', async () => {
    await sail({ deadAfterFrame: true }, ({ step, sent }) => {
      step({ held: ['moveForward'] })
      expect(sent).toEqual([vehicle('dismount')])
    })
  })
})
