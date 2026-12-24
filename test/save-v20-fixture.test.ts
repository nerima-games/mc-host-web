import { readFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'

import { describe, expect, it } from '@effect/vitest'
import { blockIdOf } from '@nerima-games/mc-kernel'
import {
  encodeSave,
  SaveFormatName,
  SaveFormatVersion,
  SaveKey,
  sealSaveEnvelope,
  StoragePort,
  type SaveEnvelope,
  type StorageService,
} from '@nerima-games/mc-save'
import { blockIndex, CHUNK_FORMAT, CHUNK_SIZE_XZ, type Chunk, type ChunkSource, type NaturalStructureChunk } from '@nerima-games/mc-worldgen'
import { Effect, Layer, Option, Result } from 'effect'

import {
  listSessionEntries,
  makeSessionChunkSource,
  openSession,
  SESSION_FORMAT_NAME,
  toStoredSessionState,
} from '../apps/web/session-persistence'

/**
 * Records a single-player session wrote to IndexedDB at session format v20 and
 * chunk format v3: the live head and the chunks its manifest names, verbatim.
 * The checkpoint is left out so that a live record this build cannot read fails
 * the open instead of falling back. Never regenerate it: it stands for the
 * worlds players already have.
 */
const records = new Map(JSON.parse(gunzipSync(
  readFileSync(new URL('./fixtures/save-v20-session.json.gz', import.meta.url)),
).toString('utf8')) as ReadonlyArray<readonly [string, SaveEnvelope]>)

const SESSION_ID = 'save-v20'
const storedHead = records.get(`mc-compose/session/${SESSION_ID}/head`)!
const storedState = (storedHead.payload as { readonly state: object }).state

const refuseWrite = (): Effect.Effect<never> => Effect.die(new Error('reading a v20 save must not write'))
const storage: StorageService = {
  get: (key) => Effect.succeed(Option.fromNullishOr(records.get(key))),
  put: refuseWrite,
  remove: refuseWrite,
  commitBatch: refuseWrite,
  readBatch: (keys) => Effect.succeed(keys.map((key) => Option.fromNullishOr(records.get(key)))),
  keys: Effect.sync(() => [...records.keys()].map(SaveKey)),
}
const fixtureStorage = Layer.succeed(StoragePort, storage)

const noGeneration: ChunkSource = () => Effect.die(new Error('a saved chunk was generated again'))

const openFixture = openSession(SESSION_ID).pipe(Effect.map(Option.getOrThrow))

describe('a world saved at session format v20', () => {
  it.effect('is listed and opens from its live revision', () => Effect.gen(function* () {
    expect(storedHead.version).toBe(20)
    const { sessions, unavailable } = yield* listSessionEntries()
    expect(unavailable).toEqual([])
    expect(sessions.map(({ sessionId }) => sessionId)).toEqual([SESSION_ID])
    expect((yield* openFixture)._tag).toBe('Live')
  }).pipe(Effect.provide(fixtureStorage)))

  it.effect('keeps every stored state value', () => Effect.gen(function* () {
    const { head } = yield* openFixture
    expect(head.metadata).toMatchObject({ name: 'Save v20', mode: 'survival' })
    expect(Result.getOrThrow(toStoredSessionState(head.state))).toMatchObject(storedState)

    expect(head.state.storage.inventory.slots[0]).toMatchObject({ item: 'diamond_pickaxe', count: 1 })
    expect(head.state.storage.inventoryDurability[0]).not.toBeNull()
    expect(head.state.workstations?.customNames).toEqual({ '0': 'Silk Runner' })
    expect(Object.keys(head.state.workstations?.enchantedItems ?? {})).toEqual(['0'])
    expect(head.state.villagers.residents).toMatchObject([
      { id: 'village:20260728:353:857:house:0', profession: 'farmer' },
    ])
    expect(head.state.entities.overworld.entities.length).toBeGreaterThan(0)
  }).pipe(Effect.provide(fixtureStorage)))

  it.effect('loads every chunk with its blocks and structure metadata', () => Effect.gen(function* () {
    const { head } = yield* openFixture
    expect(head.chunks).toMatchObject((storedHead.payload as { readonly chunks: object[] }).chunks)
    const { source, chunks } = yield* makeSessionChunkSource(head, 'overworld', noGeneration)
    expect(chunks).toHaveLength(head.chunks.length)

    const structureChunks: string[] = []
    const markers: unknown[] = []
    for (const { coord, key } of head.chunks) {
      const stored = records.get(key)!
      expect(stored.version).toBe(3)
      const loaded: Chunk & Partial<NaturalStructureChunk> = yield* source(coord)
      const reencoded = yield* encodeSave(CHUNK_FORMAT, loaded)
      expect(reencoded.payload).toMatchObject(stored.payload as object)
      if (loaded.naturalStructureIds?.includes('village:20260728:2:5') === true) {
        structureChunks.push(`${String(coord.cx)},${String(coord.cz)}`)
      }
      for (const marker of loaded.naturalStructureMarkers ?? []) {
        markers.push(marker)
        if (marker.kind !== 'loot-chest') continue
        const local = (value: number): number => value - Math.floor(value / CHUNK_SIZE_XZ) * CHUNK_SIZE_XZ
        expect(loaded.blocks[blockIndex(local(marker.x), marker.y, local(marker.z))])
          .toBe(Option.getOrThrow(blockIdOf('chest')))
      }
    }

    expect(structureChunks.sort()).toEqual(['20,52', '20,53', '21,52', '21,53', '22,51', '22,52', '22,53'])
    const village = { structureId: 'village:20260728:2:5', structureKind: 'village' }
    expect(markers).toEqual([
      { ...village, x: 339, y: 87, z: 847, entity: 'villager', kind: 'entity-spawn', profession: 'farmer' },
      { ...village, x: 340, y: 87, z: 847, kind: 'loot-chest', lootTable: 'village' },
    ])
  }).pipe(Effect.provide(fixtureStorage)))
})

// v21 added the difficulty to the v20 payload and changed nothing else.
const v21Payload = storedHead.payload as { readonly metadata: object; readonly chunks: object[] }
const v21Head = Result.getOrThrow(sealSaveEnvelope({
  format: SaveFormatName(SESSION_FORMAT_NAME),
  version: SaveFormatVersion(21),
  payload: { ...v21Payload, metadata: { ...v21Payload.metadata, difficulty: 'hard' } },
}))
const v21Records = new Map(records).set(`mc-compose/session/${SESSION_ID}/head`, v21Head)
const v21Storage = Layer.succeed(StoragePort, {
  ...storage,
  get: (key) => Effect.succeed(Option.fromNullishOr(v21Records.get(key))),
  readBatch: (keys) => Effect.succeed(keys.map((key) => Option.fromNullishOr(v21Records.get(key)))),
})

describe('a world saved at session format v21', () => {
  it.effect('opens from its live revision with its difficulty, state and chunks', () => Effect.gen(function* () {
    const opened = yield* openFixture
    expect(opened._tag).toBe('Live')
    expect(opened.head.metadata).toEqual({ ...v21Payload.metadata, difficulty: 'hard' })
    expect(Result.getOrThrow(toStoredSessionState(opened.head.state))).toMatchObject(storedState)
    expect(opened.head.chunks).toMatchObject(v21Payload.chunks)
    const { chunks } = yield* makeSessionChunkSource(opened.head, 'overworld', noGeneration)
    expect(chunks).toHaveLength(opened.head.chunks.length)
  }).pipe(Effect.provide(v21Storage)))
})
