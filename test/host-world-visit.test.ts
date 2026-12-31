import { WorldId } from '@nerima-games/mc-kernel'
import { loadWorldIndexEntry, makeInMemoryStorage, StoragePort, type StorageService } from '@nerima-games/mc-save'
import { Context, Effect, Option } from 'effect'
import { describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'

import { createHostWorldVisit } from '../apps/web/entrypoints/host-world-visit'
import { createSessionSaveCoordinator } from '../apps/web/session-save-coordinator'
import { savedArchive } from './helpers/chunk-archive'
import * as boot from '../apps/web/entrypoints/host-boot'

const metadata = { name: 'World', mode: 'survival', difficulty: 'normal' } as const

const makeVisit = (times: ReadonlyArray<number>, port: StorageService = Effect.runSync(makeInMemoryStorage), retainPageLifecycle = () => false) => {
  const storage = Context.make(StoragePort, port)
  const remaining = [...times]
  const page = new EventTarget()
  const reload = vi.fn()
  const releaseWorld = vi.fn(async () => {})
  const visit = createHostWorldVisit({
    window: { addEventListener: page.addEventListener.bind(page), removeEventListener: page.removeEventListener.bind(page), location: { reload } as unknown as Location },
    sessionId: 'a',
    releaseWorld,
    retainPageLifecycle,
    now: () => remaining.shift() ?? 0,
  })
  const read = () => Effect.runPromise(Effect.provide(loadWorldIndexEntry(WorldId('a')), storage))
  const emit = (type: 'pagehide' | 'pageshow', persisted: boolean) =>
    page.dispatchEvent(Object.assign(new Event(type), { persisted }))
  return { visit, storage, read, emit, reload, releaseWorld }
}

describe('host world visit', () => {
  it('reloads a persisted page once after pagehide and disposal', async () => {
    const { visit, emit, reload } = makeVisit([])
    emit('pagehide', true)
    await visit.dispose()
    emit('pageshow', true)
    emit('pageshow', true)
    expect(reload).toHaveBeenCalledOnce()
    expect(visit.superseded()).toBe(true)
  })

  it('holds the lock on pagehide until an accepted save sweep finishes', async () => {
    let resume = (): void => {}
    const blocked = new Promise<void>((resolve) => { resume = resolve })
    let notify = (): void => {}
    const entered = new Promise<void>((resolve) => { notify = resolve })
    const coordinator = createSessionSaveCoordinator({
      archive: savedArchive(), snapshotResidents: async () => [], currentGeneration: () => 0,
      snapshotState: async () => 0, publish: async () => {},
      sweep: () => { notify(); return blocked },
    })
    const { visit, emit, releaseWorld } = makeVisit([])
    visit.drainWith(coordinator.quiesce)
    await coordinator.requestSave()
    await coordinator.requestSave()
    await entered
    emit('pagehide', false)
    expect(releaseWorld).not.toHaveBeenCalled()
    resume()
    await vi.waitFor(() => expect(releaseWorld).toHaveBeenCalledOnce())
  })

  it('holds the lock on pagehide until an accepted world record update finishes', async () => {
    let resume = (): void => {}
    const blocked = new Promise<void>((resolve) => { resume = resolve })
    let notify = (): void => {}
    const entered = new Promise<void>((resolve) => { notify = resolve })
    const port = Effect.runSync(makeInMemoryStorage)
    const delayed: StorageService = {
      ...port,
      commitBatch: (mutations) => Effect.promise(() => { notify(); return blocked }).pipe(Effect.andThen(port.commitBatch(mutations))),
    }
    const { visit, storage, emit, releaseWorld } = makeVisit([1_000], delayed)
    visit.begin({ metadata, savedBefore: false, storage })
    await entered
    emit('pagehide', false)
    expect(releaseWorld).not.toHaveBeenCalled()
    resume()
    await vi.waitFor(() => expect(releaseWorld).toHaveBeenCalledOnce())
  })

  it('waits for queued world records and prevents new writes after quiescing', async () => {
    let release = (): void => {}
    const blocked = new Promise<void>((resolve) => { release = resolve })
    const port = Effect.runSync(makeInMemoryStorage)
    const delayed: StorageService = {
      ...port,
      get: (key) => Effect.promise(() => blocked).pipe(Effect.andThen(port.get(key))),
    }
    const { visit, storage } = makeVisit([1_000, 2_000], delayed)
    visit.begin({ metadata, savedBefore: false, storage })
    let settled = false
    const quiet = visit.quiesce().then(() => { settled = true })
    visit.saved()
    await Promise.resolve()
    expect(settled).toBe(false)
    release()
    await quiet
    expect(settled).toBe(true)
    const recorded = await makeVisit([], port).read()
    expect(Option.getOrThrow(recorded)).toMatchObject({ lastPlayedAt: 1_000, playTimeMs: 0 })
  })

  it('reloads after a preview frame fails before start', async () => {
    const attributes = new Map<string, string>([['data-mc-compose-boot', 'loading']])
    const body = { getAttribute: (name: string) => attributes.get(name) ?? null, setAttribute: (name: string, value: string) => { attributes.set(name, value) } }
    const banner = { textContent: '', setAttribute: () => {} }
    vi.stubGlobal('document', { body, getElementById: () => banner })
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const crash = vi.fn()
      const loading = boot.createHostLoading(crash)
      loading.failBoot('a frame failed')
      expect(crash).not.toHaveBeenCalled()
      const { visit, emit, reload, releaseWorld } = makeVisit([], undefined, () => boot.retainFailedVisit(body, false))
      await visit.dispose()
      emit('pagehide', true)
      emit('pageshow', true)
      emit('pageshow', true)
      expect(releaseWorld).toHaveBeenCalledOnce()
      expect(reload).toHaveBeenCalledOnce()
    } finally {
      error.mockRestore()
      vi.unstubAllGlobals()
    }
  })

  it('reloads after a stopped visit is restored from bfcache', async () => {
    const { visit, emit, reload } = makeVisit([], undefined, () => true)
    await visit.dispose()
    emit('pagehide', true)
    emit('pageshow', true)
    expect(reload).toHaveBeenCalledOnce()
  })

  it('offers the journal on pagehide while disposal waits for a save', async () => {
    const { visit, emit, releaseWorld } = makeVisit([])
    let finish = (): void => {}
    const saving = new Promise<void>((resolve) => { finish = resolve })
    const journal = vi.fn()
    visit.beforeRelease(journal)
    visit.drainWith(() => saving)
    const closing = visit.dispose()
    emit('pagehide', true)
    emit('pagehide', true)
    expect(journal).toHaveBeenCalledOnce()
    expect(visit.superseded()).toBe(true)
    expect(releaseWorld).not.toHaveBeenCalled()
    finish()
    await closing
    expect(releaseWorld).toHaveBeenCalledOnce()
  })

  it('rejects new adoption writes during disposal without invalidating the save', async () => {
    let resume = (): void => {}
    const saving = new Promise<void>((resolve) => { resume = resolve })
    const port = Effect.runSync(makeInMemoryStorage)
    const { visit, releaseWorld } = makeVisit([], port)
    visit.drainWith(() => saving)
    const closing = visit.dispose()
    expect(visit.superseded()).toBe(false)
    await expect(Effect.runPromise(visit.adoptionStorage(port).commitBatch([]))).rejects.toThrow()
    expect(releaseWorld).not.toHaveBeenCalled()
    resume()
    await closing
    expect(releaseWorld).toHaveBeenCalledOnce()
  })

  it('waits for a world record queued by an accepted save during disposal', async () => {
    let finishSave = (): void => {}
    let finishRecord = (): void => {}
    let recordStarted = (): void => {}
    const saving = new Promise<void>((resolve) => { finishSave = resolve })
    const record = new Promise<void>((resolve) => { finishRecord = resolve })
    const started = new Promise<void>((resolve) => { recordStarted = resolve })
    const port = Effect.runSync(makeInMemoryStorage)
    const delayed: StorageService = {
      ...port,
      commitBatch: (mutations) => Effect.promise(() => { recordStarted(); return record }).pipe(Effect.andThen(port.commitBatch(mutations))),
    }
    const { visit, storage, releaseWorld } = makeVisit([1_000], delayed)
    visit.create({ metadata: () => metadata, storage })
    visit.drainWith(async () => { await saving; visit.saved() })
    const closing = visit.dispose()
    finishSave()
    await started
    expect(releaseWorld).not.toHaveBeenCalled()
    finishRecord()
    await closing
    expect(releaseWorld).toHaveBeenCalledOnce()
  })
  it('reloads a persisted page while disposal awaits lock confirmation', async () => {
    const { visit, emit, releaseWorld, reload } = makeVisit([])
    let confirm = (): void => {}
    releaseWorld.mockImplementation(() => new Promise<void>((resolve) => { confirm = resolve }))
    const closing = visit.dispose()
    emit('pagehide', true)
    emit('pageshow', true)
    expect(reload).toHaveBeenCalledOnce()
    expect(releaseWorld).toHaveBeenCalledOnce()
    confirm()
    await closing
  })

  it.each(['dispose', 'pagehide'] as const)('releases once when %s occurs first', (first) => {
    const { visit, emit, releaseWorld, reload } = makeVisit([])
    if (first === 'pagehide') emit('pagehide', false)
    else visit.dispose()
    visit.dispose()
    emit('pagehide', false)
    emit('pageshow', true)
    expect(releaseWorld).toHaveBeenCalledOnce()
    expect(reload).not.toHaveBeenCalled()
    expect(visit.superseded()).toBe(true)
  })

  it('registers the save coordinator pagehide callback in the host entrypoint', () => {
    const main = readFileSync(new URL('../apps/web/main.ts', import.meta.url), 'utf8')
    expect(main).toContain('worldVisit.beforeRelease(saveCoordinator.pagehide)')
  })

  it('writes the journal before releasing the world lock', () => {
    const { visit, emit, releaseWorld } = makeVisit([])
    const journal = vi.fn(() => expect(visit.superseded()).toBe(false))
    releaseWorld.mockImplementation(async () => { expect(visit.superseded()).toBe(true) })
    visit.beforeRelease(journal)
    emit('pagehide', false)
    expect(journal).toHaveBeenCalledOnce()
    expect(releaseWorld).toHaveBeenCalledOnce()
    expect(journal.mock.invocationCallOrder[0]).toBeLessThan(releaseWorld.mock.invocationCallOrder[0]!)
  })

  it('marks the world given up even when the journal callback throws', () => {
    let pagehide: (() => void) | undefined
    const releaseWorld = vi.fn(async () => {})
    const visit = createHostWorldVisit({
      window: {
        addEventListener: ((type: string, listener: (event: PageTransitionEvent) => void) => {
          if (type === 'pagehide') pagehide = () => listener(Object.assign(new Event('pagehide'), { persisted: false }) as PageTransitionEvent)
        }) as Window['addEventListener'],
        removeEventListener: (() => {}) as Window['removeEventListener'],
        location: { reload: () => {} } as unknown as Location,
      },
      sessionId: 'a',
      releaseWorld: async () => { expect(visit.superseded()).toBe(true); await releaseWorld() },
    })
    visit.beforeRelease(() => { throw new Error('journal failed') })
    expect(() => pagehide?.()).toThrow('journal failed')
    expect(releaseWorld).toHaveBeenCalledOnce()
    expect(visit.superseded()).toBe(true)
  })

  it('releases the lock on pagehide before a journal callback is installed', () => {
    const { emit, releaseWorld } = makeVisit([])
    emit('pagehide', false)
    expect(releaseWorld).toHaveBeenCalledOnce()
  })

  it('leaves a started visit unfinished until everything is saved', async () => {
    const { visit, storage, read } = makeVisit([1_000, 4_000])
    visit.begin({ metadata, savedBefore: false, storage })
    await vi.waitFor(async () => expect(Option.getOrThrow(await read()).teardownComplete).toBe(false))
    await visit.finish()
    expect(Option.getOrThrow(await read())).toMatchObject({ teardownComplete: true, playTimeMs: 3_000 })
  })

  it('counts the time once when leaving takes two attempts', async () => {
    const { visit, storage, read } = makeVisit([1_000, 4_000, 6_000])
    visit.begin({ metadata, savedBefore: false, storage })
    await visit.finish()
    await visit.finish()
    expect(Option.getOrThrow(await read()).playTimeMs).toBe(5_000)
  })

  it('adds up the time of three visits that end by closing the tab', async () => {
    const port = Effect.runSync(makeInMemoryStorage)
    const visits = [[1_000, 3_000, 6_000], [10_000, 11_000], [20_000, 24_000]]
    for (const [index, times] of visits.entries()) {
      const { visit, storage } = makeVisit(times, port)
      visit.begin({ metadata, savedBefore: index > 0, storage })
      times.slice(1).forEach(() => visit.saved())
      const lastSave = times.at(-1)
      await vi.waitFor(async () => {
        expect(Option.getOrThrow(await makeVisit([], port).read()).lastPlayedAt).toBe(lastSave)
      })
    }
    expect(Option.getOrThrow(await makeVisit([], port).read())).toMatchObject({
      createdAt: 1_000, lastPlayedAt: 24_000, playTimeMs: 10_000, teardownComplete: false,
    })
  })

  it('leaves a finished visit finished when a save completes late', async () => {
    const { visit, storage, read } = makeVisit([1_000, 4_000, 5_000])
    visit.begin({ metadata, savedBefore: false, storage })
    await visit.finish()
    visit.saved()
    await vi.waitFor(async () => {
      expect(Option.getOrThrow(await read())).toMatchObject({ teardownComplete: true, playTimeMs: 4_000 })
    })
  })

  it('counts time whose record could not be written in the next record', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const port = Effect.runSync(makeInMemoryStorage)
    let denied = false
    const flaky = new Proxy(port, {
      get: (target, key) => {
        if (denied) throw new Error('storage denied')
        return Reflect.get(target, key)
      },
    })
    const { visit, storage } = makeVisit([1_000, 4_000, 6_000], flaky)
    visit.begin({ metadata, savedBefore: false, storage })
    await vi.waitFor(async () => expect(Option.isSome(await makeVisit([], port).read())).toBe(true))
    denied = true
    visit.saved()
    await vi.waitFor(() => expect(error).toHaveBeenCalled())
    denied = false
    await visit.finish()
    expect(Option.getOrThrow(await makeVisit([], port).read()).playTimeMs).toBe(5_000)
    error.mockRestore()
  })

  it('records a new world at its first save, before play starts', async () => {
    const { visit, storage, read } = makeVisit([1_000])
    visit.create({ metadata: () => metadata, storage })
    visit.saved()
    await vi.waitFor(async () => {
      expect(Option.getOrThrow(await read())).toMatchObject({
        createdAt: 1_000, lastPlayedAt: 1_000, playTimeMs: 0, teardownComplete: true,
      })
    })
  })

  it('counts play time from zero for a world left before it was first played', async () => {
    const port = Effect.runSync(makeInMemoryStorage)
    const first = makeVisit([1_000], port)
    first.visit.create({ metadata: () => metadata, storage: first.storage })
    first.visit.saved()
    await vi.waitFor(async () => expect(Option.isSome(await first.read())).toBe(true))

    const second = makeVisit([5_000, 8_000], port)
    second.visit.begin({ metadata, savedBefore: true, storage: second.storage })
    await second.visit.finish()
    expect(Option.getOrThrow(await second.read())).toMatchObject({ createdAt: 1_000, playTimeMs: 3_000 })
  })

  it('records a new world at a later save when the first record could not be written', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const port = Effect.runSync(makeInMemoryStorage)
    let denied = true
    const flaky = new Proxy(port, {
      get: (target, key) => {
        if (denied) throw new Error('storage denied')
        return Reflect.get(target, key)
      },
    })
    const { visit, storage } = makeVisit([1_000, 2_000], flaky)
    visit.create({ metadata: () => metadata, storage })
    visit.saved()
    await vi.waitFor(() => expect(error).toHaveBeenCalled())
    denied = false
    visit.saved()
    await vi.waitFor(async () => {
      expect(Option.getOrThrow(await makeVisit([], port).read()).createdAt).toBe(2_000)
    })
    error.mockRestore()
  })

  it('records nothing for a saved world the player never entered', async () => {
    const { visit, read } = makeVisit([1_000])
    visit.saved()
    await visit.finish()
    expect(Option.isNone(await read())).toBe(true)
  })

  it('records nothing for a world the player never entered', async () => {
    const { visit, read } = makeVisit([1_000])
    await visit.finish()
    expect(Option.isNone(await read())).toBe(true)
  })

  it('gives the world up with the page, and enters it anew when the browser brings the page back', () => {
    const { visit, emit, reload, releaseWorld } = makeVisit([])
    emit('pageshow', false)
    expect(reload).not.toHaveBeenCalled()
    expect(releaseWorld).not.toHaveBeenCalled()

    emit('pagehide', true)
    expect(releaseWorld).toHaveBeenCalledOnce()
    expect(visit.superseded()).toBe(true)

    emit('pageshow', true)
    expect(reload).toHaveBeenCalledOnce()
    expect(visit.superseded()).toBe(true)
  })

  it('lets the player leave when the record cannot be written', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { visit } = makeVisit([1_000, 2_000])
    const broken = Context.make(StoragePort, new Proxy({} as StorageService, {
      get: () => { throw new Error('storage denied') },
    }))
    visit.begin({ metadata, savedBefore: false, storage: broken })
    await expect(visit.finish()).resolves.toBeUndefined()
    expect(error).toHaveBeenCalled()
    error.mockRestore()
  })
})
