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
  readonly dimension: () => Dimension
  readonly projectiles: () => ProjectileRuntimeState
  readonly simulationElapsedSecs: () => number
  readonly enterStage: () => void
  readonly setRedstoneDirty: (dirty: boolean) => void
}) => {
  let stage: RedstoneRowStage = REDSTONE_ROW_STAGES.repeater

  const fill = (cell: Cell, kind: 'chest' | 'hopper' | 'dispenser', stacks: ReadonlyArray<readonly [ItemType, number]>): void => {
    const id = containerIdAt(context.dimension(), at(cell))
    Effect.runSync(context.world.inventory.createContainer(id, kind))
    const snapshot = Effect.runSync(context.world.inventory.containerStorageSnapshot)
    const slots = Array.from({ length: containerCapacity(kind) }, (_, index) => {
      const stack = stacks[index]
      return stack === undefined ? null : { ...Result.getOrThrow(itemStack(stack[0], stack[1])), durability: null }
    })
    Effect.runSync(context.world.inventory.restoreContainerStorage({
      ...snapshot,
      containers: snapshot.containers.map((container) => container.id === id ? { ...container, slots } : container),
    }))
  }

  const setLever = (cell: Cell, active: boolean): void => {
    const lever = { dimension: context.dimension(), position: at(cell) }
    context.redstone.leverStates.set(context.leverKeyOf(lever), { ...lever, active })
    context.setRedstoneDirty(true)
  }

  const snapshot = (): RedstoneRowSnapshot => {
    const { nextId } = context.projectiles()
    const cells = Object.entries(stage.watch)
    return {
      simulationElapsedSecs: context.simulationElapsedSecs(),
      cells: Object.fromEntries(cells.map(([name, cell]) => {
        const reading = Effect.runSync(context.chunkStore.getBlockWithState(at(cell)))
        return [name, reading._tag === 'Block'
          ? { block: Result.getOrThrow(blockTypeOfId(reading.block)), state: { ...reading.state } }
          : { block: null, state: {} }]
      })),
      transitions: Object.fromEntries(cells.map(([name, cell]) => [
        name,
        (context.redstone.transitionLog.get(context.leverKeyOf({ dimension: context.dimension(), position: at(cell) })) ?? [])
          .map(({ lit, atSecs }) => ({ on: lit, atSecs })),
      ])),
      containers: Object.fromEntries(Object.entries(stage.containers ?? {}).map(([name, { cell }]) => [
        name,
        (Effect.runSync(context.world.inventory.containerSnapshot(containerIdAt(context.dimension(), at(cell))))?.slots ?? [])
          .flatMap((slot) => slot === null ? [] : [{ item: slot.item, count: slot.count }]),
      ])),
      arrowsLaunched: nextId,
      litTnt: Effect.runSync(context.coordinator.snapshot(TNT_REPLICATED_OWNER_ID, TntServiceSnapshotSchema)).state.tnts
        .map(({ center }) => ({ x: center.x, y: center.y, z: center.z })),
      droppedItems: Effect.runSync(context.world.entities.snapshot).entities
        .flatMap(({ behaviour }) => behaviour?._tag === 'DroppedItem' ? [behaviour.item] : []),
    }
  }

  const seed = (stageIndex: number): RedstoneRowSnapshot => {
    const name: RedstoneRowStageName | undefined = REDSTONE_ROW_STAGE_NAMES[stageIndex]
    if (name === undefined) throw new Error(`unknown redstone stage ${String(stageIndex)}`)
    context.enterStage()
    Effect.runSync(context.chunkStore.setBlock(at(REDSTONE_ROW_FLOOR), blockNamed('stone')))
    for (const { blocks } of Object.values<RedstoneRowStage>(REDSTONE_ROW_STAGES)) {
      for (const [cell] of blocks) Effect.runSync(context.chunkStore.setBlock(at(cell), blockNamed('air')))
    }
    stage = REDSTONE_ROW_STAGES[name]
    for (const [cell, type, state] of stage.blocks) {
      Effect.runSync(context.chunkStore.setBlock(at(cell), blockNamed(type), state))
    }
    for (const lever of stage.levers ?? []) setLever(lever, false)
    if (name === 'hopper') fill([8, 123, 6], 'chest', Array.from({ length: 4 }, () => [CHEST_ITEM, STACK_SIZE] as const))
    if (name === 'dispenser') fill([8, 122, 6], 'dispenser', [['arrow', 1], ['dirt', 1], ['tnt', 1]])
    context.redstone.transitionLog.clear()
    context.setRedstoneDirty(true)
    return snapshot()
  }

  return {
    seed,
    snapshot,
    /** `2 * lever + 1` turns that lever of the stage on, `2 * lever` turns it off. */
    setLever: (input: number): RedstoneRowSnapshot => {
      const lever = stage.levers?.[Math.floor(input / 2)]
      if (lever === undefined) throw new Error(`the stage has no lever for ${String(input)}`)
      setLever(lever, input % 2 === 1)
      return snapshot()
    },
    /** Puts this many items in the stage's chest, without asking for a circuit sync. */
    setChestItems: (count: number): RedstoneRowSnapshot => {
      const chest = stage.containers?.['chest']
      if (chest === undefined) throw new Error('the stage has no chest')
      const full = Math.floor(count / STACK_SIZE)
      const rest = count % STACK_SIZE
      fill(chest.cell, chest.kind, [
        ...Array.from({ length: full }, () => [CHEST_ITEM, STACK_SIZE] as const),
        ...(rest === 0 ? [] : [[CHEST_ITEM, rest] as const]),
      ])
      return snapshot()
    },
    /** Changes what every observer of the stage watches, without asking for a circuit sync. */
    changeWatchedBlocks: (): RedstoneRowSnapshot => {
      for (const [name, cell] of Object.entries(stage.watch)) {
        if (name.endsWith('Watched')) Effect.runSync(context.chunkStore.setBlock(at(cell), blockNamed('dirt')))
      }
      return snapshot()
    },
  }
}
