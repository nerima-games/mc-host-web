import { WorldId } from '@nerima-games/mc-kernel'
import {
  exportWorld,
  makeInMemoryStorage,
  SaveKey,
  SaveMaxBytes,
  StorageError,
  StoragePort,
  type StorageService,
} from '@nerima-games/mc-save'
import type { UiLanguage } from '@nerima-games/mx-ui'
import { Data, Effect, Option } from 'effect'
import type { YieldableError } from 'effect/Cause'
import { zip } from 'fflate'

import {
  loadSessionChunks,
  openSession,
  saveSession,
  type SaveSessionInput,
  type SessionOpenError,
  type SessionPersistenceError,
} from './session-persistence'

/**
 * Above mc-save's 256 MiB default, and below the longest string V8 can build,
 * which bounds mc-save's single-document bundle. An importer needs this limit too.
 */
export const WORLD_EXPORT_MAX_BYTES: SaveMaxBytes = SaveMaxBytes(480 * 1024 * 1024)

const WORLD_ENTRY_NAME = 'world.json'
const STORED_PREFIX = 'mc-compose/session/'
// mc-save reads the second `/` part of a key as the world id, so the two-part
// session namespace has to be a single encoded part inside a bundle.
const BUNDLE_PREFIX = 'mc-compose%2Fsession/'

const storedKey = (key: SaveKey): SaveKey =>
  key.startsWith(BUNDLE_PREFIX) ? SaveKey(`${STORED_PREFIX}${key.slice(BUNDLE_PREFIX.length)}`) : key

/** `storage`'s session records under the keys mc-save's world bundle expects. */
export const worldBundleStorage = (storage: StorageService): StorageService => ({
  get: (key) => storage.get(storedKey(key)),
  put: (key, envelope) => storage.put(storedKey(key), envelope),
  remove: (key) => storage.remove(storedKey(key)),
  commitBatch: (mutations) =>
    storage.commitBatch(mutations.map((mutation) => ({ ...mutation, key: storedKey(mutation.key) }))),
  readBatch: (keys) => storage.readBatch(keys.map(storedKey)),
  keys: storage.keys.pipe(Effect.map((keys) => keys.flatMap((key) =>
    key.startsWith(STORED_PREFIX) ? [SaveKey(`${BUNDLE_PREFIX}${key.slice(STORED_PREFIX.length)}`)] : []))),
})

type WorldArchiveErrorFields = { readonly cause: unknown }

export type WorldArchiveError = YieldableError & WorldArchiveErrorFields & { readonly _tag: 'WorldArchiveError' }

export const WorldArchiveError: new (fields: WorldArchiveErrorFields) => WorldArchiveError =
  Data.TaggedError('WorldArchiveError')

export type WorldExport = {
  readonly fileName: string
  readonly bytes: Uint8Array
}

export type WorldExportOptions = {
  /** Epoch milliseconds; the file name carries its local date. */
  readonly exportedAt: number
  readonly maxBytes?: SaveMaxBytes
}

/** The notice shows this name, so it holds nothing a browser would replace when it saves the file. */
export const worldExportFileName = (worldName: string, exportedAt: number): string => {
  const date = new Date(exportedAt)
  const two = (value: number): string => String(value).padStart(2, '0')
  const safeName = worldName.replace(/^\.+|[\p{Cc}\p{Cf}\s"*/:<>?\\|~]/gu, '_')
  return `${safeName}-${String(date.getFullYear())}-${two(date.getMonth() + 1)}-${two(date.getDate())}.zip`
}

const archive = (bundle: Uint8Array): Effect.Effect<Uint8Array, WorldArchiveError> =>
  Effect.tryPromise({
    try: () => new Promise<Uint8Array>((resolve, reject) => {
      zip({ [WORLD_ENTRY_NAME]: bundle }, (error, data) => {
        if (error === null) resolve(data)
        else reject(error)
      })
    }),
    catch: (cause) => new WorldArchiveError({ cause }),
  })

/**
 * Bundle exactly one revision of one session. It is written to an empty
 * in-memory port first, so no checkpoint, orphaned chunk or other world can
 * reach the file, and nothing is written to the browser storage.
 */
export const exportSessionSnapshot = (
  session: SaveSessionInput,
  options: WorldExportOptions,
): Effect.Effect<WorldExport, SessionPersistenceError | WorldArchiveError> =>
  Effect.gen(function* () {
    const memory = yield* makeInMemoryStorage
    yield* saveSession(session).pipe(Effect.provideService(StoragePort, memory))
    const bundle = yield* exportWorld(WorldId(session.sessionId), {
      maxBytes: options.maxBytes ?? WORLD_EXPORT_MAX_BYTES,
    }).pipe(Effect.provideService(StoragePort, worldBundleStorage(memory)))
    return {
      fileName: worldExportFileName(session.metadata.name, options.exportedAt),
      bytes: yield* archive(bundle),
    }
  })

/** A stored session, from whichever revision `openSession` can open; `None` when it does not exist. */
export const exportSession = (
  sessionId: string,
  options: WorldExportOptions,
): Effect.Effect<
  Option.Option<WorldExport>,
  SessionOpenError | SessionPersistenceError | WorldArchiveError,
  StoragePort
> =>
  Effect.gen(function* () {
    const opened = yield* openSession(sessionId)
    if (Option.isNone(opened)) return Option.none()
    const { head } = opened.value
    const chunks = yield* loadSessionChunks(head)
    return Option.some(yield* exportSessionSnapshot({ ...head, chunks }, options))
  })

const FAILURE_MESSAGES = {
  tooLarge: { en: 'This world is too large to export.', ja: 'この世界は大きすぎて書き出せません。' },
  other: { en: 'The world could not be exported.', ja: 'この世界を書き出せませんでした。' },
} as const

export const worldExportFailureMessage = (error: unknown, language: UiLanguage): string => {
  const tooLarge = error instanceof StorageError &&
    error.operation === 'worldBundle.export:too-large'
  return FAILURE_MESSAGES[tooLarge ? 'tooLarge' : 'other'][language]
}
