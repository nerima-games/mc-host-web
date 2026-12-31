import { SCREEN_STRINGS, type QuitViewCallbacks, type QuitViewModel, type StartupErrorCallbacks, type StartupErrorModel } from '@nerima-games/mx-ui'
import { Result } from 'effect'
import { afterEach, describe, expect, it, vi } from 'vitest'

const views = vi.hoisted(() => ({
  startup: undefined as undefined | { callbacks: StartupErrorCallbacks; render: (model: StartupErrorModel | undefined) => void },
  quit: undefined as undefined | { callbacks: QuitViewCallbacks; render: (model: QuitViewModel | undefined) => void },
}))

vi.mock('@nerima-games/mx-ui', async (importOriginal) => ({
  ...await importOriginal<typeof import('@nerima-games/mx-ui')>(),
  createStartupErrorView: (_factory: unknown, _parent: unknown, callbacks: StartupErrorCallbacks) => {
    views.startup = { callbacks, render: vi.fn() }
    return { root: {}, render: views.startup.render, destroy: () => {} }
  },
  createQuitView: (_factory: unknown, _parent: unknown, callbacks: QuitViewCallbacks) => {
    views.quit = { callbacks, render: vi.fn() }
    return { root: {}, render: views.quit.render, destroy: () => {} }
  },
}))

import { createHostLoading } from '../apps/web/entrypoints/host-boot'
import { createHostStartup } from '../apps/web/entrypoints/host-startup-errors'
import { ASSET_MISSING_EVENT } from '../apps/web/music-assets'

type Environment = {
  /** False makes the storage probe fail as a browser that blocks site data does. */
  readonly storageWorks?: boolean
  readonly rememberedChoice?: boolean
  readonly publishedVersion?: string
  readonly language?: 'ja' | 'en'
}

const makeStartup = (environment: Environment = {}) => {
  const reload = vi.fn()
  const assign = vi.fn()
  const events = new EventTarget()
  // False once a beforeunload listener has asked the browser to confirm.
  const closes = (): boolean => events.dispatchEvent(new Event('beforeunload', { cancelable: true }))
  const choices = new Map(environment.rememberedChoice === true ? [['key', 'true']] : [])
  const factory = {
    open: () => {
      if (environment.storageWorks === false) throw new Error('blocked')
      const request = { result: { close: () => {} }, onsuccess: undefined as undefined | (() => void), onerror: undefined }
      queueMicrotask(() => request.onsuccess?.())
      return request
    },
    deleteDatabase: () => {},
  }
  const document = {
    body: { getAttribute: () => 'session' },
    documentElement: { lang: environment.language ?? 'ja' },
    createElement: () => ({ getContext: () => ({ getExtension: () => null }) }),
  } as unknown as Document
  const window = {
    addEventListener: events.addEventListener.bind(events),
    removeEventListener: events.removeEventListener.bind(events),
    location: { reload, assign },
    indexedDB: factory,
    sessionStorage: { getItem: () => choices.get('key') ?? null, setItem: (_key: string, value: string) => { choices.set('key', value) } },
    setTimeout: (run: () => void, ms: number) => setTimeout(run, ms),
    clearTimeout: (id: ReturnType<typeof setTimeout>) => clearTimeout(id),
    setInterval: (run: () => void, ms: number) => setInterval(run, ms),
    clearInterval: (id: ReturnType<typeof setInterval>) => clearInterval(id),
    fetch: async () => ({ ok: true, json: async () => ({ version: environment.publishedVersion ?? '1.0.0' }) }),
  } as unknown as { top: unknown; self: unknown } & globalThis.Window & typeof globalThis
  Object.assign(window, { top: window, self: window })
  const parent = { hidden: true } as unknown as HTMLElement
  const startup = createHostStartup({ document, window, parent, version: '1.0.0', worldSeed: 1 })
  return { startup, reload, assign, parent, closes, emit: (event: Event) => events.dispatchEvent(event) }
}

/** Chooses "play without saving", as a browser that blocks storage leads the player to. */
const playInMemory = async (environment: Environment = {}) => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const made = makeStartup({ ...environment, storageWorks: false })
  const chosen = made.startup.check()
  await vi.waitFor(() => expect(views.startup?.render).toHaveBeenCalledWith({ kind: 'storage' }))
  views.startup?.callbacks.playWithoutSaving()
  await expect(chosen).resolves.toEqual({ kind: 'memory' })
  return made
}

const hooks = (save: () => Promise<void>, exportWorld = async (): Promise<Result.Result<void, string>> => Result.succeed(undefined)) => {
  const release = vi.fn()
  return { save, stop: vi.fn(), discardJournal: vi.fn(), lastSavedAtMillis: () => 0, worldName: () => 'World', exportWorld, hold: vi.fn(() => release), release }
}

afterEach(() => {
  views.startup = undefined
  views.quit = undefined
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('host startup errors', () => {
  it('keeps the page and shows the S13 failure when saving before a reload fails', async () => {
    const { startup, reload, parent } = makeStartup()
    const save = vi.fn<() => Promise<void>>().mockRejectedValueOnce(new Error('quota')).mockResolvedValue()
    startup.attachSession(hooks(save))

    views.startup?.callbacks.saveAndReload()
    await vi.waitFor(() => expect(views.quit?.render).toHaveBeenCalledWith(expect.objectContaining({ phase: 'failed', step: 0 })))
    expect(reload).not.toHaveBeenCalled()
    expect(parent.hidden).toBe(false)

    views.quit?.callbacks.retry()
    await vi.waitFor(() => expect(reload).toHaveBeenCalledTimes(1))
  })

  it('stays on a failed save after the export and reloads only when told to quit', async () => {
    const { startup, reload } = makeStartup()
    const exportWorld = vi.fn<() => Promise<Result.Result<void, string>>>()
      .mockResolvedValueOnce(Result.fail('too large'))
      .mockResolvedValue(Result.succeed(undefined))
    startup.attachSession(hooks(async () => { throw new Error('quota') }, exportWorld))
    views.startup?.callbacks.saveAndReload()
    await vi.waitFor(() => expect(views.quit?.render).toHaveBeenCalledWith(expect.objectContaining({ reason: 'quota' })))

    views.quit?.callbacks.exportThenQuit()
    await vi.waitFor(() => expect(views.quit?.render).toHaveBeenCalledWith(expect.objectContaining({ reason: 'too large' })))
    expect(reload).not.toHaveBeenCalled()

    views.quit?.callbacks.exportThenQuit()
    await vi.waitFor(() => expect(exportWorld).toHaveBeenCalledTimes(2))
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(reload).not.toHaveBeenCalled()

    views.quit?.callbacks.quitWithoutSaving()
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('keeps a crashed session alive for a retry when its save fails, then leaves for the title', async () => {
    const { startup, assign, reload } = makeStartup()
    const save = vi.fn<() => Promise<void>>().mockRejectedValueOnce(new Error('quota')).mockResolvedValue()
    const session = hooks(save)
    startup.attachSession(session)

    startup.crash('unexpected')
    await vi.waitFor(() => expect(views.quit?.render).toHaveBeenCalledWith(expect.objectContaining({ phase: 'failed', reason: 'quota' })))
    expect(session.stop).not.toHaveBeenCalled()

    views.quit?.callbacks.retry()
    await vi.waitFor(() => expect(assign).toHaveBeenCalledExactlyOnceWith('./'))
    expect(reload).not.toHaveBeenCalled()
    expect(session.stop).toHaveBeenCalledTimes(1)
  })

  it('discards the journal before a crashed session stops when quitting without saving', async () => {
    const { startup, assign } = makeStartup()
    const session = hooks(async () => { throw new Error('quota') })
    session.stop.mockImplementation(() => { expect(session.discardJournal).toHaveBeenCalledOnce() })
    startup.attachSession(session)
    startup.crash('unexpected')
    await vi.waitFor(() => expect(views.quit?.render).toHaveBeenCalledWith(expect.objectContaining({ phase: 'failed' })))
    views.quit?.callbacks.quitWithoutSaving()
    expect(session.discardJournal).toHaveBeenCalledOnce()
    expect(session.stop).toHaveBeenCalledOnce()
    expect(assign).toHaveBeenCalledExactlyOnceWith('./')
  })

  it('leaves for the title after a crash only once the save has finished', async () => {
    const { startup, assign } = makeStartup()
    let finish = (): void => {}
    startup.attachSession(hooks(() => new Promise<void>((resolve) => { finish = resolve })))
    startup.crash('unexpected')

    views.startup?.callbacks.toTitle()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(assign).not.toHaveBeenCalled()
    expect(views.quit?.render).toHaveBeenLastCalledWith(expect.objectContaining({ phase: 'running', step: 0 }))

    finish()
    await vi.waitFor(() => expect(assign).toHaveBeenCalledExactlyOnceWith('./'))
  })

  it('stays on the failure when the crash save fails after the title was asked for', async () => {
    const { startup, assign, reload } = makeStartup()
    let fail = (_error: Error): void => {}
    startup.attachSession(hooks(() => new Promise<void>((_resolve, reject) => { fail = reject })))
    startup.crash('unexpected')
    views.startup?.callbacks.toTitle()

    fail(new Error('quota'))
    await vi.waitFor(() => expect(views.quit?.render).toHaveBeenLastCalledWith(expect.objectContaining({ phase: 'failed' })))
    expect(assign).not.toHaveBeenCalled()

    views.quit?.callbacks.quitWithoutSaving()
    expect(assign).toHaveBeenCalledExactlyOnceWith('./')
    expect(reload).not.toHaveBeenCalled()
  })

  it.each([
    ['the title', 'toTitle'],
    ['a reload', 'saveAndReload'],
  ] as const)('offers the failure choices when a save before %s takes 10 seconds, and still leaves when it succeeds', async (_name, action) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const { startup, assign, reload } = makeStartup()
    let finish = (): void => {}
    startup.attachSession(hooks(() => new Promise<void>((resolve) => { finish = resolve })))
    if (action === 'toTitle') startup.crash('unexpected')
    views.startup?.callbacks[action]()

    await vi.advanceTimersByTimeAsync(9_999)
    expect(views.quit?.render).not.toHaveBeenCalledWith(expect.objectContaining({ phase: 'failed' }))
    await vi.advanceTimersByTimeAsync(1)
    expect(views.quit?.render).toHaveBeenLastCalledWith(expect.objectContaining({ phase: 'failed', reason: SCREEN_STRINGS['save.reason.other'].ja }))
    expect(assign).not.toHaveBeenCalled()
    expect(reload).not.toHaveBeenCalled()

    finish()
    await vi.advanceTimersByTimeAsync(0)
    expect(action === 'toTitle' ? assign : reload).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['the export succeeds', 'saved', Result.succeed(undefined)],
    ['the export fails but the save succeeded', 'saved', Result.fail('too large')],
  ] as const)('waits for the export when a slow crash save settles first, and leaves once %s', async (_name, _save, exported) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const { startup, assign } = makeStartup()
    const pendingSave = Promise.withResolvers<void>()
    const pendingExport = Promise.withResolvers<Result.Result<void, string>>()
    const session = hooks(() => pendingSave.promise, () => pendingExport.promise)
    startup.attachSession(session)
    startup.crash('unexpected')
    views.startup?.callbacks.toTitle()
    await vi.advanceTimersByTimeAsync(10_000)
    views.quit?.callbacks.exportThenQuit()

    pendingSave.resolve()
    await vi.advanceTimersByTimeAsync(0)
    expect(assign).not.toHaveBeenCalled()
    expect(session.stop).not.toHaveBeenCalled()
    expect(views.quit?.render).toHaveBeenLastCalledWith(expect.objectContaining({ phase: 'running' }))

    pendingExport.resolve(exported)
    await vi.advanceTimersByTimeAsync(0)
    expect(assign).toHaveBeenCalledExactlyOnceWith('./')
    expect(session.stop).toHaveBeenCalledTimes(1)
  })

  it('stays on the failure after an export when the slow crash save failed during it', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const { startup, assign } = makeStartup()
    const pendingSave = Promise.withResolvers<void>()
    const pendingExport = Promise.withResolvers<Result.Result<void, string>>()
    const session = hooks(() => pendingSave.promise, () => pendingExport.promise)
    startup.attachSession(session)
    startup.crash('unexpected')
    views.startup?.callbacks.toTitle()
    await vi.advanceTimersByTimeAsync(10_000)
    views.quit?.callbacks.exportThenQuit()
    pendingSave.reject(new Error('quota'))
    await vi.advanceTimersByTimeAsync(0)
    pendingExport.resolve(Result.succeed(undefined))
    await vi.advanceTimersByTimeAsync(0)

    expect(views.quit?.render).toHaveBeenLastCalledWith(expect.objectContaining({ phase: 'failed', reason: 'quota' }))
    expect(assign).not.toHaveBeenCalled()
    expect(session.stop).not.toHaveBeenCalled()
  })

  it.each([
    ['a crash', 'unexpected'],
    ['a reload for an update', 'saveAndReload'],
  ] as const)('asks before the page closes until the save after %s succeeds', async (_name, start) => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const closedFreelyOnLeave: boolean[] = []
    const { startup, reload, assign, closes } = makeStartup()
    const left = start === 'unexpected' ? assign : reload
    left.mockImplementation(() => { closedFreelyOnLeave.push(closes()) })
    let fail = (_error: Error): void => {}
    let finish = (): void => {}
    startup.attachSession(hooks(() => new Promise<void>((resolve, reject) => { finish = resolve; fail = reject })))
    expect(closes()).toBe(true)

    if (start === 'unexpected') startup.crash(start)
    else views.startup?.callbacks.saveAndReload()
    expect(closes()).toBe(false)
    fail(new Error('quota'))
    await vi.waitFor(() => expect(views.quit?.render).toHaveBeenLastCalledWith(expect.objectContaining({ phase: 'failed' })))
    expect(closes()).toBe(false)

    views.quit?.callbacks.retry()
    finish()
    await vi.waitFor(() => expect(left).toHaveBeenCalledTimes(1))
    expect(closedFreelyOnLeave).toEqual([true])
    expect(closes()).toBe(true)
  })

  it('stops asking once the player leaves a failed save behind', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const { startup, assign, closes } = makeStartup()
    startup.attachSession(hooks(() => Promise.reject(new Error('quota'))))
    startup.crash('unexpected')
    await vi.waitFor(() => expect(views.quit?.render).toHaveBeenLastCalledWith(expect.objectContaining({ phase: 'failed' })))

    views.quit?.callbacks.quitWithoutSaving()

    expect(assign).toHaveBeenCalledExactlyOnceWith('./')
    expect(closes()).toBe(true)
  })

  it('stops a session that is attached after the crash', () => {
    const { startup } = makeStartup()
    startup.crash('unexpected')
    const session = hooks(async () => {})

    startup.attachSession(session)

    expect(session.stop).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['a new version', (made: ReturnType<typeof makeStartup>) => { made.emit(new Event('vite:preloadError')); views.startup?.callbacks.saveAndReload() }],
    ['a crash', (made: ReturnType<typeof makeStartup>) => { made.startup.crash('unexpected') }],
  ])('offers the export instead of leaving a world held in memory after %s', async (_name, trigger) => {
    const made = await playInMemory()
    const save = vi.fn<() => Promise<void>>().mockResolvedValue()
    const session = hooks(save)
    made.startup.attachSession(session)

    trigger(made)

    await vi.waitFor(() => expect(views.quit?.render).toHaveBeenCalledWith(
      expect.objectContaining({ phase: 'failed', reason: '保存されません', lastSave: '—' })))
    expect(save).not.toHaveBeenCalled()
    expect(session.stop).not.toHaveBeenCalled()
    expect(made.reload).not.toHaveBeenCalled()
    expect(made.assign).not.toHaveBeenCalled()

    views.quit?.callbacks.exportThenQuit()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(made.assign).not.toHaveBeenCalled()
    expect(made.reload).not.toHaveBeenCalled()

    views.quit?.callbacks.quitWithoutSaving()
    expect(made.assign).toHaveBeenCalledExactlyOnceWith('./')
    expect(made.reload).not.toHaveBeenCalled()
  })

  it('refuses to quit a world held in memory and offers the export', async () => {
    const made = await playInMemory()
    const session = hooks(async () => {})
    made.startup.attachSession(session)

    expect(made.startup.refuseUnsavedQuit()).toBe(true)

    expect(views.quit?.render).toHaveBeenCalledWith(expect.objectContaining({ phase: 'failed', reason: '保存されません' }))
    expect(session.hold).toHaveBeenCalled()
    expect(made.assign).not.toHaveBeenCalled()
  })

  it('lets a world in browser storage be quit', () => {
    const made = makeStartup()
    made.startup.attachSession(hooks(async () => {}))

    expect(made.startup.refuseUnsavedQuit()).toBe(false)
    expect(views.quit?.render).not.toHaveBeenCalled()
  })

  it('says why a world held in memory cannot be saved in the page language', async () => {
    const { startup } = await playInMemory({ language: 'en' })
    startup.attachSession(hooks(async () => {}))
    startup.crash('unexpected')
    await vi.waitFor(() => expect(views.quit?.render).toHaveBeenCalledWith(expect.objectContaining({ reason: 'Not saving' })))
  })

  it.each([
    ['uses storage that works again despite the earlier choice', true, 'indexeddb'],
    ['keeps the earlier choice while storage is still blocked', false, 'memory'],
  ])('%s', async (_name, storageWorks, kind) => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const { startup } = makeStartup({ rememberedChoice: true, storageWorks })
    await expect(startup.check()).resolves.toMatchObject({ kind })
    expect(views.startup?.render).not.toHaveBeenCalled()
  })

  it('holds the game under an error screen, also for a session attached afterwards', () => {
    const made = makeStartup()
    const running = hooks(async () => {})
    made.startup.attachSession(running)
    made.emit(new Event('vite:preloadError'))
    expect(running.hold).toHaveBeenCalledOnce()
    expect(running.release).not.toHaveBeenCalled()

    const late = hooks(async () => {})
    made.startup.attachSession(late)
    expect(late.hold).toHaveBeenCalledOnce()
  })

  it.each([
    ['unexpected errors', () => Object.assign(new Event('error'), { error: new Error('boom') })],
    ['unhandled rejections', () => new Event('unhandledrejection')],
  ])('shows the crash screen for %s', async (_name, event) => {
    const made = makeStartup()
    const save = vi.fn<() => Promise<void>>().mockResolvedValue()
    made.startup.attachSession(hooks(save))
    made.startup.watchUncaughtErrors()

    made.emit(event())

    expect(views.startup?.render).toHaveBeenCalledWith(expect.objectContaining({ kind: 'crash' }))
    await vi.waitFor(() => expect(save).toHaveBeenCalledOnce())
  })

  it('pauses while the graphics context is lost and crashes only if it stays lost', () => {
    vi.useFakeTimers()
    const { startup } = makeStartup()
    const session = hooks(async () => {})
    startup.attachSession(session)
    const canvas = new EventTarget()
    startup.watchContextLoss(canvas as HTMLCanvasElement)

    canvas.dispatchEvent(new Event('webglcontextlost'))
    expect(session.hold).toHaveBeenCalledExactlyOnceWith('restoring-display')
    canvas.dispatchEvent(new Event('webglcontextrestored'))
    expect(session.release).toHaveBeenCalledOnce()
    vi.advanceTimersByTime(60_000)
    expect(views.startup?.render).not.toHaveBeenCalled()

    canvas.dispatchEvent(new Event('webglcontextlost'))
    vi.advanceTimersByTime(60_000)
    expect(views.startup?.render).toHaveBeenCalledWith(expect.objectContaining({
      kind: 'crash', details: expect.objectContaining({ error: 'context-lost' }),
    }))
  })

  it('releases a context-loss hold and its timer when the session ends', () => {
    vi.useFakeTimers()
    const { startup } = makeStartup()
    const session = hooks(async () => {})
    startup.attachSession(session)
    const canvas = new EventTarget()
    const dispose = startup.watchContextLoss(canvas as HTMLCanvasElement)
    canvas.dispatchEvent(new Event('webglcontextlost'))
    dispose()
    canvas.dispatchEvent(new Event('webglcontextlost'))
    vi.advanceTimersByTime(60_000)
    expect(session.hold).toHaveBeenCalledOnce()
    expect(session.release).toHaveBeenCalledOnce()
    expect(views.startup?.render).not.toHaveBeenCalled()
  })

  it.each([
    ['another version is published', '2.0.0', 1],
    ['the same version is published', '1.0.0', 0],
  ])('treats a missing sound as an update only when %s', async (_name, publishedVersion, shown) => {
    const made = makeStartup({ publishedVersion })
    made.emit(new Event(ASSET_MISSING_EVENT))
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(views.startup?.render).toHaveBeenCalledTimes(shown)
  })

  it('offers the update on the title when another version is published', async () => {
    vi.useFakeTimers()
    const { startup } = makeStartup({ publishedVersion: '2.0.0' })
    startup.watchVersion()
    await vi.waitFor(() => expect(views.startup?.render).toHaveBeenCalledExactlyOnceWith({ kind: 'outdated' }))
  })

  it.each([
    ['starting', 0],
    ['running', 1],
  ])('passes a boot failure to the crash screen only for a %s session', (boot, calls) => {
    const attributes = new Map([['data-mc-compose-boot', boot]])
    vi.stubGlobal('document', {
      body: { getAttribute: (name: string) => attributes.get(name) ?? null, setAttribute: (name: string, value: string) => attributes.set(name, value) },
      getElementById: () => ({ setAttribute: () => {} }),
    })
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const onFailure = vi.fn()

    createHostLoading(onFailure).failBoot('reason')

    expect(onFailure).toHaveBeenCalledTimes(calls)
  })
})
