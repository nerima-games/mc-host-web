import { WorldId } from '@nerima-games/mc-kernel'
import {
  EpochMillis,
  listWorldIndex,
  loadWorldIndexEntry,
  PlayTimeMillis,
  putWorldIndexEntry,
  removeWorldIndexEntry,
  updateWorldIndexEntry,
  WorldName,
  type StorageError,
  type StoragePort,
  type WorldIndexEntry,
} from '@nerima-games/mc-save'
import {
  decodeWorldNameText,
  SCREEN_STRINGS,
  ScreenNumberSchema,
  UiMessageTextSchema,
  type UiLanguage,
  type WorldListItem,
} from '@nerima-games/mx-ui'
import { Effect, Option, Result, Schema } from 'effect'

import type { SessionHead, SessionMetadata } from './session-persistence'

const MAX_INDEX_NAME_LENGTH = 64
const MINUTE_MS = 60_000
const HOUR_MS = 60 * MINUTE_MS
const DAY_MS = 24 * HOUR_MS

const text = Schema.decodeUnknownSync(UiMessageTextSchema)
const screenNumber = Schema.decodeUnknownSync(ScreenNumberSchema)

type IndexFailure = Effect.Error<ReturnType<typeof putWorldIndexEntry>>

const indexName = (name: string): WorldName => {
  let kept = ''
  for (const character of name.trim()) {
    if (kept.length + character.length > MAX_INDEX_NAME_LENGTH) break
    kept += character
  }
  return WorldName(kept)
}

// The index has no field for an unknown total, so a world first recorded after it was saved has no creation time.
const UNKNOWN_CREATION = EpochMillis(0)

/** Records a new world at its first save, before play starts, so its play time counts from zero. */
export const createWorldRecord = (input: {
  readonly sessionId: string
  readonly metadata: SessionMetadata
  readonly now: number
}): Effect.Effect<void, IndexFailure, StoragePort> => {
  const now = EpochMillis(input.now)
  return putWorldIndexEntry({
    worldId: WorldId(input.sessionId),
    name: indexName(input.metadata.name),
    mode: input.metadata.mode,
    difficulty: input.metadata.difficulty,
    createdAt: now,
    lastPlayedAt: now,
    playTimeMs: PlayTimeMillis(0),
    teardownComplete: true,
  })
}

/** Marks the world as being played; it stays marked until `closeWorldRecord`. */
export const openWorldRecord = (input: {
  readonly sessionId: string
  readonly metadata: SessionMetadata
  /** The world holds a save from an earlier visit. */
  readonly savedBefore: boolean
  readonly now: number
}): Effect.Effect<void, IndexFailure, StoragePort> => Effect.gen(function* () {
  const worldId = WorldId(input.sessionId)
  const previous = yield* loadWorldIndexEntry(worldId).pipe(
    Effect.catchTag('SaveDecodeError', () => Effect.succeed(Option.none<WorldIndexEntry>())),
  )
  const now = EpochMillis(input.now)
  const created = Option.getOrElse(previous, () => ({
    createdAt: input.savedBefore ? UNKNOWN_CREATION : now,
    playTimeMs: PlayTimeMillis(0),
  }))
  yield* putWorldIndexEntry({
    ...created,
    worldId,
    name: indexName(input.metadata.name),
    mode: input.metadata.mode,
    difficulty: input.metadata.difficulty,
    lastPlayedAt: EpochMillis(Math.max(created.createdAt, now)),
    teardownComplete: false,
  })
})

type PlayedInterval = {
  readonly sessionId: string
  /** The end of the last interval recorded for this visit, or its start. */
  readonly since: number
  readonly now: number
}

const addPlayedInterval = (entry: WorldIndexEntry, { since, now }: PlayedInterval): WorldIndexEntry => ({
  ...entry,
  lastPlayedAt: EpochMillis(Math.max(entry.createdAt, now)),
  playTimeMs: PlayTimeMillis(entry.playTimeMs + Math.max(0, now - since)),
})

/** Adds play time during a visit, so closing the tab loses only the time since the last save. */
export const extendWorldRecord = (input: PlayedInterval): Effect.Effect<void, IndexFailure, StoragePort> =>
  updateWorldIndexEntry(WorldId(input.sessionId), (entry) => addPlayedInterval(entry, input)).pipe(Effect.asVoid)

export const closeWorldRecord = (input: PlayedInterval): Effect.Effect<void, IndexFailure, StoragePort> =>
  updateWorldIndexEntry(WorldId(input.sessionId), (entry) => ({
    ...addPlayedInterval(entry, input),
    teardownComplete: true,
  })).pipe(Effect.asVoid)

export const removeWorldRecord = (sessionId: string): Effect.Effect<void, IndexFailure, StoragePort> =>
  removeWorldIndexEntry(WorldId(sessionId))

export const listWorldRecords = (): Effect.Effect<ReadonlyMap<string, WorldIndexEntry>, StorageError | IndexFailure, StoragePort> =>
  listWorldIndex().pipe(Effect.map(({ valid }) => new Map(valid.map((entry) => [entry.worldId, entry]))))

const playTimeText = (playTimeMs: number, language: UiLanguage): string => {
  const minutes = Math.floor(playTimeMs / MINUTE_MS)
  const unit = (value: number, name: 'hour' | 'minute'): string =>
    new Intl.NumberFormat(language, { style: 'unit', unit: name, unitDisplay: 'long' }).format(value)
  return minutes < 60
    ? unit(minutes, 'minute')
    : `${unit(Math.floor(minutes / 60), 'hour')} ${unit(minutes % 60, 'minute')}`
}

const relativeText = (then: number, now: number, language: UiLanguage): string => {
  const elapsed = Math.max(0, now - then)
  const relative = new Intl.RelativeTimeFormat(language, { numeric: 'auto' })
  if (elapsed < HOUR_MS) return relative.format(-Math.floor(elapsed / MINUTE_MS), 'minute')
  if (elapsed < DAY_MS) return relative.format(-Math.floor(elapsed / HOUR_MS), 'hour')
  return relative.format(-Math.floor(elapsed / DAY_MS), 'day')
}

const DIFFICULTY_KEYS = {
  peaceful: 'common.diffPeaceful',
  easy: 'common.diffEasy',
  normal: 'common.diffNormal',
  hard: 'common.diffHard',
} as const

export type ListedSession = Pick<SessionHead, 'sessionId' | 'metadata'> & {
  readonly state: { readonly time: Pick<SessionHead['state']['time'], 'ticks' | 'dayLengthTicks'> }
}

export type ListedWorld = WorldListItem & {
  /** Which world the title continues, and when it was last played. Absent without a record. */
  readonly continueText?: WorldListItem['name']
}

/** Most recently played first; a world with no record follows in its given order. */
export const worldListItems = (input: {
  readonly sessions: ReadonlyArray<ListedSession>
  readonly records: ReadonlyMap<string, WorldIndexEntry>
  readonly openElsewhere: ReadonlySet<string>
  readonly now: number
  readonly language: UiLanguage
}): ReadonlyArray<ListedWorld> => input.sessions.map((session): ListedWorld => {
  const { metadata, sessionId, state } = session
  const { language } = input
  const record = input.records.get(sessionId)
  const mode = SCREEN_STRINGS[metadata.mode === 'creative' ? 'common.modeCreative' : 'common.modeSurvival'][language]
  const difficulty = SCREEN_STRINGS[DIFFICULTY_KEYS[metadata.difficulty]][language]
  const access = input.openElsewhere.has(sessionId)
    ? 'locked'
    : record?.teardownComplete === false ? 'needs-recovery' : 'ready'
  const world = {
    sessionId: WorldId(sessionId),
    name: Result.getOrThrow(decodeWorldNameText(metadata.name)),
    access,
  } as const
  if (record === undefined) return { ...world, description: text(`${mode} · ${difficulty}`) }
  const playTime = record.createdAt === UNKNOWN_CREATION ? undefined : playTimeText(record.playTimeMs, language)
  const values: Readonly<Record<string, string>> = {
    name: metadata.name,
    mode,
    difficulty,
    ...(playTime === undefined ? {} : { playTime }),
    relative: relativeText(record.lastPlayedAt, input.now, language),
    days: String(Math.floor(state.time.ticks / state.time.dayLengthTicks) + 1),
  }
  const fill = (template: string): string =>
    template.replace(/\{(\w+)\}/gu, (placeholder: string, name: string) => values[name] ?? placeholder)
  return {
    ...world,
    lastPlayed: screenNumber(record.lastPlayedAt),
    ...(playTime === undefined ? {} : { playTime: text(playTime) }),
    continueText: Result.getOrThrow(decodeWorldNameText(fill(SCREEN_STRINGS['title.continueSub'][language]))),
    description: text(fill(SCREEN_STRINGS['worlds.rowDesc'][language]
      .split(' · ')
      .filter((part) => playTime !== undefined || !part.includes('{playTime}'))
      .join(' · '))),
  }
}).sort((left, right) => (right.lastPlayed ?? 0) - (left.lastPlayed ?? 0))
