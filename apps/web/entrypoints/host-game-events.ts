import type { BowUseState } from '../bow-use'
import { createMutableState, type MutableState } from '../mutable-state'
import { restoreWitherRuntime } from '@nerima-games/mc-server/shared'
import {
  BlockAxis,
  blockPosition,
  blockPositionKeyOf,
  chunkCoordOfBlock,
  isEmpty,
  PositionAxis,
  propertyOfBlockId,
  type BlockId,
  type BlockPosition,
  type BlockPositionKey,
  type ChunkCoord,
} from '@nerima-games/mc-kernel'
import { EntityId as SimEntityId } from '@nerima-games/mc-sim'
import { aabbOfCollisionShape } from '@nerima-games/mc-physics'
import { chunkKeyOf } from '@nerima-games/mc-render'
import { BLOCK, resolveNetherTravel } from '@nerima-games/mc-worldgen'
import { drainPortalTravels, resolveBowHits, setPortalCandidates, type GameplayFrameState, type PortalTravelEvent } from '@nerima-games/mx-gameplay'
import { Effect, Option, Ref } from 'effect'

import type { DimensionChunkContext } from '../chunk-streaming'
import { nearestFloor } from '../standing-place'
import type { OwnerBackedPlayer } from '../owner-backed-services'
import type { PlatformAdapters } from '../platform-adapters'
import type { PlayerUiRuntimeContext } from '../player-ui-runtime'
import type { StructureChunkLoader, StructureChunkLoadFailure } from '../structure-markers'
import { NETHER_PORTAL_BLOCK_ID, OBSIDIAN_BLOCK_ID } from '../qa-fixtures'
import type { PersistedEndPortalFrameState, PersistedPortalState, SessionPosition, SessionState } from '../session-persistence'
import type { H5bPostFrameContext } from '../tick/h5b-context'

type Dimension = SessionState['dimension']

export type PortalLayout = {
  readonly frame: ReadonlyArray<PersistedPortalState['position']>
  readonly interior: ReadonlyArray<PersistedPortalState['position']>
}
// Keyed by cell so a later edit replaces an earlier one at the same cell,
// the outcome of the sequential setBlock calls these batches replaced.
type PlannedBlockEdits = Map<BlockPositionKey, { readonly position: BlockPosition; readonly block: BlockId }>

export const portalKeyOf = (
  portal: Pick<PersistedPortalState, 'dimension' | 'position'>,
): string => JSON.stringify([
  portal.dimension,
  portal.position.x,
  portal.position.y,
  portal.position.z,
])

export const createPortalStates = (loadedSession: PlatformAdapters['loadedSession']): Map<string, PersistedPortalState> =>
  new Map<string, PersistedPortalState>(
    (Option.isSome(loadedSession) ? loadedSession.value.state.portals : [])
      .map((portal) => [portalKeyOf(portal), portal]),
  )

export type HostGameEventsContext = {
  readonly gameplayState: GameplayFrameState
  readonly portalStates: Map<string, PersistedPortalState>
  readonly playerApi: Pick<OwnerBackedPlayer, 'pose' | 'restore'>
  readonly getOrCreateDimensionChunkContext: (dimension: Dimension) => DimensionChunkContext
  readonly writeBlocksThroughPort: PlayerUiRuntimeContext['writeBlocks']
  readonly loadChunk: StructureChunkLoader
  readonly onChunkStreamedIn: () => void
  readonly markSessionDirty: () => void
}

export type MaterializePortalFailure =
  | StructureChunkLoadFailure
  | Effect.Error<ReturnType<PlayerUiRuntimeContext['writeBlocks']>>

export type HostGameEvents = {
  readonly syncPortalCandidatesFor: (dimension: Dimension) => Effect.Effect<void>
  readonly syncPortalCandidateSnapshots: () => Effect.Effect<void>
  readonly registerPortal: (portal: PersistedPortalState) => boolean
  readonly materializePortal: (dimension: Dimension, layout: PortalLayout) => Effect.Effect<void, MaterializePortalFailure>
  readonly applyPortalTravels: H5bPostFrameContext['applyPortalTravels']
  readonly portalLandingSearchBlocks: number
}

/**
 * The portal travel events gameplay raises, and the host side of handling
 * them: the portal ledger, the destination world edits, and the player's
 * arrival.
 */
export const createHostGameEvents = (deps: HostGameEventsContext): HostGameEvents => {
  const {
    gameplayState,
    portalStates,
    playerApi,
    getOrCreateDimensionChunkContext,
    writeBlocksThroughPort,
    loadChunk,
    onChunkStreamedIn,
    markSessionDirty,
  } = deps
  const portalDimensions = ['overworld', 'nether', 'end'] as const satisfies ReadonlyArray<Dimension>
  const portalCellOf = (position: PersistedPortalState['position']): BlockPosition =>
    // Portal positions are block cells: integers by BlockCoordinateSchema or kernel BlockPosition.
    blockPosition(BlockAxis(position.x), BlockAxis(position.y), BlockAxis(position.z))
  const portalCellsIn = (dimension: Dimension): ReadonlyArray<BlockPosition> =>
    [...portalStates.values()]
      .filter((portal) => portal.dimension === dimension)
      .map((portal) => portalCellOf(portal.position))
  const syncPortalCandidatesFor = (dimension: Dimension): Effect.Effect<void> =>
    setPortalCandidates(gameplayState, dimension, portalCellsIn(dimension))
  const syncPortalCandidateSnapshots = (): Effect.Effect<void> =>
    Effect.asVoid(Effect.all(portalDimensions.map(syncPortalCandidatesFor)))
  const registerPortal = (portal: PersistedPortalState): boolean => {
    const key = portalKeyOf(portal)
    if (portalStates.has(key)) return false
    portalStates.set(key, portal)
    Effect.runSync(syncPortalCandidatesFor(portal.dimension))
    markSessionDirty()
    return true
  }
  const cellInColumn = (column: BlockPosition, y: number): BlockPosition =>
    blockPosition(column.x, BlockAxis(y), column.z)
  const planBlockEdit = (edits: PlannedBlockEdits, position: BlockPosition, block: BlockId): void => {
    edits.set(blockPositionKeyOf(position), { position, block })
  }
  const planPortalEdits = (edits: PlannedBlockEdits, layout: PortalLayout): void => {
    for (const position of layout.frame) planBlockEdit(edits, portalCellOf(position), OBSIDIAN_BLOCK_ID)
    for (const position of layout.interior) planBlockEdit(edits, portalCellOf(position), NETHER_PORTAL_BLOCK_ID)
  }
  // The port writes only into loaded chunks. A load failure fails the write.
  const loadChunksFor = (context: DimensionChunkContext, positions: ReadonlyArray<BlockPosition>) =>
    Effect.gen(function* () {
      const pending = new Map<string, ChunkCoord>()
      for (const position of positions) {
        const chunk = chunkCoordOfBlock(position)
        const key = chunkKeyOf(chunk)
        if (!context.streamLoaded.has(key)) pending.set(key, chunk)
      }
      for (const [key, chunk] of pending) {
        yield* loadChunk(context, chunk)
        context.streamLoaded.add(key)
        onChunkStreamedIn()
      }
    })
  // One port batch: the ChunkStore prepares every edit before it publishes
  // any, so a failed commit leaves none of the edits written.
  const commitPlannedEdits = (dimension: Dimension, edits: PlannedBlockEdits) =>
    writeBlocksThroughPort(dimension, [...edits.values()])
  const plannedPositions = (edits: PlannedBlockEdits): ReadonlyArray<BlockPosition> =>
    [...edits.values()].map(({ position }) => position)
  const materializePortal = (dimension: Dimension, layout: PortalLayout) =>
    Effect.gen(function* () {
      const edits: PlannedBlockEdits = new Map()
      planPortalEdits(edits, layout)
      yield* loadChunksFor(getOrCreateDimensionChunkContext(dimension), plannedPositions(edits))
      yield* commitPlannedEdits(dimension, edits)
      markSessionDirty()
    })
  // mc-worldgen's resolveNetherTravel computes `destination` from pure 8:1
  // arithmetic with no knowledge of what occupies it, and mx-gameplay's
  // applyPortalTravel already `moveTo`'d the player there earlier this
  // frame — see the comment above the `applyPortalTravels()` call site.
  // That destination lands inside solid terrain roughly as often as it
  // lands in the open, since it is just wherever the scaled coordinate
  // happens to fall on generated ground. An arrival inside solid terrain
  // starts the frame already overlapping it (teleported there, not swept
  // there), and mc-physics's resolver only resolves a boundary the
  // player's box CROSSES during a step — the same fact `restoreLookingAt`
  // above measured for QA-spawned hostiles — so it never gets pushed out:
  // ungrounded, unfalling, and blocked in every direction by the same rock
  // it is standing inside.
  //
  // This searches the arrival COLUMN ONLY — same x/z as the arithmetic
  // destination, the one axis vanilla itself searches — for the nearest
  // existing open pocket with solid footing, checked nearest-Y-first so a
  // correction never drifts further than it has to from where the portal
  // math actually pointed. ONLY the one column: the player arrives at the
  // centre of its cell, so the body reaches no other column.
  //
  // If the destination cell and the one above it are already clear,
  // nothing was overlapping in the first place and ordinary physics —
  // falling through real open space, resting on real ground — is left to
  // handle it untouched; this is what keeps the other, already-working
  // half of arrivals unchanged. Only when no open pocket exists within the
  // search bound (solid rock the whole way) does this carve one at the
  // arithmetic destination itself, the same flush-floor-plus-cleared-column
  // shape `restoreLookingAt` already proves out for the identical
  // underlying defect.
  const PORTAL_LANDING_SEARCH_BLOCKS = 32
  //
  // The landing is planned against the store as it will read once `edits`
  // (the destination portal in the same batch) is committed, which is the
  // state the earlier sequential writes left before this column was read.
  const planSafePortalLanding = (
    context: DimensionChunkContext,
    destination: BlockPosition,
    edits: PlannedBlockEdits,
  ) =>
    Effect.gen(function* () {
      const plannedOrStoredBlock = (position: BlockPosition) => {
        const planned = edits.get(blockPositionKeyOf(position))
        return planned === undefined
          ? Effect.map(context.chunkStore.getBlock(position), (reading) => reading._tag === 'Block' ? reading.block : undefined)
          : Effect.succeed(planned.block)
      }

      // The SAME notion of "does this cell obstruct a body" the real
      // resolver uses — collisionShape, via blockPropertiesAt's own
      // accessor above — and deliberately not solidityFromStore's
      // `passable` capability check, which a first version of this fix
      // used: nether_portal carries no `passable: true` capability (only
      // `suffocates: false` and `validSpawnSurface: false`), so that check
      // read a portal's own interior as solid ground and "corrected" a
      // player already standing safely inside a freshly built one, dropping
      // them out of it and stranding the return trip.
      const isObstructed = (y: number) =>
        Effect.gen(function* () {
          const block = yield* plannedOrStoredBlock(cellInColumn(destination, y))
          if (block === undefined) return true
          if (isEmpty(block)) return false
          return aabbOfCollisionShape(yield* Effect.fromResult(propertyOfBlockId(block, 'collisionShape'))) !== null
        })
      const clearAt = (y: number) => Effect.map(isObstructed(y), (obstructed) => !obstructed)

      if ((yield* clearAt(destination.y)) && (yield* clearAt(destination.y + 1))) return undefined

      const floorY = yield* nearestFloor((y) => Effect.gen(function* () {
        return (yield* isObstructed(y)) && (yield* clearAt(y + 1)) && (yield* clearAt(y + 2))
      }), destination.y, PORTAL_LANDING_SEARCH_BLOCKS)
      return floorY === undefined ? { floorY: destination.y - 1, carved: true } : { floorY, carved: false }
    })
  // Each pass takes a portal that has gone out off the ledger, so the search ends.
  const planArrival = ({ plan: planned, sourceDimension, sourcePosition }: PortalTravelEvent) =>
    Effect.gen(function* () {
      let plan = planned
      while (Option.isNone(plan.portalToCreate)) {
        const { toDimension, destination } = plan
        const context = getOrCreateDimensionChunkContext(toDimension)
        yield* loadChunksFor(context, [destination])
        const reading = yield* context.chunkStore.getBlock(destination)
        if (reading._tag !== 'Block' || reading.block === NETHER_PORTAL_BLOCK_ID) return plan
        if (!portalStates.delete(portalKeyOf({ dimension: toDimension, position: destination }))) return plan
        markSessionDirty()
        plan = resolveNetherTravel(sourceDimension, sourcePosition, portalCellsIn(toDimension))
      }
      return plan
    })
  // The stage commits the destination before this drain. Commit its world
  // edits before updating the ledger and finalizing the player's destination
  // through the owner-backed view. h5b restores the pre-frame player on failure;
  // earlier successful travel batches and ledger entries remain committed.
  const applyPortalTravels = () =>
    Effect.gen(function* () {
      const travels = yield* drainPortalTravels(gameplayState)
      for (const travel of travels) {
        const { toDimension, destination, portalToCreate } = yield* planArrival(travel)
        const destinationPortal = { dimension: toDimension, position: destination }
        const portalLayout = Option.isSome(portalToCreate) && !portalStates.has(portalKeyOf(destinationPortal))
          ? portalToCreate.value
          : undefined
        const context = getOrCreateDimensionChunkContext(toDimension)
        const destinationCell = portalCellOf(destination)
        const edits: PlannedBlockEdits = new Map()
        if (portalLayout !== undefined) planPortalEdits(edits, portalLayout)
        yield* loadChunksFor(context, [destinationCell, ...plannedPositions(edits)])
        const landing = yield* planSafePortalLanding(context, destinationCell, edits)
        if (landing !== undefined) {
          if (landing.carved) planBlockEdit(edits, cellInColumn(destinationCell, landing.floorY), BLOCK.STONE)
          planBlockEdit(edits, cellInColumn(destinationCell, landing.floorY + 1), BLOCK.AIR)
          planBlockEdit(edits, cellInColumn(destinationCell, landing.floorY + 2), BLOCK.AIR)
        }
        if (edits.size > 0) yield* commitPlannedEdits(toDimension, edits)

        registerPortal({ dimension: travel.sourceDimension, position: travel.sourcePosition })
        registerPortal(destinationPortal)
        if (portalLayout !== undefined || landing?.carved === true) markSessionDirty()
        const pose = yield* playerApi.pose
        yield* playerApi.restore({
          ...pose,
          feetPosition: {
            x: PositionAxis(destinationCell.x + 0.5),
            y: PositionAxis(landing === undefined ? destination.y : landing.floorY + 1),
            z: PositionAxis(destinationCell.z + 0.5),
          },
        }, toDimension)
      }
    })

  return {
    syncPortalCandidatesFor,
    syncPortalCandidateSnapshots,
    registerPortal,
    materializePortal,
    applyPortalTravels,
    portalLandingSearchBlocks: PORTAL_LANDING_SEARCH_BLOCKS,
  }
}

export const endPortalFrameKey = (position: SessionPosition): string =>
  `${String(position.x)},${String(position.y)},${String(position.z)}`

export const endDragonPositionOf = (dragon: Effect.Success<GameplayFrameState['enderDragonEncounter']['snapshot']>): SessionPosition => {
  const angle = dragon.phaseTimerSecs * (dragon.phase === 'charging' ? 1.4 : 0.35)
  const radius = dragon.phase === 'perching' ? 4 : dragon.phase === 'charging' ? 8 : 20
  return {
    x: Math.cos(angle) * radius,
    y: dragon.phase === 'perching' ? 68 : 76,
    z: Math.sin(angle) * radius,
  }
}

export const resolveHostExplosionEffects = (
  entityManager: Parameters<typeof resolveBowHits>[0],
  effects: Parameters<PlayerUiRuntimeContext['resolveExplosionEffects']>[0],
): void => {
  for (const effect of effects) {
    Effect.runSync(resolveBowHits(entityManager, [{
      id: SimEntityId(effect.id),
      damage: effect.damage,
    }]))
  }
}

export const resetHostBowUse = (gameplayState: GameplayFrameState, setIdle: () => void): void => {
  setIdle()
  Effect.runSync(Ref.set(gameplayState.pendingBowShots, []))
  Effect.runSync(Ref.set(gameplayState.bowShotResults, []))
}

export type QueuedPlayerDamage = Readonly<{
  readonly amount: number
  readonly minimumHealthPoints: number
}>

export const queueHostPlayerDamage = (
  state: MutableState<QueuedPlayerDamage[]>,
  damage: QueuedPlayerDamage,
  pump: () => void,
): void => {
  state.set([...state.get(), damage])
  pump()
}

export const isHostBowInteractionLocked = (state: BowUseState): boolean => state._tag === 'Drawing'

export const selectHostDragonSnapshot = (
  isMultiplayer: boolean,
  snapshot: GameplayFrameState['enderDragonEncounter']['snapshot'],
  authoritative: Effect.Success<GameplayFrameState['enderDragonEncounter']['snapshot']>,
): Effect.Success<GameplayFrameState['enderDragonEncounter']['snapshot']> =>
  isMultiplayer ? authoritative : Effect.runSync(snapshot)

export const createHostEndPortalFrames = (
  loadedEndState: SessionState['end'] | undefined,
): Map<string, PersistedEndPortalFrameState> => new Map(
  (loadedEndState?.frames ?? []).map((frame) => [endPortalFrameKey(frame.position), frame]),
)

export const createHostEndPortalState = (loadedSession: PlatformAdapters['loadedSession']): {
  readonly frames: Map<string, PersistedEndPortalFrameState>
  readonly complete: MutableState<boolean>
  readonly exitPortalMaterialized: MutableState<boolean>
  readonly dragonEggRewarded: MutableState<boolean>
} => {
  const saved = Option.isSome(loadedSession) ? loadedSession.value.state.end : undefined
  return {
    frames: createHostEndPortalFrames(saved),
    complete: createMutableState(saved?.portalComplete ?? false),
    exitPortalMaterialized: createMutableState(saved?.exitPortalMaterialized ?? false),
    dragonEggRewarded: createMutableState(saved?.dragonEggRewarded ?? false),
  }
}

export const createHostWitherState = (loadedSession: PlatformAdapters['loadedSession']): {
  readonly runtime: MutableState<ReturnType<typeof restoreWitherRuntime>>
  readonly revision: MutableState<number>
  readonly nextCommand: MutableState<number>
} => ({
  runtime: createMutableState(restoreWitherRuntime(Option.isSome(loadedSession) ? loadedSession.value.state.wither : undefined)),
  revision: createMutableState(0),
  nextCommand: createMutableState(0),
})

export const createHostDragonState = (
  snapshot: GameplayFrameState['enderDragonEncounter']['snapshot'],
  isMultiplayer: () => boolean,
): {
  readonly authoritative: MutableState<Effect.Success<GameplayFrameState['enderDragonEncounter']['snapshot']>>
  readonly revision: MutableState<number>
  readonly nextCommand: MutableState<number>
  readonly snapshot: () => Effect.Success<GameplayFrameState['enderDragonEncounter']['snapshot']>
  readonly position: () => SessionPosition
} => {
  const authoritative = createMutableState(Effect.runSync(snapshot))
  const readSnapshot = (): Effect.Success<GameplayFrameState['enderDragonEncounter']['snapshot']> =>
    selectHostDragonSnapshot(isMultiplayer(), snapshot, authoritative.get())
  return {
    authoritative,
    revision: createMutableState(0),
    nextCommand: createMutableState(0),
    snapshot: readSnapshot,
    position: () => endDragonPositionOf(readSnapshot()),
  }
}

export const snapshotHostEndState = (
  state: ReturnType<typeof createHostEndPortalState>,
  dragon: Effect.Success<GameplayFrameState['enderDragonEncounter']['snapshot']>,
): SessionState['end'] => ({
  frames: [...state.frames.values()],
  portalComplete: state.complete.get(),
  dragon,
  exitPortalMaterialized: state.exitPortalMaterialized.get(),
  dragonEggRewarded: state.dragonEggRewarded.get(),
})
