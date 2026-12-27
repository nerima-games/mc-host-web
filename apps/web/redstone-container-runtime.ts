import {
  BlockId,
  blockIdOf as registeredBlockIdOf,
  chunkCoord,
  ChunkAxis,
  DimensionIdSchema,
  NonNegativeTickCount,
  position as worldPosition,
  PositionAxis,
  StackCount,
  blockTypeOfId,
  capabilityOfBlockId,
  decodeBlockState,
  type BlockPosition,
  type BlockType,
  type WorldWriteBlockEdit,
  type WorldWritePort,
} from '@nerima-games/mc-kernel'
import { Effect, Option, Result, Schema } from 'effect'
import { chunkKeyOf } from '@nerima-games/mc-render'
import {
  changed,
  containerIdAt,
  maxStackCountForItem,
  UNCHANGED,
  type ContainerKind,
  type ItemStack,
} from '@nerima-games/mc-sim'
import { type Dimension } from '@nerima-games/mc-worldgen'
import {
  applyPistonPlan,
  observeSignalLevel,
  PistonBlockOffsetSchema,
  PistonFacingSchema,
  pistonPositionAt,
  planDispenserAction,
  planPistonTransition,
  type PistonFacing,
  type PistonMovementPlan,
  type PoweredPistonTransition,
  type RedstoneComponentSnapshot,
  type RedstoneWorldRuntimeService,
} from '@nerima-games/mx-redstone'
import {
  isDroppedItemBehaviour,
  spawnDroppedItems,
  type GeneratedWorld,
  type MobBehaviour,
} from '@nerima-games/mx-gameplay'
import { type ChestStorageSlotCount } from '@nerima-games/mx-ui'
import { snapshotResidentChunks, type PersistedLeverState, type PersistedRedstoneOutput } from './session-persistence'
import { droppedItemMetadataFromBehaviour, withDroppedItemComponents, type DroppedItemMetadata } from './dropped-item-metadata'
import type { ContainerMachineStatus } from './container-machine-status'
import { enchantedItemOf } from './enchanted-item-state'
import { isInHopperIntake, takeDropIntoSlots } from './hopper-intake'
import { conductingRedstoneRuntime } from './entrypoints/host-redstone-conductivity'
import type { FireDispenser } from './redstone-dispense'
import { makeHopperCooldowns, type HopperTick } from './redstone-hopper'
import { containerSlotsOf, observedBlockAt, rereadParts, type SyncedPart, type WatchFailure } from './redstone-watch'

// These built-in blocks must exist in the kernel registry used by this host.
const blockIdOf = (type: BlockType): BlockId => Option.getOrThrow(registeredBlockIdOf(type))
const pistonHeadOffset = Schema.decodeUnknownSync(PistonBlockOffsetSchema)(1)
const WallTorchFacingSchema = Schema.Literals(['north', 'south', 'west', 'east'])
const OPPOSITE_FACING = { north: 'south', south: 'north', west: 'east', east: 'west', up: 'down', down: 'up' } as const
const FACING_OFFSET = {
  north: { x: 0, y: 0, z: -1 },
  south: { x: 0, y: 0, z: 1 },
  west: { x: -1, y: 0, z: 0 },
  east: { x: 1, y: 0, z: 0 },
  up: { x: 0, y: 1, z: 0 },
  down: { x: 0, y: -1, z: 0 },
} as const
/** The two cells across a facing: a comparator reads both, and a repeater is locked by a repeater or comparator there that points at it. */
const SIDE_FACINGS = {
  north: ['west', 'east'], south: ['west', 'east'], west: ['north', 'south'], east: ['north', 'south'],
  up: ['west', 'east'], down: ['west', 'east'],
} as const
// A block written without a state decodes to the first value of every property, and
// for every part below that is what the circuit did before it read states.
const FacingStateSchema = Schema.Struct({ facing: PistonFacingSchema })
const RepeaterStateSchema = Schema.Struct({ facing: PistonFacingSchema, delay: Schema.Number })
const DoorStateSchema = Schema.Struct({ half: Schema.Literals(['lower', 'upper']) })
const ComparatorStateSchema = Schema.Struct({ facing: PistonFacingSchema, mode: Schema.Literals(['compare', 'subtract']) })
/** The parts whose output depends on earlier ticks, so a reopened world cannot work it out from its blocks. */
const OUTPUT_KINDS: ReadonlySet<RedstoneComponentSnapshot['kind']> = new Set(['comparator', 'repeater', 'torch'])
/** How far in front of a dispenser's or dropper's centre its drop appears. */
const DROP_DISTANCE = 0.75

const stateOf = <Value,>(schema: Schema.Codec<Value, unknown>, block: BlockType, encoded: unknown): Value =>
  Schema.decodeUnknownSync(schema)(Result.getOrThrow(decodeBlockState(blockIdOf(block), encoded)))

const doorHalfOf = (block: number | undefined, encoded: unknown): 'lower' | 'upper' | undefined => {
  if (block === blockIdOf('door')) return stateOf(DoorStateSchema, 'door', encoded).half
  if (block === blockIdOf('door_open')) return stateOf(DoorStateSchema, 'door_open', encoded).half
  return undefined
}

export type RedstoneBlockPosition = {
  readonly x: number
  readonly y: number
  readonly z: number
}

type World = GeneratedWorld<MobBehaviour>
type WorldWriteFailure = Effect.Error<ReturnType<WorldWritePort['Service']['applyBatch']>>

export type RedstoneDimensionChunkContext = {
  readonly dimension: Dimension
  readonly chunkStore: World['chunkStore']
  readonly worldgenChunkStore: World['worldgenChunkStore']
  readonly streamLoaded: Set<string>
}

export type PressurePlateOccupancy = {
  readonly dimension: Dimension
  readonly position: RedstoneBlockPosition
  readonly occupied: boolean
}

export type RedstoneContainerRuntimeContext = {
  readonly dimensionContexts: ReadonlyMap<Dimension, RedstoneDimensionChunkContext>
  /**
   * Containers stay in the local inventory store; dropper drops and hopper
   * intake go through the owner-backed entity manager (`spawnDroppedItems`
   * takes the exact type).
   */
  readonly world: {
    readonly inventory: Pick<
      World['inventory'],
      'containerSnapshotAt' | 'createContainer' | 'containerSnapshot' | 'moveContainerItem' | 'extractContainerItem'
      | 'containerStorageSnapshot' | 'restoreContainerStorage'
    >
    readonly entities: World['entities']
  }
  readonly writeBlocks: (
    dimension: Dimension,
    edits: ReadonlyArray<WorldWriteBlockEdit>,
  ) => Effect.Effect<void, WorldWriteFailure>
  readonly leverStates: Map<string, PersistedLeverState>
  readonly redstoneOutputs: Map<string, PersistedRedstoneOutput>
  readonly pressurePlateOccupancy: Map<string, PressurePlateOccupancy>
  readonly poweredRails: Set<string>
  readonly isMultiplayer: () => boolean
  /** The dimension `world.entities` holds. */
  readonly currentDimension: () => Dimension
  readonly setRedstoneDirty: (dirty: boolean) => void
  readonly markSessionDirty: () => void
  readonly redstoneRuntime: RedstoneWorldRuntimeService
  readonly fireDispenser: FireDispenser
  readonly containerMachineStatus: Pick<ContainerMachineStatus, 'recordHopper' | 'recordDispensed'>
  readonly customNames: Map<string, string>
  readonly droppedItemMetadata: Map<string, DroppedItemMetadata>
  readonly containerMetadataKey: (containerId: string, slot: number) => string
  readonly copyItemMetadata: (source: string, target: string) => void
  readonly deleteItemMetadata: (key: string) => void
  readonly sameItemMetadata: (left: string, right: string) => boolean
  readonly droppedItemMetadataKey: (dimension: Dimension, entityId: string) => string
  readonly getGameplayTick: () => number
  readonly asBlockPosition: (position: RedstoneBlockPosition) => BlockPosition
  readonly leverKeyOf: (lever: Pick<PersistedLeverState, 'dimension' | 'position'>) => string
}

type InstallFailure = Effect.Error<ReturnType<RedstoneWorldRuntimeService['syncSnapshot']>>
type ObserveFailure = Effect.Error<ReturnType<typeof observeSignalLevel>>
export type RedstoneSyncFailure = WatchFailure | InstallFailure | ObserveFailure | Effect.Error<ReturnType<typeof snapshotResidentChunks>>

export type RedstoneContainerRuntime = {
  readonly syncRedstoneSnapshot: (context: RedstoneDimensionChunkContext) => Effect.Effect<void, RedstoneSyncFailure>
  /** Every output to save: the current ones, and the last ones of parts whose chunk is not loaded. */
  readonly savedRedstoneOutputs: Effect.Effect<ReadonlyArray<PersistedRedstoneOutput>, ObserveFailure>
  /** Between full syncs, re-reads only what observers and comparators watch. */
  readonly refreshWatchedParts: (context: RedstoneDimensionChunkContext) => Effect.Effect<void, WatchFailure | InstallFailure>
  readonly containerIdForStorageBlock: (
    dimension: Dimension,
    position: RedstoneBlockPosition,
  ) => string | undefined
  readonly applyHopperTransfer: (dimension: Dimension, position: RedstoneBlockPosition, tick: HopperTick) => Effect.Effect<void>
  /** Records what the screen of the hopper at `position` says about it. */
  readonly observeHopper: (dimension: Dimension, position: RedstoneBlockPosition, powered: boolean) => void
  readonly applyDispenserTrigger: (dimension: Dimension, position: RedstoneBlockPosition) => Effect.Effect<void, Effect.Error<ReturnType<typeof spawnDroppedItems> | ReturnType<FireDispenser>>>
  readonly applyDropperTrigger: (dimension: Dimension, position: RedstoneBlockPosition) => Effect.Effect<void, Effect.Error<ReturnType<typeof spawnDroppedItems> | ReturnType<FireDispenser>>>
  readonly applyPoweredPistonTransition: (transition: PoweredPistonTransition) => void
}

export const containerKindForStorageBlock = (
  type: BlockType | undefined,
): ContainerKind | undefined => {
  switch (type) {
    case 'chest':
      return 'chest'
    case 'shulker_box':
      return 'shulker_box'
    case 'dispenser':
      return 'dispenser'
    case 'dropper':
      return 'dropper'
    case 'hopper':
      return 'hopper'
    default:
      return undefined
  }
}

export const chestStorageSlotCount = (
  slotCount: number | undefined,
): ChestStorageSlotCount => slotCount === 5 || slotCount === 9 ? slotCount : 27

type ContainerTransferSnapshot = { readonly slots: ReadonlyArray<ItemStack | null> }
type MoveContainerItemInput = {
  readonly sourceContainerId: string
  readonly sourceSlot: number
  readonly destinationContainerId: string
  readonly destinationSlot: number
  readonly count: number
}

export type ContainerTransferOperations = {
  readonly snapshot: (containerId: string) => ContainerTransferSnapshot | null
  readonly move: (input: MoveContainerItemInput) => { readonly _tag: string }
  readonly metadataKey: (containerId: string, slot: number) => string
  readonly copyMetadata: (source: string, destination: string) => void
  readonly deleteMetadata: (key: string) => void
  readonly markSessionDirty: () => void
  readonly sameMetadata: (left: string, right: string) => boolean
}

export const transferOneContainerItem = (
  sourceContainerId: string,
  destinationContainerId: string,
  operations: ContainerTransferOperations,
): boolean => {
  const source = operations.snapshot(sourceContainerId)
  const destination = operations.snapshot(destinationContainerId)
  if (source === null || destination === null) return false

  for (const [sourceSlot, stack] of source.slots.entries()) {
    if (stack === null) continue
    const sourceMetadataKey = operations.metadataKey(sourceContainerId, sourceSlot)
    for (const [destinationSlot, occupant] of destination.slots.entries()) {
      const destinationMetadataKey = operations.metadataKey(destinationContainerId, destinationSlot)
      const fits = occupant === null || (
        occupant.item === stack.item
        && occupant.count < maxStackCountForItem(occupant.item)
        && operations.sameMetadata(sourceMetadataKey, destinationMetadataKey)
      )
      if (!fits) continue
      const moved = operations.move({
        sourceContainerId,
        sourceSlot,
        destinationContainerId,
        destinationSlot,
        count: 1,
      })
      if (moved._tag !== 'Moved') continue

      operations.copyMetadata(sourceMetadataKey, destinationMetadataKey)
      const updatedSource = operations.snapshot(sourceContainerId)
      if (updatedSource?.slots[sourceSlot] === null) {
        operations.deleteMetadata(sourceMetadataKey)
      }
      operations.markSessionDirty()
      return true
    }
  }
  return false
}

export type HopperTransferOperations = {
  readonly isMultiplayer: () => boolean
  readonly resolveContainerId: (
    dimension: Dimension,
    position: RedstoneBlockPosition,
  ) => string | undefined
  readonly moveOneContainerItem: (
    sourceContainerId: string,
    destinationContainerId: string,
  ) => boolean
  /** Takes one dropped stack lying on the hopper; `true` when any of it went in. */
  readonly collectItemAbove: (
    dimension: Dimension,
    position: RedstoneBlockPosition,
    hopperId: string,
  ) => Effect.Effect<boolean>
}

const neighbourOf = (position: RedstoneBlockPosition, facing: PistonFacing): RedstoneBlockPosition => ({
  x: position.x + FACING_OFFSET[facing].x,
  y: position.y + FACING_OFFSET[facing].y,
  z: position.z + FACING_OFFSET[facing].z,
})

/** Pushes one item out and pulls one in, as one hopper cycle does; `true` when either moved. */
export const transferHopperItem = (
  dimension: Dimension,
  position: RedstoneBlockPosition,
  operations: HopperTransferOperations,
  facing: PistonFacing = 'down',
): Effect.Effect<boolean> => Effect.gen(function* () {
  if (operations.isMultiplayer()) return false

  const hopperId = operations.resolveContainerId(dimension, position)
  if (hopperId === undefined) return false

  const outputId = operations.resolveContainerId(dimension, neighbourOf(position, facing))
  const pushed = outputId !== undefined && operations.moveOneContainerItem(hopperId, outputId)

  const aboveId = operations.resolveContainerId(dimension, {
    x: position.x,
    y: position.y + 1,
    z: position.z,
  })
  const pulled = aboveId === undefined
    ? yield* operations.collectItemAbove(dimension, position, hopperId)
    : operations.moveOneContainerItem(aboveId, hopperId)
  return pushed || pulled
})

export const makeRedstoneContainerRuntime = (
  deps: RedstoneContainerRuntimeContext,
): RedstoneContainerRuntime => {
  const {
    dimensionContexts,
    world,
    leverStates,
    redstoneOutputs,
    pressurePlateOccupancy,
    poweredRails,
    isMultiplayer,
    currentDimension,
    setRedstoneDirty,
    markSessionDirty,
    fireDispenser,
    customNames,
    droppedItemMetadata,
    containerMetadataKey,
    copyItemMetadata,
    deleteItemMetadata,
    sameItemMetadata,
    droppedItemMetadataKey,
    containerMachineStatus,
    getGameplayTick,
    asBlockPosition,
    leverKeyOf,
  } = deps

  // Which way each hopper, dispenser and dropper pointed at the last sync: their events carry only a cell.
  const outputFacings = new Map<string, PistonFacing>()
  const runHopper = makeHopperCooldowns()
  const containerSnapshotOf = (containerId: string) => Effect.runSync(world.inventory.containerSnapshot(containerId))

  const syncedParts = new Map<Dimension, ReadonlyArray<SyncedPart>>()
  const installParts = (context: RedstoneDimensionChunkContext, parts: ReadonlyArray<SyncedPart>): Effect.Effect<void, InstallFailure> => {
    syncedParts.set(context.dimension, parts)
    return conductingRedstoneRuntime(deps.redstoneRuntime, context.chunkStore).syncSnapshot({
      dimension: Schema.decodeUnknownSync(DimensionIdSchema)(context.dimension),
      components: parts.map(({ component }) => component),
    })
  }

  const recordOutputs = (dimension: Dimension): Effect.Effect<void, ObserveFailure> => Effect.gen(function* () {
    const dimensionId = Schema.decodeUnknownSync(DimensionIdSchema)(dimension)
    for (const { component: { kind, position } } of syncedParts.get(dimension) ?? []) {
      if (!OUTPUT_KINDS.has(kind)) continue
      const level = yield* observeSignalLevel(deps.redstoneRuntime, dimensionId, position)
      const key = leverKeyOf({ dimension, position })
      if (Option.isSome(level)) redstoneOutputs.set(key, { dimension, position, level: level.value })
    }
  })

  const savedRedstoneOutputs: RedstoneContainerRuntime['savedRedstoneOutputs'] = Effect.gen(function* () {
    for (const dimension of syncedParts.keys()) yield* recordOutputs(dimension)
    return [...redstoneOutputs.values()]
  })

  const syncRedstoneSnapshot: RedstoneContainerRuntime['syncRedstoneSnapshot'] = (context) => Effect.gen(function* () {
    yield* recordOutputs(context.dimension)
    const residents = yield* snapshotResidentChunks(context.worldgenChunkStore)
    const parts: Array<SyncedPart> = []
    const addPart = (component: RedstoneComponentSnapshot): void => { parts.push({ component }) }
    const observedLevers = new Set<string>()
    const observedPlates = new Set<string>()
    const observedOutputs = new Set<string>()
    // mx-redstone reads this only for a part it has not seen: one from the save, or from a chunk that came back.
    const lastOutput = (position: BlockPosition): Pick<RedstoneComponentSnapshot, 'emits'> => {
      const key = leverKeyOf({ dimension: context.dimension, position })
      observedOutputs.add(key)
      const output = redstoneOutputs.get(key)
      return output === undefined ? {} : { emits: output.level }
    }
    const chunkAt = new Map(residents.map((chunk) => [`${chunk.coord.cx},${chunk.coord.cz}`, chunk]))
    const residentCell = ({ x, y, z }: RedstoneBlockPosition) => {
      const chunk = y < 0 || y >= 256 ? undefined : chunkAt.get(`${Math.floor(x / 16)},${Math.floor(z / 16)}`)
      const index = y + (z - Math.floor(z / 16) * 16) * 256 + (x - Math.floor(x / 16) * 16) * 4096
      return { block: chunk?.blocks[index] ?? 0, encodedState: chunk?.blockStates[index] ?? 0 }
    }
    for (const chunk of residents) {
      for (let lx = 0; lx < 16; lx += 1) {
        for (let lz = 0; lz < 16; lz += 1) {
          for (let y = 0; y < 256; y += 1) {
            const index = y + lz * 256 + lx * 4096
            const block = chunk.blocks[index]
            const kind = block === blockIdOf('redstone_wire')
              ? 'wire'
              : block === blockIdOf('redstone_torch')
                ? 'torch'
              : block === blockIdOf('redstone_wall_torch')
                ? 'wall-torch'
              : block === blockIdOf('lever')
                ? 'lever'
                : block === blockIdOf('stone_button')
                  ? 'button'
                  : block === blockIdOf('repeater')
                    ? 'repeater'
                : block === blockIdOf('redstone_lamp') || block === blockIdOf('redstone_lamp_lit')
                  ? 'lamp'
                  : block === blockIdOf('observer')
                    ? 'observer'
                    : block === blockIdOf('comparator')
                      ? 'comparator'
                      : block === blockIdOf('dispenser')
                        ? 'dispenser'
                        : block === blockIdOf('dropper')
                          ? 'dropper'
                        : block === blockIdOf('hopper')
                          ? 'hopper'
                          : block === blockIdOf('pressure_plate')
                            ? 'pressure-plate'
                  : block === blockIdOf('piston') || block === blockIdOf('sticky_piston')
                    ? 'piston'
                    : block === blockIdOf('powered_rail')
                      ? 'powered-rail'
                      : block === blockIdOf('door') || block === blockIdOf('door_open')
                        ? 'door'
                  : undefined
            if (kind === undefined) continue
            const position = asBlockPosition({ x: chunk.coord.cx * 16 + lx, y, z: chunk.coord.cz * 16 + lz })
            if (kind === 'lever') {
              const key = leverKeyOf({ dimension: context.dimension, position })
              observedLevers.add(key)
              addPart({ position, kind, active: leverStates.get(key)?.active ?? false })
            } else if (kind === 'torch') {
              // A floor torch is attached to the block below: that block inverts it and is the one face it never powers.
              addPart({ position, kind, invertedBy: asBlockPosition({ x: position.x, y: y - 1, z: position.z }), ...lastOutput(position) })
            } else if (kind === 'wall-torch') {
              // `facing` points away from the block the torch hangs on. The stored `lit` is not passed as
              // `active`: nothing writes it back, and an inactive torch never lights again.
              const facing = Schema.decodeUnknownSync(WallTorchFacingSchema)(
                Result.getOrThrow(decodeBlockState(blockIdOf('redstone_wall_torch'), chunk.blockStates[index])).facing,
              )
              addPart({
                position,
                kind: 'torch',
                invertedBy: pistonPositionAt(position, OPPOSITE_FACING[facing], pistonHeadOffset),
                ...lastOutput(position),
              })
            } else if (kind === 'piston') {
              const type = block === blockIdOf('sticky_piston') ? 'sticky_piston' : 'piston'
              const { facing } = stateOf(FacingStateSchema, type, chunk.blockStates[index])
              const head = residentCell(neighbourOf(position, facing))
              const extended = head.block === blockIdOf('piston_head')
                && stateOf(FacingStateSchema, 'piston_head', head.encodedState).facing === facing
              addPart({
                position,
                kind,
                pistonFacing: facing,
                pistonKind: type === 'sticky_piston' ? 'sticky' : 'normal',
                pistonState: extended ? 'extended' : 'retracted',
              })
            } else if (kind === 'repeater') {
              const { facing, delay } = stateOf(RepeaterStateSchema, 'repeater', chunk.blockStates[index])
              addPart({
                position,
                kind,
                inputFrom: asBlockPosition(neighbourOf(position, OPPOSITE_FACING[facing])),
                outputTo: asBlockPosition(neighbourOf(position, facing)),
                delayTicks: NonNegativeTickCount(delay),
                sideInputs: SIDE_FACINGS[facing].filter((side) => {
                  const beside = residentCell(neighbourOf(position, side))
                  const type = beside.block === blockIdOf('repeater')
                    ? 'repeater'
                    : beside.block === blockIdOf('comparator') ? 'comparator' : undefined
                  return type !== undefined
                    && stateOf(FacingStateSchema, type, beside.encodedState).facing === OPPOSITE_FACING[side]
                }).map((side) => asBlockPosition(neighbourOf(position, side))),
                ...lastOutput(position),
              })
            } else if (kind === 'comparator') {
              const { facing, mode } = stateOf(ComparatorStateSchema, 'comparator', chunk.blockStates[index])
              const inputFrom = asBlockPosition(neighbourOf(position, OPPOSITE_FACING[facing]))
              const read = Effect.map(world.inventory.containerSnapshot(containerIdAt(context.dimension, inputFrom)), containerSlotsOf)
              parts.push({
                component: {
                  position,
                  kind,
                  inputFrom,
                  outputTo: asBlockPosition(neighbourOf(position, facing)),
                  sideInputs: SIDE_FACINGS[facing].map((side) => asBlockPosition(neighbourOf(position, side))),
                  mode,
                  ...lastOutput(position),
                  ...(yield* read),
                },
                read,
              })
            } else if (kind === 'observer') {
              const { facing } = stateOf(FacingStateSchema, 'observer', chunk.blockStates[index])
              const watched = asBlockPosition(neighbourOf(position, facing))
              const read = observedBlockAt(context.chunkStore, watched)
              parts.push({
                component: { position, kind, outputTo: asBlockPosition(neighbourOf(position, OPPOSITE_FACING[facing])), ...(yield* read) },
                read,
              })
            } else if (kind === 'hopper' || kind === 'dispenser' || kind === 'dropper') {
              const { facing } = stateOf(FacingStateSchema, kind, chunk.blockStates[index])
              outputFacings.set(leverKeyOf({ dimension: context.dimension, position }), facing)
              addPart({ position, kind })
            } else if (kind === 'pressure-plate') {
              const key = leverKeyOf({ dimension: context.dimension, position })
              observedPlates.add(key)
              // Occupancy is set by the per-frame check below, keyed off the
              // player's AABB rather than recomputed from this scan's stale
              // pose — a resync can run mid-frame relative to movement, and
              // this map is the single source of truth for "who is on it".
              const occupied = pressurePlateOccupancy.get(key)?.occupied ?? false
              pressurePlateOccupancy.set(key, { dimension: context.dimension, position, occupied })
              addPart({ position, kind, active: occupied })
            } else if (kind === 'door') {
              const half = doorHalfOf(block, chunk.blockStates[index])
              const otherHalf = asBlockPosition(neighbourOf(position, half === 'lower' ? 'up' : 'down'))
              const other = residentCell(otherHalf)
              const otherHalfOfDoor = doorHalfOf(other.block, other.encodedState)
              addPart({
                position,
                kind,
                ...(otherHalfOfDoor === undefined || otherHalfOfDoor === half ? {} : { otherHalf }),
              })
            } else if (kind === 'powered-rail') {
              const key = leverKeyOf({ dimension: context.dimension, position })
              addPart({ position, kind, powered: poweredRails.has(key) })
            } else {
              addPart({ position, kind })
            }
          }
        }
      }
    }

    const isLoaded = ({ x, z }: RedstoneBlockPosition): boolean =>
      context.streamLoaded.has(chunkKeyOf(chunkCoord(ChunkAxis(Math.floor(x / 16)), ChunkAxis(Math.floor(z / 16)))))
    for (const [key, lever] of leverStates) {
      if (lever.dimension !== context.dimension) continue
      if (isLoaded(lever.position) && !observedLevers.has(key)) {
        leverStates.delete(key)
        markSessionDirty()
      }
    }
    for (const [key, output] of redstoneOutputs) {
      if (output.dimension !== context.dimension) continue
      if (isLoaded(output.position) && !observedOutputs.has(key)) redstoneOutputs.delete(key)
    }
    for (const [key, plate] of pressurePlateOccupancy) {
      if (plate.dimension !== context.dimension) continue
      // Unlike leverStates this cache is not persisted — it is a derived read of
      // "who is standing where" recomputed every time the plate is rescanned —
      // so dropping a stale entry is not a session-dirtying change.
      if (isLoaded(plate.position) && !observedPlates.has(key)) {
        pressurePlateOccupancy.delete(key)
      }
    }
    yield* installParts(context, parts)
    setRedstoneDirty(false)
  })

  const refreshWatchedParts: RedstoneContainerRuntime['refreshWatchedParts'] = (context) => Effect.gen(function* () {
    const parts = yield* rereadParts(syncedParts.get(context.dimension) ?? [])
    if (parts !== undefined) yield* installParts(context, parts)
  })

  const containerForStorageBlock = (
    dimension: Dimension,
    position: { readonly x: number; readonly y: number; readonly z: number },
  ): { readonly id: string; readonly kind: ContainerKind } | undefined => {
    const context = dimensionContexts.get(dimension)
    if (context === undefined) return undefined

    const reading = Effect.runSync(context.chunkStore.getBlock(asBlockPosition(position)))
    if (reading._tag !== 'Block') return undefined

    // Chunk storage only contains registered block IDs; preserve registry failures.
    const kind = containerKindForStorageBlock(Result.getOrThrow(blockTypeOfId(reading.block)))
    if (kind === undefined) {
      return undefined
    }

    const id = containerIdAt(dimension, position)
    const created = Effect.runSync(world.inventory.createContainer(id, kind))
    if (created._tag === 'Created') markSessionDirty()
    return created._tag === 'InvalidContainerId' ? undefined : { id, kind }
  }

  const containerIdForStorageBlock = (
    dimension: Dimension,
    position: { readonly x: number; readonly y: number; readonly z: number },
  ): string | undefined => containerForStorageBlock(dimension, position)?.id

  const moveOneContainerItem = (
    sourceContainerId: string,
    destinationContainerId: string,
  ): boolean => transferOneContainerItem(sourceContainerId, destinationContainerId, {
    snapshot: containerSnapshotOf,
    move: (input) => Effect.runSync(world.inventory.moveContainerItem(input)),
    metadataKey: containerMetadataKey,
    copyMetadata: copyItemMetadata,
    deleteMetadata: deleteItemMetadata,
    sameMetadata: sameItemMetadata,
    markSessionDirty,
  })

  const collectItemAbove: HopperTransferOperations['collectItemAbove'] = (dimension, position, hopperId) => Effect.gen(function* () {
    if (dimension !== currentDimension()) return false
    const container = containerSnapshotOf(hopperId)
    if (container === null || container === undefined) return false
    for (const entity of yield* world.entities.entities) {
      const { behaviour } = entity
      if (!isDroppedItemBehaviour(behaviour) || !isInHopperIntake(position, entity.feetPosition)) continue
      const dropKey = droppedItemMetadataKey(dimension, String(entity.id))
      const metadata = droppedItemMetadata.get(dropKey) ?? droppedItemMetadataFromBehaviour(behaviour)
      const taken = takeDropIntoSlots(
        container.slots, behaviour, metadata, (slot) => customNames.get(containerMetadataKey(hopperId, slot)),
      )
      if (taken.filled.length === 0) continue

      const storage = yield* world.inventory.containerStorageSnapshot
      yield* world.inventory.restoreContainerStorage({
        ...storage,
        containers: storage.containers.map((entry) => entry.id === hopperId ? { ...entry, slots: taken.slots } : entry),
      })
      for (const slot of taken.filled) {
        const key = containerMetadataKey(hopperId, slot)
        if (metadata.customName === undefined) deleteItemMetadata(key)
        else customNames.set(key, metadata.customName)
      }
      if (taken.remaining === 0) {
        yield* world.entities.despawn(entity.id)
        droppedItemMetadata.delete(dropKey)
      } else {
        yield* world.entities.sweep((candidate) => ({
          transition: candidate.id === entity.id
            ? changed({
                feetPosition: candidate.feetPosition,
                healthPoints: candidate.healthPoints,
                behaviour: { ...behaviour, count: StackCount(taken.remaining) },
              })
            : UNCHANGED,
          emit: undefined,
        }))
      }
      markSessionDirty()
      return true
    }
    return false
  }).pipe(Effect.orDie)

  const applyHopperTransfer = (
    dimension: Dimension,
    position: { readonly x: number; readonly y: number; readonly z: number },
    tick: HopperTick,
  ): Effect.Effect<void> => {
    const key = leverKeyOf({ dimension, position: asBlockPosition(position) })
    return runHopper(key, tick, transferHopperItem(dimension, position, {
      isMultiplayer,
      resolveContainerId: containerIdForStorageBlock,
      moveOneContainerItem,
      collectItemAbove,
    }, outputFacings.get(key)))
  }

  const observeHopper: RedstoneContainerRuntime['observeHopper'] = (dimension, position, powered) => {
    if (isMultiplayer()) return
    const hopperId = containerIdForStorageBlock(dimension, position)
    if (hopperId === undefined) return
    const facing = outputFacings.get(leverKeyOf({ dimension, position: asBlockPosition(position) })) ?? 'down'
    const target = containerForStorageBlock(dimension, neighbourOf(position, facing))?.kind ?? null
    containerMachineStatus.recordHopper(hopperId, { powered, target })
  }

  const applyItemDropperTrigger = (
    dimension: Dimension,
    position: { readonly x: number; readonly y: number; readonly z: number },
    kind: 'dispenser' | 'dropper',
  ) => Effect.gen(function* () {
    if (isMultiplayer()) return

    const context = dimensionContexts.get(dimension)
    if (context === undefined) return
    const reading = Effect.runSync(context.chunkStore.getBlock(asBlockPosition(position)))
    if (reading._tag !== 'Block' || Result.getOrThrow(blockTypeOfId(reading.block)) !== kind) return

    const containerId = containerIdForStorageBlock(dimension, position)
    if (containerId === undefined) return

    const container = Effect.runSync(world.inventory.containerSnapshot(containerId))
    if (container?.kind !== kind) return
    const slot = container?.slots.findIndex((stack) => stack !== null) ?? -1
    if (slot < 0) return

    const action = kind === 'dropper' ? 'EjectItem' : Result.getOrThrow(planDispenserAction(container, slot))._tag
    const metadataKey = containerMetadataKey(containerId, slot)
    const extraction = Effect.runSync(
      world.inventory.extractContainerItem({
        containerId,
        containerSlot: slot,
        count: 1,
      }),
    )
    if (extraction._tag !== 'Extracted') return
    if (kind === 'dispenser') containerMachineStatus.recordDispensed(containerId, extraction.stack.item)
    const extracted = { ...extraction, stack: withDroppedItemComponents(extraction.stack) }

    const facing = outputFacings.get(leverKeyOf({ dimension, position: asBlockPosition(position) })) ?? 'north'
    if (action === 'EjectItem') {
      const out = FACING_OFFSET[facing]
      const metadata = {
        customName: customNames.get(metadataKey),
        enchantedItem: enchantedItemOf(extraction.stack, extraction.stack.durability),
      }
      const spawned = yield* spawnDroppedItems(world.entities, [
          {
            ...extracted.stack,
            ...(metadata.customName === undefined ? {} : { customName: metadata.customName }),
            at: worldPosition(
              PositionAxis(position.x + 0.5 + out.x * DROP_DISTANCE),
              PositionAxis(position.y + 0.5 + out.y * DROP_DISTANCE),
              PositionAxis(position.z + 0.5 + out.z * DROP_DISTANCE),
            ),
            ...(metadata.customName === undefined &&
            metadata.enchantedItem === undefined
              ? {}
              : { eligibleFromFrame: getGameplayTick() + 1 }),
          },
        ])
      const entity = spawned[0]
      if (entity !== undefined) {
        const itemMetadataKey = droppedItemMetadataKey(dimension, String(entity.id))
        droppedItemMetadata.set(itemMetadataKey, {
          ...(metadata.customName === undefined ? {} : { customName: metadata.customName }),
          ...(metadata.enchantedItem === undefined
            ? {}
            : { enchantedItem: metadata.enchantedItem }),
        })
      }
    } else {
      yield* fireDispenser(action, dimension, position, facing)
    }

    const updated = Effect.runSync(world.inventory.containerSnapshot(containerId))
    if (updated?.slots[slot] === null) deleteItemMetadata(metadataKey)
    markSessionDirty()
  })

  const applyDispenserTrigger = (
    dimension: Dimension,
    position: { readonly x: number; readonly y: number; readonly z: number },
  ) => applyItemDropperTrigger(dimension, position, 'dispenser')

  const applyDropperTrigger = (
    dimension: Dimension,
    position: { readonly x: number; readonly y: number; readonly z: number },
  ) => applyItemDropperTrigger(dimension, position, 'dropper')

  const applyPoweredPistonTransition = (transition: PoweredPistonTransition): void => {
    const context = dimensionContexts.get(transition.dimension)
    if (context === undefined) return
    const outcome = planPistonTransition(
      transition,
      {
        read: (position) => {
          if (position.y < 0 || position.y >= 256) return { kind: 'out-of-world' }
          const reading = Effect.runSync(context.chunkStore.getBlock(asBlockPosition(position)))
          if (reading._tag !== 'Block') return { kind: 'missing' }
          return reading.block === blockIdOf('air')
            ? { kind: 'empty' }
            : { kind: 'block', block: String(reading.block) }
        },
      },
      {
        // Keep container blocks in place; Java Edition drops pushed shulker boxes as items.
        pistonImmovable: (block) => {
          const id = BlockId(Number(block))
          return Result.map(capabilityOfBlockId(id, 'pistonImmovable'), (immovable) => immovable
            || containerKindForStorageBlock(Result.getOrThrow(blockTypeOfId(id))) !== undefined)
        },
      },
    )
    if (outcome.kind === 'noop' || outcome.kind === 'refused') return

    // Blocks move with their state, and the head points the way the piston does.
    const writeBlocks: RedstoneContainerRuntimeContext['writeBlocks'] = (worldDimension, edits) => Effect.gen(function* () {
      if (outcome.kind === 'failed') return yield* Effect.die(outcome.failure)
      const { plan } = outcome
      const cellOf = ({ x, y, z }: RedstoneBlockPosition) => `${x},${y},${z}`
      const states = new Map<string, WorldWriteBlockEdit['state']>()
      for (const move of plan.moves) {
        const source = yield* context.chunkStore.getBlockWithState(asBlockPosition(move.from)).pipe(Effect.orDie)
        if (source._tag === 'Block') states.set(cellOf(move.to), source.state)
      }
      if (plan.toState === 'extended') {
        const base = yield* context.chunkStore.getBlock(asBlockPosition(plan.piston)).pipe(Effect.orDie)
        const type = base._tag === 'Block' && base.block === blockIdOf('sticky_piston') ? 'sticky' : 'normal'
        states.set(cellOf(pistonPositionAt(plan.piston, plan.facing, pistonHeadOffset)), { facing: plan.facing, short: false, type })
      }
      yield* deps.writeBlocks(worldDimension, edits.map((edit) => {
        const state = states.get(cellOf(edit.position))
        return state === undefined ? edit : { ...edit, state }
      }))
    })
    Effect.runSync(Effect.gen(function* () {
      // BlockId validates each lookup input; only a broken built-in registry can fail here.
      if (outcome.kind === 'failed') return yield* Effect.die(outcome.failure)
      yield* applyPistonPlan(outcome.plan, {
        commit: (plan: PistonMovementPlan) => Effect.gen(function* () {
          for (const move of plan.moves) {
            const source = yield* context.chunkStore.getBlock(asBlockPosition(move.from))
            if (source._tag !== 'Block' || source.block !== BlockId(Number(move.block))) {
              return yield* Effect.die(new Error('piston source changed before commit'))
            }
          }
          const edits = new Map<string, WorldWriteBlockEdit>()
          const setBlock = (position: RedstoneBlockPosition, block: BlockId): void => {
            edits.set(`${position.x},${position.y},${position.z}`, {
              position: asBlockPosition(position),
              block,
            })
          }
          const head = pistonPositionAt(plan.piston, plan.facing, pistonHeadOffset)
          // Preserve sequential writes when a move source overlaps another destination or the head.
          if (plan.toState === 'retracted') setBlock(head, blockIdOf('air'))
          for (const move of plan.moves) {
            setBlock(move.to, BlockId(Number(move.block)))
            setBlock(move.from, blockIdOf('air'))
          }
          if (plan.toState === 'extended') setBlock(head, blockIdOf('piston_head'))
          yield* writeBlocks(context.dimension, [...edits.values()])
        }),
      })
    }))
    markSessionDirty()
    setRedstoneDirty(true)
  }

  return {
    syncRedstoneSnapshot,
    savedRedstoneOutputs,
    refreshWatchedParts,
    containerIdForStorageBlock,
    applyHopperTransfer,
    observeHopper,
    applyDispenserTrigger,
    applyDropperTrigger,
    applyPoweredPistonTransition,
  }
}

export const makeHostRedstoneContainerRuntime = (
  deps: Omit<RedstoneContainerRuntimeContext, 'markSessionDirty'>,
  getMarkSessionDirty: () => () => void,
): RedstoneContainerRuntime => makeRedstoneContainerRuntime({
  ...deps,
  markSessionDirty: () => getMarkSessionDirty()(),
})
