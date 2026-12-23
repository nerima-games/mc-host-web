import type { Page } from '@playwright/test'
import { BlockId, blockTypeOfId, decodeBlockState, type BlockStateValues, type BlockType } from '@nerima-games/mc-kernel'
import { StoragePort, type SaveEnvelope } from '@nerima-games/mc-save'
import type { Dimension } from '@nerima-games/mc-worldgen'
import { Effect, Layer, Option, Result } from 'effect'

import { loadSession, makeSessionChunkSource, type SessionState } from '../../../apps/web/session-persistence'
import { STORAGE_NAMESPACE } from '../../../apps/web/storage-namespace'
import { CATALOG_SESSION_ID, chunkAddress, memoryStorage, type BlockAt, type CatalogRecord } from '../../../test/fixtures/catalog-save'

export type SavedWorld = {
  readonly state: SessionState
  /** `'not-saved'` when the save holds no chunk there; terrain is never generated to fill it. */
  readonly blockAt: (dimension: Dimension, at: BlockAt) =>
    { readonly block: BlockType; readonly state: BlockStateValues } | 'not-saved'
}

/** Two new revisions are needed: the first may come from a save that began before the call. */
const REVISIONS_AFTER_CALL = 2
const POLL_INTERVAL_MS = 500
const SAVE_WAIT_MS = 60_000

/** Reads a session out of save records with the host's own load code. */
export const savedWorld = (
  records: ReadonlyArray<Pick<CatalogRecord, 'key' | 'envelope'>>,
  sessionId: string,
): SavedWorld & { readonly revision: string } => {
  const storage = Layer.succeed(
    StoragePort,
    memoryStorage(new Map<string, SaveEnvelope>(records.map((record) => [record.key, record.envelope]))),
  )
  const head = Option.getOrThrow(Effect.runSync(loadSession(sessionId).pipe(Effect.provide(storage))))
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

const readRecords = (page: Page): Promise<ReadonlyArray<CatalogRecord>> =>
  page.evaluate((databaseName) =>
    new Promise<ReadonlyArray<CatalogRecord>>((resolve, reject) => {
      const open = indexedDB.open(databaseName, 2)
      open.addEventListener('error', () => reject(open.error), { once: true })
      open.addEventListener('success', () => {
        const database = open.result
        const request = database.transaction('saves', 'readonly').objectStore('saves').getAll()
        request.addEventListener('success', () => { database.close(); resolve(request.result) }, { once: true })
        request.addEventListener('error', () => { database.close(); reject(request.error) }, { once: true })
      }, { once: true })
    }), STORAGE_NAMESPACE)

/**
 * The world the host has saved since this call: it waits for the host's own
 * saves (the autosave runs every 5 s) and runs no command in the game.
 */
export const readSave = async (page: Page, sessionId: string = CATALOG_SESSION_ID): Promise<SavedWorld> => {
  const deadline = Date.now() + SAVE_WAIT_MS
  let world = savedWorld(await readRecords(page), sessionId)
  let changes = 0
  while (changes < REVISIONS_AFTER_CALL) {
    if (Date.now() >= deadline) {
      throw new Error(`the host saved ${String(changes)} of ${String(REVISIONS_AFTER_CALL)} new revisions within ${String(SAVE_WAIT_MS)} ms`)
    }
    await page.waitForTimeout(POLL_INTERVAL_MS)
    const next = savedWorld(await readRecords(page), sessionId)
    if (next.revision !== world.revision) changes += 1
    world = next
  }
  return world
}
