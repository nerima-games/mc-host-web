import { Effect, Option, type Context } from 'effect'
import type { StoragePort } from '@nerima-games/mc-save'

import { restoreArchivedChunk, type ChunkArchiveEntry } from './chunk-archive'
import {
  saveSessionChanges,
  type DeferredDimensionChunk,
  type OpenedSession,
  type SaveSessionInput,
  type SessionMetadata,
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
  storageContext,
  runStorage,
  newRevision,
  onProgress,
  yieldBudgetMillis,
}: Pick<SaveSessionInput, 'sessionId' | 'onProgress' | 'yieldBudgetMillis'> & {
  /** Read at each save: the difficulty can change while the page is open. */
  readonly metadata: () => SessionMetadata
  /** `openedLiveRevision` of the session this page opened. */
  readonly baseRevision: string | undefined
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
        metadata: metadata(),
        state,
        baseRevision: base,
        changed: captured.filter(({ unsaved }) => unsaved).map(deferredChunk),
        unchanged: captured.filter(({ unsaved }) => !unsaved).map(deferredChunk),
        ...(onProgress === undefined ? {} : { onProgress }),
        ...(yieldBudgetMillis === undefined ? {} : { yieldBudgetMillis }),
      }),
      storageContext,
    ))
    base = head.revision
  }
}
