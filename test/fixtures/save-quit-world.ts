import { StoragePort, SaveKey, loadFrom, type SaveEnvelope, type StorageService } from '@nerima-games/mc-save'
import { blockIdOf } from '@nerima-games/mc-kernel'
import { CHUNK_FORMAT, blockIndex } from '@nerima-games/mc-worldgen'
import { Effect, Layer, Option } from 'effect'

import { loadSession, saveSession, SESSION_FORMAT } from '../../apps/web/session-persistence'
import { makeWorld, type FixtureFile, type FixtureRecord } from './build'

export const SAVE_QUIT_SESSION_ID = 'save-quit-perf'
const INJECTED_REVISION = 'save-quit-perf-r1'
// A 25 x 20 rectangle of chunks around the origin, where the player of F01 stands.
const COLUMNS = 25
const ROWS = 20
export const CHANGED_CHUNKS: number = COLUMNS * ROWS
// Glass far above the terrain: no generated chunk has it there.
const MARK_Y = 200
const MARK_BLOCK = Option.getOrThrow(blockIdOf('glass'))

export const headKeyOf = (sessionId: string): string => `mc-compose/session/${encodeURIComponent(sessionId)}/head`

const memoryStorage = (entries: Map<string, SaveEnvelope>): StorageService => ({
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

const inMemory = (entries: Map<string, SaveEnvelope>) => Effect.provide(Layer.succeed(StoragePort, memoryStorage(entries)))

/** The world of fixture F01 with `CHANGED_CHUNKS` changed chunks, written by the host's own save code. */
export const changedWorldRecords = (fixture: FixtureFile): ReadonlyArray<FixtureRecord> => {
  const source = new Map(fixture.records.map((record) => [record.key, record.envelope]))
  const head = Option.getOrThrow(Effect.runSync(loadSession(fixture.sessionId).pipe(inMemory(source))))
  const world = makeWorld(0, 0)
  for (let column = 0; column < COLUMNS; column += 1) {
    for (let row = 0; row < ROWS; row += 1) {
      world.set((column - Math.floor(COLUMNS / 2)) * 16, MARK_Y, (row - Math.floor(ROWS / 2)) * 16, MARK_BLOCK)
    }
  }
  const written = new Map<string, SaveEnvelope>()
  Effect.runSync(saveSession({
    sessionId: SAVE_QUIT_SESSION_ID,
    revision: INJECTED_REVISION,
    metadata: head.metadata,
    state: head.state,
    chunks: world.chunks(),
  }).pipe(inMemory(written)))
  return [...written].map(([key, envelope], seq) => ({ key, seq, envelope }))
}

/** The chunk record keys of the saved head, or `null` while it is still the injected revision. */
export const savedChunkKeys = (head: SaveEnvelope): ReadonlyArray<string> | null => {
  // Not `loadSession`: it also reads every chunk the head lists.
  const key = headKeyOf(SAVE_QUIT_SESSION_ID)
  const saved = Option.getOrThrow(Effect.runSync(
    loadFrom(SESSION_FORMAT, SaveKey(key)).pipe(inMemory(new Map([[key, head]]))),
  ))
  return saved.revision === INJECTED_REVISION ? null : saved.chunks.map((entry) => entry.key)
}

/** How many of these stored chunk records hold the change. */
export const countChanged = (records: ReadonlyArray<{ readonly key: string; readonly envelope: SaveEnvelope }>): number => {
  const storage = inMemory(new Map(records.map((record) => [record.key, record.envelope])))
  return records.filter((record) => {
    const chunk = Option.getOrThrow(Effect.runSync(loadFrom(CHUNK_FORMAT, SaveKey(record.key)).pipe(storage)))
    return chunk.blocks[blockIndex(0, MARK_Y, 0)] === MARK_BLOCK
  }).length
}
