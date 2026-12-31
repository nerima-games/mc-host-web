import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context, Effect } from 'effect'
import { makeInMemoryStorage, StoragePort } from '@nerima-games/mc-save'
import { createHostWorldVisit } from '../apps/web/entrypoints/host-world-visit'
import { bootTitle } from '../apps/web/entrypoints/host-boot'
import type { HostStartup } from '../apps/web/entrypoints/host-startup-errors'
import { sealSessionJournal } from '../apps/web/session-persistence'
import { createSessionSaveCoordinator } from '../apps/web/session-save-coordinator'
import { startHost } from '../apps/web/session-shell'
import { RequestedSessionNotFoundError } from '../apps/web/platform-adapters'
import { adoptUnloadJournal, writeUnloadJournal } from '../apps/web/unload-journal'
import { sessionState } from './fixtures/session-state'
import { savedArchive } from './helpers/chunk-archive'

const title = vi.hoisted(() => ({ dispose: vi.fn(async () => {}), changeLanguage: vi.fn() }))
vi.mock('../apps/web/entrypoints/host-boot', () => ({
  bootTitle: vi.fn(async () => title),
  requireElement: () => ({ hidden: false }),
  requireCanvas: () => ({ replaceWith: () => {}, cloneNode: () => ({}) }),
}))

const deferred = () => {
  let resolve = (): void => {}
  const promise = new Promise<void>((done) => { resolve = done })
  return { promise, resolve }
}

const setup = (boot: Parameters<typeof startHost>[1], locks?: LockManager, startAtTitle = false) => {
  const events = new EventTarget()
  const location = { href: 'https://example.test/?session=world', pathname: '/', search: '?session=world', assign: vi.fn(), reload: vi.fn() }
  if (startAtTitle) { location.href = 'https://example.test/'; location.search = '' }
  const update = (_state: unknown, _unused: string, href: string): void => {
    const url = new URL(href, location.href)
    location.href = url.href
    location.pathname = url.pathname
    location.search = url.search
  }
  const timers: Array<() => void> = []
  const setAttribute = vi.fn()
  const due: number[] = []
  let now = 0
  vi.stubGlobal('document', { body: { setAttribute } })
  vi.stubGlobal('window', {
    location,
    navigator: { locks },
    history: { pushState: update, replaceState: update },
    addEventListener: events.addEventListener.bind(events),
    removeEventListener: events.removeEventListener.bind(events),
    setTimeout: (callback: () => void, delay: number) => { timers.push(callback); due.push(now + delay); return timers.length },
    clearTimeout: (timer: number) => { due[timer - 1] = Infinity },
  })
  let cancel = (): void => {}
  const loading = { onCancel: (handler: () => void) => { cancel = handler }, suspend: vi.fn(), dispose: vi.fn() }
  const startup = { check: async () => ({ kind: 'memory' }), watchUncaughtErrors: () => {}, watchVersion: () => {} } as unknown as HostStartup
  const shown = vi.fn()
  const failed = vi.fn()
  startHost(startup, boot, loading, failed, undefined, shown)
  const advance = (ms: number): void => {
    now += ms
    for (const [index, deadline] of due.entries()) {
      if (deadline > now) continue
      due[index] = Infinity
      timers[index]?.()
    }
  }
  return { cancel: () => cancel(), events, location, timers, shown, failed, advance, setAttribute }
}

describe('session shell navigation', () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.clearAllMocks() })

  it('keeps the first history destination while saving and restores the matching URL', async () => {
    let leave = (): void => {}
    const quit = vi.fn()
    const boot = vi.fn<Parameters<typeof startHost>[1]>(async (_route, _storage, _release, _search, _signal, leaveSession) => {
      leave = leaveSession
      return { quiesce: async () => {}, close: async () => {}, quit }
    })
    const shell = setup(boot)
    await vi.waitFor(() => expect(boot).toHaveBeenCalledOnce())
    shell.location.href = 'https://example.test/?session=first'
    shell.location.search = '?session=first'
    shell.events.dispatchEvent(new Event('popstate'))
    shell.location.href = 'https://example.test/?session=second'
    shell.location.search = '?session=second'
    shell.events.dispatchEvent(new Event('popstate'))
    leave()
    await vi.waitFor(() => expect(boot).toHaveBeenCalledTimes(2))
    expect(boot.mock.calls[1]?.[0]).toEqual({ kind: 'load', sessionId: 'first' })
    expect(shell.location.search).toBe('?session=first')
    expect(quit).toHaveBeenCalledOnce()
  })

  it('forgets a destination when the player refuses to quit', async () => {
    let leave = (): void => {}
    const quit = vi.fn().mockReturnValueOnce(false).mockReturnValueOnce(true)
    const boot = vi.fn<Parameters<typeof startHost>[1]>(async (_route, _storage, _release, _search, _signal, leaveSession) => {
      leave = leaveSession
      return { quiesce: async () => {}, close: async () => {}, quit }
    })
    const shell = setup(boot)
    await vi.waitFor(() => expect(boot).toHaveBeenCalledOnce())
    shell.location.href = 'https://example.test/?session=first'
    shell.location.search = '?session=first'
    shell.events.dispatchEvent(new Event('popstate'))
    shell.location.href = 'https://example.test/?session=second'
    shell.location.search = '?session=second'
    shell.events.dispatchEvent(new Event('popstate'))
    leave()
    await vi.waitFor(() => expect(boot).toHaveBeenCalledTimes(2))
    expect(boot.mock.calls[1]?.[0]).toEqual({ kind: 'load', sessionId: 'second' })
    expect(shell.location.search).toBe('?session=second')
    expect(quit).toHaveBeenCalledTimes(2)
  })

  it('waits for a pending title before following a history destination', async () => {
    const finishing = deferred()
    vi.mocked(bootTitle).mockImplementationOnce(async () => { await finishing.promise; return title })
    const boot = vi.fn<Parameters<typeof startHost>[1]>(async () => ({ quiesce: async () => {}, close: async () => {}, quit: () => {} }))
    const shell = setup(boot, undefined, true)
    await vi.waitFor(() => expect(bootTitle).toHaveBeenCalledOnce())
    shell.location.href = 'https://example.test/?session=other'
    shell.location.search = '?session=other'
    shell.events.dispatchEvent(new Event('popstate'))
    expect(boot).not.toHaveBeenCalled()
    finishing.resolve()
    await vi.waitFor(() => expect(boot).toHaveBeenCalledOnce())
    expect(boot.mock.calls[0]?.[0]).toEqual({ kind: 'load', sessionId: 'other' })
    expect(shell.setAttribute).toHaveBeenCalledWith('data-mc-compose-boot', 'loading')
  })

  it('reloads a title restored from the back-forward cache once', async () => {
    const boot = vi.fn<Parameters<typeof startHost>[1]>(async () => undefined)
    const shell = setup(boot, undefined, true)
    await vi.waitFor(() => expect(shell.shown).toHaveBeenCalledOnce())
    const hidden = new Event('pagehide')
    Object.defineProperty(hidden, 'persisted', { value: true })
    shell.events.dispatchEvent(hidden)
    const shown = new Event('pageshow')
    Object.defineProperty(shown, 'persisted', { value: true })
    shell.events.dispatchEvent(shown)
    shell.events.dispatchEvent(shown)
    expect(shell.location.reload).toHaveBeenCalledOnce()
    expect(boot).not.toHaveBeenCalled()
  })

  it('reloads once after a released boot failure is restored', async () => {
    const released = deferred()
    const boot = vi.fn<Parameters<typeof startHost>[1]>(async (_route, _storage, release) => {
      const visit = createHostWorldVisit({ window, sessionId: 'world', releaseWorld: release, retainPageLifecycle: () => false })
      await visit.dispose()
      released.resolve()
      return undefined
    })
    const shell = setup(boot)
    await released.promise
    await vi.waitFor(() => expect(shell.timers.length).toBe(0))
    await new Promise<void>((resolve) => setTimeout(resolve, 0))
    shell.events.dispatchEvent(Object.assign(new Event('pagehide'), { persisted: true }))
    shell.events.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }))
    shell.events.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }))
    expect(shell.location.reload).toHaveBeenCalledOnce()
  })

  it('reloads once after a running visit crashes and releases', async () => {
    let visit: ReturnType<typeof createHostWorldVisit> | undefined
    const boot = vi.fn<Parameters<typeof startHost>[1]>(async (_route, _storage, release) => {
      visit = createHostWorldVisit({ window, sessionId: 'world', releaseWorld: release, retainPageLifecycle: () => true })
      return { quiesce: async () => {}, close: async () => {}, quit: () => {} }
    })
    const shell = setup(boot)
    await vi.waitFor(() => expect(visit).toBeDefined())
    await visit?.dispose()
    shell.events.dispatchEvent(Object.assign(new Event('pagehide'), { persisted: true }))
    shell.events.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }))
    shell.events.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }))
    expect(shell.location.reload).toHaveBeenCalledOnce()
  })

  it('does not navigate when only the title load remains after failed boot cleanup', async () => {
    const titleReady = deferred()
    vi.mocked(bootTitle).mockImplementationOnce(async () => { await titleReady.promise; return title })
    const boot = vi.fn<Parameters<typeof startHost>[1]>(async (_route, _storage, release, _search, _signal, _leave, _update, cleanupStarted) => {
      cleanupStarted()
      await release()
      throw new RequestedSessionNotFoundError('missing')
    })
    const shell = setup(boot)
    await vi.waitFor(() => expect(bootTitle).toHaveBeenCalledOnce())
    shell.advance(4_999)
    expect(shell.location.assign).not.toHaveBeenCalled()
    shell.advance(1)
    await Promise.resolve()
    expect(shell.location.assign).not.toHaveBeenCalled()
    titleReady.resolve()
    await vi.waitFor(() => expect(shell.shown).toHaveBeenCalledOnce())
    expect(shell.location.search).toBe('?loadError=missing-session')
  })

  it('navigates at the deadline when browser lock release confirmation is pending', async () => {
    const confirm = deferred()
    const releasing = deferred()
    const request = vi.fn(async (name: string, _options: LockOptions, callback: (lock: Lock | null) => unknown) => {
      const result = await callback({ name, mode: 'exclusive' })
      releasing.resolve()
      await confirm.promise
      return result
    }) as unknown as LockManager['request']
    const boot = vi.fn<Parameters<typeof startHost>[1]>(async (_route, _storage, release, _search, _signal, _leave, _update, cleanupStarted) => {
      cleanupStarted()
      await release()
      throw new RequestedSessionNotFoundError('missing')
    })
    const shell = setup(boot, { request, query: async () => ({}) } as LockManager)
    await releasing.promise
    shell.advance(4_999)
    expect(shell.location.assign).not.toHaveBeenCalled()
    shell.advance(1)
    await vi.waitFor(() => expect(shell.location.assign).toHaveBeenCalledExactlyOnceWith('./'))
    expect(shell.shown).not.toHaveBeenCalled()
    confirm.resolve()
    await Promise.resolve()
    expect(shell.shown).not.toHaveBeenCalled()
  })

  it('reloads after back-forward cache restoration while the world lock is pending', async () => {
    const acquired = deferred()
    const request = vi.fn(async (name: string, _options: LockOptions, callback: (lock: Lock | null) => unknown) => {
      await acquired.promise
      return callback({ name, mode: 'exclusive' })
    }) as unknown as LockManager['request']
    const boot = vi.fn<Parameters<typeof startHost>[1]>(async () => undefined)
    const shell = setup(boot, { request, query: async () => ({}) } as LockManager)
    await vi.waitFor(() => expect(request).toHaveBeenCalledOnce())
    const hidden = new Event('pagehide')
    Object.defineProperty(hidden, 'persisted', { value: true })
    shell.events.dispatchEvent(hidden)
    const shown = new Event('pageshow')
    Object.defineProperty(shown, 'persisted', { value: true })
    shell.events.dispatchEvent(shown)
    expect(shell.location.reload).toHaveBeenCalledOnce()
    acquired.resolve()
    await Promise.resolve()
    expect(boot).not.toHaveBeenCalled()
  })

  it('waits for an interrupted boot before showing the title', async () => {
    const finishing = deferred()
    const boot = vi.fn<Parameters<typeof startHost>[1]>(async (_route, _storage, release, _search, signal) => {
      await finishing.promise
      expect(signal.aborted).toBe(true)
      await release()
      return undefined
    })
    const shell = setup(boot)
    await vi.waitFor(() => expect(boot).toHaveBeenCalledOnce())
    expect(shell.setAttribute).toHaveBeenCalledWith('data-mc-compose-boot', 'loading')
    shell.cancel()
    expect(shell.shown).not.toHaveBeenCalled()
    finishing.resolve()
    await vi.waitFor(() => expect(shell.shown).toHaveBeenCalledOnce())
    expect(shell.failed).not.toHaveBeenCalled()
  })

  it('navigates instead of showing a title when boot fails without releasing its visit', async () => {
    const boot = vi.fn<Parameters<typeof startHost>[1]>(async () => { throw new Error('cleanup failed') })
    const shell = setup(boot)
    await vi.waitFor(() => expect(shell.location.assign).toHaveBeenCalledWith('./'))
    expect(shell.shown).not.toHaveBeenCalled()
  })

  it('starts the deadline when failed boot cleanup cannot confirm world release', async () => {
    const finishing = deferred()
    const boot = vi.fn<Parameters<typeof startHost>[1]>(async (_route, _storage, _release, _search, _signal, _leave, _updateUrl, cleanupStarted) => {
      cleanupStarted?.()
      await finishing.promise
      return undefined
    })
    const shell = setup(boot)
    await vi.waitFor(() => expect(boot).toHaveBeenCalledOnce())
    shell.advance(4_999)
    expect(shell.location.assign).not.toHaveBeenCalled()
    shell.advance(1)
    await vi.waitFor(() => expect(shell.location.assign).toHaveBeenCalledExactlyOnceWith('./'))
    finishing.resolve()
    expect(shell.shown).not.toHaveBeenCalled()
  })

  it('permits only the current boot generation to update the URL', async () => {
    let update = (_href: string): void => {}
    const finishing = deferred()
    const boot = vi.fn<Parameters<typeof startHost>[1]>(async (_route, _storage, _release, _search, _signal, _leave, updateUrl) => {
      update = updateUrl
      await finishing.promise
      return undefined
    })
    const shell = setup(boot)
    await vi.waitFor(() => expect(boot).toHaveBeenCalledOnce())
    update('/?session=current')
    expect(shell.location.search).toBe('?session=current')
    shell.cancel()
    shell.advance(5_000)
    await vi.waitFor(() => expect(shell.location.assign).toHaveBeenCalledOnce())
    update('/?session=stale')
    expect(shell.location.search).toBe('?session=current')
    finishing.resolve()
  })

  it('starts the exit deadline while an interrupted adoption batch is still pending', async () => {
    const finishing = deferred()
    const entered = deferred()
    const storage = Effect.runSync(makeInMemoryStorage)
    const values = new Map<string, string>()
    const local = {
      get length() { return values.size }, key: (index: number) => [...values.keys()][index] ?? null,
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => { values.set(key, value) },
      removeItem: (key: string) => { values.delete(key) }, clear: () => values.clear(),
    } satisfies Storage
    const sealed = Effect.runSync(sealSessionJournal({
      sessionId: 'world', revision: 'journal',
      metadata: { name: 'World', mode: 'survival', difficulty: 'normal' },
      state: sessionState(2), chunks: [],
    }))
    writeUnloadJournal(() => local, 'world', { version: 1, revision: 'journal', follows: [null], ...sealed })
    const page = new EventTarget()
    const boot = vi.fn<Parameters<typeof startHost>[1]>(async (_route, _storage, release, _search, signal) => {
      const visit = createHostWorldVisit({
        window: { addEventListener: page.addEventListener.bind(page), removeEventListener: page.removeEventListener.bind(page), location: { reload: () => {} } as Location },
        sessionId: 'world', releaseWorld: release,
      })
      const delayed = { ...storage, commitBatch: (mutations: Parameters<typeof storage.commitBatch>[0]) =>
        Effect.promise(() => { entered.resolve(); return finishing.promise }).pipe(Effect.andThen(storage.commitBatch(mutations))) }
      signal.addEventListener('abort', () => { void visit.dispose() }, { once: true })
      await Effect.runPromise(adoptUnloadJournal(() => local, 'world', () => !visit.superseded())
        .pipe(Effect.provideService(StoragePort, visit.adoptionStorage(delayed)), Effect.result))
      return undefined
    })
    const shell = setup(boot)
    await entered.promise
    shell.cancel()
    expect(shell.timers).toHaveLength(1)
    shell.advance(4_999)
    expect(shell.location.assign).not.toHaveBeenCalled()
    shell.advance(1)
    await vi.waitFor(() => expect(shell.location.assign).toHaveBeenCalledOnce())
    finishing.resolve()
    await Promise.resolve()
    expect(shell.shown).not.toHaveBeenCalled()
  })

  it('starts the exit deadline while the browser lock is still being acquired', async () => {
    const acquired = deferred()
    const request = vi.fn(async (name: string, _options: LockOptions, callback: (lock: Lock | null) => unknown) => {
      await acquired.promise
      return callback({ name, mode: 'exclusive' })
    }) as unknown as LockManager['request']
    const locks = { request, query: async () => ({}) } as LockManager
    const boot = vi.fn<Parameters<typeof startHost>[1]>(async () => undefined)
    const shell = setup(boot, locks)
    await vi.waitFor(() => expect(request).toHaveBeenCalledOnce())
    shell.cancel()
    expect(shell.timers).toHaveLength(1)
    shell.advance(4_999)
    expect(shell.location.assign).not.toHaveBeenCalled()
    shell.advance(1)
    await vi.waitFor(() => expect(shell.location.assign).toHaveBeenCalledOnce())
    acquired.resolve()
    await Promise.resolve()
    expect(boot).not.toHaveBeenCalled()
    expect(shell.shown).not.toHaveBeenCalled()
  })

  it('waits for a late lock acquisition to be released before showing the title', async () => {
    const acquired = deferred()
    const confirmed = deferred()
    const released = vi.fn()
    const request = vi.fn(async (name: string, _options: LockOptions, callback: (lock: Lock | null) => unknown) => {
      await acquired.promise
      const result = await callback({ name, mode: 'exclusive' })
      released()
      await confirmed.promise
      return result
    }) as unknown as LockManager['request']
    const locks = { request, query: async () => ({}) } as LockManager
    const boot = vi.fn<Parameters<typeof startHost>[1]>(async () => undefined)
    const shell = setup(boot, locks)
    await vi.waitFor(() => expect(request).toHaveBeenCalledOnce())
    shell.cancel()
    acquired.resolve()
    await vi.waitFor(() => expect(released, 'late lock release requested').toHaveBeenCalledOnce())
    for (let step = 0; step < 20; step += 1) await Promise.resolve()
    expect(shell.shown).not.toHaveBeenCalled()
    expect(boot).not.toHaveBeenCalled()
    confirmed.resolve()
    await vi.waitFor(() => expect(shell.shown).toHaveBeenCalledOnce())
    expect(released).toHaveBeenCalledOnce()
  })

  it('uses document navigation when a cancelled late lock release fails', async () => {
    const acquired = deferred()
    const request = vi.fn(async (name: string, _options: LockOptions, callback: (lock: Lock | null) => unknown) => {
      await acquired.promise
      await callback({ name, mode: 'exclusive' })
      throw new Error('release confirmation failed')
    }) as unknown as LockManager['request']
    const boot = vi.fn<Parameters<typeof startHost>[1]>(async () => undefined)
    const shell = setup(boot, { request, query: async () => ({}) } as LockManager)
    await vi.waitFor(() => expect(request).toHaveBeenCalledOnce())
    shell.cancel()
    acquired.resolve()
    await vi.waitFor(() => expect(shell.location.assign).toHaveBeenCalledWith('./'))
    expect(shell.failed).not.toHaveBeenCalled()
    expect(shell.shown).not.toHaveBeenCalled()
  })

  it('does not let a boot completed after pagehide return to the title', async () => {
    const finishing = deferred()
    let leave = (): void => {}
    let signal: AbortSignal | undefined
    const boot = vi.fn<Parameters<typeof startHost>[1]>(async (_route, _storage, _lock, _search, bootSignal, onLeave) => {
      signal = bootSignal
      leave = onLeave
      await finishing.promise
      return { quiesce: async () => {}, close: async () => {}, quit: onLeave }
    })
    const shell = setup(boot)
    await vi.waitFor(() => expect(boot).toHaveBeenCalledOnce())
    const beforeAbort = vi.fn(() => expect(signal?.aborted).toBe(false))
    shell.events.addEventListener('pagehide', beforeAbort)
    shell.events.dispatchEvent(new Event('pagehide'))
    expect(beforeAbort).toHaveBeenCalledOnce()
    await Promise.resolve()
    expect(signal?.aborted).toBe(true)
    finishing.resolve()
    await Promise.resolve()
    await Promise.resolve()
    leave()
    for (let step = 0; step < 20; step += 1) await Promise.resolve()
    expect(shell.shown).not.toHaveBeenCalled()
  })

  it('keeps the session open until both save and record queues finish', async () => {
    const saving = deferred()
    const close = vi.fn(async () => {})
    const boot = vi.fn<Parameters<typeof startHost>[1]>(async () => ({ quiesce: () => saving.promise, close, quit: () => {} }))
    const shell = setup(boot)
    await vi.waitFor(() => expect(boot).toHaveBeenCalledOnce())
    await vi.waitFor(() => expect(boot.mock.results[0]?.value).toBeDefined())
    shell.cancel()
    expect(close).not.toHaveBeenCalled()
    saving.resolve()
    await vi.waitFor(() => expect(shell.shown).toHaveBeenCalledOnce())
    expect(close).toHaveBeenCalledOnce()
    expect(shell.location.assign).not.toHaveBeenCalled()
  })

  it('navigates on the shared deadline without closing a busy session', async () => {
    const close = vi.fn(async () => {})
    const boot = vi.fn<Parameters<typeof startHost>[1]>(async () => ({ quiesce: () => new Promise(() => {}), close, quit: () => {} }))
    const shell = setup(boot)
    await vi.waitFor(() => expect(boot).toHaveBeenCalledOnce())
    await Promise.resolve()
    shell.cancel()
    await vi.waitFor(() => expect(shell.timers).toHaveLength(1))
    shell.timers[0]?.()
    await vi.waitFor(() => expect(shell.location.assign).toHaveBeenCalledWith('./'))
    expect(close).not.toHaveBeenCalled()
  })

  it('restores the latest session URL when back requests a save and quit', async () => {
    const quit = vi.fn()
    const boot = vi.fn<Parameters<typeof startHost>[1]>(async () => ({ quiesce: async () => {}, close: async () => {}, quit }))
    const shell = setup(boot)
    await vi.waitFor(() => expect(boot).toHaveBeenCalledOnce())
    await Promise.resolve()
    boot.mock.calls[0]?.[6]('./?session=world')
    shell.location.href = 'https://example.test/'
    shell.location.search = ''
    shell.events.dispatchEvent(new Event('popstate'))
    expect(quit).toHaveBeenCalledOnce()
    expect(shell.location.search).toBe('?session=world')
  })

  it('enters the world selected by browser history after the current session closes', async () => {
    const close = vi.fn(async () => {})
    const boot = vi.fn<Parameters<typeof startHost>[1]>(async (_route, _storage, _lock, _search, _signal, leave) => ({
      quiesce: async () => {}, close, quit: leave,
    }))
    const shell = setup(boot)
    await vi.waitFor(() => expect(boot).toHaveBeenCalledOnce())
    await Promise.resolve()
    shell.location.href = 'https://example.test/?session=other'
    shell.location.search = '?session=other'
    shell.events.dispatchEvent(new Event('popstate'))
    await vi.waitFor(() => expect(boot).toHaveBeenCalledTimes(2))
    expect(close).toHaveBeenCalledOnce()
    expect(boot.mock.calls[1]?.[0]).toEqual({ kind: 'load', sessionId: 'other' })
    expect(shell.shown).not.toHaveBeenCalled()
  })

  it('waits for save, record, and browser release before entering a history destination', async () => {
    const sweep = deferred()
    const record = deferred()
    const sweepStarted = vi.fn()
    const recordStarted = vi.fn()
    const released = vi.fn()
    const confirmed = deferred()
    const request = vi.fn(async (name: string, _options: LockOptions, callback: (lock: Lock | null) => unknown) => {
      const result = await callback({ name, mode: 'exclusive' })
      released()
      await confirmed.promise
      return result
    }) as unknown as LockManager['request']
    const locks = { request, query: async () => ({}) } as LockManager
    const page = new EventTarget()
    const port = Effect.runSync(makeInMemoryStorage)
    const delayed = { ...port, readBatch: (keys: Parameters<typeof port.readBatch>[0]) =>
      Effect.promise(() => { recordStarted(); return record.promise }).pipe(Effect.andThen(port.readBatch(keys))) }
    const boot = vi.fn<Parameters<typeof startHost>[1]>(async (_route, _storage, release, _search, _signal, leave) => {
      const visit = createHostWorldVisit({
        window: { addEventListener: page.addEventListener.bind(page), removeEventListener: page.removeEventListener.bind(page), location: { reload: () => {} } as Location },
        sessionId: 'world', releaseWorld: release,
      })
      visit.begin({ metadata: { name: 'World', mode: 'survival', difficulty: 'normal' }, savedBefore: false, storage: Context.make(StoragePort, delayed) })
      const coordinator = createSessionSaveCoordinator({
        archive: savedArchive(), snapshotResidents: async () => [], currentGeneration: () => 0,
        snapshotState: async () => 0, publish: async () => {},
        sweep: () => { sweepStarted(); return sweep.promise },
        onPublished: () => visit.saved(),
      })
      await coordinator.requestSave()
      await coordinator.requestSave()
      return {
        quiesce: async () => { await coordinator.quiesce(); await visit.quiesce() },
        close: async () => { await visit.dispose() },
        quit: leave,
      }
    })
    const shell = setup(boot, locks)
    await vi.waitFor(() => expect(boot).toHaveBeenCalledOnce())
    await vi.waitFor(() => expect(recordStarted, 'world record readBatch started').toHaveBeenCalled())
    await vi.waitFor(() => expect(sweepStarted, 'save sweep started').toHaveBeenCalledOnce())
    for (let step = 0; step < 20; step += 1) await Promise.resolve()
    shell.location.href = 'https://example.test/?session=other'
    shell.location.search = '?session=other'
    shell.events.dispatchEvent(new Event('popstate'))
    expect(boot).toHaveBeenCalledOnce()
    sweep.resolve()
    await Promise.resolve()
    expect(boot).toHaveBeenCalledOnce()
    record.resolve()
    await vi.waitFor(() => expect(released, 'browser lock callback completed').toHaveBeenCalledOnce())
    for (let step = 0; step < 20; step += 1) await Promise.resolve()
    expect(boot).toHaveBeenCalledOnce()
    expect(request).toHaveBeenCalledOnce()
    confirmed.resolve()
    await vi.waitFor(() => expect(boot).toHaveBeenCalledTimes(2))
    expect(boot.mock.calls[1]?.[0]).toEqual({ kind: 'load', sessionId: 'other' })
  })
})
