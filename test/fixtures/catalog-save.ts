import { StoragePort, SaveKey, type SaveEnvelope, type StorageService } from '@nerima-games/mc-save'
import {
  INVENTORY_SLOT_COUNT,
  durabilityForItem,
  equipmentItem,
  itemStack,
  storageFromInventory,
  type Durability,
  type EquipmentSlot,
} from '@nerima-games/mc-sim'
import {
  BlockId,
  ChunkAxis,
  EnchantmentLevel,
  blockIdOf,
  blockTypeOfId,
  chunkCoord,
  decodeBlockState,
  encodeBlockState,
  type BlockStateValues,
  type BlockType,
  type ItemType,
} from '@nerima-games/mc-kernel'
import {
  NoiseSeed,
  blockIndex,
  type ChunkWithBlockStates,
  type Dimension,
} from '@nerima-games/mc-worldgen'
import { encodeEnchantedItem, type EnchantmentId } from '@nerima-games/mx-gameplay'
import { Effect, Layer, Option, Result } from 'effect'

import {
  loadSession,
  makeSessionChunkSource,
  openSession,
  saveSession,
  type DimensionChunk,
  type SessionHead,
  type SessionState,
} from '../../apps/web/session-persistence'
import { makeSessionTerrainSources } from '../../apps/web/session-restoration'
import { loadPlayerSettings, savePlayerSettings, type PlayerSettingsV1 } from '../../apps/web/settings'
import { defaultStateCode, type FixtureFile } from './build'

export type SlotSpec = {
  readonly item: ItemType
  readonly count?: number
  readonly enchantments?: Partial<Record<EnchantmentId, number>>
}

export type BlockAt = { readonly x: number; readonly y: number; readonly z: number }

export type SceneBlock = {
  readonly dimension: Dimension
  readonly at: BlockAt
  readonly block: BlockType
  /** The kernel's state values for `block`; its default state when absent. */
  readonly state?: BlockStateValues
}

/** What a case changes in a fixture world. An absent member keeps what the fixture holds. */
export type Scene = {
  readonly state?: Partial<SessionState>
  /** The first inventory slots, `undefined` for an empty one; the rest of the inventory is emptied. */
  readonly slots?: ReadonlyArray<SlotSpec | undefined>
  /** What the player wears, at full durability. Needs `slots`; a slot left out is empty. */
  readonly equipment?: Partial<Record<EquipmentSlot, SlotSpec>>
  readonly difficulty?: SessionHead['metadata']['difficulty']
  readonly mode?: SessionHead['metadata']['mode']
  readonly blocks?: ReadonlyArray<SceneBlock>
  readonly settings?: Partial<PlayerSettingsV1>
}

export type CatalogRecord = { readonly key: string; readonly seq: number; readonly envelope: SaveEnvelope }

export const CATALOG_SESSION_ID = 'catalog'

export const memoryStorage = (entries: Map<string, SaveEnvelope>): StorageService => ({
  get: (key) => Effect.succeed(Option.fromNullishOr(entries.get(key))),
  put: (key, envelope) => Effect.sync(() => { entries.set(key, envelope) }),
  remove: (key) => Effect.sync(() => { entries.delete(key) }),
  commitBatch: (mutations) => Effect.sync(() => {
    for (const mutation of mutations) {
      if (mutation._tag === 'Put') entries.set(mutation.key, mutation.envelope)
      else entries.delete(mutation.key)
    }
  }),
  readBatch: (keys) => Effect.sync(() => keys.map((key) => Option.fromNullishOr(entries.get(key)))),
  keys: Effect.sync(() => [...entries.keys()].map(SaveKey)),
})

export type CatalogSave = {
  readonly records: ReadonlyArray<CatalogRecord>
  /** Why the game refused a slot's enchantments, by slot index; such a slot holds the plain item. */
  readonly refused: ReadonlyMap<number, string>
}

/** The chunk holding a block coordinate, and the coordinate inside that chunk. */
const chunkAddress = (at: BlockAt): { readonly cx: number; readonly cz: number; readonly index: number } => {
  for (const [axis, value] of [['x', at.x], ['y', at.y], ['z', at.z]] as const) {
    if (!Number.isSafeInteger(value)) throw new Error(`catalog save: ${axis} ${String(value)} is not a whole block coordinate`)
  }
  if (at.y < 0 || at.y >= 256) throw new Error(`catalog save: y ${String(at.y)} is outside the world`)
  const cx = Math.floor(at.x / 16)
  const cz = Math.floor(at.z / 16)
  return { cx, cz, index: blockIndex(at.x - cx * 16, at.y, at.z - cz * 16) }
}

/** The terrain the host generates for a chunk it has not saved (`apps/web/session-world.ts`). */
const generatedChunk = (seed: number, dimension: Dimension, cx: number, cz: number): ChunkWithBlockStates => {
  const source = makeSessionTerrainSources(NoiseSeed(seed))[dimension]
  const generated = Effect.runSync(source(chunkCoord(ChunkAxis(cx), ChunkAxis(cz))))
  const blocks = Uint16Array.from(generated.blocks)
  return { ...generated, blocks, blockStates: Uint32Array.from(blocks, defaultStateCode) }
}

const encodedEnchantments = ({ item, enchantments }: SlotSpec, durability: Durability | null) => {
  const wanted = Object.entries(enchantments ?? {}).filter(([, level]) => level > 0)
  return wanted.length === 0 ? undefined : encodeEnchantedItem({
    item,
    durability,
    enchantments: wanted.map(([id, level]) => ({ id: id as EnchantmentId, level: Result.getOrThrow(EnchantmentLevel.result(level)) })),
  })
}

const chunkKey = (dimension: Dimension, cx: number, cz: number): string =>
  `${dimension}:${String(cx)},${String(cz)}`

const editedChunks = (
  head: SessionHead,
  saved: ReadonlyArray<DimensionChunk>,
  seed: number,
  blocks: ReadonlyArray<SceneBlock>,
): ReadonlyArray<DimensionChunk> => {
  const chunks = new Map(saved.map((entry) =>
    [chunkKey(entry.dimension, entry.chunk.coord.cx, entry.chunk.coord.cz), entry]))
  if (blocks.length > 0 && seed !== head.state.seed && saved.length > 0) {
    throw new Error('catalog save: a new seed cannot be combined with blocks over saved chunks')
  }
  for (const { dimension, at, block, state } of blocks) {
    const { cx, cz, index } = chunkAddress(at)
    const key = chunkKey(dimension, cx, cz)
    const chunk = chunks.get(key)?.chunk ?? generatedChunk(seed, dimension, cx, cz)
    const id = Option.getOrThrow(blockIdOf(block))
    chunk.blocks[index] = id
    chunk.blockStates[index] = state === undefined
      ? defaultStateCode(id)
      : Result.getOrThrow(encodeBlockState(BlockId(id), state))
    chunks.set(key, { dimension, chunk })
  }
  return [...chunks.values()]
}

/** A world made of `fixture` changed by `scene`, written by the host's own save code. */
export const catalogRecords = (
  fixture: FixtureFile,
  scene: Scene,
): CatalogSave => {
  if (scene.equipment !== undefined && scene.slots === undefined) throw new Error('catalog save: equipment needs slots')
  const source = Layer.succeed(
    StoragePort,
    memoryStorage(new Map(fixture.records.map((record) => [record.key, record.envelope]))),
  )
  const head = Option.getOrThrow(Effect.runSync(loadSession(fixture.sessionId).pipe(Effect.provide(source))))
  const saved = Effect.runSync(makeSessionChunkSource(
    head,
    head.state.dimension,
    () => Effect.die(new Error('catalog save: no terrain is generated while reading a fixture')),
  ).pipe(Effect.provide(source))).chunks
  const state: SessionState = { ...head.state, ...scene.state }
  const refused = new Map<number, string>()
  const inventory = (slots: ReadonlyArray<SlotSpec | undefined>): Pick<SessionState, 'storage' | 'workstations'> => {
    const stacks = slots.map((slot) =>
      slot === undefined ? undefined : Result.getOrThrow(itemStack(slot.item as never, slot.count ?? 1)))
    const storage = storageFromInventory({
      slots: Array.from({ length: INVENTORY_SLOT_COUNT }, (_, index) => stacks[index]),
    })
    const enchantedItems: Record<string, string> = {}
    slots.forEach((slot, index) => {
      if (slot === undefined) return
      const encoded = encodedEnchantments(slot, storage.inventoryDurability[index] ?? null)
      if (encoded === undefined) return
      if (encoded.ok) enchantedItems[String(index)] = encoded.encoded
      else refused.set(index, encoded.issues.map((issue) => issue.reason).join(', '))
    })
    const worn = Object.entries(scene.equipment ?? {}).map(([slot, spec]) => {
      const durability = durabilityForItem(spec.item)
      const encoded = encodedEnchantments(spec, durability)
      if (encoded !== undefined) {
        if (!encoded.ok) throw new Error(`catalog save: ${spec.item} cannot carry ${JSON.stringify(spec.enchantments)}`)
        // The key `apps/web/item-metadata-store.ts` gives an equipment slot.
        enchantedItems[`equipment:${slot}`] = encoded.encoded
      }
      return [slot, Result.getOrThrow(equipmentItem(Result.getOrThrow(itemStack(spec.item as never, 1)), durability))] as const
    })
    return {
      storage: { ...storage, equipment: { slots: { ...storage.equipment.slots, ...Object.fromEntries(worn) } } },
      workstations: { enchantmentSeed: 1, customNames: {}, respawn: null, ...state.workstations, enchantedItems },
    }
  }
  const written = new Map<string, SaveEnvelope>()
  const target = Layer.succeed(StoragePort, memoryStorage(written))
  Effect.runSync(saveSession({
    sessionId: CATALOG_SESSION_ID,
    revision: 'catalog-r1',
    metadata: {
      ...head.metadata,
      ...(scene.difficulty === undefined ? {} : { difficulty: scene.difficulty }),
      ...(scene.mode === undefined ? {} : { mode: scene.mode }),
    },
    state: scene.slots === undefined ? state : { ...state, ...inventory(scene.slots) },
    chunks: editedChunks(head, saved, state.seed, scene.blocks ?? []),
  }).pipe(Effect.provide(target)))
  if (scene.settings !== undefined) {
    const settings = scene.settings
    Effect.runSync(loadPlayerSettings().pipe(
      Effect.flatMap((current) => savePlayerSettings({ ...current, ...settings }).pipe(Effect.provide(target))),
      Effect.provide(source),
    ))
  }
  return { records: [...written].map(([key, envelope], seq) => ({ key, seq, envelope })), refused }
}

export type SavedWorld = {
  readonly state: SessionState
  /** `'not-saved'` when the save holds no chunk there; terrain is never generated to fill it. */
  readonly blockAt: (dimension: Dimension, at: BlockAt) =>
    { readonly block: BlockType; readonly state: BlockStateValues } | 'not-saved'
}

/** Reads a session out of save records with the host's own load code. */
export const savedWorld = (
  records: ReadonlyArray<Pick<CatalogRecord, 'key' | 'envelope'>>,
  sessionId: string,
): SavedWorld & { readonly revision: string } => {
  const storage = Layer.succeed(
    StoragePort,
    memoryStorage(new Map<string, SaveEnvelope>(records.map((record) => [record.key, record.envelope]))),
  )
  const opened = Option.getOrThrow(Effect.runSync(openSession(sessionId).pipe(Effect.provide(storage))))
  if (opened._tag === 'Checkpoint') {
    throw new Error('read save: the live revision is unreadable and only the checkpoint opens', {
      cause: opened.liveFailure,
    })
  }
  const { head } = opened
  const { chunks } = Effect.runSync(makeSessionChunkSource(
    head,
    head.state.dimension,
    () => Effect.die(new Error('read save: no terrain is generated')),
  ).pipe(Effect.provide(storage)))
  return {
    revision: head.revision,
    state: head.state,
    blockAt: (dimension, at) => {
      const { cx, cz, index } = chunkAddress(at)
      const saved = chunks.find((entry) =>
        entry.dimension === dimension && entry.chunk.coord.cx === cx && entry.chunk.coord.cz === cz)
      if (saved === undefined) return 'not-saved'
      const id = BlockId(saved.chunk.blocks[index]!)
      const block = Result.getOrThrow(blockTypeOfId(id))
      if (block === undefined) throw new Error(`read save: no block has id ${String(id)}`)
      return { block, state: Result.getOrThrow(decodeBlockState(id, saved.chunk.blockStates[index])) }
    },
  }
}
