import { Effect, Option, type Context } from 'effect'
import type { StoragePort } from '@nerima-games/mc-save'

import { restoreArchivedChunk, type ChunkArchive, type ChunkArchiveEntry } from './chunk-archive'
import {
  saveSessionChanges,
  type DeferredDimensionChunk,
  type OpenedSession,
  type SaveSessionInput,
  type SessionState,
} from './session-persistence'

/**
 * The revision a page can save changes against after opening a session. One
 * opened from its checkpoint has none, even when both heads name the same
 * revision: its live records are the damaged ones.
 */
export const openedLiveRevision = (opened: Option.Option<OpenedSession>): string | undefined =>
  Option.isSome(opened) && opened.value._tag === 'Live' ? opened.value.head.revision : undefined

export type SessionPublisher = (
  state: SessionState,
  captured: ReadonlyArray<ChunkArchiveEntry>,
) => Promise<void>

const deferredChunk = ({ archived }: ChunkArchiveEntry): DeferredDimensionChunk => ({
  dimension: archived.dimension,
  coord: archived.coord,
  restore: () => restoreArchivedChunk(archived),
})

/**
 * Save a captured archive, writing only the chunks storage does not hold yet.
 * Calls must not overlap: each save builds on the revision the last one published.
 */
export const createSessionPublisher = ({
  sessionId,
  metadata,
  baseRevision,
  archive,
  storageContext,
  runStorage,
  newRevision,
  onProgress,
}: Pick<SaveSessionInput, 'sessionId' | 'metadata' | 'onProgress'> & {
  /** `openedLiveRevision` of the session this page opened. */
  readonly baseRevision: string | undefined
  readonly archive: Pick<ChunkArchive, 'markSaved'>
  readonly storageContext: Context.Context<StoragePort>
  readonly runStorage: <A, E>(effect: Effect.Effect<A, E, never>) => Promise<A>
  /** A new id on every call. */
  readonly newRevision: () => string
}): SessionPublisher => {
  let base = baseRevision
  return async (state, captured) => {
    const head = await runStorage(Effect.provide(
      saveSessionChanges({
        sessionId,
        revision: newRevision(),
        metadata,
        state,
        baseRevision: base,
        changed: captured.filter(({ unsaved }) => unsaved).map(deferredChunk),
        unchanged: captured.filter(({ unsaved }) => !unsaved).map(deferredChunk),
        ...(onProgress === undefined ? {} : { onProgress }),
      }),
      storageContext,
    ))
    base = head.revision
    archive.markSaved(captured)
  }
}
