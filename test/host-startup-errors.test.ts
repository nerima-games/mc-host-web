import type { QuitViewCallbacks, QuitViewModel, StartupErrorCallbacks, StartupErrorModel } from '@nerima-games/mx-ui'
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
  const document = { body: { getAttribute: () => 'session' } } as unknown as Document
  const window = { addEventListener: () => {}, location: { reload } } as unknown as globalThis.Window & typeof globalThis
  const parent = { hidden: true } as unknown as HTMLElement
  const startup = createHostStartup({ document, window, parent, version: '1.0.0', worldSeed: 1 })
  return { startup, reload, parent }
}

const hooks = (save: () => Promise<void>, exportWorld = async (): Promise<Result.Result<void, string>> => Result.succeed(undefined)) =>
  ({ save, stop: vi.fn(), lastSavedAtMillis: () => undefined, worldName: () => 'World', exportWorld })

afterEach(() => { vi.unstubAllGlobals() })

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
