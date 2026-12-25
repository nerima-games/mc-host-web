import { StoragePort, makeInMemoryStorage } from '@nerima-games/mc-save'
import { ChunkAxis, CHUNK_SIZE_XZ, chunkCoord } from '@nerima-games/mc-kernel'
import { emptyBrewingState, itemStack, storageFromInventory, validateCropSnapshot, INVENTORY_SLOT_COUNT } from '@nerima-games/mc-sim'
import { CHUNK_VOLUME } from '@nerima-games/mc-worldgen'
import { SPAWN_PLAYER_VITALS, emptyStatusEffectState } from '@nerima-games/mx-gameplay'
import { Effect, Option, Result } from 'effect'
import { describe, expect, it } from 'vitest'
import {
  EMPTY_END_STATE,
  EMPTY_ENTITY_ROSTERS,
  EMPTY_VILLAGER_STATE,
  saveSession,
  type SessionState,
} from '../apps/web/session-persistence'
import { inspectSavedWorld, type SavedExpectation, type StoredRecord } from '../apps/web/entrypoints/inspect-saved-session'
import { reviveRecords } from '../perf/saved-world'
import { emptySessionFields } from './fixtures/u9-session'

const slots = Array.from({ length: INVENTORY_SLOT_COUNT }, (_, index) => index === 0 ? Result.getOrThrow(itemStack('stone', 12)) : undefined)
const crops = validateCropSnapshot({ crops: [] })
if (crops._tag !== 'Valid') throw new Error('crop fixture is invalid')

const state: SessionState = {
  ...emptySessionFields,
  seed: 20_260_728,
  dimension: 'overworld',
  player: { feetPosition: { x: 8, y: 48, z: 32 }, yawRadians: 0, pitchRadians: -0.16 },
  storage: storageFromInventory({ slots }),
  containerStorage: { version: 3, containers: [] },
  vitals: SPAWN_PLAYER_VITALS,
  time: { ticks: 0, dayLengthTicks: 24_000 },
  weather: { weather: 'clear', remainingSecs: 100 },
  redstone: { levers: [], outputs: [] },
  furnaces: [],
  portals: [],
  crops: crops.snapshot,
  entities: EMPTY_ENTITY_ROSTERS,
  villagers: EMPTY_VILLAGER_STATE,
  brewing: Result.getOrThrow(emptyBrewingState()),
  statusEffects: emptyStatusEffectState(),
  end: EMPTY_END_STATE,
}
const expected: SavedExpectation = {
  dimension: 'overworld',
  pose: state.player,
  inventory: {
    durability: state.storage.inventoryDurability,
    equipment: state.storage.equipment.slots,
    slots: slots.map((slot) => slot ?? null),
  },
}

const chunk = (marker: number) => ({
  coord: chunkCoord(ChunkAxis(0), ChunkAxis(0)),
  blocks: new Uint16Array(CHUNK_VOLUME).fill(marker),
  blockStates: new Uint32Array(CHUNK_VOLUME),
  biomes: Array.from({ length: CHUNK_SIZE_XZ * CHUNK_SIZE_XZ }, () => 'PLAINS' as const),
})

/** Saves twice, so that a checkpoint exists beside the live revision. */
const storedRecords = (): Promise<ReadonlyArray<StoredRecord>> => Effect.runPromise(Effect.gen(function* () {
  const storage = yield* makeInMemoryStorage
  const save = (revision: string) => saveSession({ sessionId: 's', revision, metadata: { name: 's', mode: 'survival', difficulty: 'normal' }, state, chunks: [{ dimension: 'overworld', chunk: chunk(1) }] })
  yield* save('r1').pipe(Effect.provideService(StoragePort, storage))
  yield* save('r2').pipe(Effect.provideService(StoragePort, storage))
  return yield* Effect.forEach(yield* storage.keys, (key) => storage.get(key).pipe(Effect.map((envelope) => ({ key: String(key), envelope: Option.getOrThrow(envelope) }))))
}))

const problems = (records: ReadonlyArray<StoredRecord>, change: Partial<SavedExpectation> = {}) =>
  inspectSavedWorld({ records, sessionId: 's', expected: { ...expected, ...change } })
const liveChunk = (record: StoredRecord): boolean => record.key.includes('r2') && !record.key.includes('checkpoint') && !record.key.endsWith('head')

describe('saved world inspection', () => {
  it('finds nothing wrong with a sound save', async () => {
    expect(await problems(await storedRecords())).toEqual([])
  })

  it('reports a missing chunk, a damaged chunk and a damaged live head', async () => {
    const records = await storedRecords()
    expect(records.some(liveChunk)).toBe(true)
    const damage = (matches: (record: StoredRecord) => boolean) => records.map((record) => matches(record)
      ? { key: record.key, envelope: { ...record.envelope as object, payload: {} } }
      : record)
    expect(await problems(records.filter((record) => !liveChunk(record)))).not.toEqual([])
    expect(await problems(damage(liveChunk))).not.toEqual([])
    expect(await problems(damage((record) => record.key.endsWith('head') && !record.key.includes('checkpoint')))).not.toEqual([])
    expect(await problems(records.filter((record) => !record.key.endsWith('head')))).toEqual(['the session is absent'])
  })

  it('reports a pose, dimension or inventory that was not saved', async () => {
    const records = await storedRecords()
    expect(await problems(records, { pose: { ...expected.pose, yawRadians: 1 } })).toEqual(['the saved pose differs'])
    expect(await problems(records, { dimension: 'nether' })).toContain('the saved dimension differs')
    expect(await problems(records, { inventory: { ...expected.inventory, slots: [] } })).toEqual(['the saved inventory differs'])
  })

  it('rejects a stored record without an envelope', () => {
    expect(() => reviveRecords(JSON.stringify([{ key: 'k' }]))).toThrow('no envelope')
  })

  it('restores byte arrays copied out of the page', () => {
    const [record] = reviveRecords(JSON.stringify([{ key: 'k', envelope: { bytes: { __perf_uint8array__: 'AAEC' } } }]))
    expect((record?.envelope as { bytes: Uint8Array }).bytes).toEqual(Uint8Array.from([0, 1, 2]))
  })
})
