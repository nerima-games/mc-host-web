/**
 * Entrypoint for the performance harness: checks a copy of a stored session
 * outside the game. The game itself does not import it.
 */
import { Effect, Option } from 'effect'
import { InMemoryStorageLayer, type SaveEnvelope, SaveKey, StoragePort } from '@nerima-games/mc-save'
import { makeSessionChunkSource, openSession } from '../session-persistence'

const TOLERANCE = 0.01

/** The part of a gameplay snapshot that a save has to bring back. */
export type SavedExpectation = {
  readonly dimension: string
  readonly pose: {
    readonly feetPosition: { readonly 'x': number; readonly 'y': number; readonly 'z': number }
    readonly pitchRadians: number
    readonly yawRadians: number
  }
  readonly inventory: {
    readonly durability: unknown
    readonly equipment: unknown
    readonly slots: ReadonlyArray<unknown>
  }
}

export type StoredRecord = { readonly key: string; readonly envelope: unknown }

const sortEntries = (_key: string, entry: unknown): unknown => {
  if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) { return entry }
  return Object.fromEntries(Object.entries(entry).sort(([left], [right]) => left.localeCompare(right)))
}

// Key order carries no meaning, and an empty slot is missing on one side and `null` on the other.
const canonical = (value: unknown): string => JSON.stringify(value, sortEntries) ?? 'null'

const samePose = (left: SavedExpectation['pose'], right: SavedExpectation['pose']): boolean =>
  [
    left.feetPosition.x - right.feetPosition.x,
    left.feetPosition.y - right.feetPosition.y,
    left.feetPosition.z - right.feetPosition.z,
    left.pitchRadians - right.pitchRadians,
    left.yawRadians - right.yawRadians,
  ].every((difference) => Math.abs(difference) <= TOLERANCE)

type OpenedSession = Option.Option.Value<Effect.Success<ReturnType<typeof openSession>>>

const storedInventory = ({ storage }: OpenedSession['head']['state']): SavedExpectation['inventory'] => ({
  durability: storage.inventoryDurability,
  equipment: storage.equipment.slots,
  slots: Array.from(storage.inventory.slots, (slot) => slot ?? null),
})

const liveProblems = (opened: OpenedSession): ReadonlyArray<string> => {
  if ('liveFailure' in opened) { return [`the live revision cannot be read: ${opened.liveFailure.reason}`] }
  return []
}

const differences = (opened: OpenedSession, expected: SavedExpectation): ReadonlyArray<string> => {
  const { state } = opened.head
  const compared = [
    [state.dimension === expected.dimension, 'the saved dimension differs'],
    [samePose(state.player, expected.pose), 'the saved pose differs'],
    [canonical(storedInventory(state)) === canonical(expected.inventory), 'the saved inventory differs'],
  ] as const
  return [...liveProblems(opened), ...compared.filter(([same]) => !same).map(([, problem]) => problem)]
}

const store = (records: ReadonlyArray<StoredRecord>): Effect.Effect<void, unknown, StoragePort> => Effect.flatMap(
  Effect.service(StoragePort),
  // Damage is what is being looked for, so the record goes in as stored.
  (storage) => Effect.forEach(records, ({ key, envelope }) => storage.put(Option.getOrThrow(SaveKey.option(key)), envelope as SaveEnvelope), { discard: true }),
)

/**
 * Opens the stored session the way the game does and loads every chunk.
 * Opening from the checkpoint counts: the live revision could not be read.
 */
export const inspectSavedWorld = async (input: {
  readonly records: ReadonlyArray<StoredRecord>
  readonly sessionId: string
  readonly expected: SavedExpectation
}): Promise<ReadonlyArray<string>> => {
  const { records, sessionId, expected } = input
  return Effect.runPromise(Effect.gen(function* inspect() {
    yield* store(records)
    const opened = yield* openSession(sessionId)
    if (Option.isNone(opened)) { return ['the session is absent'] }
    const { head } = opened.value
    // Fails on any manifest chunk that is missing or does not decode.
    yield* makeSessionChunkSource(head, head.state.dimension, () => Effect.die('the fallback generator is never called here'))
    return differences(opened.value, expected)
  }).pipe(
    Effect.catch((error) => Effect.succeed([`the save cannot be read: ${String(error)}`])),
    Effect.provide(InMemoryStorageLayer),
  ))
}
