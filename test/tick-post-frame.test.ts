import { mutableState } from '../apps/web/mutable-state'
import { createPlayerUiRuntimeHarness } from './helpers/player-ui-runtime-harness'
import { makeMultiplayerClientHarness } from './helpers/multiplayer-client-harness'
import { AngleRadians, AttackRangeDistance, EnchantmentLevel, BlockAxis, blockIdOf, blockPosition, blockPositionKeyOf, blockTypeOfId, ChunkAxis, chunkCoord, defaultBlockState, DeltaTimeSecs, encodeBlockState, EntityHealthPoints, EntityId, EpochMillis, FixedClockLayer, FixedDurationSecs, MonotonicTimeSecs, NonNegativeTickCount, position, PositionAxis, WorldId, WorldRevisionSchema, WorldWriteBatchSchema } from '@nerima-games/mc-kernel'
import {
  EMPTY_SYNC_REPORT,
  makeChunkStoreLightColor,
  type InputAction,
  type InputSnapshot,
  defaultBindings,
  INITIAL_INPUT_SEQUENCE,
} from '@nerima-games/mc-render'
import {
  makeSimFrameState,
  makeTimeService,
  makeWorldCommitCoordinator,
  makeVehicleService,
  makeWeatherService,
  maxStackCountForItem,
  witherSkullProjectile,
  containerIdAt,
  CONTAINER_STORAGE_SNAPSHOT_VERSION,
  durabilityForItem,
  emptyFurnaceState,
  itemStack,
  EntityKind,
  PlayerServiceSnapshotSchema,
  PlayerStorageSnapshotSchema,
  WorldRevisionConflict,
  CROP_TYPES,
  type CropSnapshot,
  type ItemStack,
} from '@nerima-games/mc-sim'
import {
  CHUNK_SIZE_XZ,
  CHUNK_VOLUME,
  type ChunkSource,
} from '@nerima-games/mc-worldgen'
import {
  type EnvironmentalContactDamageState,
  type MobBehaviour,
} from '@nerima-games/mx-gameplay'
import * as gameplay from '@nerima-games/mx-gameplay'
import { EntityId as NetworkEntityId, PlayerId, PlayerName, WorldId as NetworkWorldId, type AuthoritativeEntityState } from '@nerima-games/mx-multiplayer'
import { Cause, Deferred, Effect, Exit, Fiber, Option, Ref, Result, Schema } from 'effect'
import { describe, expect, it, vi } from 'vitest'

import { BlockLength, BlocksPerSecond } from '@nerima-games/mc-physics'
import { standingEndCrystals } from '../apps/web/end-crystals'
import { trackChunkLightColor } from '../apps/web/render-lighting'
import { isDroppedItemPickupEligible } from '../apps/web/dropped-item-pickup'
import { droppedItemMetadataFromBehaviour } from '../apps/web/dropped-item-metadata'
import type { DeathDetail } from '../apps/web/death-summary'
import { mendingBook, STORED_MENDING } from './fixtures/enchanted-book'
import { IDLE_BOW_USE, advanceBowUse } from '../apps/web/bow-use'
import { advanceEyeOfEnderRuntime, initialEyeOfEnderRuntimeState } from '../apps/web/eye-of-ender-runtime'
import { advanceFootstepRuntime, initialFootstepRuntimeState } from '../apps/web/footstep-runtime'
import { EMPTY_BLOCK_BREAK_COUNTERS, observeBlockBreakCompletion, recordBlockBreakRequest } from '../apps/web/mining-completion'
import { enchantmentsOf, projectEnchantedItem, withEnchantments } from '../apps/web/enchanted-item-state'
import {
  advanceProjectileRuntime,
  initialProjectileRuntimeState,
  launchRuntimeProjectile,
  recoverProjectile,
} from '../apps/web/projectile-runtime'
import { createHostEnvironmentalContacts } from '../apps/web/entrypoints/host-environmental-contacts'
import { makeOwnerBackedHost } from '../apps/web/owner-backed-services'
import { makeWorldWritePortFromCoordinator } from '../apps/web/world-write-port'
import { wrapContainerBreakCommit } from '../apps/web/container-break-commit'
import { createItemMetadataStore } from '../apps/web/item-metadata-store'
import { initialPlayerSwimmingRuntimeState } from '../apps/web/player-swimming-runtime'
import { type DimensionChunkContext } from '../apps/web/chunk-streaming'
import { type H5aFrameInputResult, type H5aMovementResult } from '../apps/web/tick/h5a-context'
import { type H5bPostFrameContext } from '../apps/web/tick/h5b-context'
import { throwSelectedItem } from '../apps/web/tick/basic-controls'
import { runTickPostFrame as runTickPostFrameEffect } from '../apps/web/tick/post-frame'
import { type HitFeedbackSink } from '../apps/web/tick/hit-feedback'
import {
  advanceWitherRuntime,
  damageRuntimeWither,
  initialWitherRuntimeState,
  summonRuntimeWither,
} from '@nerima-games/mc-server/shared'

type LegacyGameplayItemType = Exclude<ItemStack['item'], 'arrow' | 'bow'>

const runTickPostFrame = (...args: Parameters<typeof runTickPostFrameEffect>) => Effect.runSync(runTickPostFrameEffect(...args))

const allAirChunkSource: ChunkSource = (coord) => Effect.succeed({
  coord,
  blocks: new Uint16Array(CHUNK_VOLUME).fill(Option.getOrThrow(blockIdOf('air'))),
  biomes: Array.from({ length: CHUNK_SIZE_XZ * CHUNK_SIZE_XZ }, () => 'PLAINS'),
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

const isLegacyGameplayItemType = (
  item: ItemStack['item'],
): item is LegacyGameplayItemType => item !== 'arrow' && item !== 'bow'

const makeContext = async (primaryAttackConsumed: ReturnType<typeof cell<boolean>>, crops: CropSnapshot['crops'] = [], atomicContainers = false) => {
  const playedCues: string[] = []
  const activities: Array<Parameters<gameplay.SurvivalHungerRuntimeApi['submit']>[0]> = []
  const observedHits: Array<Parameters<HitFeedbackSink['observe']>[0]> = []
  const damageDirections: Array<Parameters<HitFeedbackSink['playerHurt']>[0]> = []
  const fallDamages: number[] = []
  const lastMeleeHitAtSecs = cell<number | undefined>(undefined)
  const lastDamageDetail = cell<DeathDetail>({})
  const generated = await Effect.runPromise(gameplay.makeGeneratedWorld<MobBehaviour>({
    dimension: 'overworld',
    chunkSource: allAirChunkSource,
    spawnX: 0.5,
    spawnZ: 0.5,
  }))
  const owners = await Effect.runPromise(Effect.fromResult(gameplay.gameplayOwnerRegistrations({
    playerPose: Effect.runSync(generated.player.pose),
    dimension: 'overworld',
    playerStorage: Effect.runSync(generated.inventory.storageSnapshot),
    vitals: Effect.runSync(generated.vitals.snapshot),
    entities: Effect.runSync(generated.entities.snapshot),
    crops: { crops },
  })))
  const rawCoordinator = await Effect.runPromise(makeWorldCommitCoordinator({
    world: WorldId('tick-post-frame-test'),
    owners,
    dimensions: ['overworld', 'nether', 'end'],
    chunkStores: { forDimension: () => generated.chunkStore },
  }))
  const metadata = createItemMetadataStore()
  const { customNames, droppedItemMetadata } = metadata
  let sessionDirtyCount = 0
  let getTick = () => 0
  const furnaceStates: H5bPostFrameContext['h5a']['furnaceStates'] = new Map()
  const pendingFurnaceExperience: H5bPostFrameContext['pendingFurnaceExperience'] = []
  const coordinator = atomicContainers
    ? wrapContainerBreakCommit(rawCoordinator, { inventory: generated.inventory, metadata, getTick: () => getTick(), markDirty: () => { sessionDirtyCount += 1 }, furnaceStates,
      finishFurnaceBreak: (key, furnace) => { furnaceStates.delete(key); if (furnace.state.output !== undefined) pendingFurnaceExperience.push(furnace.state.output) } })
    : rawCoordinator
  let rejectDroppedItemCommit = false
  let rejectedDropCommits = 0
  const ownerCoordinator = {
    ...coordinator,
    commit: (request: Parameters<typeof coordinator.commit>[0]) => {
      if (!rejectDroppedItemCommit || !request.changes.some(({ ownerId }) => ownerId === gameplay.GAMEPLAY_DROPPED_ITEMS_OWNER_ID)) return coordinator.commit(request)
      rejectedDropCommits += 1
      return Effect.fail(new WorldRevisionConflict({ expected: request.expectedRevision, actual: request.expectedRevision }))
    },
  }
  // The host reaches the generated world's services only through the
  // owner-backed views and adapters, as main.ts wires them.
  const host = await Effect.runPromise(makeOwnerBackedHost({
    coordinator: ownerCoordinator,
    world: generated,
    ownerIds: {
      player: gameplay.GAMEPLAY_PLAYER_OWNER_ID,
      playerStorage: gameplay.GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
      vitals: gameplay.GAMEPLAY_VITALS_OWNER_ID,
      entities: gameplay.GAMEPLAY_ENTITIES_OWNER_ID,
    },
  }))
  const world = host.views
  const targeting = {
    coordinator: ownerCoordinator,
    playerOwnerId: gameplay.GAMEPLAY_PLAYER_OWNER_ID,
    entitiesOwnerId: gameplay.GAMEPLAY_ENTITIES_OWNER_ID,
  }
  const gameplayState = await Effect.runPromise(gameplay.makeGameplayFrameStateForOwner({
    coordinator,
    vitalsOwnerId: gameplay.GAMEPLAY_VITALS_OWNER_ID,
  }))
  getTick = () => Effect.runSync(Ref.get(gameplayState.tickCount))
  const simState = await Effect.runPromise(makeSimFrameState)
  const vehicleService = await Effect.runPromise(makeVehicleService())
  const weatherService = await Effect.runPromise(makeWeatherService())
  const weatherBeforeFrame = Effect.runSync(weatherService.snapshot)
  const playerApi: typeof world.player = {
    ...world.player,
    dimension: Effect.succeed('nether'),
  }
  const lighting = trackChunkLightColor((chunk, quads) =>
    makeChunkStoreLightColor(generated.worldgenChunkStore, chunk, quads),
  )
  const currentChunkContext: DimensionChunkContext = {
    dimension: 'overworld',
    chunkStore: generated.chunkStore,
    worldgenChunkStore: generated.worldgenChunkStore,
    renderAttachment: {
      update: Effect.succeed(EMPTY_SYNC_REPORT),
      drainFaults: Effect.succeed([]),
      detach: Effect.void,
      attached: Effect.succeed(true),
      observeChunk: () => Effect.succeed({ state: 'unobservable', visible: false }),
      chunkStatistics: () => Effect.succeed(undefined),
    },
    enqueueRenderUpdate: () => {},
    streamLoaded: new Set(),
    lightingSnapshot: lighting.snapshot,
  }
  const environmentalContactDamageState = cell<EnvironmentalContactDamageState>({ lastDamageElapsedSecs: 3 })
  const voidDamageState = cell<gameplay.VoidDamageState>(gameplay.INITIAL_VOID_DAMAGE_STATE)
  const suffocationDamageState = cell<gameplay.SuffocationDamageState>(gameplay.INITIAL_SUFFOCATION_DAMAGE_STATE)
  const miningProgress = cell<gameplay.MiningProgressState | null>(null)
  const environmentalContactDamageInitial = gameplay.INITIAL_ENVIRONMENTAL_CONTACT_DAMAGE_STATE
  const bowUseState = cell(IDLE_BOW_USE)
  const inventoryOpenEvents: Array<boolean> = []
  const canvasAttributes = new Map<string, string>()

  const h5a = {
    world,
    entityManager: host.entityManager,
    targeting,
    playerApi,
    simState,
    mountedVehicleId: () => undefined,
    currentChunkContext: () => currentChunkContext,
    currentChunkStore: generated.chunkStore,
    blockPosition: (x, y, z) => blockPosition(BlockAxis(x), BlockAxis(y), BlockAxis(z)),
    blockTypeOfId,
    gameplayState,
    multiplayer: undefined,
    isCreativeMode: false,
    survivalHunger: {
      ...gameplayState.survivalHunger,
      submit: (activity) => Effect.andThen(
        Effect.sync(() => { activities.push(activity) }),
        gameplayState.survivalHunger.submit(activity),
      ),
    },
    playerIsDead: () => false,
    setInventoryOpen: (open) => { inventoryOpenEvents.push(open) },
    markSessionDirty: () => { sessionDirtyCount += 1 },
    syncTouchControls: () => undefined,
    droppedItemMetadata,
    droppedItemMetadataKey: (dimension, entityId) => `${dimension}:${entityId}`,
    isDroppedItemBehaviour: gameplay.isDroppedItemBehaviour,
    canvas: { setAttribute: (name, value) => { canvasAttributes.set(name, value) } },
    resetPrimaryAttackGesture: () => {
      primaryAttackConsumed.state.set(false)
      miningProgress.state.set(null)
    },
    eyeLevelOffset: 1.62,
    furnaceStates,
    pendingFurnaceAdvances: new Map(),
    state: {
      simulationElapsedSecs: cell(4).state,
      redstoneDirty: cell(false).state,
      inventoryOpen: cell(false).state,
      selectedHotbarIndex: cell(0).state,
      multiplayerHandshakeComplete: cell(false).state,
      nextItemUseRequestId: cell(0).state,
      swimmingState: cell(initialPlayerSwimmingRuntimeState()).state,
    },
  } satisfies H5bPostFrameContext['h5a']

  const context: H5bPostFrameContext = {
    h5a,
    pendingFurnaceExperience,
    state: {
      blockBreakCounters: cell(EMPTY_BLOCK_BREAK_COUNTERS).state,
      environmentalContactDamageState: environmentalContactDamageState.state,
      voidDamageState: voidDamageState.state,
      suffocationDamageState: suffocationDamageState.state,
      witherRuntimeState: cell(initialWitherRuntimeState()).state,
      projectileRuntimeState: cell(launchRuntimeProjectile(initialProjectileRuntimeState(), {
        dimension: 'overworld',
        position: position(PositionAxis(0), PositionAxis(65), PositionAxis(0)),
        yawRadians: AngleRadians(0),
        pitchRadians: AngleRadians(0),
        speed: BlocksPerSecond(10),
        damage: 5,
        knockback: 1,
        shooterId: EntityId('player'),
      })).state,
      eyeOfEnderRuntimeState: cell(initialEyeOfEnderRuntimeState()).state,
      bowUseState: bowUseState.state,
      bowFeedbackActive: cell(false).state,
      footstepRuntimeState: cell(initialFootstepRuntimeState()).state,
      nextWitherCommand: cell(0).state,
      nextEnderDragonCommand: cell(0).state,
      nextMeleeAttackRequestId: cell(0).state,
      lastMeleeHitAtSecs: lastMeleeHitAtSecs.state,
      lastDamageDetail: lastDamageDetail.state,
      miningProgress: miningProgress.state,
      primaryAttackGestureConsumed: primaryAttackConsumed.state,
      activeChestId: cell<string | undefined>(undefined).state,
      activeFurnaceKey: cell<string | undefined>(undefined).state,
      tradeStatus: cell('closed').state,
    },
    inventoryMode: () => 'player',
    activeVillagerId: () => undefined,
    sendVitalsCommand: () => undefined,
    multiplayerEntities: new Map(),
    pickupRetryTicks: new Map(),
    dimensionContexts: new Map(),
    pendingBlockBreakConfirmations: [],
    pendingMiningToolDamage: [],
    customNames,
    containerIdAt,
    furnaceKeyOf: () => '',
    isDroppedItemPickupEligible,
    droppedItemMetadataFromBehaviour,
    maxStackCountForItem,
    itemStack,
    observeBlockBreakCompletion,
    recordBlockBreakRequest,
    drainVillagerTradeResults: () => Effect.succeed([]),
    drainPlayerDamages: gameplay.drainPlayerDamages,
    drainPlayerHeals: gameplay.drainPlayerHeals,
    villagerTradeStatus: () => 'closed',
    renderPlayerUi: () => undefined,
    renderTradeUi: () => undefined,
    enqueueMultiplayerPlayerMove: () => undefined,
    sendEntityCommand: () => undefined,
    sendItemThrow: () => undefined,
    applyPortalTravels: () => Effect.void,
    applyEndPortalTravels: () => Effect.void,
    notify: () => {},
    applyPlayerDamage: () => undefined,
    alignActiveDimension: () => true,
    resetSimState: () => {
      environmentalContactDamageState.state.set(environmentalContactDamageInitial)
      voidDamageState.state.set(gameplay.INITIAL_VOID_DAMAGE_STATE)
      suffocationDamageState.state.set(gameplay.INITIAL_SUFFOCATION_DAMAGE_STATE)
      bowUseState.state.set(IDLE_BOW_USE)
    },
    resolveFallDamage: gameplay.resolveFallDamage,
    isStandingOnCell: () => false,
    pressurePlateOccupancy: new Map(),
    environmentalContactsForPose: () => [],
    eyeBlocksForPose: () => [],
    isGameplayBlockSolid: () => Result.succeed(false),
    applyWorldExplosion: () => Result.succeed(undefined),
    resetBowUse: () => bowUseState.state.set(IDLE_BOW_USE),
    projectileHud: { textContent: '', hidden: true },
    projectedInventoryEnchantedItem: () => null,
    takeHoveredItem: () => Effect.succeed(undefined),
    takeOverflow: () => [],
    durabilityWearWithEnchantments: gameplay.durabilityWearWithEnchantments,
    witherRevision: () => 0,
    enderDragonRevision: () => 0,
    endDragonPosition: () => ({ x: 0, y: 64, z: 0 }),
    inventoryMeleeDamage: () => 1,
    requestIdFor: (scope, sequence) => `${scope}:${String(sequence)}`,
    canFireBow: gameplay.canFireBow,
    bowCharge: gameplay.bowCharge,
    bowDamage: gameplay.bowDamage,
    bowDamageWithEnchantments: gameplay.bowDamageWithEnchantments,
    advanceFootstepRuntime,
    audio: { play: (cueId) => { playedCues.push(cueId) } },
    hitFeedback: {
      observe: (event) => { observedHits.push(event) },
      playerHurt: (direction) => { damageDirections.push(direction) },
      playerFell: (amount) => { fallDamages.push(amount) },
    },
    advanceWitherRuntime,
    damageRuntimeWither,
    advanceProjectileRuntime,
    initialProjectileRuntimeState,
    launchRuntimeProjectile,
    recoverProjectile,
    advanceEyeOfEnderRuntime,
    initialEyeOfEnderRuntimeState,
    advanceBowUse,
    resolveBowHits: gameplay.resolveBowHits,
    resolveTargetedPrimaryAttack: gameplay.resolveTargetedPrimaryAttack,
    advanceMiningProgress: gameplay.advanceMiningProgress,
    isLegacyGameplayItemType,
    projectEnchantedItem,
    miningLootContextForItem: gameplay.miningLootContextForItem,
    requestMeleeAttack: gameplay.requestMeleeAttack,
    requestBlockBreak: gameplay.requestBlockBreak,
    requestPotatoHarvest: gameplay.requestPotatoHarvest,
    pendingItemUses: new Map(),
    vehicleList: () => Effect.runSync(vehicleService.vehicles),
    vehicleService,
    spawnDroppedItems: gameplay.spawnDroppedItems,
  }

  const poseBeforeFrame = Effect.runSync(world.player.pose)
  const input: H5aFrameInputResult = {
    nowSecs: MonotonicTimeSecs(1),
    raw: 0.05,
    deltaSecs: DeltaTimeSecs(0.05),
    walk: inputSnapshot,
    dead: false,
    held: (_action: InputAction) => 0,
    attackTriggered: false,
    attackHeld: false,
    canUse: false,
    useTriggered: false,
    useHeld: false,
    dropRequest: undefined,
    hoveredHotbarIndex: undefined,
    hoveredDropRequest: undefined,
    canPick: false,
    looked: false,
  }
  const movement: H5aMovementResult = {
    poseBeforeFrame,
    groundedBeforeFrame: false,
    dimensionBeforeFrame: 'overworld',
    weatherBeforeFrame,
    sprinting: false,
  }

  return {
    context,
    playedCues,
    activities,
    observedHits,
    damageDirections,
    fallDamages,
    lastMeleeHitAtSecs,
    lastDamageDetail,
    coordinator,
    rejectDroppedItemCommits: () => { rejectDroppedItemCommit = true },
    rejectedDropCommits: () => rejectedDropCommits,
    generated,
    vehicleService,
    input,
    movement,
    environmentalContactDamageState,
    voidDamageState,
    suffocationDamageState,
    primaryAttackConsumed,
    bowUseState,
    customNames,
    droppedItemMetadata,
    inventoryOpenEvents,
    canvasAttributes,
    sessionDirtyCount: () => sessionDirtyCount,
  }
}

const makePortalContext = async () => {
  const harness = await makeContext(cell(true))
  const playerApi = harness.context.h5a.world.player
  await Effect.runPromise(playerApi.restore({
    feetPosition: position(PositionAxis(17), PositionAxis(70), PositionAxis(-9)),
    yawRadians: AngleRadians(0.7),
    pitchRadians: AngleRadians(-0.3),
  }, 'overworld'))
  const poseBeforeFrame = await Effect.runPromise(playerApi.pose)
  const ownerBeforeFrame = await Effect.runPromise(harness.coordinator.snapshot(
    gameplay.GAMEPLAY_PLAYER_OWNER_ID, PlayerServiceSnapshotSchema,
  ))
  // Match the portal stage: commit the destination to the owner, without
  // writing the generated world's private player service.
  await Effect.runPromise(harness.coordinator.commit({
    expectedRevision: ownerBeforeFrame.revision,
    expectedDimensions: [],
    changes: [{
      ownerId: gameplay.GAMEPLAY_PLAYER_OWNER_ID,
      state: {
        pose: {
          ...ownerBeforeFrame.state.pose,
          feetPosition: { dimension: 'nether', x: 2, y: 64, z: -2 },
        },
      },
    }],
  }))
  const port = makeWorldWritePortFromCoordinator(harness.coordinator)
  const write = (x: number) => Effect.gen(function* () {
    const batch = yield* Schema.decodeUnknownEffect(WorldWriteBatchSchema)({
      world: harness.coordinator.worldId,
      expectedWorldRevision: yield* harness.coordinator.revision,
      dimension: 'nether',
      expectedDimensionRevision: yield* harness.coordinator.dimensionRevision('nether'),
      edits: [{ position: { x, y: 64, z: 0 }, block: Option.getOrThrow(blockIdOf('stone')) }],
    })
    return yield* port.applyBatch(batch)
  })
  const context: H5bPostFrameContext = {
    ...harness.context,
    h5a: { ...harness.context.h5a, playerApi },
  }
  return {
    ...harness,
    context,
    movement: { ...harness.movement, poseBeforeFrame, dimensionBeforeFrame: 'overworld' } satisfies H5aMovementResult,
    ownerBeforeFrame,
    write,
  }
}

const inOverworld = (context: H5bPostFrameContext): H5bPostFrameContext => ({
  ...context,
  h5a: {
    ...context.h5a,
    playerApi: {
      ...context.h5a.playerApi,
      dimension: Effect.succeed('overworld'),
    },
  },
})

const inOverworldMovement = (movement: H5aMovementResult): H5aMovementResult => ({
  ...movement,
  dimensionBeforeFrame: 'overworld',
})

const droppedItems = (harness: Awaited<ReturnType<typeof makeContext>>) =>
  Effect.runSync(harness.coordinator.snapshot(
    gameplay.GAMEPLAY_DROPPED_ITEMS_OWNER_ID,
    gameplay.DroppedItemOwnerSnapshotSchema,
  )).state.items

const commitContainerBreak = async (harness: Awaited<ReturnType<typeof makeContext>>, at: ReturnType<typeof blockPosition>) => {
  const batch = await Effect.runPromise(Schema.decodeUnknownEffect(WorldWriteBatchSchema)({
    world: harness.coordinator.worldId,
    expectedWorldRevision: Effect.runSync(harness.coordinator.revision),
    dimension: 'overworld',
    expectedDimensionRevision: Effect.runSync(harness.coordinator.dimensionRevision('overworld')),
    edits: [{ position: at, block: Option.getOrThrow(blockIdOf('air')) }],
  }))
  await Effect.runPromise(makeWorldWritePortFromCoordinator(harness.coordinator).applyBatch(batch))
}

describe('tick post-frame processing', () => {
  it('keeps dimension-change resets when post-frame locals are committed', async () => {
    const primaryAttackConsumed = cell(true)
    const harness = await makeContext(primaryAttackConsumed)

    const result = runTickPostFrame(harness.context, {
      frame: harness.input,
      movement: harness.movement,
      ticksTotal: 5,
    })

    expect(result.dimensionChanged).toBe(true)
    expect(harness.primaryAttackConsumed.get()).toBe(false)
    expect(harness.environmentalContactDamageState.get()).toEqual({ lastDamageElapsedSecs: undefined })
  })

  it('clears projectile state but leaves the projectile HUD to the frame presentation when a frame ends with the player dead', async () => {
    const harness = await makeContext(cell(false))
    const context: H5bPostFrameContext = {
      ...harness.context,
      h5a: {
        ...harness.context.h5a,
        playerApi: {
          ...harness.context.h5a.playerApi,
          dimension: Effect.succeed('overworld'),
        },
        playerIsDead: () => true,
      },
      projectileHud: { textContent: 'Arrows 1', hidden: false },
    }

    expect(context.state.projectileRuntimeState.get().projectiles).toHaveLength(1)
    const result = runTickPostFrame(context, {
      frame: { ...harness.input, dead: false },
      movement: { ...harness.movement, dimensionBeforeFrame: 'overworld' },
      ticksTotal: 5,
    })

    expect(result.dimensionChanged).toBe(false)
    expect(result.deadAfterFrame).toBe(true)
    expect(context.state.projectileRuntimeState.get().projectiles).toEqual([])
    expect(context.projectileHud).toEqual({ textContent: 'Arrows 1', hidden: false })
  })

  it('throws the selected item into the world along the view', async () => {
    const harness = await makeContext(cell(false))
    const { inventory } = harness.context.h5a.world
    const empty = Effect.runSync(inventory.storageSnapshot)
    const slotIndex = harness.context.h5a.state.selectedHotbarIndex.get()
    const cobblestone = Result.getOrThrow(itemStack('cobblestone', 3))
    Effect.runSync(inventory.restoreStorage({
      ...empty,
      inventory: { slots: empty.inventory.slots.map((stack, slot) => slot === slotIndex ? cobblestone : stack) },
    }))
    const feet = Effect.runSync(harness.context.h5a.playerApi.pose).feetPosition
    Effect.runSync(Ref.set(harness.context.h5a.gameplayState.tickCount, 5))

    runTickPostFrame(inOverworld(harness.context), {
      frame: { ...harness.input, dropRequest: 'one' },
      movement: inOverworldMovement(harness.movement),
      ticksTotal: 100,
    })

    const { items } = Effect.runSync(harness.coordinator.snapshot(
      gameplay.GAMEPLAY_DROPPED_ITEMS_OWNER_ID,
      gameplay.DroppedItemOwnerSnapshotSchema,
    )).state
    expect(items).toMatchObject([{
      dimension: 'overworld',
      feetPosition: { x: feet.x, z: feet.z },
      velocity: { y: 2 },
      behaviour: { item: 'cobblestone', count: 1, eligibleFromFrame: 45 },
    }])
    expect(items[0]?.feetPosition.y).toBeCloseTo(feet.y + 1.32)
    expect(items[0]?.velocity?.z).toBeCloseTo(-6)
    expect(Effect.runSync(inventory.snapshot).slots[slotIndex]).toMatchObject({ item: 'cobblestone', count: 2 })
    expect(harness.sessionDirtyCount()).toBe(1)
  })

  it('picks up a nearby local drop and transfers its metadata to the inventory slot', async () => {
    const harness = await makeContext(cell(false))
    const world = harness.context.h5a.world
    const position = Effect.runSync(harness.context.h5a.playerApi.pose).feetPosition
    const inventoryBefore = Effect.runSync(world.inventory.storageSnapshot).inventory.slots
    const appleCountBefore = inventoryBefore.reduce(
      (count, stack) => count + (stack?.item === 'apple' ? stack.count : 0),
      0,
    )
    const spawned = Effect.runSync(gameplay.spawnDroppedItems(harness.context.h5a.entityManager, [{
      item: 'apple',
      count: 2,
      at: position,
    }]))
    const dropped = spawned[0]
    if (dropped === undefined) throw new Error('expected one dropped item')
    const metadataKey = `overworld:${String(dropped.id)}`
    harness.droppedItemMetadata.set(metadataKey, { customName: 'Field apples' })

    const result = runTickPostFrame(inOverworld(harness.context), {
      frame: harness.input,
      movement: inOverworldMovement(harness.movement),
      ticksTotal: 5,
    })

    const inventoryAfter = Effect.runSync(world.inventory.storageSnapshot).inventory.slots
    const appleCountAfter = inventoryAfter.reduce(
      (count, stack) => count + (stack?.item === 'apple' ? stack.count : 0),
      0,
    )
    const appleSlot = inventoryAfter.findIndex((stack) => stack?.item === 'apple')
    const remainingDropIds = Effect.runSync(world.entities.entities)
      .filter((entity) => String(entity.id) === String(dropped.id))
      .map((entity) => String(entity.id))

    expect(result.deadAfterFrame).toBe(false)
    expect(appleCountAfter).toBe(appleCountBefore + 2)
    expect(harness.customNames.get(String(appleSlot))).toBe('Field apples')
    expect(harness.playedCues).toEqual(['itemPickup'])
    expect(harness.droppedItemMetadata.has(metadataKey)).toBe(false)
    expect(remainingDropIds).toEqual([])
    expect(harness.sessionDirtyCount()).toBe(1)
  })

  it('keeps the player inventory and drop unchanged when pickup commit fails', async () => {
    const harness = await makeContext(cell(false))
    const at = Effect.runSync(harness.context.h5a.playerApi.pose).feetPosition
    Effect.runSync(gameplay.spawnDroppedItems(harness.context.h5a.entityManager, [{ item: 'apple', count: 2, at }]))
    const beforeStorage = Effect.runSync(harness.coordinator.snapshot(gameplay.GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema)).state
    const beforeDrops = Effect.runSync(harness.coordinator.snapshot(gameplay.GAMEPLAY_DROPPED_ITEMS_OWNER_ID, gameplay.DroppedItemOwnerSnapshotSchema)).state
    harness.rejectDroppedItemCommits()

    Effect.runSync(Effect.exit(runTickPostFrameEffect(inOverworld(harness.context), {
      frame: harness.input, movement: inOverworldMovement(harness.movement), ticksTotal: 5,
    })))
    expect(harness.rejectedDropCommits()).toBeGreaterThan(0)
    expect(Effect.runSync(harness.coordinator.snapshot(gameplay.GAMEPLAY_PLAYER_STORAGE_OWNER_ID, PlayerStorageSnapshotSchema)).state).toEqual(beforeStorage)
    expect(Effect.runSync(harness.coordinator.snapshot(gameplay.GAMEPLAY_DROPPED_ITEMS_OWNER_ID, gameplay.DroppedItemOwnerSnapshotSchema)).state).toEqual(beforeDrops)
  })

  it('reconciles a completed trade for the active villager', async () => {
    const harness = await makeContext(cell(false))
    const tradeResult = {
      _tag: 'Traded' as const,
      requestId: 'trade-7',
      villagerId: 'villager-1',
      offerId: 'bread-for-emeralds',
    }
    let renderedTradeUi = 0
    const base = inOverworld(harness.context)
    const context: H5bPostFrameContext = {
      ...base,
      activeVillagerId: () => 'villager-1',
      drainVillagerTradeResults: () => Effect.succeed([tradeResult]),
      villagerTradeStatus: () => 'Trade complete',
      renderTradeUi: () => { renderedTradeUi += 1 },
    }

    runTickPostFrame(context, {
      frame: harness.input,
      movement: inOverworldMovement(harness.movement),
      ticksTotal: 5,
    })

    expect(context.state.tradeStatus.get()).toBe('Trade complete')
    expect(renderedTradeUi).toBe(1)
    expect(harness.sessionDirtyCount()).toBe(1)
  })

  it.each([false, true])('rolls the player owner and view back when a portal batch fails (yield=%s)', async (yieldBeforeFailure) => {
    const harness = await makePortalContext()
    const alignActiveDimension = vi.fn(() => true)
    const notify = vi.fn()
    let batchFailure: unknown
    const context: H5bPostFrameContext = {
      ...harness.context,
      alignActiveDimension,
      notify,
      applyPortalTravels: () => Effect.gen(function* () {
        if (yieldBeforeFailure) yield* Effect.yieldNow
        yield* harness.write(32).pipe(Effect.tapError((error) => Effect.sync(() => { batchFailure = error })))
      }),
    }

    const exit = await Effect.runPromiseExit(runTickPostFrameEffect(context, {
      frame: harness.input, movement: harness.movement, ticksTotal: 5,
    }))

    expect(batchFailure).toMatchObject({ _tag: 'WorldWriteChunkUnavailable', dimension: 'nether', chunk: '2,0' })
    expect(Exit.isSuccess(exit)).toBe(true)
    expect(notify).toHaveBeenCalledExactlyOnceWith('travelFailed')
    expect(await Effect.runPromise(context.h5a.playerApi.pose)).toEqual(harness.movement.poseBeforeFrame)
    expect(await Effect.runPromise(context.h5a.playerApi.dimension)).toBe('overworld')
    const owner = await Effect.runPromise(harness.coordinator.snapshot(
      gameplay.GAMEPLAY_PLAYER_OWNER_ID, PlayerServiceSnapshotSchema,
    ))
    expect(owner.state).toEqual(harness.ownerBeforeFrame.state)
    expect(owner.revision).toBeGreaterThan(harness.ownerBeforeFrame.revision)
    expect(alignActiveDimension).not.toHaveBeenCalled()
  })

  it('rolls the player back when the End arrival fails after the portal travels', async () => {
    const harness = await makePortalContext()
    const notify = vi.fn()
    const order: Array<string> = []
    const context: H5bPostFrameContext = {
      ...harness.context,
      notify,
      applyPortalTravels: () => Effect.sync(() => { order.push('nether') }),
      applyEndPortalTravels: () => Effect.gen(function* () {
        order.push('end')
        yield* harness.write(32)
      }),
    }

    const exit = await Effect.runPromiseExit(runTickPostFrameEffect(context, {
      frame: harness.input, movement: harness.movement, ticksTotal: 5,
    }))

    expect(Exit.isSuccess(exit)).toBe(true)
    expect(order).toEqual(['nether', 'end'])
    expect(notify).toHaveBeenCalledExactlyOnceWith('travelFailed')
    expect(await Effect.runPromise(context.h5a.playerApi.pose)).toEqual(harness.movement.poseBeforeFrame)
    expect(await Effect.runPromise(context.h5a.playerApi.dimension)).toBe('overworld')
  })

  it('restores the player owner and view when a suspended portal application is interrupted', async () => {
    const harness = await makePortalContext()
    const exit = await Effect.runPromise(Effect.gen(function* () {
      const entered = yield* Deferred.make<void>()
      const context: H5bPostFrameContext = {
        ...harness.context,
        applyPortalTravels: () => Deferred.succeed(entered, undefined).pipe(Effect.andThen(Effect.never)),
      }
      const fiber = yield* Effect.forkChild(runTickPostFrameEffect(context, {
        frame: harness.input, movement: harness.movement, ticksTotal: 5,
      }))
      yield* Deferred.await(entered)
      yield* Fiber.interrupt(fiber)
      return yield* Fiber.await(fiber)
    }))

    expect(Exit.isFailure(exit)).toBe(true)
    if (Exit.isFailure(exit)) expect(Cause.hasInterrupts(exit.cause)).toBe(true)
    expect(await Effect.runPromise(harness.context.h5a.playerApi.pose)).toEqual(harness.movement.poseBeforeFrame)
    expect(await Effect.runPromise(harness.context.h5a.playerApi.dimension)).toBe('overworld')
    const owner = await Effect.runPromise(harness.coordinator.snapshot(
      gameplay.GAMEPLAY_PLAYER_OWNER_ID, PlayerServiceSnapshotSchema,
    ))
    expect(owner.state).toEqual(harness.ownerBeforeFrame.state)
  })

  it('keeps the portal batch failure first when restoring the player also fails', async () => {
    const harness = await makePortalContext()
    const revision = await Effect.runPromise(harness.coordinator.revision)
    const rollbackFailure = new WorldRevisionConflict({ expected: harness.ownerBeforeFrame.revision, actual: revision })
    const restore = vi.fn(() => Effect.fail(rollbackFailure))
    let batchFailure: unknown
    const context: H5bPostFrameContext = {
      ...harness.context,
      h5a: { ...harness.context.h5a, playerApi: { ...harness.context.h5a.playerApi, restore } },
      applyPortalTravels: () => harness.write(32).pipe(
        Effect.tapError((error) => Effect.sync(() => { batchFailure = error })),
        Effect.asVoid,
      ),
    }

    const exit = await Effect.runPromiseExit(runTickPostFrameEffect(context, {
      frame: harness.input, movement: harness.movement, ticksTotal: 5,
    }))

    expect(batchFailure).toMatchObject({ _tag: 'WorldWriteChunkUnavailable' })
    expect(restore).toHaveBeenCalledExactlyOnceWith(harness.movement.poseBeforeFrame, 'overworld')
    expect(Exit.isFailure(exit)).toBe(true)
    if (Exit.isFailure(exit)) {
      const failures = exit.cause.reasons.filter(Cause.isFailReason)
      expect(failures).toHaveLength(2)
      expect(failures[0]?.error).toBe(batchFailure)
      expect(failures[1]?.error).toBe(rollbackFailure)
    }
  })

  it('rolls the player back after a later portal batch fails while retaining earlier committed blocks', async () => {
    const harness = await makePortalContext()
    await Effect.runPromise(harness.generated.worldgenChunkStore.load(chunkCoord(ChunkAxis(0), ChunkAxis(0))))
    const attempted: Array<number> = []
    const notify = vi.fn()
    const context: H5bPostFrameContext = {
      ...harness.context,
      notify,
      applyPortalTravels: () => Effect.gen(function* () {
        for (const x of [1, 32, 48]) {
          attempted.push(x)
          yield* harness.write(x)
        }
      }),
    }

    const exit = await Effect.runPromiseExit(runTickPostFrameEffect(context, {
      frame: harness.input, movement: harness.movement, ticksTotal: 5,
    }))

    expect(Exit.isSuccess(exit)).toBe(true)
    expect(notify).toHaveBeenCalledExactlyOnceWith('travelFailed')
    expect(attempted).toEqual([1, 32])
    expect(await Effect.runPromise(harness.generated.worldgenChunkStore.getBlock(
      blockPosition(BlockAxis(1), BlockAxis(64), BlockAxis(0)),
    ))).toEqual({ _tag: 'Block', block: Option.getOrThrow(blockIdOf('stone')) })
    expect(await Effect.runPromise(context.h5a.playerApi.pose)).toEqual(harness.movement.poseBeforeFrame)
    expect(await Effect.runPromise(context.h5a.playerApi.dimension)).toBe('overworld')
    const owner = await Effect.runPromise(harness.coordinator.snapshot(
      gameplay.GAMEPLAY_PLAYER_OWNER_ID, PlayerServiceSnapshotSchema,
    ))
    expect(owner.state).toEqual(harness.ownerBeforeFrame.state)
  })

  it('applies portal completion before aligning the destination dimension', async () => {
    const harness = await makeContext(cell(true))
    const base = inOverworld(harness.context)
    let dimension: 'overworld' | 'nether' = 'overworld'
    let portalTravelCount = 0
    const alignedDimensions: Array<string> = []
    const context: H5bPostFrameContext = {
      ...base,
      h5a: {
        ...base.h5a,
        playerApi: {
          ...base.h5a.playerApi,
          dimension: Effect.sync(() => dimension),
        },
      },
      applyPortalTravels: () => Effect.sync(() => {
        portalTravelCount += 1
        dimension = 'nether'
      }),
      alignActiveDimension: (nextDimension) => {
        alignedDimensions.push(nextDimension)
        return true
      },
    }

    const result = runTickPostFrame(context, {
      frame: harness.input,
      movement: inOverworldMovement(harness.movement),
      ticksTotal: 5,
    })

    expect(portalTravelCount).toBe(1)
    expect(result.dimensionChanged).toBe(true)
    expect(result.dimensionAfterFrame).toBe('nether')
    expect(alignedDimensions).toEqual(['nether'])
    expect(harness.primaryAttackConsumed.get()).toBe(false)
  })

  const playerAt = async (feet: Readonly<{ x: number; y: number; z: number }>, isCreativeMode = false) => {
    const harness = await makeContext(cell(false))
    const world = harness.context.h5a.world
    await Effect.runPromise(world.player.restore({
      feetPosition: position(PositionAxis(feet.x), PositionAxis(feet.y), PositionAxis(feet.z)),
      yawRadians: AngleRadians(0),
      pitchRadians: AngleRadians(0),
    }, 'overworld'))
    const base = inOverworld(harness.context)
    const { environmentalContactsForPose, eyeBlocksForPose } = createHostEnvironmentalContacts(harness.generated.chunkStore)
    const applied: Array<Parameters<H5bPostFrameContext['applyPlayerDamage']>[0]> = []
    const context: H5bPostFrameContext = {
      ...base,
      h5a: {
        ...base.h5a,
        isCreativeMode,
        playerIsDead: () => Effect.runSync(world.vitals.view).healthPoints === 0,
      },
      environmentalContactsForPose,
      eyeBlocksForPose,
      applyPlayerDamage: (damage) => {
        applied.push(damage)
        Effect.runSync(world.vitals.damage(damage))
      },
    }
    const runAt = (elapsedSecs: number) => {
      context.h5a.state.simulationElapsedSecs.set(elapsedSecs)
      const result = runTickPostFrame(context, {
        frame: harness.input,
        movement: {
          ...inOverworldMovement(harness.movement),
          poseBeforeFrame: Effect.runSync(world.player.pose),
        },
        ticksTotal: 5,
      })
      return { result, vitals: Effect.runSync(world.vitals.snapshot) }
    }
    return { harness, applied, runAt }
  }
  const fallenBelowWorld = (feetY: number, isCreativeMode = false) =>
    playerAt({ x: 0.5, y: feetY, z: 0.5 }, isCreativeMode)

  // The eyes of a player whose feet are at y 200 are in the cell at y 201.
  const besideWall = async (
    type: Parameters<typeof blockIdOf>[0],
    x: number,
    options: Readonly<{ isCreativeMode?: boolean; wallY?: number }> = {},
  ) => {
    const player = await playerAt({ x, y: 200, z: 0.5 }, options.isCreativeMode)
    const { chunkStore } = player.harness.generated
    await Effect.runPromise(chunkStore.load(chunkCoord(ChunkAxis(0), ChunkAxis(0))))
    await Effect.runPromise(chunkStore.setBlock(
      blockPosition(BlockAxis(1), BlockAxis(options.wallY ?? 201), BlockAxis(0)),
      Option.getOrThrow(blockIdOf(type)),
    ))
    return player
  }

  it('deals one suffocation damage every half second while the eyes are in stone', async () => {
    const { harness, applied, runAt } = await besideWall('stone', 1.5)
    expect([4, 4.25, 4.5].map((at) => runAt(at).vitals.healthPoints)).toEqual([19, 19, 18])
    expect(applied).toEqual([{ amount: 1, cause: 'suffocation' }, { amount: 1, cause: 'suffocation' }])
    expect(harness.sessionDirtyCount()).toBe(2)
    expect(harness.suffocationDamageState.get()).toEqual({ lastDamageElapsedSecs: 4.5 })
  })

  it.each([
    ['the wall covers part of the eyes', 'stone', 0.77, {}, 19],
    ['the wall stops just short of the eyes', 'stone', 0.75, {}, 20],
    ['only the feet are in the wall', 'stone', 1.5, { wallY: 200 }, 20],
    ['the block is glass', 'glass', 1.5, {}, 20],
    ['the player is in creative mode', 'stone', 1.5, { isCreativeMode: true }, 20],
  ] as const)('leaves the right health when %s', async (_name, type, x, options, health) => {
    const { runAt } = await besideWall(type, x, options)
    expect(runAt(4).vitals.healthPoints).toBe(health)
  })

  it('deals no suffocation damage where no chunk is loaded', async () => {
    const { runAt } = await playerAt({ x: 1600.5, y: 200, z: 0.5 })
    expect(runAt(4).vitals.healthPoints).toBe(20)
  })

  it('kills a player who stays in stone and restarts the suffocation cycle after death', async () => {
    const { harness, runAt } = await besideWall('stone', 1.5)
    const { vitals } = harness.context.h5a.world
    Effect.runSync(vitals.restore({ ...Effect.runSync(vitals.snapshot), healthPoints: EntityHealthPoints(1) }))
    const priorDocument = Object.getOwnPropertyDescriptor(globalThis, 'document')
    Object.defineProperty(globalThis, 'document', { configurable: true, value: { pointerLockElement: null } })
    try {
      expect(runAt(4)).toMatchObject({
        result: { deadAfterFrame: true },
        vitals: { healthPoints: 0, lastDamageCause: 'suffocation' },
      })
      expect(harness.suffocationDamageState.get()).toEqual({ lastDamageElapsedSecs: 4 })
      runAt(4.05)
      expect(harness.suffocationDamageState.get()).toEqual(gameplay.INITIAL_SUFFOCATION_DAMAGE_STATE)
    } finally {
      if (priorDocument === undefined) Reflect.deleteProperty(globalThis, 'document')
      else Object.defineProperty(globalThis, 'document', priorDocument)
    }
  })

  it('deals four void damage every half second below the world', async () => {
    const { harness, applied, runAt } = await fallenBelowWorld(-64.5)
    expect(runAt(4).vitals.healthPoints).toBe(16)
    expect(harness.sessionDirtyCount()).toBe(1)
    expect(runAt(4.25).vitals.healthPoints).toBe(16)
    expect(harness.sessionDirtyCount()).toBe(1)
    expect(runAt(4.5).vitals.healthPoints).toBe(12)
    expect(applied).toEqual([{ amount: 4, cause: 'void' }, { amount: 4, cause: 'void' }])
    expect(harness.voidDamageState.get()).toEqual({ lastDamageElapsedSecs: 4.5 })
  })

  it.each([
    ['at the lowest safe height', -64, false],
    ['in creative mode', -80, true],
  ] as const)('deals no void damage %s', async (_name, feetY, isCreativeMode) => {
    const { harness, runAt } = await fallenBelowWorld(feetY, isCreativeMode)
    expect(runAt(4).vitals.healthPoints).toBe(20)
    expect(harness.voidDamageState.get()).toEqual(gameplay.INITIAL_VOID_DAMAGE_STATE)
  })

  it('kills a player who keeps falling and restarts the void cycle after death', async () => {
    const { harness, runAt } = await fallenBelowWorld(-70)
    const priorDocument = Object.getOwnPropertyDescriptor(globalThis, 'document')
    Object.defineProperty(globalThis, 'document', { configurable: true, value: { pointerLockElement: null } })
    try {
      const frames = [4, 4.5, 5, 5.5, 6].map(runAt)
      expect(frames.map(({ vitals }) => vitals.healthPoints)).toEqual([16, 12, 8, 4, 0])
      expect(frames.at(-1)).toMatchObject({ result: { deadAfterFrame: true }, vitals: { lastDamageCause: 'void' } })
      expect(harness.inventoryOpenEvents).toEqual([false])
      runAt(6.05)
      expect(harness.voidDamageState.get()).toEqual(gameplay.INITIAL_VOID_DAMAGE_STATE)
    } finally {
      if (priorDocument === undefined) Reflect.deleteProperty(globalThis, 'document')
      else Object.defineProperty(globalThis, 'document', priorDocument)
    }
  })

  it('presents stage-applied fire damage and closes inventory on death', async () => {
    const harness = await makeContext(cell(false))
    const world = harness.context.h5a.world
    const startingVitals = Effect.runSync(world.vitals.snapshot)
    await Effect.runPromise(world.vitals.restore({ ...startingVitals, healthPoints: EntityHealthPoints(5), lastDamageCause: undefined }))
    const damageEvent = {
      _tag: 'FireContact' as const,
      at: position(PositionAxis(0.5), PositionAxis(64), PositionAxis(0.5)),
      damage: { amount: 6, cause: 'in_fire' as const },
    }
    Effect.runSync(world.vitals.damage(damageEvent.damage))
    Effect.runSync(Ref.set(harness.context.h5a.gameplayState.playerDamages, [damageEvent]))

    const applied: Array<{ readonly amount: number; readonly cause: string; readonly minimumHealthPoints: number }> = []
    const base = inOverworld(harness.context)
    const context: H5bPostFrameContext = {
      ...base,
      h5a: {
        ...base.h5a,
        playerIsDead: () => Effect.runSync(world.vitals.view).healthPoints === 0,
      },
      applyPlayerDamage: (damage, minimumHealthPoints, mitigation) => {
        applied.push({ ...damage, minimumHealthPoints: minimumHealthPoints ?? EntityHealthPoints(0) })
        if (mitigation !== 'applied') Effect.runSync(world.vitals.damage(damage))
      },
    }

    const priorDocument = Object.getOwnPropertyDescriptor(globalThis, 'document')
    Object.defineProperty(globalThis, 'document', { configurable: true, value: { pointerLockElement: null } })
    let result: ReturnType<typeof runTickPostFrame> | undefined
    try {
      result = runTickPostFrame(context, {
        frame: harness.input,
        movement: inOverworldMovement(harness.movement),
        ticksTotal: 5,
      })
    } finally {
      if (priorDocument === undefined) Reflect.deleteProperty(globalThis, 'document')
      else Object.defineProperty(globalThis, 'document', priorDocument)
    }

    expect(applied).toEqual([{ amount: 6, cause: 'in_fire', minimumHealthPoints: 0 }])
    expect(Effect.runSync(world.vitals.snapshot)).toMatchObject({ healthPoints: 0, lastDamageCause: 'in_fire' })
    expect(harness.inventoryOpenEvents).toEqual([false])
    expect(harness.sessionDirtyCount()).toBe(1)
    expect(result?.deadAfterFrame).toBe(true)
  })

  it('does not subtract fire damage twice after the gameplay stage applies it', async () => {
    const harness = await makeContext(cell(false))
    const world = harness.context.h5a.world
    const startingVitals = Effect.runSync(world.vitals.snapshot)
    await Effect.runPromise(world.vitals.restore({ ...startingVitals, healthPoints: EntityHealthPoints(10) }))
    const damage = { amount: 3, cause: 'in_fire' as const }
    Effect.runSync(world.vitals.damage(damage))
    Effect.runSync(Ref.set(harness.context.h5a.gameplayState.playerDamages, [{
      _tag: 'FireContact',
      at: position(PositionAxis(0.5), PositionAxis(64), PositionAxis(0.5)),
      damage,
    }]))
    const base = inOverworld(harness.context)
    const routed: Array<string | undefined> = []
    const context: H5bPostFrameContext = {
      ...base,
      applyPlayerDamage: (received, _minimumHealthPoints, mitigation) => {
        routed.push(mitigation)
        if (mitigation !== 'applied') Effect.runSync(world.vitals.damage(received))
      },
    }

    runTickPostFrame(context, {
      frame: harness.input,
      movement: inOverworldMovement(harness.movement),
      ticksTotal: 5,
    })

    expect(routed).toEqual(['applied'])
    expect(Effect.runSync(world.vitals.view).healthPoints).toBe(7)
  })

  it('heals a regeneration pulse once and hands it to the stage that saves', async () => {
    const harness = await makeContext(cell(false))
    const { world, gameplayState, entityManager } = harness.context.h5a
    const startingVitals = Effect.runSync(world.vitals.snapshot)
    await Effect.runPromise(world.vitals.restore({ ...startingVitals, healthPoints: EntityHealthPoints(10) }))
    const interactions = gameplay.gameplayStages(
      gameplayState,
      harness.generated.chunkStore,
      entityManager,
      undefined,
      undefined,
      await Effect.runPromise(makeTimeService()),
      undefined,
      { droppedItemPickup: false, mobSimulation: false },
      {
        coordinator: harness.coordinator,
        playerOwnerId: gameplay.GAMEPLAY_PLAYER_OWNER_ID,
        playerStorageOwnerId: gameplay.GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
        vitalsOwnerId: gameplay.GAMEPLAY_VITALS_OWNER_ID,
        statusEffectsOwnerId: gameplay.GAMEPLAY_STATUS_EFFECTS_OWNER_ID,
      },
    ).find((stage) => stage.id === gameplay.GAMEPLAY_STAGE_IDS.interactions)
    if (interactions === undefined) throw new Error('expected the interactions stage')
    await Effect.runPromise(gameplay.requestStatusEffect(gameplayState, { type: 'regeneration', durationSecs: 30 }))
    await Effect.runPromise(Effect.provide(
      interactions.run(DeltaTimeSecs(2.5)),
      FixedClockLayer({ monotonicSecs: MonotonicTimeSecs(0), wallClockEpochMillis: EpochMillis(0) }),
    ))
    expect(Effect.runSync(Ref.get(gameplayState.playerHeals))).toHaveLength(1)

    const result = runTickPostFrame(inOverworld(harness.context), {
      frame: harness.input,
      movement: inOverworldMovement(harness.movement),
      ticksTotal: 5,
    })

    expect(Effect.runSync(world.vitals.view).healthPoints).toBe(11)
    expect(Effect.runSync(Ref.get(gameplayState.playerHeals))).toEqual([])
    expect(result.playerHeals).toHaveLength(1)
  })

  it('queues the FireContact damage unchanged for multiplayer', async () => {
    const harness = await makeContext(cell(false))
    const ui = createPlayerUiRuntimeHarness({ getMultiplayer: () => true })
    const damage = { amount: 1.38, cause: 'in_fire' as const }
    Effect.runSync(Ref.set(harness.context.h5a.gameplayState.playerDamages, [{
      _tag: 'FireContact',
      at: position(PositionAxis(0.5), PositionAxis(64), PositionAxis(0.5)),
      damage,
    }]))
    const context: H5bPostFrameContext = {
      ...inOverworld(harness.context),
      applyPlayerDamage: ui.runtime.applyPlayerDamage,
    }

    runTickPostFrame(context, {
      frame: harness.input,
      movement: inOverworldMovement(harness.movement),
      ticksTotal: 5,
    })

    expect(ui.context.queuePlayerDamage).toHaveBeenCalledExactlyOnceWith(1.38, EntityHealthPoints(0))
    expect(ui.context.applyVitalsDamage).not.toHaveBeenCalled()
  })

  it('routes each queued player damage by what the gameplay stage already applied to it', async () => {
    const harness = await makeContext(cell(false))
    const at = position(PositionAxis(0.5), PositionAxis(64), PositionAxis(0.5))
    const source = EntityId('zombie-0')
    const kind = EntityKind('zombie')
    const events: ReadonlyArray<gameplay.PlayerDamageEvent> = [
      { _tag: 'HostileContact', source, kind, at, damage: { amount: 1.38, cause: 'mob' } },
      { _tag: 'Explosion', source, kind, at, explosion: { source: 'creeper', power: 3 }, damage: { amount: 2, cause: 'explosion' } },
      { _tag: 'FireContact', at, damage: { amount: 1, cause: 'in_fire' } },
      { _tag: 'StatusEffect', effect: 'poison', damage: { amount: 1, cause: 'poison' }, minimumHealthPoints: 1 },
    ]
    Effect.runSync(Ref.set(harness.context.h5a.gameplayState.playerDamages, events))

    const routed: Array<{ readonly cause: string; readonly mitigation: string | undefined }> = []
    const base = inOverworld(harness.context)
    const context: H5bPostFrameContext = {
      ...base,
      applyPlayerDamage: (damage, _minimumHealthPoints, mitigation) => {
        routed.push({ cause: damage.cause, mitigation })
      },
    }

    const priorDocument = Object.getOwnPropertyDescriptor(globalThis, 'document')
    Object.defineProperty(globalThis, 'document', { configurable: true, value: { pointerLockElement: null } })
    try {
      runTickPostFrame(context, {
        frame: harness.input,
        movement: inOverworldMovement(harness.movement),
        ticksTotal: 5,
      })
    } finally {
      if (priorDocument === undefined) Reflect.deleteProperty(globalThis, 'document')
      else Object.defineProperty(globalThis, 'document', priorDocument)
    }

    expect(routed).toEqual([
      { cause: 'mob', mitigation: 'applied' },
      { cause: 'explosion', mitigation: 'applied' },
      { cause: 'in_fire', mitigation: 'applied' },
      { cause: 'poison', mitigation: undefined },
    ])
  })

  it.each([['single player', false], ['multiplayer', true]] as const)('applies wither effects only in single player: %s', async (_mode, multiplayer) => {
    const harness = await makeContext(cell(false))
    const base = inOverworld(harness.context)
    const explosion = { position: position(PositionAxis(0), PositionAxis(64), PositionAxis(0)), blockCenter: position(PositionAxis(1), PositionAxis(64), PositionAxis(0)), power: 5, destroysResistantBlocks: false }
    const advance = vi.fn((state: ReturnType<typeof initialWitherRuntimeState>) => Result.succeed({ state, meleeDamage: 3, explosions: [explosion] }))
    const damage = vi.fn()
    const explode = vi.fn(() => Result.succeed(undefined))
    const context: H5bPostFrameContext = {
      ...base,
      h5a: { ...base.h5a, multiplayer: multiplayer ? {} as NonNullable<typeof base.h5a.multiplayer> : undefined },
      advanceWitherRuntime: advance,
      applyPlayerDamage: damage,
      applyWorldExplosion: explode,
    }
    const result = Effect.runSync(Effect.result(runTickPostFrameEffect(context, {
      frame: harness.input, movement: inOverworldMovement(harness.movement), ticksTotal: 5,
    })))
    expect(Result.isSuccess(result)).toBe(true)
    expect(advance).toHaveBeenCalledTimes(multiplayer ? 0 : 1)
    expect(damage).toHaveBeenCalledTimes(multiplayer ? 0 : 1)
    expect(explode).toHaveBeenCalledTimes(multiplayer ? 0 : 1)
    if (!multiplayer) expect(explode).toHaveBeenCalledWith(explosion.position, explosion.power, expect.any(Number), false, explosion.blockCenter)
  })

  it('reports a wither explosion failure and stops later explosions', async () => {
    const harness = await makeContext(cell(false))
    const failure = { _tag: 'ExplosionValidationFailure', path: 'power', reason: 'fixture rejection' } as const
    const advanced = initialWitherRuntimeState()
    const explosion = { position: position(PositionAxis(0), PositionAxis(64), PositionAxis(0)), power: 5, destroysResistantBlocks: false }
    let calls = 0
    const context: H5bPostFrameContext = {
      ...inOverworld(harness.context),
      advanceWitherRuntime: () => Result.succeed({ state: advanced, meleeDamage: 0, explosions: [explosion, explosion] }),
      applyWorldExplosion: () => { calls += 1; return Result.fail(failure) },
    }
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    try {
      const result = Effect.runSync(Effect.result(runTickPostFrameEffect(context, {
        frame: harness.input,
        movement: inOverworldMovement(harness.movement),
        ticksTotal: 5,
      })))

      expect(Result.isFailure(result)).toBe(true)
      if (Result.isFailure(result)) expect(result.failure).toBe(failure)
      expect(warning).toHaveBeenCalledWith('Unable to apply wither explosion', failure)
      expect(calls).toBe(1)
      expect(context.state.witherRuntimeState.get()).toBe(advanced)
    } finally {
      warning.mockRestore()
    }
  })

  it.each([
    ['charging', []],
    ['airborne', ['entityHit']],
  ] as const)('sounds a melee hit on a %s wither only when it takes damage', async (phase, cues) => {
    const harness = await makeContext(cell(false))
    const pose = Effect.runSync(harness.context.h5a.world.player.pose)
    const summoned = Result.getOrThrow(summonRuntimeWither(initialWitherRuntimeState(), 'overworld', {
      ...pose.feetPosition,
      z: PositionAxis(pose.feetPosition.z - 2),
    }))
    harness.context.state.witherRuntimeState.set({
      ...summoned,
      withers: summoned.withers.map((wither) => ({ ...wither, state: { ...wither.state, phase } })),
    })
    harness.context.state.projectileRuntimeState.set(initialProjectileRuntimeState())
    const context: H5bPostFrameContext = {
      ...inOverworld(harness.context),
      advanceWitherRuntime: (state) => Result.succeed({ state, meleeDamage: 0, explosions: [] }),
    }

    runTickPostFrame(context, {
      frame: { ...harness.input, attackTriggered: true },
      movement: inOverworldMovement(harness.movement),
      ticksTotal: 5,
    })

    expect(harness.primaryAttackConsumed.get()).toBe(true)
    expect(harness.playedCues).toEqual(cues)
    expect(harness.activities).toEqual(cues.map(() => ({ _tag: 'attack', count: 1 })))
  })

  it('persists advanced projectile state when targeting fails with a typed error', async () => {
    const harness = await makeContext(cell(false))
    const advanced = initialProjectileRuntimeState()
    const failure = new RangeError('fixture targeting failure')
    const context: H5bPostFrameContext = {
      ...inOverworld(harness.context),
      advanceProjectileRuntime: () => ({ state: advanced, impacts: [] }),
      resolveTargetedPrimaryAttack: () => Effect.fail(failure),
    }
    expect(context.state.projectileRuntimeState.get()).not.toBe(advanced)

    const result = Effect.runSync(Effect.result(runTickPostFrameEffect(context, {
      frame: { ...harness.input, attackTriggered: true, attackHeld: true },
      movement: inOverworldMovement(harness.movement),
      ticksTotal: 5,
    })))

    expect(Result.isFailure(result)).toBe(true)
    if (Result.isFailure(result)) expect(result.failure).toBe(failure)
    expect(context.state.projectileRuntimeState.get()).toBe(advanced)
  })

  it('fails the frame with a wither solidity read failure before committing the advance', async () => {
    const harness = await makeContext(cell(false))
    const failure = { _tag: 'EntityWorldWindowUnavailable', cell: { x: BlockAxis(0), y: BlockAxis(64), z: BlockAxis(0) } } as const
    const before = harness.context.state.witherRuntimeState.get()
    const advanced = initialWitherRuntimeState()
    const skullOrigin = position(PositionAxis(0), PositionAxis(70), PositionAxis(0))
    const skull = {
      id: 'skull-fixture',
      ownerId: 'wither-fixture',
      dimension: 'overworld',
      descriptor: witherSkullProjectile(skullOrigin, position(PositionAxis(0), PositionAxis(64), PositionAxis(0)), 'normal'),
      position: skullOrigin,
      ageSecs: 0,
    }
    const answers: boolean[] = []
    const context: H5bPostFrameContext = {
      ...inOverworld(harness.context),
      isGameplayBlockSolid: () => Result.fail(failure),
      advanceWitherRuntime: (_state, _dimension, _target, _deltaSecs, skullHitsWorld) => {
        answers.push(skullHitsWorld(skull, position(PositionAxis(0.5), PositionAxis(64.5), PositionAxis(0.5))))
        return Result.succeed({ state: advanced, meleeDamage: 0, explosions: [] })
      },
    }

    const result = Effect.runSync(Effect.result(runTickPostFrameEffect(context, {
      frame: harness.input,
      movement: inOverworldMovement(harness.movement),
      ticksTotal: 5,
    })))

    expect(Result.isFailure(result)).toBe(true)
    if (Result.isFailure(result)) expect(result.failure).toBe(failure)
    expect(answers).toEqual([true])
    expect(context.state.witherRuntimeState.get()).toBe(before)
  })

  it('fails the frame with a projectile solidity read failure before committing the advance', async () => {
    const harness = await makeContext(cell(false))
    const failure = { _tag: 'EntityWorldWindowUnavailable', cell: { x: BlockAxis(0), y: BlockAxis(64), z: BlockAxis(0) } } as const
    const before = harness.context.state.projectileRuntimeState.get()
    const advanced = initialProjectileRuntimeState()
    const context: H5bPostFrameContext = {
      ...inOverworld(harness.context),
      isGameplayBlockSolid: () => Result.fail(failure),
      advanceProjectileRuntime: (_state, world) => {
        const point = position(PositionAxis(0.5), PositionAxis(64.5), PositionAxis(0.5))
        expect(world.blockBounds(point, point)).toHaveLength(1)
        return { state: advanced, impacts: [] }
      },
    }

    const result = Effect.runSync(Effect.result(runTickPostFrameEffect(context, {
      frame: harness.input,
      movement: inOverworldMovement(harness.movement),
      ticksTotal: 5,
    })))

    expect(Result.isFailure(result)).toBe(true)
    if (Result.isFailure(result)) expect(result.failure).toBe(failure)
    expect(context.state.projectileRuntimeState.get()).toBe(before)
  })

  it('preserves the bow reset when the reset callback mutates state and throws', async () => {
    const harness = await makeContext(cell(false))
    harness.bowUseState.state.set({ _tag: 'Drawing', bowSlotIndex: 0, chargeSecs: 0.4 })
    const context: H5bPostFrameContext = {
      ...harness.context,
      resetBowUse: () => {
        harness.context.resetBowUse()
        throw new Error('bow reset failed')
      },
    }

    expect(() => runTickPostFrame(context, {
      frame: harness.input,
      movement: harness.movement,
      ticksTotal: 5,
    })).toThrow('bow reset failed')
    expect(harness.bowUseState.get()).toEqual(IDLE_BOW_USE)
  })

  it('preserves environmental reset state when resetSimState mutates and throws', async () => {
    const harness = await makeContext(cell(false))
    const context: H5bPostFrameContext = {
      ...harness.context,
      resetSimState: (physicsEnabled) => {
        harness.context.resetSimState(physicsEnabled)
        throw new Error('simulation reset failed')
      },
    }

    expect(() => runTickPostFrame(context, {
      frame: harness.input,
      movement: harness.movement,
      ticksTotal: 5,
    })).toThrow('simulation reset failed')
    expect(harness.environmentalContactDamageState.get()).toEqual({ lastDamageElapsedSecs: undefined })
  })

  it('releases a quarter-second bow charge with five damage and consumes one arrow', async () => {
    const harness = await makeContext(cell(false))
    const { world } = harness.context.h5a
    Effect.runSync(world.inventory.add('bow', 1))
    Effect.runSync(world.inventory.add('arrow', 1))
    harness.context.state.projectileRuntimeState.set(initialProjectileRuntimeState())
    const context = inOverworld(harness.context)

    runTickPostFrame(context, {
      frame: { ...harness.input, raw: 0.25, useTriggered: true, useHeld: true },
      movement: inOverworldMovement(harness.movement),
      ticksTotal: 5,
    })
    const result = runTickPostFrame(context, {
      frame: { ...harness.input, raw: 0.05, useTriggered: false, useHeld: false },
      movement: inOverworldMovement(harness.movement),
      ticksTotal: 5,
    })

    const projectile = context.state.projectileRuntimeState.get().projectiles[0]
    const slots = Effect.runSync(world.inventory.storageSnapshot).inventory.slots
    const arrowCount = slots.reduce((count, slot) => count + (slot?.item === 'arrow' ? slot.count : 0), 0)
    expect(result.bowAdvance.release).toEqual({ bowSlotIndex: 0, chargeSecs: 0.25 })
    expect(projectile).toMatchObject({
      id: 'arrow-1',
      dimension: 'overworld',
      damage: 5,
      knockback: 0.5125,
    })
    expect(arrowCount).toBe(0)
  })

  it.each(['furnace', 'enchanting_table'] as const)('does not draw the bow when the press is aimed at a %s', async (block) => {
    const harness = await makeContext(cell(false))
    const { world, currentChunkStore } = harness.context.h5a
    Effect.runSync(world.inventory.add('bow', 1))
    Effect.runSync(world.inventory.add('arrow', 1))
    const feet = Effect.runSync(world.player.pose).feetPosition
    Effect.runSync(currentChunkStore.load(chunkCoord(ChunkAxis(0), ChunkAxis(-1))))
    Effect.runSync(currentChunkStore.setBlock(
      blockPosition(BlockAxis(0), BlockAxis(Math.floor(feet.y + 1.62)), BlockAxis(-1)),
      Option.getOrThrow(blockIdOf(block)),
    ))

    const result = runTickPostFrame(inOverworld(harness.context), {
      frame: { ...harness.input, raw: 0.25, useTriggered: true, useHeld: true },
      movement: inOverworldMovement(harness.movement),
      ticksTotal: 5,
    })

    expect(result.bowAdvance.capturedUse).toBe(false)
  })

  const queueMeleeRequest = async (
    prepare: (world: H5bPostFrameContext['h5a']['world']) => void,
    hotbarIndex = 0,
    attacker: Readonly<{ fallDistance?: number; grounded?: boolean; swimming?: boolean; vehicleId?: string; sprinting?: boolean }> = {},
  ) => {
    const harness = await makeContext(cell(false))
    const world = harness.context.h5a.world
    prepare(world)
    harness.context.h5a.state.selectedHotbarIndex.set(hotbarIndex)
    Effect.runSync(Ref.set(harness.context.h5a.simState.isGrounded, attacker.grounded ?? true))
    Effect.runSync(Ref.set(harness.context.h5a.simState.accumulatedFallDistance, attacker.fallDistance ?? 0))
    if (attacker.swimming === true) {
      harness.context.h5a.state.swimmingState.set({ ...harness.context.h5a.state.swimmingState.get(), active: true })
    }
    const target = Effect.runSync(world.entities.spawn({
      kind: EntityKind('zombie'),
      feetPosition: position(PositionAxis(0.5), PositionAxis(64), PositionAxis(-2)),
      healthPoints: EntityHealthPoints(10),
      behaviour: gameplay.hostileMobSnapshot(undefined),
    }))
    const request = {
      origin: position(PositionAxis(0.5), PositionAxis(65.62), PositionAxis(0.5)),
      direction: position(PositionAxis(0), PositionAxis(0), PositionAxis(-1)),
      reach: AttackRangeDistance(3),
      damage: 4,
    }
    const overworld = inOverworld(harness.context)
    const context: H5bPostFrameContext = {
      ...overworld,
      h5a: { ...overworld.h5a, mountedVehicleId: () => attacker.vehicleId },
      resolveTargetedPrimaryAttack: () => Effect.succeed({
        _tag: 'Melee',
        target: { id: target.id, distance: 2 },
        request,
      }),
    }

    runTickPostFrame(context, {
      frame: { ...harness.input, attackTriggered: true, attackHeld: true },
      movement: { ...inOverworldMovement(harness.movement), sprinting: attacker.sprinting ?? false },
      ticksTotal: 5,
    })

    return { context, request, queued: Effect.runSync(Ref.get(harness.context.h5a.gameplayState.pendingMeleeAttacks)) }
  }

  it('queues a fixed melee request that names the selected weapon slot for gameplay to wear', async () => {
    const { context, request, queued } = await queueMeleeRequest((world) => {
      Effect.runSync(world.inventory.add('wooden_sword', 1))
    })

    expect(queued).toEqual([
      {
        ...request,
        requestId: 'melee-attack-1',
        toolLocation: { _tag: 'Inventory', slotIndex: 0 },
        motion: { onGround: true, fallDistance: 0, onClimbable: false, inWater: false, sprinting: false, passenger: false },
      },
    ])
    expect(context.state.primaryAttackGestureConsumed.get()).toBe(true)
  })

  it.each([
    ['falling', { grounded: false, fallDistance: 1.25 }, {}],
    ['swimming', { grounded: false, fallDistance: 1.25, swimming: true }, { inWater: true }],
    ['riding', { grounded: false, fallDistance: 1.25, vehicleId: 'vehicle-1' }, { passenger: true }],
    ['sprinting', { grounded: false, fallDistance: 1.25, sprinting: true }, { sprinting: true }],
  ] as const)('reports a %s attacker to the critical-hit rule', async (_name, attacker, differs) => {
    const { queued } = await queueMeleeRequest(() => undefined, 0, attacker)

    expect(queued).toHaveLength(1)
    expect(queued[0]?.motion).toEqual({
      onGround: false, fallDistance: 1.25, onClimbable: false, inWater: false, sprinting: false, passenger: false, ...differs,
    })
  })

  it('names the selected hotbar slot, not the first one, in the melee request', async () => {
    const { queued } = await queueMeleeRequest((world) => {
      Effect.runSync(world.inventory.add('stone', 1))
      Effect.runSync(world.inventory.add('iron_sword', 1))
    }, 1)

    expect(queued).toMatchObject([{ toolLocation: { _tag: 'Inventory', slotIndex: 1 } }])
  })

  it('names the slot for a bare hand and for a held item that is not a tool', async () => {
    const bare = await queueMeleeRequest(() => undefined)
    const block = await queueMeleeRequest((world) => {
      Effect.runSync(world.inventory.add('stone', 1))
    })

    expect(bare.queued).toMatchObject([{ toolLocation: { _tag: 'Inventory', slotIndex: 0 } }])
    expect(block.queued).toMatchObject([{ toolLocation: { _tag: 'Inventory', slotIndex: 0 } }])
  })

  it('drains finished melee results every tick so the result list does not grow', async () => {
    const harness = await makeContext(cell(false))
    const state = harness.context.h5a.gameplayState
    const target = { id: EntityId('mx-gameplay:test-target'), distance: 2 }
    Effect.runSync(Ref.update(state.meleeAttackResults, (results) => [
      ...results,
      { requestId: 'melee-attack-1', success: true as const, target },
      { requestId: 'melee-attack-2', success: false as const, outcome: 'PlayerDead' as const },
    ]))

    runTickPostFrame(inOverworld(harness.context), {
      frame: harness.input,
      movement: inOverworldMovement(harness.movement),
      ticksTotal: 5,
    })

    expect(Effect.runSync(gameplay.drainMeleeAttackResults(state))).toEqual([])
  })

  it('records the frame time of a landed melee hit and ignores misses', async () => {
    const harness = await makeContext(cell(false))
    const state = harness.context.h5a.gameplayState
    const tick = () => runTickPostFrame(inOverworld(harness.context), {
      frame: harness.input,
      movement: inOverworldMovement(harness.movement),
      ticksTotal: 5,
    })
    Effect.runSync(Ref.update(state.meleeAttackResults, (results) => [
      ...results,
      { requestId: 'melee-attack-1', success: false as const, outcome: 'PlayerDead' as const },
    ]))
    tick()
    expect(harness.lastMeleeHitAtSecs.get()).toBeUndefined()
    expect(harness.playedCues).toEqual([])
    expect(harness.activities).toEqual([])
    Effect.runSync(Ref.update(state.meleeAttackResults, (results) => [
      ...results,
      { requestId: 'melee-attack-2', success: true as const, target: { id: EntityId('mx-gameplay:test-target'), distance: 2 } },
    ]))
    tick()
    expect(harness.lastMeleeHitAtSecs.get()).toBe(1)
    expect(harness.playedCues).toEqual(['entityHit'])
    expect(harness.activities).toEqual([{ _tag: 'attack', count: 1 }])
  })

  it.each([['a miss before the hit', ['miss', 'hit']], ['a miss after the hit', ['hit', 'miss']]] as const)(
    'records the hit time when one tick drains %s',
    async (_name, order) => {
      const harness = await makeContext(cell(false))
      const state = harness.context.h5a.gameplayState
      const results = order.map((kind, index) => kind === 'hit'
        ? { requestId: `melee-attack-${index}`, success: true as const, target: { id: EntityId('mx-gameplay:test-target'), distance: 2 } }
        : { requestId: `melee-attack-${index}`, success: false as const, outcome: 'PlayerDead' as const })
      Effect.runSync(Ref.update(state.meleeAttackResults, (existing) => [...existing, ...results]))
      runTickPostFrame(inOverworld(harness.context), {
        frame: harness.input,
        movement: inOverworldMovement(harness.movement),
        ticksTotal: 5,
      })
      expect(harness.lastMeleeHitAtSecs.get()).toBe(1)
    },
  )

  it('closes an open container after its record is removed', async () => {
    const harness = await makeContext(cell(false))
    harness.context.state.activeChestId.set('removed-chest')
    harness.context.h5a.state.inventoryOpen.set(true)
    runTickPostFrame({ ...inOverworld(harness.context), inventoryMode: () => 'chest' }, {
      frame: harness.input,
      movement: inOverworldMovement(harness.movement),
      ticksTotal: 5,
    })
    expect(harness.context.state.activeChestId.get()).toBeUndefined()
    expect(harness.inventoryOpenEvents).toContain(false)
  })

  it('commits chest contents with the block removal', async () => {
    const harness = await makeContext(cell(false), [], true)
    const at = blockPosition(BlockAxis(1), BlockAxis(64), BlockAxis(1))
    const inventory = harness.context.h5a.world.inventory
    Effect.runSync(inventory.restoreContainerStorage({
      version: CONTAINER_STORAGE_SNAPSHOT_VERSION,
      containers: [{ id: containerIdAt('overworld', at), kind: 'chest', slots: [
        { ...Result.getOrThrow(itemStack('apple', 2)), durability: null }, ...Array.from({ length: 26 }, () => null),
      ] }],
    }))
    Effect.runSync(harness.generated.chunkStore.load(chunkCoord(ChunkAxis(0), ChunkAxis(0))))
    Effect.runSync(harness.generated.chunkStore.setBlock(at, Option.getOrThrow(blockIdOf('chest'))))
    const port = makeWorldWritePortFromCoordinator(harness.coordinator)
    const batch = await Effect.runPromise(Schema.decodeUnknownEffect(WorldWriteBatchSchema)({
      world: harness.coordinator.worldId,
      expectedWorldRevision: Effect.runSync(harness.coordinator.revision),
      dimension: 'overworld',
      expectedDimensionRevision: Effect.runSync(harness.coordinator.dimensionRevision('overworld')),
      edits: [{ position: at, block: Option.getOrThrow(blockIdOf('air')) }],
    }))
    await Effect.runPromise(port.applyBatch(batch))
    expect(Effect.runSync(harness.context.h5a.world.entities.snapshot).entities.map((entity) => entity.behaviour))
      .toMatchObject([{ item: 'apple', count: 2 }])
    expect(Effect.runSync(inventory.containerStorageSnapshot).containers).toHaveLength(0)
  })

  it('spills a broken chest with the effect of its book', async () => {
    const harness = await makeContext(cell(false), [], true)
    const world = harness.context.h5a.world
    const at = blockPosition(BlockAxis(1), BlockAxis(64), BlockAxis(1))
    Effect.runSync(world.inventory.restoreContainerStorage({
      version: CONTAINER_STORAGE_SNAPSHOT_VERSION,
      containers: [{
        id: containerIdAt('overworld', at),
        kind: 'chest',
        slots: [{ ...mendingBook(), durability: null }, ...Array.from({ length: 26 }, () => null)],
      }],
    }))
    Effect.runSync(harness.generated.chunkStore.load(chunkCoord(ChunkAxis(0), ChunkAxis(0))))
    Effect.runSync(harness.generated.chunkStore.setBlock(at, Option.getOrThrow(blockIdOf('chest'))))
    await commitContainerBreak(harness, at)
    harness.context.pendingBlockBreakConfirmations.push({
      dimension: 'overworld',
      position: at,
      blockId: Option.getOrThrow(blockIdOf('chest')),
    })

    const context = {
      ...inOverworld(harness.context),
      dimensionContexts: new Map([['overworld' as const, harness.context.h5a.currentChunkContext()]]),
    }

    runTickPostFrame(context, {
      frame: harness.input,
      movement: inOverworldMovement(harness.movement),
      ticksTotal: 5,
    })

    expect(Effect.runSync(world.entities.snapshot).entities.map((entity) => entity.behaviour)).toMatchObject([
      { item: 'enchanted_book', itemComponents: { storedEnchantments: STORED_MENDING } },
    ])

    await Effect.runPromise(world.player.restore({
      feetPosition: position(PositionAxis(at.x), PositionAxis(at.y), PositionAxis(at.z)),
      yawRadians: 0,
      pitchRadians: 0,
    }, 'overworld'))
    Effect.runSync(Ref.set(harness.context.h5a.gameplayState.tickCount, 100))
    runTickPostFrame(context, {
      frame: harness.input,
      movement: inOverworldMovement(harness.movement),
      ticksTotal: 100,
    })

    expect(Effect.runSync(world.entities.snapshot).entities).toEqual([])
    const picked = Effect.runSync(world.inventory.storageSnapshot).inventory.slots
      .filter((stack) => stack?.item === 'enchanted_book')
    expect(picked.map((stack) => stack?.components.storedEnchantments)).toEqual([{ ...STORED_MENDING }])
  })

  describe('metadata of emptied inventory slots', () => {
    const sharpness = [{ id: 'sharpness' as const, level: EnchantmentLevel(1) }]
    const tick = (harness: Awaited<ReturnType<typeof makeContext>>) => runTickPostFrame(inOverworld(harness.context), {
      frame: harness.input,
      movement: inOverworldMovement(harness.movement),
      ticksTotal: 5,
    })
    const tagSlotZero = (harness: Awaited<ReturnType<typeof makeContext>>) => {
      const { inventory } = harness.context.h5a.world
      const storage = Effect.runSync(inventory.storageSnapshot)
      Effect.runSync(inventory.restoreStorage({
        ...storage,
        inventory: {
          slots: storage.inventory.slots.map((stack, slot) =>
            slot === 0 && stack !== undefined ? withEnchantments(stack, sharpness) : stack),
        },
      }))
      harness.customNames.set('0', 'Old Faithful')
    }
    const slotZeroEnchantments = (harness: Awaited<ReturnType<typeof makeContext>>) =>
      enchantmentsOf(Effect.runSync(harness.context.h5a.world.inventory.snapshot).slots[0])

    it('drops the metadata of a slot that gameplay emptied by breaking its tool', async () => {
      const harness = await makeContext(cell(false))
      const world = harness.context.h5a.world
      Effect.runSync(world.inventory.add('wooden_sword', 1))
      tagSlotZero(harness)
      harness.customNames.set('equipment:head', 'Helm')
      harness.customNames.set('container:chest-1:0', 'Chest item')
      expect(Effect.runSync(world.inventory.damageAt({ _tag: 'Inventory', slotIndex: 0 }, 59))._tag).toBe('Broken')

      tick(harness)

      expect(Effect.runSync(world.inventory.snapshot).slots[0]).toBeUndefined()
      expect(harness.customNames.has('0')).toBe(false)
      expect([...harness.customNames.keys()].sort()).toEqual(['container:chest-1:0', 'equipment:head'])
      expect(harness.sessionDirtyCount()).toBe(1)
    })

    it('keeps the metadata of a slot that still holds its item', async () => {
      const harness = await makeContext(cell(false))
      Effect.runSync(harness.context.h5a.world.inventory.add('wooden_sword', 1))
      tagSlotZero(harness)

      tick(harness)

      expect(slotZeroEnchantments(harness)).toEqual(sharpness)
      expect(harness.customNames.get('0')).toBe('Old Faithful')
      expect(harness.sessionDirtyCount()).toBe(0)
    })

    it('keeps the metadata through a pick-up and place across ticks', async () => {
      const harness = await makeContext(cell(false))
      const inventory = harness.context.h5a.world.inventory
      Effect.runSync(inventory.add('wooden_sword', 1))
      tagSlotZero(harness)

      const pickedUp = Effect.runSync(inventory.click({ _tag: 'LeftClick', slotIndex: 0, carried: undefined }))
      if (pickedUp._tag !== 'PickedUp') throw new Error(`expected PickedUp, got ${pickedUp._tag}`)
      // The player UI moves a picked-up stack's name off the slot and onto the cursor.
      harness.customNames.delete('0')
      tick(harness)
      expect(Effect.runSync(inventory.snapshot).slots[0]).toBeUndefined()

      const placed = Effect.runSync(inventory.click({ _tag: 'LeftClick', slotIndex: 0, carried: pickedUp.carried }))
      if (placed._tag !== 'Placed') throw new Error(`expected Placed, got ${placed._tag}`)
      harness.customNames.set('0', 'Old Faithful')
      tick(harness)

      expect(slotZeroEnchantments(harness)).toEqual(sharpness)
      expect(harness.customNames.get('0')).toBe('Old Faithful')
      expect(harness.sessionDirtyCount()).toBe(0)
    })
  })

  it('keeps the enchantments on one sword through a chest and the ground', async () => {
    const harness = await makeContext(cell(false))
    const { world } = harness.context.h5a
    const { inventory } = world
    const enchantments = [
      { id: 'sharpness' as const, level: EnchantmentLevel(5) },
      { id: 'unbreaking' as const, level: EnchantmentLevel(3) },
    ]
    const swords = () => Effect.runSync(inventory.snapshot).slots.flatMap((stack, slot) =>
      stack?.item === 'diamond_sword' ? [{ slot, enchantments: enchantmentsOf(stack) }] : [])
    const empty = Effect.runSync(inventory.storageSnapshot)
    const sword = withEnchantments(Result.getOrThrow(itemStack('diamond_sword', 1)), enchantments)
    Effect.runSync(inventory.restoreStorage({
      ...empty,
      inventory: { slots: empty.inventory.slots.map((stack, slot) => slot === 0 ? sword : stack) },
      inventoryDurability: empty.inventoryDurability.map((durability, slot) =>
        slot === 0 ? { current: 1000, max: 1561 } : durability),
    }))

    expect(Effect.runSync(inventory.moveStack(0, 4))._tag).toBe('Moved')
    expect(swords()).toEqual([{ slot: 4, enchantments }])

    const containerId = containerIdAt('overworld', { x: 1, y: 64, z: 1 })
    expect(Effect.runSync(inventory.createContainer(containerId, 'chest'))._tag).toBe('Created')
    const transfer = { containerId, containerSlot: 3, count: 1 }
    expect(Effect.runSync(inventory.transferContainerItem({ ...transfer, direction: 'PlayerToContainer', playerSlot: 4 }))._tag)
      .toBe('Transferred')
    expect(swords()).toEqual([])
    expect(Effect.runSync(inventory.transferContainerItem({ ...transfer, direction: 'ContainerToPlayer', playerSlot: 2 }))._tag)
      .toBe('Transferred')
    expect(swords()).toEqual([{ slot: 2, enchantments }])

    const feetPosition = position(PositionAxis(8.5), PositionAxis(64), PositionAxis(8.5))
    expect(Effect.runSync(throwSelectedItem({
      slotIndex: 2,
      storage: Effect.runSync(inventory.storageSnapshot),
      restoreStorage: (storage) => Effect.orDie(inventory.restoreStorage(storage)),
      pose: { feetPosition, yawRadians: AngleRadians(0), pitchRadians: AngleRadians(0) },
      dimension: 'overworld',
      currentTick: 5,
      customNames: harness.customNames,
      droppedItemMetadata: harness.droppedItemMetadata,
      droppedItemMetadataKey: harness.context.h5a.droppedItemMetadataKey,
      spawnDroppedItem: (drop) => Effect.orDie(gameplay.spawnDroppedItem(harness.context.h5a.entityManager, drop)),
    }, 'one'))).toBe(true)
    expect(swords()).toEqual([])

    const [dropped] = Effect.runSync(world.entities.snapshot).entities
    if (dropped === undefined) throw new Error('the thrown sword is not in the world')
    await Effect.runPromise(world.player.restore({
      feetPosition: dropped.feetPosition,
      yawRadians: 0,
      pitchRadians: 0,
    }, 'overworld'))
    Effect.runSync(Ref.set(harness.context.h5a.gameplayState.tickCount, 100))
    runTickPostFrame(inOverworld(harness.context), {
      frame: harness.input,
      movement: inOverworldMovement(harness.movement),
      ticksTotal: 100,
    })

    expect(swords()).toEqual([{ slot: 0, enchantments }])
    expect(Effect.runSync(inventory.storageSnapshot).inventoryDurability[0]).toEqual({ current: 1000, max: 1561 })
  })

  it('drops the item the open screen takes out of the slot under the pointer', async () => {
    const harness = await makeContext(cell(false))
    const requests: string[] = []
    const bow = { ...Result.getOrThrow(itemStack('bow', 1)), durability: { current: 100, max: 384 } }

    runTickPostFrame({
      ...harness.context,
      takeHoveredItem: (request) => Effect.sync(() => {
        requests.push(request)
        return { stack: bow, name: 'Old Faithful' }
      }),
    }, { frame: { ...harness.input, hoveredDropRequest: 'stack' }, movement: harness.movement, ticksTotal: 1 })

    expect(requests).toEqual(['stack'])
    expect(droppedItems(harness)).toMatchObject([{
      velocity: { y: 2 },
      behaviour: { item: 'bow', count: 1, durability: { current: 100, max: 384 }, customName: 'Old Faithful' },
    }])
    expect([...harness.droppedItemMetadata.values()]).toMatchObject([{ customName: 'Old Faithful' }])
  })

  it('drops the stack that a closed screen could not put back', async () => {
    const harness = await makeContext(cell(false))
    const helmet = Result.getOrThrow(itemStack('iron_helmet', 1))

    runTickPostFrame({ ...harness.context, takeOverflow: () => [{ stack: helmet, name: 'Lid' }] }, {
      frame: harness.input,
      movement: harness.movement,
      ticksTotal: 1,
    })

    expect(droppedItems(harness)).toMatchObject([{ behaviour: { item: 'iron_helmet', count: 1, customName: 'Lid' } }])
    expect([...harness.droppedItemMetadata.values()]).toMatchObject([{ customName: 'Lid' }])
    const idle = await makeContext(cell(false))
    runTickPostFrame(idle.context, { frame: idle.input, movement: idle.movement, ticksTotal: 1 })
    expect(harness.sessionDirtyCount()).toBe(idle.sessionDirtyCount() + 1)
  })

  it('drops nothing when the slot under the pointer is empty', async () => {
    const harness = await makeContext(cell(false))

    runTickPostFrame(harness.context, {
      frame: { ...harness.input, hoveredDropRequest: 'one' },
      movement: harness.movement,
      ticksTotal: 1,
    })

    expect(droppedItems(harness)).toEqual([])
    expect(Effect.runSync(harness.context.h5a.world.entities.snapshot).entities).toEqual([])
  })

  it('spills a broken chest with the enchantments of its sword', async () => {
    const harness = await makeContext(cell(false), [], true)
    const { world } = harness.context.h5a
    const at = blockPosition(BlockAxis(1), BlockAxis(64), BlockAxis(1))
    const enchantments = [{ id: 'sharpness' as const, level: EnchantmentLevel(4) }]
    const durability = { current: 900, max: 1561 }
    const sword = withEnchantments(Result.getOrThrow(itemStack('diamond_sword', 1)), enchantments)
    Effect.runSync(world.inventory.restoreContainerStorage({
      version: CONTAINER_STORAGE_SNAPSHOT_VERSION,
      containers: [{
        id: containerIdAt('overworld', at),
        kind: 'chest',
        slots: [{ ...sword, durability }, ...Array.from({ length: 26 }, () => null)],
      }],
    }))
    Effect.runSync(harness.generated.chunkStore.load(chunkCoord(ChunkAxis(0), ChunkAxis(0))))
    Effect.runSync(harness.generated.chunkStore.setBlock(at, Option.getOrThrow(blockIdOf('chest'))))
    await commitContainerBreak(harness, at)
    harness.context.pendingBlockBreakConfirmations.push({
      dimension: 'overworld',
      position: at,
      blockId: Option.getOrThrow(blockIdOf('chest')),
    })

    runTickPostFrame({
      ...inOverworld(harness.context),
      dimensionContexts: new Map([['overworld' as const, harness.context.h5a.currentChunkContext()]]),
    }, {
      frame: harness.input,
      movement: inOverworldMovement(harness.movement),
      ticksTotal: 5,
    })

    expect([...harness.droppedItemMetadata.values()]).toEqual([
      { enchantedItem: { item: 'diamond_sword', durability, enchantments } },
    ])
  })

  it('closes an open furnace whose state was removed', async () => {
    const harness = await makeContext(cell(false))
    const active = cell<string | undefined>('furnace')
    const open = cell(true)
    const close = vi.fn()
    runTickPostFrame({ ...harness.context,
      state: { ...harness.context.state, activeFurnaceKey: active.state },
      inventoryMode: () => 'furnace',
      h5a: { ...harness.context.h5a, setInventoryOpen: close, state: { ...harness.context.h5a.state, inventoryOpen: open.state } },
    }, { frame: harness.input, movement: harness.movement, ticksTotal: 1 })
    expect(active.get()).toBeUndefined()
    expect(close).toHaveBeenCalledWith(false)
  })

  it('closes the open furnace after a multiplayer block delta removes it', async () => {
    const harness = await makeContext(cell(false))
    const client = await makeMultiplayerClientHarness()
    const at = blockPosition(BlockAxis(1), BlockAxis(64), BlockAxis(2))
    const key = JSON.stringify(['overworld', 1, 64, 2])
    const other = JSON.stringify(['overworld', 2, 64, 2])
    const stone = Option.getOrThrow(blockIdOf('stone'))
    const air = Option.getOrThrow(blockIdOf('air'))
    const stoneState = Result.getOrThrow(encodeBlockState(stone, Result.getOrThrow(defaultBlockState(stone))))
    const airState = Result.getOrThrow(encodeBlockState(air, Result.getOrThrow(defaultBlockState(air))))
    const revision = Schema.decodeUnknownSync(WorldRevisionSchema)
    const world = NetworkWorldId.make('overworld')
    client.deliver({ _tag: 'ReplicatedWorldSnapshot', world, revision: revision(1), owners: [],
      blocks: [{ dimension: 'overworld', position: at, reading: { _tag: 'Block', block: stone }, state: stoneState }] })
    const furnace = { ...Result.getOrThrow(emptyFurnaceState()), input: Result.getOrThrow(itemStack('iron_ore', 2)),
      fuel: Result.getOrThrow(itemStack('coal', 3)), output: Result.getOrThrow(itemStack('iron_ingot', 4)) }
    client.context.state.furnaceStates.set(key, { dimension: 'overworld', position: at, state: furnace })
    client.context.state.furnaceStates.set(other, { dimension: 'overworld', position: { x: 2, y: 64, z: 2 }, state: furnace })
    const clientCoordinator = client.context.services.gameplayCommit.coordinator
    const dropsBefore = Effect.runSync(clientCoordinator.snapshot(gameplay.GAMEPLAY_DROPPED_ITEMS_OWNER_ID, gameplay.DroppedItemOwnerSnapshotSchema)).state
    const vitalsBefore = Effect.runSync(client.world.vitals.snapshot)
    const active = cell<string | undefined>(key)
    const close = vi.fn()
    client.deliver({ _tag: 'ReplicatedWorldDelta', world, revision: revision(2), changes: [],
      blockChanges: [{ dimension: 'overworld', position: at, before: stone, beforeState: stoneState, after: air, afterState: airState }] })
    const context = { ...harness.context, inventoryMode: () => 'furnace',
      state: { ...harness.context.state, activeFurnaceKey: active.state },
      h5a: { ...harness.context.h5a, world: { ...harness.context.h5a.world, vitals: client.world.vitals }, furnaceStates: client.context.state.furnaceStates, setInventoryOpen: close,
        multiplayer: {} as NonNullable<H5bPostFrameContext['h5a']['multiplayer']>,
        state: { ...harness.context.h5a.state, inventoryOpen: cell(true).state } } }
    runTickPostFrame(context, { frame: harness.input, movement: harness.movement, ticksTotal: 1 })
    expect(active.get()).toBeUndefined()
    expect(close).toHaveBeenCalledWith(false)
    expect([...client.context.state.furnaceStates.keys()]).toEqual([other])
    expect(Effect.runSync(clientCoordinator.snapshot(gameplay.GAMEPLAY_DROPPED_ITEMS_OWNER_ID, gameplay.DroppedItemOwnerSnapshotSchema)).state).toEqual(dropsBefore)
    expect(Effect.runSync(client.world.vitals.snapshot)).toEqual(vitalsBefore)
  })

  it('settles a furnace removed by a wither explosion and closes it on the next frame', async () => {
    const harness = await makeContext(cell(false), [], true)
    const at = blockPosition(BlockAxis(1), BlockAxis(64), BlockAxis(1))
    const key = JSON.stringify(['overworld', 1, 64, 1])
    const active = cell<string | undefined>(key)
    const close = vi.fn()
    Effect.runSync(harness.generated.chunkStore.load(chunkCoord(ChunkAxis(0), ChunkAxis(0))))
    Effect.runSync(harness.generated.chunkStore.setBlock(at, Option.getOrThrow(blockIdOf('furnace'))))
    harness.context.h5a.furnaceStates.set(key, { dimension: 'overworld', position: at,
      state: { ...Result.getOrThrow(emptyFurnaceState()), input: Result.getOrThrow(itemStack('iron_ore', 2)) } })
    const explosion = { position: position(PositionAxis(1), PositionAxis(64), PositionAxis(1)), power: 5, destroysResistantBlocks: false }
    const ui = createPlayerUiRuntimeHarness({
      getMultiplayer: () => false,
      getPlayerDimension: () => Effect.succeed('overworld'),
      getPlayerPose: () => Effect.map(harness.context.h5a.playerApi.pose, (pose) => ({ ...pose,
        feetPosition: position(PositionAxis(100), PositionAxis(64), PositionAxis(100)) })),
      readBlockAt: (cell) => Effect.succeed({ _tag: 'Block', block: Option.getOrThrow(blockIdOf(
        cell.x === at.x && cell.y === at.y && cell.z === at.z ? 'furnace' : 'air',
      )) }),
      writeBlocks: (dimension, edits) => Effect.gen(function* () {
        const batch = Schema.decodeUnknownSync(WorldWriteBatchSchema)({ world: harness.coordinator.worldId,
          expectedWorldRevision: yield* harness.coordinator.revision, dimension,
          expectedDimensionRevision: yield* harness.coordinator.dimensionRevision(dimension), edits })
        yield* makeWorldWritePortFromCoordinator(harness.coordinator).applyBatch(batch)
      }),
    })
    let first = true
    const base = inOverworld(harness.context)
    const context: H5bPostFrameContext = { ...base, inventoryMode: () => 'furnace',
      state: { ...base.state, activeFurnaceKey: active.state },
      h5a: { ...base.h5a, setInventoryOpen: close, state: { ...base.h5a.state, inventoryOpen: cell(true).state } },
      advanceWitherRuntime: (state) => { const explosions = first ? [explosion] : []; first = false; return Result.succeed({ state, meleeDamage: 0, explosions }) },
      applyWorldExplosion: ui.runtime.applyWorldExplosion,
    }
    runTickPostFrame(context, { frame: harness.input, movement: inOverworldMovement(harness.movement), ticksTotal: 1 })
    expect(harness.context.h5a.furnaceStates.has(key)).toBe(false)
    expect(droppedItems(harness).filter((drop) => drop.behaviour.item === 'iron_ore').map((drop) => drop.behaviour.count)).toEqual([2])
    runTickPostFrame(context, { frame: harness.input, movement: inOverworldMovement(harness.movement), ticksTotal: 2 })
    expect(active.get()).toBeUndefined()
    expect(close).toHaveBeenCalledWith(false)
  })

  it.each([false, true])('settles furnace experience once, discarding it while dead: %s', async (dead) => {
    const harness = await makeContext(cell(false))
    const queue = harness.context.pendingFurnaceExperience
    queue.push(Result.getOrThrow(itemStack('iron_ingot', 10)))
    const context = { ...harness.context, h5a: { ...harness.context.h5a, playerIsDead: () => dead } }
    const before = Effect.runSync(context.h5a.world.vitals.snapshot).totalExperience
    runTickPostFrame(context, { frame: { ...harness.input, dead }, movement: harness.movement, ticksTotal: 1 })
    runTickPostFrame(context, { frame: { ...harness.input, dead }, movement: harness.movement, ticksTotal: 2 })
    expect(Effect.runSync(context.h5a.world.vitals.snapshot).totalExperience).toBe(before + (dead ? 0 : 7))
    expect(queue).toEqual([])
  })

  it('drops the enchanted bow in the fuel slot of a broken furnace', async () => {
    const harness = await makeContext(cell(false), [], true)
    const at = blockPosition(BlockAxis(1), BlockAxis(64), BlockAxis(1))
    const enchantments = [{ id: 'power' as const, level: EnchantmentLevel(3) }]
    const fuel = withEnchantments(Result.getOrThrow(itemStack('bow', 1)), enchantments)
    const context = inOverworld(harness.context)
    Effect.runSync(harness.generated.chunkStore.load(chunkCoord(ChunkAxis(0), ChunkAxis(0))))
    Effect.runSync(harness.generated.chunkStore.setBlock(at, Option.getOrThrow(blockIdOf('furnace'))))
    const key = JSON.stringify(['overworld', at.x, at.y, at.z])
    context.h5a.furnaceStates.set(key, { dimension: 'overworld', position: at, state: { ...Result.getOrThrow(emptyFurnaceState()), fuel } })
    await commitContainerBreak(harness, at)
    harness.context.pendingBlockBreakConfirmations.push({
      dimension: 'overworld',
      position: at,
      blockId: Option.getOrThrow(blockIdOf('furnace')),
    })

    runTickPostFrame({
      ...context,
      dimensionContexts: new Map([['overworld' as const, harness.context.h5a.currentChunkContext()]]),
    }, {
      frame: harness.input,
      movement: inOverworldMovement(harness.movement),
      ticksTotal: 5,
    })

    expect([...harness.droppedItemMetadata.values()]).toEqual([
      { enchantedItem: { item: 'bow', durability: durabilityForItem('bow'), enchantments } },
    ])
  })

  it.each(CROP_TYPES)('queues a %s harvest before changing its block', async (cropType) => {
    const at = blockPosition(BlockAxis(0), BlockAxis(64), BlockAxis(1))
    const harness = await makeContext(cell(false), [{ dimension: 'overworld', position: at, crop: cropType, growthSecs: 0 }])
    Effect.runSync(harness.generated.chunkStore.load(chunkCoord(ChunkAxis(0), ChunkAxis(0))))
    Effect.runSync(harness.generated.chunkStore.setBlock(at, Option.getOrThrow(blockIdOf(cropType))))
    const harvestRequests = new Map<string, Parameters<H5bPostFrameContext['pendingItemUses']['set']>[1]>()
    const context: H5bPostFrameContext = {
      ...inOverworld(harness.context),
      h5a: { ...inOverworld(harness.context).h5a, isCreativeMode: true },
      resolveTargetedPrimaryAttack: () => Effect.succeed({
        _tag: 'Block',
        target: { position: position(PositionAxis(at.x), PositionAxis(at.y), PositionAxis(at.z)), adjacentPosition: position(PositionAxis(at.x), PositionAxis(at.y), PositionAxis(at.z)), distance: 1 },
      }),
      pendingItemUses: harvestRequests,
      requestPotatoHarvest: (state, requestId, position) => gameplay.requestPotatoHarvest(state, requestId, position, 0.25),
    }
    harness.canvasAttributes.set('data-breaks-completed', '0')

    runTickPostFrame(context, {
      frame: { ...harness.input, attackTriggered: true, attackHeld: true },
      movement: inOverworldMovement(harness.movement),
      ticksTotal: 5,
    })

    expect(Effect.runSync(harness.generated.chunkStore.getBlock(at))).toMatchObject({ _tag: 'Block', block: Option.getOrThrow(blockIdOf(cropType)) })
    expect(harvestRequests.get('item-use-1')).toMatchObject({ kind: 'harvest', dimension: 'overworld', position: at })
    expect(context.state.blockBreakCounters.get().completed).toBe(0)
    expect(context.pendingBlockBreakConfirmations).toHaveLength(1)
    expect(Effect.runSync(Ref.get(context.h5a.gameplayState.pendingItemUses))).toEqual([
      expect.objectContaining({ action: 'HarvestPotato', requestId: 'item-use-1', positionKey: blockPositionKeyOf(at), roll: 0.25 }),
    ])
    expect(harness.canvasAttributes.get('data-breaks-completed')).toBe('0')
  })

  it.each([
    ['a crop the world generated without a record', 'nether_wart_crop', []],
    ['a block that replaced a recorded crop', 'stone', ['wheat_crop']],
  ] as const)('breaks %s as an ordinary block', async (_name, blockType, recorded) => {
    const at = blockPosition(BlockAxis(0), BlockAxis(64), BlockAxis(1))
    const harness = await makeContext(cell(false), recorded.map((crop) => ({ dimension: 'overworld', position: at, crop, growthSecs: 0 })))
    Effect.runSync(harness.generated.chunkStore.load(chunkCoord(ChunkAxis(0), ChunkAxis(0))))
    Effect.runSync(harness.generated.chunkStore.setBlock(at, Option.getOrThrow(blockIdOf(blockType))))
    const base = inOverworld(harness.context)
    const target = position(PositionAxis(at.x), PositionAxis(at.y), PositionAxis(at.z))
    const context: H5bPostFrameContext = {
      ...base,
      h5a: { ...base.h5a, isCreativeMode: true },
      resolveTargetedPrimaryAttack: () => Effect.succeed({ _tag: 'Block', target: { position: target, adjacentPosition: target, distance: 1 } }),
    }

    runTickPostFrame(context, {
      frame: { ...harness.input, attackTriggered: true, attackHeld: true },
      movement: inOverworldMovement(harness.movement),
      ticksTotal: 5,
    })

    expect(Effect.runSync(Ref.get(context.h5a.gameplayState.pendingBreaks))).toEqual([blockPositionKeyOf(at)])
    expect(Effect.runSync(Ref.get(context.h5a.gameplayState.pendingItemUses))).toEqual([])
  })

  it.each(CROP_TYPES)('retains a retried %s harvest confirmation until the committed block is air', async (cropType) => {
    const harness = await makeContext(cell(false))
    const at = blockPosition(BlockAxis(0), BlockAxis(64), BlockAxis(1))
    const crop = Option.getOrThrow(blockIdOf(cropType))
    Effect.runSync(harness.generated.chunkStore.load(chunkCoord(ChunkAxis(0), ChunkAxis(0))))
    Effect.runSync(harness.generated.chunkStore.setBlock(at, crop))
    const context: H5bPostFrameContext = {
      ...inOverworld(harness.context),
      dimensionContexts: new Map([['overworld', harness.context.h5a.currentChunkContext()]]),
    }
    context.pendingBlockBreakConfirmations.push({ dimension: 'overworld', position: at, blockId: crop })
    Effect.runSync(gameplay.requestPotatoHarvest(context.h5a.gameplayState, 'retry-harvest', at, 0.25))
    const frame = { frame: harness.input, movement: inOverworldMovement(harness.movement), ticksTotal: 5 }

    runTickPostFrame(context, frame)
    runTickPostFrame(context, frame)

    expect(context.pendingBlockBreakConfirmations).toHaveLength(1)
    expect(context.state.blockBreakCounters.get().completed).toBe(0)
    expect(Effect.runSync(harness.generated.chunkStore.getBlock(at))).toMatchObject({ _tag: 'Block', block: crop })
    Effect.runSync(Ref.set(context.h5a.gameplayState.pendingItemUses, []))
    Effect.runSync(harness.generated.chunkStore.setBlock(at, Option.getOrThrow(blockIdOf('air'))))

    runTickPostFrame(context, frame)
    runTickPostFrame(context, frame)

    expect(context.pendingBlockBreakConfirmations).toEqual([])
    expect(context.state.blockBreakCounters.get().completed).toBe(1)
    expect(harness.canvasAttributes.get('data-breaks-completed')).toBe('1')
  })

  it.each([
    ['records and completes a fixed creative block-break request', false, ['blockBreak']],
    ['sounds a pickup only once the loot of a confirmed break is picked up from the ground', true, ['blockBreak', 'itemPickup']],
  ] as const)('%s', async (_name, looted, cues) => {
    const harness = await makeContext(cell(false))
    const position = blockPosition(BlockAxis(0), BlockAxis(64), BlockAxis(1))
    await Effect.runPromise(harness.generated.worldgenChunkStore.load(chunkCoord(ChunkAxis(0), ChunkAxis(0))))
    await Effect.runPromise(harness.generated.chunkStore.load(chunkCoord(ChunkAxis(0), ChunkAxis(0))))
    await Effect.runPromise(harness.generated.worldgenChunkStore.setBlock(position, Option.getOrThrow(blockIdOf('stone'))))
    await Effect.runPromise(harness.generated.chunkStore.setBlock(position, Option.getOrThrow(blockIdOf('stone'))))
    const currentChunkContext = harness.context.h5a.currentChunkContext()
    const context: H5bPostFrameContext = {
      ...inOverworld(harness.context),
      h5a: { ...inOverworld(harness.context).h5a, isCreativeMode: true },
      dimensionContexts: new Map([['overworld', currentChunkContext] as const]),
      resolveTargetedPrimaryAttack: () => Effect.succeed({
        _tag: 'Block',
        target: {
          position: { x: PositionAxis(position.x), y: PositionAxis(position.y), z: PositionAxis(position.z) },
          adjacentPosition: { x: PositionAxis(position.x), y: PositionAxis(position.y), z: PositionAxis(position.z) },
          distance: 1,
        },
      }),
    }

    runTickPostFrame(context, {
      frame: { ...harness.input, attackTriggered: true, attackHeld: true },
      movement: inOverworldMovement(harness.movement),
      ticksTotal: 5,
    })
    expect(Effect.runSync(Ref.get(harness.context.h5a.gameplayState.pendingBreaks))).toEqual([
      blockPositionKeyOf(position),
    ])
    expect(harness.canvasAttributes.get('data-breaks-requested')).toBe('1')
    expect(context.pendingBlockBreakConfirmations).toHaveLength(1)
    expect(context.h5a.state.redstoneDirty.get()).toBe(true)
    expect(harness.playedCues).toEqual([])

    await Effect.runPromise(harness.generated.worldgenChunkStore.setBlock(position, Option.getOrThrow(blockIdOf('air'))))
    await Effect.runPromise(harness.generated.chunkStore.setBlock(position, Option.getOrThrow(blockIdOf('air'))))
    if (looted) {
      Effect.runSync(gameplay.spawnDroppedItems(context.h5a.entityManager, [{
        item: 'cobblestone',
        count: 1,
        at: Effect.runSync(context.h5a.playerApi.pose).feetPosition,
        eligibleFromFrame: 16,
      }]))
    }
    Effect.runSync(Ref.set(context.h5a.gameplayState.tickCount, 6))
    runTickPostFrame(context, {
      frame: { ...harness.input, attackTriggered: false, attackHeld: false },
      movement: inOverworldMovement(harness.movement),
      ticksTotal: 106,
    })
    expect(harness.canvasAttributes.get('data-breaks-completed')).toBe('1')
    expect(harness.playedCues).toEqual(['blockBreak'])

    Effect.runSync(Ref.set(context.h5a.gameplayState.tickCount, 16))
    runTickPostFrame(context, {
      frame: { ...harness.input, attackTriggered: false, attackHeld: false },
      movement: inOverworldMovement(harness.movement),
      ticksTotal: 116,
    })
    expect(harness.playedCues).toEqual(cues)
  })

  describe('acting on entities the server owns', () => {
    const online = async (entities: ReadonlyArray<AuthoritativeEntityState>) => {
      const harness = await makeContext(cell(false))
      for (const cz of [-1, 0]) Effect.runSync(harness.generated.chunkStore.load(chunkCoord(ChunkAxis(0), ChunkAxis(cz))))
      await Effect.runPromise(harness.context.h5a.world.player.restore({
        feetPosition: position(PositionAxis(0.5), PositionAxis(64), PositionAxis(0.5)),
        yawRadians: AngleRadians(0),
        pitchRadians: AngleRadians(-0.3),
      }, 'overworld'))
      const base = inOverworld(harness.context)
      const sendEntityCommand = vi.fn()
      const sendItemThrow = vi.fn()
      const context: H5bPostFrameContext = {
        ...base,
        h5a: {
          ...base.h5a,
          multiplayer: { query: { player: 'alice' }, players: new Map() } as unknown as NonNullable<H5bPostFrameContext['h5a']['multiplayer']>,
        },
        multiplayerEntities: new Map(entities.map((entity) => [entity.entityId, entity])),
        pickupRetryTicks: new Map<string, number>(),
        sendEntityCommand,
        sendItemThrow,
      }
      const step = (
        frame: Partial<H5aFrameInputResult> = {},
        overrides: Partial<H5bPostFrameContext> = {},
        ticksTotal = 5,
      ) => runTickPostFrame({ ...context, ...overrides }, {
        frame: { ...harness.input, ...frame },
        movement: { ...inOverworldMovement(harness.movement), poseBeforeFrame: Effect.runSync(harness.context.h5a.world.player.pose) },
        ticksTotal,
      })
      return { harness, context, sendEntityCommand, sendItemThrow, step }
    }
    const villager = (z: number): AuthoritativeEntityState => ({
      _tag: 'living', entityId: NetworkEntityId.make('villager'), entityType: 'villager',
      at: { x: 0.5, y: 64, z }, health: 20, maxHealth: 20,
    })
    const drop = (x: number): AuthoritativeEntityState => ({
      _tag: 'item-drop', entityId: NetworkEntityId.make('drop'), at: { x, y: 64, z: 0.5 }, stack: { item: 'stone', count: 1 },
    })
    const click = { attackTriggered: true, attackHeld: true }

    it('attacks the aimed mob with the held slot, once per click', async () => {
      const { harness, context, sendEntityCommand, step } = await online([villager(-1.5)])
      context.h5a.state.selectedHotbarIndex.set(3)
      step(click)
      expect(sendEntityCommand.mock.calls).toEqual([[{ _tag: 'EntityAttackCommand', entityId: 'villager', heldSlot: 3 }]])
      expect(harness.primaryAttackConsumed.get()).toBe(true)
      step({ attackHeld: true })
      expect(sendEntityCommand).toHaveBeenCalledOnce()
    })

    it('aims past a dead player at the mob behind them', async () => {
      const { context, sendEntityCommand, step } = await online([villager(-1.5)])
      context.h5a.multiplayer!.players.set(PlayerId.make('bob'), {
        name: PlayerName.make('Bob'), world: NetworkWorldId.make('overworld'),
        at: { x: 0.5, y: 64, z: -0.5 }, facing: { yawRadians: 0, pitchRadians: 0 }, health: 0,
      })
      step(click)
      expect(sendEntityCommand.mock.calls).toEqual([[{ _tag: 'EntityAttackCommand', entityId: 'villager', heldSlot: 0 }]])
    })

    it('attacks nothing behind a wall, out of reach, behind the player, or when dead', async () => {
      const walled = await online([villager(-1.5)])
      walled.step(click, { isGameplayBlockSolid: ({ z }) => Result.succeed(z === -1) })
      const far = await online([villager(-4.5)])
      far.step(click)
      const behind = await online([villager(2.5)])
      behind.step(click)
      const dead = await online([villager(-1.5)])
      dead.step(click, { h5a: { ...dead.context.h5a, playerIsDead: () => true } })
      for (const { sendEntityCommand } of [walled, far, behind, dead]) expect(sendEntityCommand).not.toHaveBeenCalled()
    })

    it('asks the server to throw, and leaves the inventory to its answer', async () => {
      const { harness, context, sendItemThrow, step } = await online([])
      await Effect.runPromise(harness.context.h5a.world.inventory.add('stone', 5))
      const before = Effect.runSync(context.h5a.world.inventory.storageSnapshot)
      step({ dropRequest: 'stack' })
      expect(sendItemThrow.mock.calls).toEqual([[0, 'stack']])
      expect(Effect.runSync(context.h5a.world.inventory.storageSnapshot)).toEqual(before)
      expect(Effect.runSync(context.h5a.world.entities.entities)).toEqual([])
    })

    it('asks again for a refused pickup once its wait has passed, without the player moving', async () => {
      const { sendEntityCommand, step } = await online([drop(0.5)])
      const pickupRetryTicks = new Map([['drop', 10]])
      step({}, { pickupRetryTicks }, 5)
      step({}, { pickupRetryTicks }, 9)
      expect(sendEntityCommand).not.toHaveBeenCalled()
      step({}, { pickupRetryTicks }, 10)
      expect(sendEntityCommand.mock.calls).toEqual([[{ _tag: 'EntityPickupCommand', entityId: 'drop' }]])
    })

    it('leaves a refused item that is out of reach', async () => {
      const { sendEntityCommand, step } = await online([drop(2.5)])
      step({}, { pickupRetryTicks: new Map([['drop', 10]]) }, 10)
      expect(sendEntityCommand).not.toHaveBeenCalled()
    })
  })

  describe('attacking a vehicle', () => {
    const inFront = position(PositionAxis(0.5), PositionAxis(64), PositionAxis(-1.5))

    const aimedAtVehicle = async (type: 'boat' | 'minecart', at = inFront) => {
      const harness = await makeContext(cell(false))
      for (const cz of [-1, 0]) Effect.runSync(harness.generated.chunkStore.load(chunkCoord(ChunkAxis(0), ChunkAxis(cz))))
      await Effect.runPromise(harness.context.h5a.world.player.restore({
        feetPosition: position(PositionAxis(0.5), PositionAxis(64), PositionAxis(0.5)),
        yawRadians: AngleRadians(0),
        pitchRadians: AngleRadians(Math.atan2(-1.32, 2)),
      }, 'overworld'))
      const vehicle = await Effect.runPromise(harness.vehicleService.spawn(type, 'overworld', at, AngleRadians(0)))
      const setBlock = (x: number, y: number, z: number, type: 'stone' | 'rail') => Effect.runSync(harness.generated.chunkStore.setBlock(
        blockPosition(BlockAxis(x), BlockAxis(y), BlockAxis(z)), Option.getOrThrow(blockIdOf(type)),
      ))
      const base = inOverworld(harness.context)
      const context: H5bPostFrameContext = {
        ...base,
        isGameplayBlockSolid: ({ x, y, z }) => {
          const reading = Effect.runSync(harness.generated.chunkStore.getBlock(blockPosition(BlockAxis(x), BlockAxis(y), BlockAxis(z))))
          return Result.succeed(reading._tag === 'Block' && reading.block === Option.getOrThrow(blockIdOf('stone')))
        },
      }
      const attack = (overrides: Partial<H5bPostFrameContext['h5a']> = {}, attackTriggered = true) => runTickPostFrame(
        { ...context, h5a: { ...context.h5a, ...overrides } },
        {
          frame: { ...harness.input, attackTriggered, attackHeld: true },
          movement: { ...inOverworldMovement(harness.movement), poseBeforeFrame: Effect.runSync(harness.context.h5a.world.player.pose) },
          ticksTotal: 5,
        },
      )
      return {
        harness, vehicle, setBlock, attack,
        vehicles: () => Effect.runSync(harness.vehicleService.vehicles),
        drops: () => Effect.runSync(context.h5a.world.entities.entities).map(({ behaviour }) => behaviour),
      }
    }

    it.each([['boat', 'oak_boat'], ['minecart', 'minecart']] as const)('breaks a %s and drops it as %s', async (type, item) => {
      const { harness, attack, vehicles, drops } = await aimedAtVehicle(type)
      attack()
      expect(vehicles()).toEqual([])
      expect(drops()).toMatchObject([{ _tag: 'DroppedItem', item, count: 1 }])
      expect(harness.primaryAttackConsumed.get()).toBe(true)
      expect(harness.sessionDirtyCount()).toBe(1)
    })

    it('breaks a minecart standing on a rail and leaves the rail', async () => {
      const { harness, setBlock, attack, vehicles } = await aimedAtVehicle('minecart')
      for (const z of [-1, -2]) {
        setBlock(0, 63, z, 'stone')
        setBlock(0, 64, z, 'rail')
      }
      attack()
      expect(vehicles()).toEqual([])
      expect(Effect.runSync(Ref.get(harness.context.h5a.gameplayState.pendingBreaks))).toEqual([])
    })

    it('drops nothing in creative mode', async () => {
      const { attack, vehicles, drops } = await aimedAtVehicle('boat')
      attack({ isCreativeMode: true })
      expect(vehicles()).toEqual([])
      expect(drops()).toEqual([])
    })

    it('does not reach a vehicle behind a wall', async () => {
      const { setBlock, attack, vehicles } = await aimedAtVehicle('boat')
      for (const y of [64, 65]) setBlock(0, y, -1, 'stone')
      attack()
      expect(vehicles()).toHaveLength(1)
    })

    it('does not mine the block behind a vehicle while the button stays down', async () => {
      const { harness, vehicle, setBlock, attack, vehicles } = await aimedAtVehicle('boat')
      setBlock(0, 63, -2, 'stone')
      attack({}, false)
      expect(vehicles()).toHaveLength(1)
      expect(harness.context.state.miningProgress.get()).toBeNull()

      Effect.runSync(harness.vehicleService.despawn(vehicle.id))
      attack({}, false)
      expect(harness.context.state.miningProgress.get()).toMatchObject({ blockId: Option.getOrThrow(blockIdOf('stone')) })
    })

    it('leaves a vehicle that is out of reach, ridden, elsewhere, or only under a held button', async () => {
      const far = await aimedAtVehicle('boat', position(PositionAxis(0.5), PositionAxis(62), PositionAxis(-4.5)))
      far.attack()
      expect(far.vehicles()).toHaveLength(1)

      const near = await aimedAtVehicle('boat')
      near.attack({ mountedVehicleId: () => String(near.vehicle.id) })
      near.attack({}, false)
      expect(near.vehicles()).toHaveLength(1)
      Effect.runSync(near.harness.vehicleService.updateState(near.vehicle.id, { ...near.vehicle, dimension: 'nether' }))
      near.attack()
      expect(near.vehicles()).toHaveLength(1)
    })
  })

  it.each([
    ['a spider', 'spider', gameplay.hostileMobSnapshot(undefined), 1.4, 0.9],
    ['a grown cow', 'cow', gameplay.initialEcosystemMobState(), 0.9, 1.4],
    ['a calf', 'cow', {
      ...gameplay.initialEcosystemMobState(),
      animal: { ...gameplay.initialAnimalState(), growthTicks: NonNegativeTickCount(24_000) },
    }, 0.45, 0.7],
  ] as const)('gives a projectile the body of %s to hit', async (_name, kind, behaviour, width, height) => {
    const harness = await makeContext(cell(false))
    const target = Effect.runSync(harness.context.h5a.world.entities.spawn({
      kind: EntityKind(kind),
      feetPosition: position(PositionAxis(2), PositionAxis(64), PositionAxis(-2)),
      healthPoints: EntityHealthPoints(10),
      behaviour,
    }))
    let offered: Parameters<typeof advanceProjectileRuntime>[1]['entities'] = []
    const context: H5bPostFrameContext = {
      ...inOverworld(harness.context),
      advanceProjectileRuntime: (state, world) => {
        offered = world.entities
        return { state, impacts: [] }
      },
    }

    runTickPostFrame(context, { frame: harness.input, movement: inOverworldMovement(harness.movement), ticksTotal: 5 })

    const bounds = offered.find(({ id }) => id === target.id)?.bounds
    if (bounds === undefined) throw new Error('the projectile was not offered the mob')
    expect(bounds.minX).toBeCloseTo(2 - width / 2, 10)
    expect(bounds.maxX).toBeCloseTo(2 + width / 2, 10)
    expect(bounds.minY).toBe(64)
    expect(bounds.maxY).toBeCloseTo(64 + height, 10)
    expect(bounds.minZ).toBeCloseTo(-2 - width / 2, 10)
    expect(bounds.maxZ).toBeCloseTo(-2 + width / 2, 10)
  })

  it('applies a projectile impact with fixed entity damage and knockback', async () => {
    const harness = await makeContext(cell(false))
    const world = harness.context.h5a.world
    const target = Effect.runSync(world.entities.spawn({
      kind: EntityKind('zombie'),
      feetPosition: position(PositionAxis(2), PositionAxis(64), PositionAxis(-2)),
      healthPoints: EntityHealthPoints(10),
      behaviour: gameplay.hostileMobSnapshot(undefined),
    }))
    harness.context.state.projectileRuntimeState.set(initialProjectileRuntimeState())
    const context: H5bPostFrameContext = {
      ...inOverworld(harness.context),
      advanceProjectileRuntime: (state) => ({
        state,
        impacts: [{
          projectileId: 'arrow-fixture',
          hit: {
            kind: 'entity',
            entityId: target.id,
            point: position(PositionAxis(2), PositionAxis(65), PositionAxis(-2)),
            normal: position(PositionAxis(0), PositionAxis(0), PositionAxis(1)),
            flightTimeSeconds: FixedDurationSecs(0.05),
          },
          damage: 4,
          knockback: 2,
          velocity: { x: 3, y: 0, z: 4 },
        }],
      }),
    }

    runTickPostFrame(context, {
      frame: harness.input,
      movement: inOverworldMovement(harness.movement),
      ticksTotal: 5,
    })

    const targetAfter = Effect.runSync(world.entities.find(target.id))
    expect(targetAfter?.healthPoints).toBe(6)
    expect(targetAfter?.feetPosition).toEqual(target.feetPosition)
    expect(Effect.runSync(Ref.get(harness.context.h5a.gameplayState.pendingMobKnockbacks))).toEqual([
      { id: target.id, direction: { _tag: 'Away', x: 0.6, z: 0.8 }, distance: 2 },
    ])
    expect(harness.sessionDirtyCount()).toBe(1)
  })

  it('reports a confirmed block break with the block that was there', async () => {
    const harness = await makeContext(cell(false))
    const at = blockPosition(BlockAxis(0), BlockAxis(64), BlockAxis(1))
    const stone = Option.getOrThrow(blockIdOf('stone'))
    Effect.runSync(harness.generated.chunkStore.load(chunkCoord(ChunkAxis(0), ChunkAxis(0))))
    const context: H5bPostFrameContext = {
      ...inOverworld(harness.context),
      dimensionContexts: new Map([['overworld', harness.context.h5a.currentChunkContext()]]),
    }
    context.pendingBlockBreakConfirmations.push({ dimension: 'overworld', position: at, blockId: stone })

    runTickPostFrame(context, { frame: harness.input, movement: inOverworldMovement(harness.movement), ticksTotal: 5 })

    expect(harness.observedHits).toEqual([expect.objectContaining({
      _tag: 'BlockBroken', tick: 5, block: stone, address: { dimension: 'overworld', position: { x: 0, y: 64, z: 1 } },
    })])
  })

  it('reports an arrow from its launch, and every impact except one on the player', async () => {
    const harness = await makeContext(cell(false))
    const { world } = harness.context.h5a
    Effect.runSync(world.inventory.add('bow', 1))
    Effect.runSync(world.inventory.add('arrow', 1))
    harness.context.state.projectileRuntimeState.set(initialProjectileRuntimeState())
    const base = inOverworld(harness.context)
    const yawRadians = AngleRadians(0.7)
    const context: H5bPostFrameContext = {
      ...base,
      h5a: {
        ...base.h5a,
        playerApi: { ...base.h5a.playerApi, pose: Effect.map(base.h5a.playerApi.pose, (pose) => ({ ...pose, yawRadians })) },
      },
    }
    const movement = inOverworldMovement(harness.movement)
    runTickPostFrame(context, { frame: { ...harness.input, raw: 0.25, useTriggered: true, useHeld: true }, movement, ticksTotal: 5 })
    runTickPostFrame(context, { frame: harness.input, movement, ticksTotal: 6 })

    const [launched] = context.state.projectileRuntimeState.get().projectiles
    if (launched === undefined) throw new Error('the bow launched no arrow')
    const eye = launched.arrow.position
    expect(harness.observedHits).toEqual([expect.objectContaining({
      _tag: 'ProjectileLaunched', tick: 6, projectile: 'arrow-1', shooter: 'player',
      origin: {
        dimension: 'overworld',
        x: expect.closeTo(eye.x + 0.25 * Math.cos(yawRadians), 9),
        y: expect.closeTo(eye.y - 0.2, 9),
        z: expect.closeTo(eye.z - 0.25 * Math.sin(yawRadians), 9),
      },
    })])

    harness.observedHits.length = 0
    const point = position(PositionAxis(2.5), PositionAxis(65), PositionAxis(3))
    const surface = {
      point, normal: position(PositionAxis(0), PositionAxis(0), PositionAxis(1)), flightTimeSeconds: FixedDurationSecs(0.05),
    }
    const shot = { damage: 4, knockback: 0, velocity: { x: 0, y: 0, z: -4 } }
    runTickPostFrame({
      ...context,
      advanceProjectileRuntime: (state) => ({
        state,
        impacts: [
          { ...shot, projectileId: 'arrow-1', hit: { kind: 'entity', entityId: EntityId('player'), ...surface } },
          { ...shot, projectileId: 'arrow-2', hit: { kind: 'block', ...surface } },
          { ...shot, projectileId: 'arrow-3', hit: { kind: 'entity', entityId: EntityId('zombie-1'), ...surface } },
        ],
      }),
    }, { frame: harness.input, movement, ticksTotal: 7 })

    expect(harness.observedHits.map((event) => event._tag === 'ProjectileImpacted' ? [event.projectile, event.hit] : event)).toEqual([
      ['arrow-2', { _tag: 'Block', address: { dimension: 'overworld', position: { x: 2, y: 65, z: 2 } } }],
      ['arrow-3', { _tag: 'Entity', entity: 'zombie-1' }],
    ])
  })

  it('hurts the player with an arrow no player shot', async () => {
    const harness = await makeContext(cell(false))
    const damages: Array<Parameters<H5bPostFrameContext['applyPlayerDamage']>> = []
    const point = position(PositionAxis(0.5), PositionAxis(65), PositionAxis(0.2))
    const shot = {
      damage: 4,
      knockback: 0,
      velocity: { x: 0, y: 0, z: 4 },
      hit: {
        kind: 'entity', entityId: EntityId('player'), point,
        normal: position(PositionAxis(0), PositionAxis(0), PositionAxis(-1)), flightTimeSeconds: FixedDurationSecs(0.05),
      },
    } as const

    runTickPostFrame({
      ...inOverworld(harness.context),
      applyPlayerDamage: (...damage) => { damages.push(damage) },
      advanceProjectileRuntime: (state) => ({
        state,
        impacts: [
          { ...shot, projectileId: 'arrow-1', shooterId: EntityId('player') },
          { ...shot, projectileId: 'arrow-2' },
        ],
      }),
    }, { frame: harness.input, movement: inOverworldMovement(harness.movement), ticksTotal: 5 })

    expect(damages).toEqual([[{ amount: 4, cause: 'projectile' }]])
    expect(harness.damageDirections).toEqual(['front'])
    expect(harness.observedHits).toEqual([])
  })

  it.each([
    ['gold_pickaxe', 'stone', 31],
    ['iron_axe', 'stone', 249],
    ['wooden_shovel', 'stone', 58],
    ['iron_sword', 'stone', 248],
    ['gold_pickaxe', 'dandelion', 32],
  ] as const)('leaves a %s that mined %s with %i durability', async (item, block, durability) => {
    const harness = await makeContext(cell(false))
    const { inventory } = harness.context.h5a.world
    const { chunkStore } = harness.generated
    const at = blockPosition(BlockAxis(0), BlockAxis(64), BlockAxis(1))
    const aimed = position(PositionAxis(0), PositionAxis(64), PositionAxis(1))
    Effect.runSync(inventory.add(item, 1))
    Effect.runSync(chunkStore.load(chunkCoord(ChunkAxis(0), ChunkAxis(0))))
    Effect.runSync(chunkStore.setBlock(at, Option.getOrThrow(blockIdOf(block))))
    const context: H5bPostFrameContext = {
      ...inOverworld(harness.context),
      dimensionContexts: new Map([['overworld', harness.context.h5a.currentChunkContext()]]),
      resolveTargetedPrimaryAttack: () => Effect.succeed({ _tag: 'Block', target: { position: aimed, adjacentPosition: aimed, distance: 1 } }),
      advanceMiningProgress: () => ({ nextProgress: null, shouldBreak: true }),
    }
    const movement = inOverworldMovement(harness.movement)

    runTickPostFrame(context, { frame: { ...harness.input, attackTriggered: true, attackHeld: true }, movement, ticksTotal: 5 })
    Effect.runSync(chunkStore.setBlock(at, Option.getOrThrow(blockIdOf('air'))))
    runTickPostFrame(context, { frame: harness.input, movement, ticksTotal: 6 })

    expect(Effect.runSync(inventory.storageSnapshot).inventoryDurability[0]?.current).toBe(durability)
    expect(harness.activities).toEqual([{ _tag: 'mine', blocks: 1 }])
  })

  it('passes silk touch to the block-break loot context', async () => {
    const harness = await makeContext(cell(false))
    const { inventory } = harness.context.h5a.world
    const storage = Effect.runSync(inventory.storageSnapshot)
    const pickaxe = withEnchantments(Result.getOrThrow(itemStack('diamond_pickaxe', 1)), [
      { id: 'silk_touch', level: EnchantmentLevel(1) },
    ])
    Effect.runSync(inventory.restoreStorage({
      ...storage,
      inventory: {
        ...storage.inventory,
        slots: storage.inventory.slots.map((stack, slot) => slot === 0 ? pickaxe : stack),
      },
      inventoryDurability: storage.inventoryDurability.map((durability, slot) =>
        slot === 0 ? durabilityForItem('diamond_pickaxe') : durability),
    }))
    const { chunkStore } = harness.generated
    const at = blockPosition(BlockAxis(0), BlockAxis(64), BlockAxis(1))
    const aimed = position(PositionAxis(0), PositionAxis(64), PositionAxis(1))
    Effect.runSync(chunkStore.load(chunkCoord(ChunkAxis(0), ChunkAxis(0))))
    Effect.runSync(chunkStore.setBlock(at, Option.getOrThrow(blockIdOf('stone'))))
    const lootContexts: Array<Readonly<{ silkTouch?: boolean }> | undefined> = []
    const context: H5bPostFrameContext = {
      ...inOverworld(harness.context),
      dimensionContexts: new Map([['overworld', harness.context.h5a.currentChunkContext()]]),
      resolveTargetedPrimaryAttack: () => Effect.succeed({
        _tag: 'Block',
        target: { position: aimed, adjacentPosition: aimed, distance: 1 },
      }),
      advanceMiningProgress: () => ({ nextProgress: null, shouldBreak: true }),
      requestBlockBreak: (_state, _position, lootContext) => {
        lootContexts.push(lootContext)
        return Effect.succeed(undefined)
      },
    }

    runTickPostFrame(context, {
      frame: { ...harness.input, attackTriggered: true, attackHeld: true },
      movement: inOverworldMovement(harness.movement),
      ticksTotal: 5,
    })

    expect(lootContexts).toHaveLength(1)
    expect(lootContexts[0]?.silkTouch).toBe(true)
    expect(lootContexts[0]).not.toHaveProperty('toolLocation')
  })

  it.each([
    ['on the ground', true, [{ _tag: 'sprint', distance: 3 }]],
    ['in the air', false, []],
  ] as const)('charges the distance of a sprint only while %s', async (_name, grounded, expected) => {
    const harness = await makeContext(cell(false))
    const { poseBeforeFrame } = harness.movement
    Effect.runSync(Ref.set(harness.context.h5a.simState.isGrounded, grounded))

    runTickPostFrame(inOverworld(harness.context), {
      frame: harness.input,
      movement: {
        ...inOverworldMovement(harness.movement),
        sprinting: true,
        poseBeforeFrame: {
          ...poseBeforeFrame,
          feetPosition: { ...poseBeforeFrame.feetPosition, x: PositionAxis(poseBeforeFrame.feetPosition.x - 3) },
        },
      },
      ticksTotal: 5,
    })

    expect(harness.activities).toEqual(expected)
  })

  it('reports the side of a hit that hurt, and nothing for blocked hits or damage without a source', async () => {
    const harness = await makeContext(cell(false))
    const { feetPosition, yawRadians } = Effect.runSync(harness.context.h5a.world.player.pose)
    const behind = position(
      PositionAxis(feetPosition.x + 3 * Math.sin(yawRadians)),
      feetPosition.y,
      PositionAxis(feetPosition.z + 3 * Math.cos(yawRadians)),
    )
    const source = EntityId('zombie-0')
    const kind = EntityKind('zombie')
    Effect.runSync(Ref.set(harness.context.h5a.gameplayState.playerDamages, [
      { _tag: 'HostileContact', source, kind, at: behind, damage: { amount: 0, cause: 'mob' } },
      { _tag: 'FireContact', at: behind, damage: { amount: 1, cause: 'in_fire' } },
      { _tag: 'StatusEffect', effect: 'poison', damage: { amount: 1, cause: 'poison' }, minimumHealthPoints: 1 },
      { _tag: 'HostileContact', source, kind, at: behind, damage: { amount: 2, cause: 'mob' } },
    ]))

    const priorDocument = Object.getOwnPropertyDescriptor(globalThis, 'document')
    Object.defineProperty(globalThis, 'document', { configurable: true, value: { pointerLockElement: null } })
    try {
      runTickPostFrame(inOverworld(harness.context), {
        frame: harness.input, movement: inOverworldMovement(harness.movement), ticksTotal: 5,
      })
    } finally {
      if (priorDocument === undefined) Reflect.deleteProperty(globalThis, 'document')
      else Object.defineProperty(globalThis, 'document', priorDocument)
    }

    expect(harness.damageDirections).toEqual(['back'])
  })

  it.each([
    ['names the mob whose hit got through', { amount: 2, dead: false }, { deathMob: 'skeleton' }],
    ['names no mob after a blocked hit', { amount: 0, dead: false }, {}],
    ['keeps the killer when another mob hits the body', { amount: 2, dead: true }, { deathMob: 'zombie' }],
  ])('%s', async (_name, { amount, dead }, detail) => {
    const harness = await makeContext(cell(false))
    harness.lastDamageDetail.state.set({ deathMob: 'zombie' })
    Effect.runSync(Ref.set(harness.context.h5a.gameplayState.playerDamages, [{
      _tag: 'HostileContact',
      source: EntityId('skeleton-0'),
      kind: EntityKind('skeleton'),
      at: position(PositionAxis(0), PositionAxis(64), PositionAxis(0)),
      damage: { amount, cause: 'projectile' },
    }]))

    runTickPostFrame(inOverworld(harness.context), {
      frame: { ...harness.input, dead }, movement: inOverworldMovement(harness.movement), ticksTotal: 5,
    })

    expect(harness.lastDamageDetail.get()).toEqual(detail)
  })

  it.each([
    ['tells how far a fall that hurt went', 24, { deathFallBlocks: 24 }, [21]],
    ['forgets an earlier attacker after a fall that did not hurt', 3, {}, []],
  ])('%s', async (_name, fallDistance, detail, damage) => {
    const harness = await makeContext(cell(false))
    harness.lastDamageDetail.state.set({ deathMob: 'zombie' })
    Effect.runSync(Ref.set(harness.context.h5a.simState.landingImpact, Option.some({
      fallDistance: BlockLength(fallDistance), impactVelocityY: BlocksPerSecond(-10),
    })))

    runTickPostFrame({ ...inOverworld(harness.context), applyPlayerDamage: (hit) => hit.amount }, {
      frame: harness.input, movement: inOverworldMovement(harness.movement), ticksTotal: 5,
    })

    expect(harness.lastDamageDetail.get()).toEqual(detail)
    expect(harness.fallDamages).toEqual(damage)
  })

  it('does not show fall damage when damage was prevented', async () => {
    const harness = await makeContext(cell(false))
    Effect.runSync(Ref.set(harness.context.h5a.simState.landingImpact, Option.some({
      fallDistance: BlockLength(24), impactVelocityY: BlocksPerSecond(-10),
    })))
    runTickPostFrame({ ...inOverworld(harness.context), applyPlayerDamage: () => 0 }, {
      frame: harness.input, movement: inOverworldMovement(harness.movement), ticksTotal: 5,
    })
    expect(harness.fallDamages).toEqual([])
    expect(harness.lastDamageDetail.get()).toEqual({})
  })

  it.each([[3.6400000000000006, 3.6], [6.719999999999999, 6.7]])(
    'shows the applied fall damage %s rounded to %s', async (applied, shown) => {
      const harness = await makeContext(cell(false))
      Effect.runSync(Ref.set(harness.context.h5a.simState.landingImpact, Option.some({
        fallDistance: BlockLength(10), impactVelocityY: BlocksPerSecond(-10),
      })))
      runTickPostFrame({ ...inOverworld(harness.context), applyPlayerDamage: () => applied }, {
        frame: harness.input, movement: inOverworldMovement(harness.movement), ticksTotal: 5,
      })
      expect(harness.fallDamages).toEqual([shown])
    },
  )

  it('does not show fall damage in creative multiplayer', async () => {
    const harness = await makeContext(cell(false))
    Effect.runSync(Ref.set(harness.context.h5a.simState.landingImpact, Option.some({
      fallDistance: BlockLength(24), impactVelocityY: BlocksPerSecond(-10),
    })))
    const context = inOverworld(harness.context)
    runTickPostFrame({
      ...context,
      h5a: { ...context.h5a, isCreativeMode: true, multiplayer: {} as NonNullable<typeof context.h5a.multiplayer> },
      applyPlayerDamage: () => undefined,
    }, { frame: harness.input, movement: inOverworldMovement(harness.movement), ticksTotal: 5 })
    expect(harness.fallDamages).toEqual([])
  })

  it('keeps the existing fall feedback while multiplayer damage is pending', async () => {
    const harness = await makeContext(cell(false))
    Effect.runSync(Ref.set(harness.context.h5a.simState.landingImpact, Option.some({
      fallDistance: BlockLength(24), impactVelocityY: BlocksPerSecond(-10),
    })))
    const context = inOverworld(harness.context)
    runTickPostFrame({
      ...context,
      h5a: { ...context.h5a, multiplayer: {} as NonNullable<typeof context.h5a.multiplayer> },
      applyPlayerDamage: () => undefined,
    }, { frame: harness.input, movement: inOverworldMovement(harness.movement), ticksTotal: 5 })
    expect(harness.fallDamages).toEqual([21])
  })
})

describe('End crystals in a frame', () => {
  const FEET = { x: 0.5, y: 70, z: 4.5 }
  const CRYSTAL = 'end-crystal:0:0'

  const makeEnd = async (setup: { readonly standing?: boolean; readonly dimension?: 'overworld' } = {}) => {
    const dimension = setup.dimension ?? 'end'
    const harness = await makeContext(cell(false))
    const encounter = harness.context.h5a.gameplayState.enderDragonEncounter
    if (setup.standing !== false) {
      Effect.runSync(encounter.registerEndCrystals([
        { id: CRYSTAL, position: { dimension: 'end', x: 0.5, y: 70, z: 0.5 }, caged: false },
      ]))
    }
    Effect.runSync(encounter.setDragonPosition({ dimension: 'end', x: 20, y: 76, z: 0 }))
    const { world } = harness.context.h5a
    Effect.runSync(world.player.restore({
      feetPosition: position(PositionAxis(FEET.x), PositionAxis(FEET.y), PositionAxis(FEET.z)),
      yawRadians: AngleRadians(0),
      pitchRadians: AngleRadians(0),
    }, dimension))
    harness.context.state.projectileRuntimeState.set(initialProjectileRuntimeState())
    const context: H5bPostFrameContext = {
      ...harness.context,
      h5a: {
        ...harness.context.h5a,
        playerApi: { ...world.player, dimension: Effect.succeed(dimension) },
        currentChunkContext: () => ({ ...harness.context.h5a.currentChunkContext(), dimension }),
      },
      // Out of the swing's reach, so only the crystal can answer it.
      endDragonPosition: () => ({ x: 20, y: 76, z: 0 }),
    }
    const run = (frame: Partial<H5aFrameInputResult> = {}, overrides: Partial<H5bPostFrameContext> = {}) =>
      Effect.runSync(Effect.result(runTickPostFrameEffect({ ...context, ...overrides }, {
        frame: { ...harness.input, ...frame },
        movement: { ...harness.movement, dimensionBeforeFrame: dimension },
        ticksTotal: 5,
      })))
    const standing = () => Effect.runSync(standingEndCrystals(harness.coordinator)).length
    const health = () => Effect.runSync(encounter.snapshot).health
    const attacks = () => harness.activities.filter(({ _tag }) => _tag === 'attack')
    return { ...harness, dimension, context, encounter, run, standing, health, attacks }
  }

  const swing = { attackTriggered: true, attackHeld: false } as const

  it.each([
    ['mob in front', 'mob', 2.5, 1],
    ['mob behind', 'mob', -1, 0],
    ['boat in front', 'boat', 2.5, 1],
    ['boat behind', 'boat', -1, 0],
  ] as const)('hits the nearer target with %s', async (_name, kind, z, crystalsLeft) => {
    const end = await makeEnd()
    for (const cz of [-1, 0]) Effect.runSync(end.generated.chunkStore.load(chunkCoord(ChunkAxis(0), ChunkAxis(cz))))
    if (kind === 'mob') {
      Effect.runSync(end.context.h5a.world.entities.spawn({
        kind: EntityKind('zombie'),
        feetPosition: position(PositionAxis(0.5), PositionAxis(70), PositionAxis(z)),
        healthPoints: EntityHealthPoints(10),
        behaviour: gameplay.hostileMobSnapshot(undefined),
      }))
    } else {
      Effect.runSync(end.vehicleService.spawn('boat', 'end', position(PositionAxis(0.5), PositionAxis(71.3), PositionAxis(z)), AngleRadians(0)))
    }
    expect(Result.isSuccess(end.run({ attackTriggered: true, attackHeld: true }, {
      endDragonPosition: () => ({ x: 0.5, y: 71.62, z: 0 }),
    }))).toBe(true)
    expect(end.standing()).toBe(crystalsLeft)
    if (kind === 'mob') {
      expect(Effect.runSync(Ref.get(end.context.h5a.gameplayState.pendingMeleeAttacks))).toHaveLength(crystalsLeft)
    } else {
      expect(Effect.runSync(end.vehicleService.vehicles)).toHaveLength(1 - crystalsLeft)
    }
  })

  it('hits a boat in front of a mob and a crystal', async () => {
    const end = await makeEnd()
    for (const cz of [-1, 0]) Effect.runSync(end.generated.chunkStore.load(chunkCoord(ChunkAxis(0), ChunkAxis(cz))))
    Effect.runSync(end.context.h5a.world.entities.spawn({
      kind: EntityKind('zombie'),
      feetPosition: position(PositionAxis(0.5), PositionAxis(70), PositionAxis(1.8)),
      healthPoints: EntityHealthPoints(10),
      behaviour: gameplay.hostileMobSnapshot(undefined),
    }))
    Effect.runSync(end.vehicleService.spawn('boat', 'end', position(PositionAxis(0.5), PositionAxis(71.3), PositionAxis(3)), AngleRadians(0)))

    expect(Result.isSuccess(end.run({ attackTriggered: true, attackHeld: true }))).toBe(true)
    expect(end.standing()).toBe(1)
    expect(Effect.runSync(end.vehicleService.vehicles)).toHaveLength(0)
    expect(Effect.runSync(Ref.get(end.context.h5a.gameplayState.pendingMeleeAttacks))).toHaveLength(0)
  })

  it('keeps the existing mob priority over a boat when no crystal is present', async () => {
    const end = await makeEnd({ standing: false })
    for (const cz of [-1, 0]) Effect.runSync(end.generated.chunkStore.load(chunkCoord(ChunkAxis(0), ChunkAxis(cz))))
    Effect.runSync(end.context.h5a.world.entities.spawn({
      kind: EntityKind('zombie'),
      feetPosition: position(PositionAxis(0.5), PositionAxis(70), PositionAxis(1.8)),
      healthPoints: EntityHealthPoints(10),
      behaviour: gameplay.hostileMobSnapshot(undefined),
    }))
    Effect.runSync(end.vehicleService.spawn('boat', 'end', position(PositionAxis(0.5), PositionAxis(71.3), PositionAxis(3)), AngleRadians(0)))
    expect(Result.isSuccess(end.run({ attackTriggered: true, attackHeld: true }))).toBe(true)
    expect(Effect.runSync(end.vehicleService.vehicles)).toHaveLength(1)
    expect(Effect.runSync(Ref.get(end.context.h5a.gameplayState.pendingMeleeAttacks))).toHaveLength(1)
  })

  it('breaks the crystal in reach with one swing', async () => {
    const end = await makeEnd()

    expect(Result.isSuccess(end.run(swing))).toBe(true)

    expect(end.standing()).toBe(0)
    expect(end.health()).toBe(190)
    expect(end.primaryAttackConsumed.get()).toBe(true)
    expect(end.sessionDirtyCount()).toBeGreaterThan(0)
    expect(end.attacks()).toEqual([{ _tag: 'attack', count: 1 }])
  })

  it.each([
    ['survival at reach', false, 3, 0],
    ['survival beyond reach', false, 3.1, 1],
    ['creative beyond reach', true, 3.1, 1],
    ['creative at block reach', true, 4, 1],
  ] as const)('applies entity reach to a crystal in %s', async (_name, creative, distance, remaining) => {
    const end = await makeEnd()
    Effect.runSync(end.context.h5a.world.player.restore({
      feetPosition: position(PositionAxis(0.5), PositionAxis(70), PositionAxis(1.5 + distance)),
      yawRadians: AngleRadians(0),
      pitchRadians: AngleRadians(0),
    }, 'end'))
    expect(Result.isSuccess(end.run(swing, { h5a: { ...end.context.h5a, isCreativeMode: creative } }))).toBe(true)
    expect(end.standing()).toBe(remaining)
  })

  it('spends the swing on the crystal when the dragon is in reach behind it', async () => {
    const end = await makeEnd()

    end.run(swing, { endDragonPosition: () => ({ x: 0.5, y: 71, z: 0 }) })

    expect(end.standing()).toBe(0)
    // The crystal's 10 alone: the dragon took no hit of its own.
    expect(end.health()).toBe(190)
    expect(end.attacks()).toEqual([{ _tag: 'attack', count: 1 }])
  })

  it('hits the dragon when it is in front of the crystal', async () => {
    const end = await makeEnd()
    expect(Result.isSuccess(end.run(swing, { endDragonPosition: () => ({ x: 0.5, y: 71.62, z: 2.5 }) }))).toBe(true)
    expect(end.standing()).toBe(1)
    expect(end.health()).toBeLessThan(200)
  })

  it.each([
    ['in front of', 2.5, 1],
    ['behind', 0, 0],
  ] as const)('hits the nearer target with a wither %s the crystal', async (_name, z, crystalsLeft) => {
    const end = await makeEnd()
    const summoned = Result.getOrThrow(summonRuntimeWither(initialWitherRuntimeState(), 'end', position(PositionAxis(0.5), PositionAxis(70), PositionAxis(z))))
    const airborne = { ...summoned, withers: summoned.withers.map((wither) => ({ ...wither, state: { ...wither.state, phase: 'airborne' as const } })) }
    end.context.state.witherRuntimeState.set(airborne)
    expect(Result.isSuccess(end.run(swing, {
      advanceWitherRuntime: (state) => Result.succeed({ state, meleeDamage: 0, explosions: [] }),
    }))).toBe(true)
    expect(end.standing()).toBe(crystalsLeft)
    const wither = end.context.state.witherRuntimeState.get().withers[0]
    expect(wither).toBeDefined()
    if (wither !== undefined) expect(wither.state.healthPoints < 300).toBe(crystalsLeft === 1)
  })

  it('has no crystal for a swing or an arrow to meet outside the End', async () => {
    const swung = await makeEnd({ dimension: 'overworld' })
    swung.run(swing)
    expect(swung.standing()).toBe(1)

    const shot = await makeEnd({ dimension: 'overworld' })
    expect(Result.isSuccess(shoot(shot, 1))).toBe(true)
    expect(shot.standing()).toBe(1)
  })

  it('leaves the crystal alone without a swing', async () => {
    const end = await makeEnd()
    end.run()
    expect(end.standing()).toBe(1)
  })

  it.each([
    ['a block between the eye and the crystal', 3, 1],
    ['a block behind the near face of the crystal', 0, 0],
  ] as const)('answers a swing with %s', async (_name, blockZ, left) => {
    const end = await makeEnd()
    end.run(swing, {
      isGameplayBlockSolid: (at) => Result.succeed(Math.floor(at.y) === 71 && Math.floor(at.z) === blockZ),
    })
    expect(end.standing()).toBe(left)
    expect(end.primaryAttackConsumed.get()).toBe(left === 0)
  })

  it('fails the frame when the sight line cannot be read, and keeps the crystal', async () => {
    const end = await makeEnd()
    const failure = { _tag: 'EntityWorldWindowUnavailable', cell: { x: BlockAxis(0), y: BlockAxis(71), z: BlockAxis(3) } } as const

    expect(end.run(swing, { isGameplayBlockSolid: () => Result.fail(failure) })).toEqual(Result.fail(failure))

    expect(end.standing()).toBe(1)
  })

  it('spends no swing on a crystal the encounter refuses to break', async () => {
    const end = await makeEnd()
    const { gameplayState } = end.context.h5a
    end.run(swing, {
      h5a: {
        ...end.context.h5a,
        gameplayState: {
          ...gameplayState,
          enderDragonEncounter: {
            ...end.encounter,
            destroyEndCrystal: () => Effect.succeed({ _tag: 'Rejected', reason: 'unavailable' }),
          },
        },
      },
    })
    expect(end.standing()).toBe(1)
    expect(end.primaryAttackConsumed.get()).toBe(false)
    expect(end.attacks()).toEqual([])
  })

  const shoot = (end: Awaited<ReturnType<typeof makeEnd>>, arrows: number) => {
    let state = initialProjectileRuntimeState()
    for (let index = 0; index < arrows; index += 1) {
      state = launchRuntimeProjectile(state, {
        dimension: end.dimension,
        position: position(PositionAxis(0.5), PositionAxis(71), PositionAxis(2)),
        yawRadians: AngleRadians(0),
        pitchRadians: AngleRadians(0),
        speed: BlocksPerSecond(40),
        damage: 5,
        knockback: 0,
        shooterId: EntityId('player'),
      })
    }
    end.context.state.projectileRuntimeState.set(state)
    return end.run()
  }

  it('breaks the crystal once when two arrows meet it in the same tick', async () => {
    const end = await makeEnd()

    expect(Result.isSuccess(shoot(end, 2))).toBe(true)

    expect(end.observedHits.filter(({ _tag }) => _tag === 'ProjectileImpacted')).toHaveLength(2)
    expect(end.standing()).toBe(0)
    expect(end.health()).toBe(190)
    expect(end.attacks()).toEqual([])
    expect(end.sessionDirtyCount()).toBeGreaterThan(0)
  })

  it('has nothing for an arrow or a swing to meet where no crystal was placed', async () => {
    const end = await makeEnd({ standing: false })
    shoot(end, 1)
    end.run(swing)
    expect(end.health()).toBe(200)
    expect(end.primaryAttackConsumed.get()).toBe(false)
  })
})
