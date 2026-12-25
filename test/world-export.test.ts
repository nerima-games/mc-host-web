import { makeInMemoryStorage, SaveKey, SaveMaxBytes, importWorld, StorageError, StoragePort, type StorageService } from '@nerima-games/mc-save'
import { Effect, Option } from 'effect'
import { unzipSync } from 'fflate'
import { describe, expect, it, vi } from 'vitest'

import { createHostWorldExport, createWorldExportNotice } from '../apps/web/entrypoints/host-save-snapshot'
import { createSessionSaveCoordinator } from '../apps/web/session-save-coordinator'
import {
  loadSessionChunks,
  openSession,
  saveSession,
  sessionChunkKey,
  sessionHeadKey,
  type SaveSessionInput,
  type SessionState,
} from '../apps/web/session-persistence'
import { savedArchive } from './helpers/chunk-archive'
import {
  exportSession,
  exportSessionSnapshot,
  worldBundleStorage,
  worldExportFailureMessage,
  worldExportFileName,
  type WorldExport,
} from '../apps/web/world-export'
import { dimensionChunk, sessionState } from './fixtures/session-state'

const exportedAt = new Date(2026, 11, 23, 12).getTime()

const run = <A, E>(storage: StorageService, effect: Effect.Effect<A, E, StoragePort>): Promise<A> =>
  Effect.runPromise(effect.pipe(Effect.provideService(StoragePort, storage)))

const newStorage = (): Promise<StorageService> => Effect.runPromise(makeInMemoryStorage)

const session = (sessionId: string, revision = 'r1', seed = 42): SaveSessionInput => ({
  sessionId,
  revision,
  metadata: { name: `World ${sessionId}`, mode: 'survival', difficulty: 'normal' },
  state: sessionState(seed),
  chunks: [dimensionChunk('overworld', 0, 0, 1), dimensionChunk('nether', -1, 2, 2)],
})

const exported = async (storage: StorageService, sessionId: string): Promise<WorldExport> =>
  Option.getOrThrow(await run(storage, exportSession(sessionId, { exportedAt })))

const bundleOf = ({ bytes }: WorldExport): Uint8Array => unzipSync(bytes)['world.json']!

const entriesOf = (file: WorldExport): ReadonlyArray<string> =>
  (JSON.parse(new TextDecoder().decode(bundleOf(file))) as {
    entries: ReadonlyArray<{ namespace: string; segments: ReadonlyArray<string> }>
  }).entries.map(({ namespace, segments }) => [namespace, ...segments].join('|')).sort()

const reopen = async (file: WorldExport, sessionId: string) => {
  const target = await newStorage()
  await run(worldBundleStorage(target), importWorld(bundleOf(file)))
  const opened = Option.getOrThrow(await run(target, openSession(sessionId)))
  return { opened, chunks: await run(target, loadSessionChunks(opened.head)) }
}

const expectSameWorld = async (file: WorldExport, input: SaveSessionInput): Promise<void> => {
  const { opened, chunks } = await reopen(file, input.sessionId)
  expect(opened._tag).toBe('Live')
  expect(opened.head.metadata).toEqual(input.metadata)
  expect(opened.head.state).toEqual(input.state)
  expect(chunks).toEqual(input.chunks)
}

describe('world export', () => {
  it('round-trips the metadata, state and every chunk of a saved world', async () => {
    const storage = await newStorage()
    await run(storage, saveSession(session('alpha')))

    const file = await exported(storage, 'alpha')

    expect(file.fileName).toBe('World alpha-2026-12-23.zip')
    expect(Object.keys(unzipSync(file.bytes))).toEqual(['world.json'])
    await expectSameWorld(file, session('alpha'))
    expect((await reopen(file, 'alpha')).opened.head).toEqual(
      Option.getOrThrow(await run(storage, openSession('alpha'))).head,
    )
  })

  it('puts only the requested world in the file', async () => {
    const storage = await newStorage()
    await run(storage, saveSession(session('alpha')))
    await run(storage, saveSession(session('beta')))

    const file = await exported(storage, 'alpha')

    expect(entriesOf(file)).toHaveLength(3)
    const text = new TextDecoder().decode(bundleOf(file))
    expect(JSON.parse(text)).toMatchObject({ worldId: 'alpha' })
    expect(text).not.toContain('beta')
  })

  it('leaves out the checkpoint and orphaned chunks', async () => {
    const storage = await newStorage()
    await run(storage, saveSession(session('alpha', 'r1')))
    await run(storage, saveSession(session('alpha', 'r2')))
    const orphan = sessionChunkKey('alpha', 'orphan', 'overworld', dimensionChunk('overworld', 9, 9, 3).chunk.coord)
    const liveChunk = sessionChunkKey('alpha', 'r2', 'overworld', dimensionChunk('overworld', 0, 0, 1).chunk.coord)
    await Effect.runPromise(storage.put(orphan, Option.getOrThrow(await Effect.runPromise(storage.get(liveChunk)))))
    const stored = await Effect.runPromise(storage.keys)
    expect(stored.some((key) => key.includes('/checkpoint/'))).toBe(true)

    const entries = entriesOf(await exported(storage, 'alpha'))

    expect(entries).toEqual([
      'mc-compose/session|head',
      'mc-compose/session|revision|r2|dimension|nether|chunk|-1|2',
      'mc-compose/session|revision|r2|dimension|overworld|chunk|0|0',
    ])
  })

  it('exports a world opened from its checkpoint, which imports as the live revision', async () => {
    const storage = await newStorage()
    await run(storage, saveSession(session('alpha', 'r1', 1)))
    await run(storage, saveSession(session('alpha', 'r2', 2)))
    await Effect.runPromise(storage.remove(
      sessionChunkKey('alpha', 'r2', 'overworld', dimensionChunk('overworld', 0, 0, 1).chunk.coord),
    ))
    expect(Option.getOrThrow(await run(storage, openSession('alpha')))._tag).toBe('Checkpoint')

    await expectSameWorld(await exported(storage, 'alpha'), session('alpha', 'r1', 1))
  })

  it('exports the latest in-memory state while every write to the storage fails', async () => {
    const storage = await newStorage()
    await run(storage, saveSession(session('alpha')))
    const refuse = () => Effect.fail(new StorageError({ operation: 'commitBatch' }))
    const refusing: StorageService = { ...storage, put: refuse, remove: refuse, commitBatch: refuse }
    let seed = 42
    const coordinator = createSessionSaveCoordinator<SessionState>({
      archive: savedArchive(...session('alpha').chunks),
      snapshotResidents: async () => [dimensionChunk('overworld', 0, 0, 7)],
      currentGeneration: () => 0,
      snapshotState: async () => sessionState(seed),
      publish: async ({ state, chunks }) => {
        await run(refusing, saveSession({ ...session('alpha', 'r2'), state, chunks }))
      },
    })
    seed = 43
    await expect(coordinator.requestSave()).rejects.toBeInstanceOf(StorageError)
    const before = await Effect.runPromise(storage.keys)

    const { state, chunks } = await coordinator.capture()
    const input = { ...session('alpha', 'r3'), state, chunks }
    const file = await Effect.runPromise(exportSessionSnapshot(input, { exportedAt }))

    await expectSameWorld(file, input)
    expect((await reopen(file, 'alpha')).chunks[0]!.chunk.blocks[0]).toBe(7)
    expect(state.seed).toBe(43)
    expect(await Effect.runPromise(storage.keys)).toEqual(before)
  })

  it('fails without producing a file when the world exceeds the limit', async () => {
    const storage = await newStorage()
    await run(storage, saveSession(session('alpha')))

    const failure = await run(storage, exportSession('alpha', { exportedAt, maxBytes: SaveMaxBytes(1_000) }).pipe(Effect.flip))

    expect(worldExportFailureMessage(failure, 'ja')).toBe('この世界は大きすぎて書き出せません。')
    expect(worldExportFailureMessage(new Error('boom'), 'ja')).toBe('この世界を書き出せませんでした。')
  })

  it.each(['a/b', '100%', 'ネザーの世界', 'my world'])('round-trips the session id %s', async (sessionId) => {
    const storage = await newStorage()
    await run(storage, saveSession(session(sessionId)))

    const file = await exported(storage, sessionId)

    await expectSameWorld(file, session(sessionId))
    const target = await newStorage()
    await run(worldBundleStorage(target), importWorld(bundleOf(file)))
    expect(await Effect.runPromise(target.keys)).toContain(sessionHeadKey(sessionId))
  })

  it('returns nothing for a session that does not exist', async () => {
    expect(await run(await newStorage(), exportSession('missing', { exportedAt }))).toEqual(Option.none())
  })

  it('replaces characters a file name cannot hold', () => {
    expect(worldExportFileName('a/b\\c:d*e?f"g<h>i|j\n', exportedAt)).toBe('a_b_c_d_e_f_g_h_i_j_-2026-12-23.zip')
  })

  it('replaces characters a browser would replace itself', () => {
    expect(worldExportFileName('F03 At\u3000The~Furnace\u200d', exportedAt)).toBe('F03_At_The_Furnace_-2026-12-23.zip')
    expect(worldExportFileName('..home', exportedAt)).toBe('_home-2026-12-23.zip')
  })

  it('keeps keys outside the session prefix out of the bundle view', async () => {
    const storage = await newStorage()
    await run(storage, saveSession(session('alpha')))
    const head = Option.getOrThrow(await Effect.runPromise(storage.get(sessionHeadKey('alpha'))))
    await Effect.runPromise(storage.put(SaveKey('other/alpha/head'), head))

    const keys = await Effect.runPromise(worldBundleStorage(storage).keys)

    expect(keys.every((key) => key.startsWith('mc-compose%2Fsession/alpha/'))).toBe(true)
  })
})

describe('in-game export action', () => {
  const action = (capture: () => Promise<{ state: SessionState; chunks: SaveSessionInput['chunks'] }>) => {
    const messages: string[] = []
    const download = vi.fn<(blob: Blob, filename: string) => void>()
    const exportWorldFile = createHostWorldExport({
      capture,
      sessionId: 'alpha',
      metadata: { name: 'Alpha', mode: 'survival', difficulty: 'normal' },
      language: () => 'ja',
      exportedAt: () => exportedAt,
      download,
      notify: (message) => { messages.push(message) },
    })
    return { messages, download, exportWorldFile }
  }

  it('downloads one file for overlapping requests and names it in the notice', async () => {
    const capture = vi.fn(async () => ({ state: sessionState(42), chunks: session('alpha').chunks }))
    const { messages, download, exportWorldFile } = action(capture)

    await Promise.all([exportWorldFile(), exportWorldFile()])

    expect(capture).toHaveBeenCalledTimes(1)
    expect(download).toHaveBeenCalledTimes(1)
    expect(download.mock.calls[0]![1]).toBe('Alpha-2026-12-23.zip')
    expect(download.mock.calls[0]![0].type).toBe('application/zip')
    expect(messages).toEqual(['', '書き出しました（Alpha-2026-12-23.zip）'])
  })

  it('reports a failure instead of rejecting, and can be tried again', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const capture = vi.fn(async (): Promise<never> => { throw new Error('unstable') })
    const { messages, download, exportWorldFile } = action(capture)

    await exportWorldFile()
    await exportWorldFile()

    expect(capture).toHaveBeenCalledTimes(2)
    expect(download).not.toHaveBeenCalled()
    expect(messages).toEqual(['', 'この世界を書き出せませんでした。', '', 'この世界を書き出せませんでした。'])
    vi.restoreAllMocks()
  })

  it('shows the notice line only while it has a message', () => {
    const line = { textContent: '', hidden: false, setAttribute: vi.fn() } as unknown as HTMLElement
    const appendChild = vi.fn()
    const notify = createWorldExportNotice({ createElement: () => line } as unknown as Document, { appendChild })

    expect(line.hidden).toBe(true)
    notify('done')
    expect([line.textContent, line.hidden]).toEqual(['done', false])
    notify('')
    expect(line.hidden).toBe(true)
    expect(appendChild).toHaveBeenCalledWith(line)
  })
})
