import { Effect } from 'effect'
import type { SurvivalHungerRuntimeApi } from '@nerima-games/mx-gameplay'
import type { SessionDifficulty, SessionMetadata } from '../session-persistence'

export type HostDifficulty = {
  /** The metadata to publish with the next save. */
  readonly sessionMetadata: () => SessionMetadata
  /** The difficulty the running simulation reads. */
  readonly difficulty: () => SessionDifficulty
  readonly setDifficulty: (difficulty: SessionDifficulty) => void
}

export const createHostDifficulty = (context: {
  readonly metadata: SessionMetadata
  readonly survivalHunger: Pick<SurvivalHungerRuntimeApi, 'setDifficulty'> & {
    readonly snapshot: Effect.Effect<
      { readonly difficulty: SessionDifficulty },
      Effect.Error<SurvivalHungerRuntimeApi['snapshot']>
    >
  }
  readonly markDirty: () => void
}): HostDifficulty => {
  let metadata = context.metadata
  const apply = (difficulty: SessionDifficulty): void => {
    Effect.runSync(context.survivalHunger.setDifficulty(difficulty))
  }
  apply(metadata.difficulty)
  return {
    sessionMetadata: () => metadata,
    difficulty: () => Effect.runSync(context.survivalHunger.snapshot).difficulty,
    setDifficulty: (difficulty) => {
      if (difficulty === metadata.difficulty) return
      apply(difficulty)
      metadata = { ...metadata, difficulty }
      context.markDirty()
    },
  }
}
