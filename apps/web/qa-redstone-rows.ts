import {
  BlockAxis,
  blockIdOf,
  blockPosition,
  blockTypeOfId,
  type BlockId,
  type BlockPosition,
  type BlockType,
  type Dimension,
  type ItemType,
} from '@nerima-games/mc-kernel'
import {
  containerCapacity,
  containerIdAt,
  itemStack,
  TNT_REPLICATED_OWNER_ID,
  TntServiceSnapshotSchema,
  type WorldCommitCoordinatorApi,
} from '@nerima-games/mc-sim'
import type { ChunkStoreApi } from '@nerima-games/mc-worldgen'
import { Effect, Option, Result } from 'effect'
import type { HostRedstoneState, RedstoneTransitionRecord } from './entrypoints/host-redstone'
import type { OwnerBackedWorld } from './owner-backed-services'
import type { ProjectileRuntimeState } from './projectile-runtime'
import {
  REDSTONE_ROW_FLOOR,
  REDSTONE_ROW_STAGE_NAMES,
  REDSTONE_ROW_STAGES,
  type RedstoneRowStage,
  type RedstoneRowStageName,
} from './qa-redstone-row-stages'

const CHEST_ITEM = 'dirt'
const STACK_SIZE = 64

type Cell = RedstoneRowStage['watch'][string]
const at = ([x, y, z]: Cell): BlockPosition => blockPosition(BlockAxis(x), BlockAxis(y), BlockAxis(z))
const blockNamed = (type: BlockType): BlockId => Option.getOrThrow(blockIdOf(type))

export type RedstoneRowSnapshot = {
  readonly simulationElapsedSecs: number
  readonly cells: Readonly<Record<string, { readonly block: string | null; readonly state: Readonly<Record<string, unknown>> }>>
  /** On and off changes of each watched lamp or powered rail since the stage was built. */
  readonly transitions: Readonly<Record<string, ReadonlyArray<{ readonly on: boolean; readonly atSecs: number }>>>
  readonly containers: Readonly<Record<string, ReadonlyArray<{ readonly item: string; readonly count: number }>>>
  readonly arrowsLaunched: number
  readonly litTnt: ReadonlyArray<{ readonly x: number; readonly y: number; readonly z: number }>
  readonly droppedItems: ReadonlyArray<string>
}

/** Every operation reads or writes the world, so each one is an Effect the caller runs at the frame boundary. */
export type QaRedstoneRows = {
  readonly seed: (stageIndex: number) => Effect.Effect<RedstoneRowSnapshot, unknown>
  readonly snapshot: Effect.Effect<RedstoneRowSnapshot, unknown>
  /** `2 * lever + 1` turns that lever of the stage on, `2 * lever` turns it off. */
  readonly setLever: (input: number) => Effect.Effect<RedstoneRowSnapshot, unknown>
  /** Puts this many items in the stage's chest, without asking for a circuit sync. */
  readonly setChestItems: (count: number) => Effect.Effect<RedstoneRowSnapshot, unknown>
  /** Changes what every observer of the stage watches, without asking for a circuit sync. */
  readonly changeWatchedBlocks: Effect.Effect<RedstoneRowSnapshot, unknown>
}

export const makeQaRedstoneRows = (context: {
  readonly chunkStore: Pick<ChunkStoreApi, 'getBlockWithState' | 'setBlock'>
  readonly world: Pick<OwnerBackedWorld, 'inventory' | 'entities'>
  readonly coordinator: Pick<WorldCommitCoordinatorApi, 'snapshot'>
  readonly redstone: Pick<HostRedstoneState, 'leverStates'> & {
    readonly transitionLog: {
      readonly get: (key: string) => ReadonlyArray<RedstoneTransitionRecord> | undefined
      readonly clear: () => void
    }
  }
  readonly leverKeyOf: typeof import('./entrypoints/host-redstone').leverKeyOf
  readonly dimension: Effect.Effect<Dimension, unknown>
  readonly projectiles: () => ProjectileRuntimeState
  readonly simulationElapsedSecs: () => number
  readonly enterStage: Effect.Effect<void, unknown>
  readonly setRedstoneDirty: (dirty: boolean) => void
}): QaRedstoneRows => {
  let stage: RedstoneRowStage = REDSTONE_ROW_STAGES.repeater

  const fill = (cell: Cell, kind: 'chest' | 'hopper' | 'dispenser', stacks: ReadonlyArray<readonly [ItemType, number]>) =>
    Effect.gen(function* () {
      const id = containerIdAt(yield* context.dimension, at(cell))
      yield* context.world.inventory.createContainer(id, kind)
      const stored = yield* context.world.inventory.containerStorageSnapshot
      const slots = Array.from({ length: containerCapacity(kind) }, (_, index) => {
        const stack = stacks[index]
        return stack === undefined ? null : { ...Result.getOrThrow(itemStack(stack[0], stack[1])), durability: null }
      })
      yield* context.world.inventory.restoreContainerStorage({
        ...stored,
        containers: stored.containers.map((container) => container.id === id ? { ...container, slots } : container),
      })
    })

  const turnLever = (cell: Cell, active: boolean) => Effect.map(context.dimension, (dimension) => {
    const lever = { dimension, position: at(cell) }
    context.redstone.leverStates.set(context.leverKeyOf(lever), { ...lever, active })
    context.setRedstoneDirty(true)
  })

  const snapshot = Effect.gen(function* () {
    const dimension = yield* context.dimension
    const cells: Record<string, RedstoneRowSnapshot['cells'][string]> = {}
    const transitions: Record<string, RedstoneRowSnapshot['transitions'][string]> = {}
    for (const [name, cell] of Object.entries(stage.watch)) {
      const reading = yield* context.chunkStore.getBlockWithState(at(cell))
      cells[name] = reading._tag === 'Block'
        ? { block: (yield* Effect.fromResult(blockTypeOfId(reading.block))) ?? null, state: { ...reading.state } }
        : { block: null, state: {} }
      transitions[name] = (context.redstone.transitionLog.get(context.leverKeyOf({ dimension, position: at(cell) })) ?? [])
        .map(({ lit, atSecs }) => ({ on: lit, atSecs }))
    }
    const containers: Record<string, RedstoneRowSnapshot['containers'][string]> = {}
    for (const [name, { cell }] of Object.entries(stage.containers ?? {})) {
      const container = yield* context.world.inventory.containerSnapshot(containerIdAt(dimension, at(cell)))
      containers[name] = (container?.slots ?? []).flatMap((slot) => slot === null ? [] : [{ item: slot.item, count: slot.count }])
    }
    const tnt = yield* context.coordinator.snapshot(TNT_REPLICATED_OWNER_ID, TntServiceSnapshotSchema)
    const { entities } = yield* context.world.entities.snapshot
    return {
      simulationElapsedSecs: context.simulationElapsedSecs(),
      cells,
      transitions,
      containers,
      arrowsLaunched: context.projectiles().nextId,
      litTnt: tnt.state.tnts.map(({ center }) => ({ x: center.x, y: center.y, z: center.z })),
      droppedItems: entities.flatMap(({ behaviour }) => behaviour?._tag === 'DroppedItem' ? [behaviour.item] : []),
    }
  })

  return {
    snapshot,
    seed: (stageIndex) => Effect.gen(function* () {
      const name: RedstoneRowStageName | undefined = REDSTONE_ROW_STAGE_NAMES[stageIndex]
      if (name === undefined) return yield* Effect.fail(`unknown redstone stage ${String(stageIndex)}`)
      yield* context.enterStage
      yield* context.chunkStore.setBlock(at(REDSTONE_ROW_FLOOR), blockNamed('stone'))
      for (const { blocks } of Object.values(REDSTONE_ROW_STAGES)) {
        for (const [cell] of blocks) yield* context.chunkStore.setBlock(at(cell), blockNamed('air'))
      }
      stage = REDSTONE_ROW_STAGES[name]
      for (const [cell, type, state] of stage.blocks) yield* context.chunkStore.setBlock(at(cell), blockNamed(type), state)
      for (const lever of stage.levers ?? []) yield* turnLever(lever, false)
      if (name === 'hopper') yield* fill([8, 123, 6], 'chest', Array.from({ length: 4 }, () => [CHEST_ITEM, STACK_SIZE] as const))
      if (name === 'dispenser') yield* fill([8, 122, 6], 'dispenser', [['arrow', 1], ['dirt', 1], ['tnt', 1]])
      context.redstone.transitionLog.clear()
      context.setRedstoneDirty(true)
      return yield* snapshot
    }),
    setLever: (input) => Effect.gen(function* () {
      const lever = stage.levers?.[Math.floor(input / 2)]
      if (lever === undefined) return yield* Effect.fail(`the stage has no lever for ${String(input)}`)
      yield* turnLever(lever, input % 2 === 1)
      return yield* snapshot
    }),
    setChestItems: (count) => Effect.gen(function* () {
      const chest = stage.containers?.['chest']
      if (chest === undefined) return yield* Effect.fail('the stage has no chest')
      const rest = count % STACK_SIZE
      yield* fill(chest.cell, chest.kind, [
        ...Array.from({ length: Math.floor(count / STACK_SIZE) }, () => [CHEST_ITEM, STACK_SIZE] as const),
        ...(rest === 0 ? [] : [[CHEST_ITEM, rest] as const]),
      ])
      return yield* snapshot
    }),
    changeWatchedBlocks: Effect.gen(function* () {
      for (const [name, cell] of Object.entries(stage.watch)) {
        if (name.endsWith('Watched')) yield* context.chunkStore.setBlock(at(cell), blockNamed('dirt'))
      }
      return yield* snapshot
    }),
  }
}
