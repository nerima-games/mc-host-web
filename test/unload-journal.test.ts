import { describe, expect, it, vi } from 'vitest'
import { Context, Effect, Option, Result } from 'effect'
import { loadWorldIndexEntry, makeInMemoryStorage, SaveFormatVersion, SaveKey, StorageError, StoragePort, worldIndexKey } from '@nerima-games/mc-save'
import { EnchantmentLevel, itemStack, StackCount, WorldId } from '@nerima-games/mc-kernel'

import { createHostSavedWorlds } from '../apps/web/entrypoints/host-saved-worlds'
import { withEnchantments } from '../apps/web/enchanted-item-state'
import { loadSessionChunks, openSession, saveSession, sealSessionJournal, sessionHeadKey } from '../apps/web/session-persistence'
import { adoptUnloadJournal, removeUnloadJournal, unloadJournalSessions, writeUnloadJournal } from '../apps/web/unload-journal'
import { dimensionChunk, sessionState } from './fixtures/session-state'

const metadata = { name: 'World', mode: 'survival', difficulty: 'normal' } as const
const snapshot = (revision: string, marker: number) => ({
  sessionId: 'world', revision, metadata, state: sessionState(marker),
  chunks: [dimensionChunk('overworld', 0, 0, marker)],
})

const localStorage = (): Storage => {
  const values = new Map<string, string>()
  return {
    get length() { return values.size },
    key: (index) => [...values.keys()][index] ?? null,
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => { values.set(key, value) },
    removeItem: (key) => { values.delete(key) },
    clear: () => { values.clear() },
  }
}

const journal = (revision: string, marker: number, follows: ReadonlyArray<string | null>) => ({
  version: 1 as const,
  revision,
  follows,
  ...Effect.runSync(sealSessionJournal(snapshot(revision, marker))),
})

describe('unload journal', () => {
  it('preserves workstation items through journal adoption and reload', async () => {
    const local = localStorage()
    const storage = await Effect.runPromise(makeInMemoryStorage)
    const tool = withEnchantments(Result.getOrThrow(itemStack('iron_pickaxe', StackCount(1))), [{ id: 'efficiency', level: EnchantmentLevel(1) }])
    const stack = { ...tool, durability: { current: 3, max: 250 } }
    const state = { ...sessionState(2), workstationItems: [{ stack, name: 'Tool' }] }
    const sealed = Effect.runSync(sealSessionJournal({ ...snapshot('journal-1', 2), state }))
    expect(writeUnloadJournal(() => local, 'world', { version: 1, revision: 'journal-1', follows: [null], ...sealed })).toBe(true)
    await Effect.runPromise(adoptUnloadJournal(() => local, 'world', () => true).pipe(Effect.provideService(StoragePort, storage)))
    const opened = Option.getOrThrow(await Effect.runPromise(openSession('world').pipe(Effect.provideService(StoragePort, storage))))
    expect(opened.head.state.workstationItems).toEqual(state.workstationItems)
    expect(local.length).toBe(0)
  })
  it('retains malformed journals without a world lock', async () => {
    const local = localStorage()
    const storage = await Effect.runPromise(makeInMemoryStorage)
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      local.setItem('tsumiki-lands:unload-journal:world', '{')
      await Effect.runPromise(adoptUnloadJournal(() => local, 'world', () => false).pipe(Effect.provideService(StoragePort, storage)))
      expect(local.getItem('tsumiki-lands:unload-journal:world')).toBe('{')
    } finally {
      warning.mockRestore()
    }
  })

  it.each([false, true])('retains a replacement written during adoption (lock held: %s)', async (held) => {
    const local = localStorage()
    const storage = await Effect.runPromise(makeInMemoryStorage)
    const replacement = journal('journal-2', 3, ['journal-1'])
    const concurrent = {
      ...storage,
      commitBatch: (...args: Parameters<typeof storage.commitBatch>) => Effect.gen(function* () {
        const result = yield* storage.commitBatch(...args)
        writeUnloadJournal(() => local, 'world', replacement)
        return result
      }),
    }
    writeUnloadJournal(() => local, 'world', journal('journal-1', 2, [null]))
    await Effect.runPromise(adoptUnloadJournal(() => local, 'world', () => held).pipe(Effect.provideService(StoragePort, concurrent)))
    expect(local.getItem('tsumiki-lands:unload-journal:world')).toBe(JSON.stringify(replacement))
  })

  it('retains the journal when the index write fails and repairs it on the next adoption', async () => {
    const local = localStorage()
    const storage = await Effect.runPromise(makeInMemoryStorage)
    const indexKey = Result.getOrThrow(worldIndexKey(WorldId('world')))
    const failed = { ...storage, commitBatch: (mutations: Parameters<typeof storage.commitBatch>[0]) =>
      mutations.some(({ key }) => key === indexKey)
        ? Effect.fail(new StorageError({ operation: 'commitBatch', cause: 'index failed' }))
        : storage.commitBatch(mutations),
    }
    writeUnloadJournal(() => local, 'world', journal('journal-1', 2, [null]))
    const result = await Effect.runPromise(adoptUnloadJournal(() => local, 'world', () => true)
      .pipe(Effect.provideService(StoragePort, failed), Effect.result))
    expect(Result.isFailure(result)).toBe(true)
    expect(local.length).toBe(1)
    await Effect.runPromise(adoptUnloadJournal(() => local, 'world', () => true).pipe(Effect.provideService(StoragePort, storage)))
    expect(local.length).toBe(0)
    expect(Option.isSome(await Effect.runPromise(loadWorldIndexEntry(WorldId('world')).pipe(Effect.provideService(StoragePort, storage))))).toBe(true)
  })

  it('does not apply a retained new-world journal a second time without a lock', async () => {
    const local = localStorage()
    const storage = await Effect.runPromise(makeInMemoryStorage)
    writeUnloadJournal(() => local, 'world', journal('journal-1', 2, [null]))
    await Effect.runPromise(adoptUnloadJournal(() => local, 'world', () => false).pipe(Effect.provideService(StoragePort, storage)))
    expect(local.length).toBe(1)
    const commitBatch = vi.spyOn(storage, 'commitBatch')
    await Effect.runPromise(adoptUnloadJournal(() => local, 'world', () => false).pipe(Effect.provideService(StoragePort, storage)))
    expect(commitBatch).not.toHaveBeenCalled()
    commitBatch.mockRestore()
    await Effect.runPromise(saveSession(snapshot('later', 3)).pipe(Effect.provideService(StoragePort, storage)))
    await Effect.runPromise(adoptUnloadJournal(() => local, 'world', () => false).pipe(Effect.provideService(StoragePort, storage)))
    const opened = Option.getOrThrow(await Effect.runPromise(openSession('world').pipe(Effect.provideService(StoragePort, storage))))
    expect(opened.head.revision).toBe('later')
    expect(opened.head.state.seed).toBe(3)
    expect(local.length).toBe(1)
  })

  it('adopts a new world and removes its journal', async () => {
    const local = localStorage()
    const storage = await Effect.runPromise(makeInMemoryStorage)
    expect(writeUnloadJournal(() => local, 'world', journal('journal-1', 2, [null]))).toBe(true)
    expect(Effect.runSync(unloadJournalSessions(() => local))).toEqual(['world'])

    await Effect.runPromise(adoptUnloadJournal(() => local, 'world', () => true).pipe(Effect.provideService(StoragePort, storage)))
    const opened = Option.getOrThrow(await Effect.runPromise(openSession('world').pipe(Effect.provideService(StoragePort, storage))))
    const chunks = await Effect.runPromise(loadSessionChunks(opened.head).pipe(Effect.provideService(StoragePort, storage)))
    expect(opened.head.revision).toBe('journal-1')
    expect(opened.head.state.seed).toBe(2)
    expect(chunks[0]?.chunk.blocks[0]).toBe(2)
    expect(Effect.runSync(unloadJournalSessions(() => local))).toEqual([])
  })

  it('does not overwrite a newer live revision', async () => {
    const local = localStorage()
    const storage = await Effect.runPromise(makeInMemoryStorage)
    await Effect.runPromise(saveSession(snapshot('newer', 3)).pipe(Effect.provideService(StoragePort, storage)))
    writeUnloadJournal(() => local, 'world', journal('journal-1', 2, ['older']))
    await Effect.runPromise(adoptUnloadJournal(() => local, 'world', () => true).pipe(Effect.provideService(StoragePort, storage)))
    const opened = Option.getOrThrow(await Effect.runPromise(openSession('world').pipe(Effect.provideService(StoragePort, storage))))
    expect(opened.head.revision).toBe('newer')
    expect(opened.head.state.seed).toBe(3)
    expect(Effect.runSync(unloadJournalSessions(() => local))).toEqual([])
  })

  it.each([false, true])('does not recreate a deleted world from its journal (saved: %s)', async (saved) => {
    const local = localStorage()
    const storage = await Effect.runPromise(makeInMemoryStorage)
    if (saved) await Effect.runPromise(saveSession(snapshot('base', 1)).pipe(Effect.provideService(StoragePort, storage)))
    writeUnloadJournal(() => local, 'world', journal('journal-1', 2, [saved ? 'base' : null]))
    expect(local.length).toBe(1)
    await createHostSavedWorlds(Context.make(StoragePort, storage), () => local).remove('world')
    expect(local.length).toBe(0)
    await Effect.runPromise(adoptUnloadJournal(() => local, 'world', () => true).pipe(Effect.provideService(StoragePort, storage)))
    expect(Option.isNone(await Effect.runPromise(openSession('world').pipe(Effect.provideService(StoragePort, storage))))).toBe(true)
  })

  it.each(['head', 'chunk'] as const)('discards the journal and opens the checkpoint when the live %s is damaged', async (damage) => {
    const local = localStorage()
    const storage = await Effect.runPromise(makeInMemoryStorage)
    await Effect.runPromise(saveSession(snapshot('checkpoint', 1)).pipe(Effect.provideService(StoragePort, storage)))
    const live = await Effect.runPromise(saveSession(snapshot('live', 2)).pipe(Effect.provideService(StoragePort, storage)))
    if (damage === 'head') {
      const key = sessionHeadKey('world')
      const envelope = Option.getOrThrow(await Effect.runPromise(storage.get(key)))
      await Effect.runPromise(storage.commitBatch([{ _tag: 'Put', key, envelope: { ...envelope, payload: { tampered: true } } }]))
    } else {
      const chunk = live.chunks[0]
      if (chunk === undefined) throw new Error('Expected a live chunk')
      await Effect.runPromise(storage.commitBatch([{ _tag: 'Remove', key: SaveKey(chunk.key) }]))
    }
    writeUnloadJournal(() => local, 'world', journal('journal-1', 3, ['live']))
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      await Effect.runPromise(adoptUnloadJournal(() => local, 'world', () => true).pipe(Effect.provideService(StoragePort, storage)))
      const opened = Option.getOrThrow(await Effect.runPromise(openSession('world').pipe(Effect.provideService(StoragePort, storage))))
      expect(opened._tag).toBe('Checkpoint')
      expect(opened.head.revision).toBe('checkpoint')
      expect(opened.head.state.seed).toBe(1)
      expect(local.length).toBe(0)
      expect(warning).toHaveBeenCalled()
    } finally {
      warning.mockRestore()
    }
  })

  it('discards a journal with a damaged sealed head without changing the live save', async () => {
    const local = localStorage()
    const storage = await Effect.runPromise(makeInMemoryStorage)
    await Effect.runPromise(saveSession(snapshot('base', 1)).pipe(Effect.provideService(StoragePort, storage)))
    const current = journal('journal-1', 2, ['base'])
    writeUnloadJournal(() => local, 'world', { ...current, head: { ...current.head, payload: { tampered: true } } })
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      await Effect.runPromise(adoptUnloadJournal(() => local, 'world', () => true).pipe(Effect.provideService(StoragePort, storage)))
      const opened = Option.getOrThrow(await Effect.runPromise(openSession('world').pipe(Effect.provideService(StoragePort, storage))))
      expect(opened.head.revision).toBe('base')
      expect(opened.head.state.seed).toBe(1)
      expect(local.length).toBe(0)
      expect(warning).toHaveBeenCalled()
    } finally {
      warning.mockRestore()
    }
  })

  it('extends a matching live revision and uses the journal revision even for unchanged data', async () => {
    const local = localStorage()
    const storage = await Effect.runPromise(makeInMemoryStorage)
    await Effect.runPromise(saveSession(snapshot('base', 1)).pipe(Effect.provideService(StoragePort, storage)))
    const unchanged = { ...snapshot('journal-1', 1), chunks: [] }
    const sealed = Effect.runSync(sealSessionJournal(unchanged))
    writeUnloadJournal(() => local, 'world', { version: 1, revision: 'journal-1', follows: ['base'], ...sealed })
    await Effect.runPromise(adoptUnloadJournal(() => local, 'world', () => true).pipe(Effect.provideService(StoragePort, storage)))
    const opened = Option.getOrThrow(await Effect.runPromise(openSession('world').pipe(Effect.provideService(StoragePort, storage))))
    expect(opened.head.revision).toBe('journal-1')
    const chunks = await Effect.runPromise(loadSessionChunks(opened.head).pipe(Effect.provideService(StoragePort, storage)))
    expect(chunks[0]?.chunk.blocks[0]).toBe(1)
  })

  it.each([false, true])('applies a journal whether the in-flight save finishes: %s', async (inFlightFinishes) => {
    const local = localStorage()
    const storage = await Effect.runPromise(makeInMemoryStorage)
    await Effect.runPromise(saveSession(snapshot('base', 1)).pipe(Effect.provideService(StoragePort, storage)))
    writeUnloadJournal(() => local, 'world', journal('journal-1', 3, ['base', 'inflight']))
    if (inFlightFinishes) {
      await Effect.runPromise(saveSession(snapshot('inflight', 2)).pipe(Effect.provideService(StoragePort, storage)))
    }
    await Effect.runPromise(adoptUnloadJournal(() => local, 'world', () => true).pipe(Effect.provideService(StoragePort, storage)))
    const opened = Option.getOrThrow(await Effect.runPromise(openSession('world').pipe(Effect.provideService(StoragePort, storage))))
    const chunks = await Effect.runPromise(loadSessionChunks(opened.head).pipe(Effect.provideService(StoragePort, storage)))
    expect(opened.head.revision).toBe('journal-1')
    expect(opened.head.state.seed).toBe(3)
    expect(chunks[0]?.chunk.blocks[0]).toBe(3)
  })

  it('retains a journal whose sealed head uses a future format', async () => {
    const local = localStorage()
    const storage = await Effect.runPromise(makeInMemoryStorage)
    const current = journal('journal-1', 1, [null])
    writeUnloadJournal(() => local, 'world', { ...current,
      head: { ...current.head, version: SaveFormatVersion(current.head.version + 1) },
    })
    await expect(Effect.runPromise(adoptUnloadJournal(() => local, 'world', () => true).pipe(Effect.provideService(StoragePort, storage))))
      .rejects.toMatchObject({ _tag: 'SessionIncompatibleError', reason: 'future-version' })
    expect(local.length).toBe(1)
  })

  it('retains the old journal when local storage rejects a replacement', () => {
    const local = localStorage()
    const original = journal('journal-1', 1, [null])
    writeUnloadJournal(() => local, 'world', original)
    const rejecting = { ...local, setItem: () => { throw new Error('quota') } }
    expect(writeUnloadJournal(() => rejecting, 'world', journal('journal-2', 2, [null]))).toBe(false)
    expect(local.getItem('tsumiki-lands:unload-journal:world')).toBe(JSON.stringify(original))
    expect(removeUnloadJournal(() => local, 'world')).toBe(true)
  })

  it('retains the journal when storage refuses the adoption', async () => {
    const local = localStorage()
    const storage = await Effect.runPromise(makeInMemoryStorage)
    const failure = new StorageError({ operation: 'commitBatch', cause: 'injected failure' })
    const broken = { ...storage, commitBatch: () => Effect.fail(failure) }
    writeUnloadJournal(() => local, 'world', journal('journal-1', 2, [null]))
    await expect(Effect.runPromise(adoptUnloadJournal(() => local, 'world', () => true).pipe(Effect.provideService(StoragePort, broken))))
      .rejects.toMatchObject({ _tag: 'StorageError' })
    expect(local.length).toBe(1)
    expect(Option.isNone(await Effect.runPromise(openSession('world').pipe(Effect.provideService(StoragePort, storage))))).toBe(true)
    await Effect.runPromise(adoptUnloadJournal(() => local, 'world', () => true).pipe(Effect.provideService(StoragePort, storage)))
    expect(Option.getOrThrow(await Effect.runPromise(openSession('world').pipe(Effect.provideService(StoragePort, storage)))).head.state.seed).toBe(2)
  })

  it('discards malformed data but retains a future journal', async () => {
    const local = localStorage()
    const storage = await Effect.runPromise(makeInMemoryStorage)
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      local.setItem('tsumiki-lands:unload-journal:world', '{')
      await Effect.runPromise(adoptUnloadJournal(() => local, 'world', () => true).pipe(Effect.provideService(StoragePort, storage)))
      expect(local.length).toBe(0)
      local.setItem('tsumiki-lands:unload-journal:world', JSON.stringify({ version: 2 }))
      await expect(Effect.runPromise(adoptUnloadJournal(() => local, 'world', () => true).pipe(Effect.provideService(StoragePort, storage))))
        .rejects.toMatchObject({ _tag: 'SessionIncompatibleError', reason: 'future-version' })
      expect(local.length).toBe(1)
    } finally {
      warning.mockRestore()
    }
  })
})
