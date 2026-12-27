import { afterEach, describe, expect, it, vi } from 'vitest'
import { Effect, Option, Result, Schema } from 'effect'
import {
  BlockAxis,
  blockIdOf,
  blockPosition,
  blockTypeOfId,
  chunkCoordOfBlock,
  defaultBlockState,
  encodeBlockState,
  WorldRevisionSchema,
  type BlockPosition,
  type BlockType,
} from '@nerima-games/mc-kernel'
import { EntitySerial } from '@nerima-games/mc-sim'
import { generatedChunkSource, NoiseSeed, type ChunkWithBlockStates, type Dimension } from '@nerima-games/mc-worldgen'
import { makeGeneratedWorld, type MobBehaviour } from '@nerima-games/mx-gameplay'
import { PlayerId, WorldId, type NetworkMessage } from '@nerima-games/mx-multiplayer'

import { createDroppedItemLifetimeTracker } from '../apps/web/dropped-item-lifetime'
import { locateNewWorldSpawn } from '../apps/web/entrypoints/host-world'
import { initializeSessionWorld } from '../apps/web/session-world'
import { makeMultiplayerClientHarness } from './helpers/multiplayer-client-harness'

const SEED = 8675309
const idOf = (type: BlockType) => Option.getOrThrow(blockIdOf(type))
const defaultStateOf = (type: BlockType) =>
  Result.getOrThrow(encodeBlockState(idOf(type), Result.getOrThrow(defaultBlockState(idOf(type)))))
const cellAt = (x: number, y: number, z: number): BlockPosition => blockPosition(BlockAxis(x), BlockAxis(y), BlockAxis(z))

// Far from the spawn chunk, which the world loads by itself, and on the negative side of an axis.
const cell = cellAt(-100, 200, 37)
const coord = chunkCoordOfBlock(cell)
const peer = PlayerId.make('peer')
const overworld = WorldId.make('overworld')

const place = (at: BlockPosition, block: BlockType, world = overworld): NetworkMessage =>
  ({ _tag: 'BlockPlace', player: peer, world, at, block, state: defaultStateOf(block) })
const remove = (at: BlockPosition): NetworkMessage => ({ _tag: 'BlockBreak', player: peer, world: overworld, at })

const joinedWorld = async (saved: ReadonlyArray<{ dimension: Dimension; chunk: ChunkWithBlockStates }> = []) => {
  const session = Result.getOrThrow(await initializeSessionWorld({
    loadedSession: Option.some({ state: { seed: SEED, entities: {} } }) as unknown as Parameters<typeof initializeSessionWorld>[0]['loadedSession'],
    initialDimension: 'overworld',
    worldSeed: SEED,
    serverSeed: SEED,
    loadSavedChunks: async (_session, accept) => { for (const chunk of saved) accept(chunk) },
    locateNewWorldSpawn,
    makeWorld: async () => ({}),
    restoreEntities: () => {},
    snapshotEntities: () => ({ entities: [], nextSerial: EntitySerial(0) }),
    droppedItemLifetime: createDroppedItemLifetimeTracker(),
    droppedItemMetadata: new Map(),
    droppedItemMetadataKey: (dimension, entityId) => `${dimension}:${entityId}`,
    droppedItemMetadataFromBehaviour: () => ({}),
  }))
  const worldOf = (dimension: Dimension) => Effect.runPromise(makeGeneratedWorld<MobBehaviour>({
    seed: SEED, dimension, chunkSource: session.chunkSourceFor(dimension), spawnX: 0.5, spawnZ: 0.5,
  }))
  const worlds = { overworld: await worldOf('overworld'), nether: await worldOf('nether') }
  const harness = await makeMultiplayerClientHarness()
  Object.assign(harness.context.services, {
    getOrCreateDimensionChunkContext: (dimension: 'overworld' | 'nether') => ({ dimension, chunkStore: worlds[dimension].chunkStore }),
    rememberServerBlock: session.serverBlocks.record,
  })
  const store = worlds.overworld.worldgenChunkStore
  const blockAt = (at: BlockPosition) => {
    const reading = Effect.runSync(store.getBlock(at))
    return reading._tag === 'Block' ? Result.getOrThrow(blockTypeOfId(reading.block)) : reading._tag
  }
  return {
    session,
    store,
    deliver: harness.deliver,
    rejection: () => harness.context.state.multiplayerRejection,
    load: () => Effect.runPromise(store.load(coord)),
    unload: () => Effect.runPromise(store.unload(coord)),
    blockAt,
  }
}

/** The generated chunk of `cell` with `block` there, as an earlier session saved it. */
const savedChunkWith = async (block: BlockType): Promise<ChunkWithBlockStates> => {
  const world = await Effect.runPromise(makeGeneratedWorld<MobBehaviour>({
    seed: SEED, dimension: 'overworld', chunkSource: generatedChunkSource(NoiseSeed(SEED)), spawnX: 0.5, spawnZ: 0.5,
  }))
  await Effect.runPromise(world.worldgenChunkStore.load(coord))
  await Effect.runPromise(world.worldgenChunkStore.setBlock(cell, idOf(block)))
  const snapshot = await Effect.runPromise(world.worldgenChunkStore.snapshot(coord))
  if (snapshot === undefined) throw new Error('the saved chunk was not resident')
  return snapshot
}

describe('server blocks in unloaded chunks', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('shows a block placed before its chunk loaded, and still after the chunk is loaded again', async () => {
    const world = await joinedWorld()
    world.deliver(place(cell, 'stone'))
    expect(world.blockAt(cell)).toBe('ChunkNotLoaded')

    await world.load()
    expect(world.blockAt(cell)).toBe('stone')
    await world.unload()
    await world.load()
    expect(world.blockAt(cell)).toBe('stone')
    expect(world.rejection()).toBe('')
  })

  it('keeps the last of several edits to one cell', async () => {
    const world = await joinedWorld([{ dimension: 'overworld', chunk: await savedChunkWith('cobblestone') }])
    world.deliver(place(cell, 'stone'))
    world.deliver(remove(cell))
    await world.load()
    expect(world.blockAt(cell)).toBe('air')
  })

  it('shows an edit that arrived while the chunk was loaded after the chunk is loaded again', async () => {
    const world = await joinedWorld()
    await world.load()
    world.deliver(place(cell, 'stone'))
    expect(world.blockAt(cell)).toBe('stone')
    await world.unload()
    await world.load()
    expect(world.blockAt(cell)).toBe('stone')
  })

  it.each([
    { name: 'a world snapshot', message: {
      _tag: 'WorldSnapshot', revision: 1, seed: SEED, world: overworld, levers: [], players: [], poweredRails: [],
      blocks: [{ at: cell, block: 'bed', world: overworld }],
    } },
    { name: 'a replicated snapshot', message: {
      _tag: 'ReplicatedWorldSnapshot', world: overworld, revision: Schema.decodeUnknownSync(WorldRevisionSchema)(1), owners: [],
      blocks: [{ dimension: 'overworld', position: cell, reading: { _tag: 'Block', block: idOf('bed') }, state: defaultStateOf('bed') }],
    } },
    { name: 'a replicated delta', message: {
      _tag: 'ReplicatedWorldDelta', world: overworld, revision: Schema.decodeUnknownSync(WorldRevisionSchema)(1), changes: [],
      blockChanges: [{
        dimension: 'overworld', position: cell,
        before: idOf('air'), beforeState: defaultStateOf('air'), after: idOf('bed'), afterState: defaultStateOf('bed'),
      }],
    } },
  ] satisfies ReadonlyArray<{ name: string; message: NetworkMessage }>)('shows a far bed from $name', async ({ name, message }) => {
    const world = await joinedWorld()
    if (name === 'a replicated delta') {
      // A delta applies only on top of a snapshot.
      world.deliver({
        _tag: 'ReplicatedWorldSnapshot', world: overworld, revision: Schema.decodeUnknownSync(WorldRevisionSchema)(0), owners: [], blocks: [],
      })
    }
    world.deliver(message)
    await world.load()
    expect(world.blockAt(cell)).toBe('bed')
  })

  it('prefers the server block to the saved one, and leaves the saved chunk as it was', async () => {
    const saved = await savedChunkWith('cobblestone')
    const world = await joinedWorld([{ dimension: 'overworld', chunk: saved }])
    world.deliver(place(cell, 'bed'))
    await world.load()
    expect(world.blockAt(cell)).toBe('bed')

    const loaded = await Effect.runPromise(world.store.snapshot(coord))
    const differing = saved.blocks.reduce<Array<number>>((found, block, index) =>
      loaded?.blocks[index] === block && loaded.blockStates[index] === saved.blockStates[index] ? found : [...found, index], [])
    expect(differing).toHaveLength(1)
    expect(loaded?.blockStates[differing[0] ?? -1]).toBe(defaultStateOf('bed'))
    expect(world.session.archive.restore('overworld', coord)).toEqual(saved)
    expect(world.session.archive.capture().map(({ unsaved }) => unsaved)).toEqual([false])
  })

  it('does not show a nether edit in the overworld', async () => {
    const world = await joinedWorld()
    world.deliver(place(cell, 'stone', WorldId.make('nether')))
    await world.load()
    expect(world.blockAt(cell)).toBe('air')
  })

  it('ignores an edit above or below the world', async () => {
    const world = await joinedWorld()
    const generated = await Effect.runPromise(generatedChunkSource(NoiseSeed(SEED))(coord))
    for (const y of [-1, 256]) world.deliver(place(cellAt(cell.x, y, cell.z), 'stone'))
    expect((await world.load()).blocks).toEqual(generated.blocks)
  })

  it('keeps the generation markers of a chunk it overlays', async () => {
    const world = await joinedWorld()
    const generated = await Effect.runPromise(generatedChunkSource(NoiseSeed(SEED))(coord))
    world.deliver(place(cell, 'stone'))
    const { blocks: _generatedBlocks, ...unchanged } = generated
    const { blocks: _blocks, ...overlaid } = await Effect.runPromise(world.session.chunkSourceFor('overworld')(coord))
    expect(overlaid).toEqual(unchanged)
  })
})
