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

const makeStartup = () => {
  const reload = vi.fn()
  const assign = vi.fn()
  const document = { body: { getAttribute: () => 'session' }, documentElement: { lang: 'ja' } } as unknown as Document
  const page = new EventTarget()
  // False once a beforeunload listener has asked the browser to confirm.
  const closes = (): boolean => page.dispatchEvent(new Event('beforeunload', { cancelable: true }))
  const window = {
    addEventListener: page.addEventListener.bind(page),
    removeEventListener: page.removeEventListener.bind(page),
    location: { reload, assign },
    setTimeout: (callback: () => void, delay: number) => setTimeout(callback, delay),
    clearTimeout: (timer: ReturnType<typeof setTimeout>) => { clearTimeout(timer) },
  } as unknown as globalThis.Window & typeof globalThis
  const parent = { hidden: true } as unknown as HTMLElement
  const startup = createHostStartup({ document, window, parent, version: '1.0.0', worldSeed: 1 })
  return { startup, reload, assign, parent, closes }
}

const hooks = (save: () => Promise<void>, exportWorld = async (): Promise<Result.Result<void, string>> => Result.succeed(undefined)) =>
  ({ save, stop: vi.fn(), lastSavedAtMillis: () => undefined, worldName: () => 'World', exportWorld })

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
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

  it('reloads after a failed save only once the world is exported', async () => {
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
    await vi.waitFor(() => expect(reload).toHaveBeenCalledTimes(1))
  })

  it('keeps a crashed session alive for a retry when its save fails', async () => {
    const { startup, reload } = makeStartup()
    const save = vi.fn<() => Promise<void>>().mockRejectedValueOnce(new Error('quota')).mockResolvedValue()
    const session = hooks(save)
    startup.attachSession(session)

    startup.crash('unexpected')
    await vi.waitFor(() => expect(views.quit?.render).toHaveBeenCalledWith(expect.objectContaining({ phase: 'failed', reason: 'quota' })))
    expect(session.stop).not.toHaveBeenCalled()

    views.quit?.callbacks.retry()
    await vi.waitFor(() => expect(reload).toHaveBeenCalledTimes(1))
    expect(session.stop).toHaveBeenCalledTimes(1)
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

    views.quit?.callbacks.exportThenQuit()
    await vi.waitFor(() => expect(assign).toHaveBeenCalledExactlyOnceWith('./'))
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
    ['the export succeeds after the save failed', 'failed', Result.succeed(undefined)],
  ] as const)('waits for the export when a slow crash save settles first, and leaves once %s', async (_name, save, exported) => {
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

    if (save === 'saved') pendingSave.resolve()
    else pendingSave.reject(new Error('quota'))
    await vi.advanceTimersByTimeAsync(0)
    expect(assign).not.toHaveBeenCalled()
    expect(session.stop).not.toHaveBeenCalled()
    expect(views.quit?.render).toHaveBeenLastCalledWith(expect.objectContaining({ phase: 'running' }))

    pendingExport.resolve(exported)
    await vi.advanceTimersByTimeAsync(0)
    expect(assign).toHaveBeenCalledExactlyOnceWith('./')
    expect(session.stop).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['a crash', 'unexpected'],
    ['a reload for an update', 'saveAndReload'],
  ] as const)('asks before the page closes until the save after %s succeeds', async (_name, start) => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const closedFreelyOnLeave: boolean[] = []
    const { startup, reload, closes } = makeStartup()
    reload.mockImplementation(() => { closedFreelyOnLeave.push(closes()) })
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
    await vi.waitFor(() => expect(reload).toHaveBeenCalledTimes(1))
    expect(closedFreelyOnLeave).toEqual([true])
    expect(closes()).toBe(true)
  })

  it('stops asking once the player leaves a failed save behind', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const { startup, reload, closes } = makeStartup()
    startup.attachSession(hooks(() => Promise.reject(new Error('quota'))))
    startup.crash('unexpected')
    await vi.waitFor(() => expect(views.quit?.render).toHaveBeenLastCalledWith(expect.objectContaining({ phase: 'failed' })))

    views.quit?.callbacks.quitWithoutSaving()

    expect(reload).toHaveBeenCalledTimes(1)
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
