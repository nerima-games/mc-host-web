import { SCREEN_STRINGS, type QuitViewCallbacks, type QuitViewModel } from '@nerima-games/mx-ui'
import { StorageError } from '@nerima-games/mc-save'
import { Result } from 'effect'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const quitView = vi.hoisted(() => ({
  callbacks: undefined as undefined | QuitViewCallbacks,
  render: vi.fn<(model: QuitViewModel | undefined) => void>(),
}))

vi.mock('@nerima-games/mx-ui', async (importOriginal) => {
  const { Result: EffectResult } = await import('effect')
  return {
    ...await importOriginal<typeof import('@nerima-games/mx-ui')>(),
    applyUiLanguage: () => EffectResult.succeed(undefined),
    createQuitView: (_factory: unknown, _parent: unknown, callbacks: QuitViewCallbacks) => {
      quitView.callbacks = callbacks
      return { root: {}, render: quitView.render, destroy: () => {} }
    },
  }
})

import {
  createHostQuit,
  SAVE_DEADLINE_MS,
  slowSaveReason,
  transitionHostQuit,
  type HostQuitEvent,
  type HostQuitState,
} from '../apps/web/entrypoints/host-quit'
import { SESSION_SAVE_FAILURE_MESSAGE, SESSION_SAVE_STORAGE_FAILURE_MESSAGE } from '../apps/web/session-save-coordinator'

const SETTINGS_FAILURE_MESSAGE = 'Save failed. Your world is still open; please try again.'
const SLOW_REASON = SCREEN_STRINGS['save.reason.other'].ja

const deferred = () => {
  let resolve = (): void => {}
  let reject = (_error: unknown): void => {}
  const promise = new Promise<void>((accept, refuse) => {
    resolve = accept
    reject = refuse
  })
  return { promise, resolve, reject }
}

const makeQuit = (overrides: Partial<Parameters<typeof createHostQuit>[0]> = {}) => {
  const session = deferred()
  const saveSession = vi.fn(() => session.promise)
  const saveSettings = vi.fn(async (_again: boolean): Promise<void> => {})
  const exportWorld = vi.fn(async (): Promise<Result.Result<void, string>> => Result.succeed(undefined))
  const page = new EventTarget()
  // False once a beforeunload listener has asked the browser to confirm.
  const closes = (): boolean => page.dispatchEvent(new Event('beforeunload', { cancelable: true }))
  const closedFreelyOnLeave: boolean[] = []
  const leave = vi.fn(() => { closedFreelyOnLeave.push(closes()) })
  const parent = { hidden: true } as unknown as HTMLElement
  const quit = createHostQuit({
    document: {} as Document,
    window: page as Window,
    parent,
    worldName: () => 'World',
    multiplayer: () => false,
    language: () => 'ja',
    lastSavedAt: () => undefined,
    saveFailure: () => undefined,
    saveSession,
    saveSettings,
    exportWorld,
    leave,
    schedule: (callback, delay) => setTimeout(callback, delay) as unknown as number,
    cancel: (timer) => { clearTimeout(timer) },
    ...overrides,
  })
  return { quit, session, saveSession, saveSettings, exportWorld, leave, parent, closes, closedFreelyOnLeave }
}

const settle = (): Promise<void> => vi.advanceTimersByTimeAsync(0).then(() => {})
const shown = (): QuitViewModel | undefined => quitView.render.mock.lastCall?.[0]

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  vi.spyOn(console, 'error').mockImplementation(() => {})
  quitView.render.mockClear()
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('quit transitions', () => {
  const idle: HostQuitState = { phase: 'idle' }
  const saving: HostQuitState = { phase: 'saving', step: 0 }
  const timedOut: HostQuitState = { phase: 'failed', step: 0, reason: 'slow', save: 'pending' }
  const failed: HostQuitState = { phase: 'failed', step: 0, reason: 'quota', save: 'failed' }
  const exporting: HostQuitState = { phase: 'exporting', step: 0, save: 'pending' }
  const exportingAfterFailure: HostQuitState = { phase: 'exporting', step: 0, save: 'failed' }
  const exportingAfterSave: HostQuitState = { phase: 'exporting', step: 0, save: 'saved' }
  const leaving: HostQuitState = { phase: 'leaving' }
  const saveFailed: HostQuitEvent = { type: 'saveFailed', step: 1, reason: 'settings' }
  const exportFailed: HostQuitEvent = { type: 'exportFailed', reason: 'too large' }

  it.each<[string, HostQuitState, HostQuitEvent, HostQuitState]>([
    ['starts saving', idle, { type: 'start', failure: undefined }, saving],
    ['starts from the failure an automatic save left', idle, { type: 'start', failure: 'quota' }, failed],
    ['moves on to the settings once the world is saved', saving, { type: 'sessionSaved' }, { phase: 'saving', step: 1 }],
    ['leaves once everything is saved', saving, { type: 'saved' }, leaving],
    ['shows why the save failed', saving, saveFailed, { phase: 'failed', step: 1, reason: 'settings', save: 'failed' }],
    ['shows a failure when the save is slow', saving, { type: 'timedOut', reason: 'slow' }, timedOut],
    ['leaves when a slow save succeeds', timedOut, { type: 'saved' }, leaving],
    ['replaces the slow reason when the save fails', timedOut, saveFailed, { phase: 'failed', step: 1, reason: 'settings', save: 'failed' }],
    ['keeps the step of a save that is still running on retry', { ...timedOut, step: 1 }, { type: 'retry' }, { phase: 'saving', step: 1 }],
    ['saves from the beginning again after a failure', { ...failed, step: 1 }, { type: 'retry' }, saving],
    ['exports after a slow save', timedOut, { type: 'export' }, exporting],
    ['exports after a failure', failed, { type: 'export' }, exportingAfterFailure],
    ['leaves without saving', failed, { type: 'quitWithoutSaving' }, leaving],
    ['leaves once the world is exported', exporting, { type: 'exported' }, leaving],
    ['leaves when the export fails but the save succeeded', exportingAfterSave, exportFailed, leaving],
    ['returns to the failure when neither worked', exportingAfterFailure, exportFailed, { phase: 'failed', step: 0, reason: 'too large', save: 'failed' }],
    ['returns to the failure while the save still runs', exporting, exportFailed, { phase: 'failed', step: 0, reason: 'too large', save: 'pending' }],
    ['keeps exporting when the save succeeds', exporting, { type: 'saved' }, exportingAfterSave],
    ['keeps exporting when the save fails', exporting, saveFailed, { phase: 'exporting', step: 1, save: 'failed' }],
  ])('%s', (_name, state, event, next) => {
    expect(transitionHostQuit(state, event)).toEqual(next)
  })

  it.each<HostQuitEvent>([
    { type: 'start', failure: undefined },
    { type: 'sessionSaved' },
    { type: 'saved' },
    saveFailed,
    { type: 'timedOut', reason: 'slow' },
    { type: 'retry' },
    { type: 'export' },
    { type: 'exported' },
    exportFailed,
    { type: 'quitWithoutSaving' },
  ])('stays on its way out after $type', (event) => {
    expect(transitionHostQuit(leaving, event)).toBe(leaving)
  })

  it.each<[string, HostQuitState, HostQuitEvent]>([
    ['a second start', saving, { type: 'start', failure: undefined }],
    ['a deadline after the failure', failed, { type: 'timedOut', reason: 'slow' }],
    ['a retry while saving', saving, { type: 'retry' }],
    ['a retry while exporting', exporting, { type: 'retry' }],
    ['an unconfirmed exit while saving', saving, { type: 'quitWithoutSaving' }],
  ])('ignores %s', (_name, state, event) => {
    expect(transitionHostQuit(state, event)).toBe(state)
  })
})

describe('host quit', () => {
  it('shows the failure 10 seconds after the start and not a millisecond earlier', async () => {
    const { quit, leave, parent } = makeQuit()
    quit.start()
    expect(parent.hidden).toBe(false)

    await vi.advanceTimersByTimeAsync(9_999)
    expect(shown()).toMatchObject({ phase: 'running', step: 0 })

    await vi.advanceTimersByTimeAsync(1)
    expect(SAVE_DEADLINE_MS).toBe(10_000)
    expect(shown()).toMatchObject({ phase: 'failed', step: 0, reason: SLOW_REASON })
    expect(leave).not.toHaveBeenCalled()
  })

  it('leaves when the slow save succeeds after its failure is shown', async () => {
    const { quit, session, leave } = makeQuit()
    quit.start()
    await vi.advanceTimersByTimeAsync(SAVE_DEADLINE_MS)

    session.resolve()
    await settle()

    expect(leave).toHaveBeenCalledTimes(1)
    expect(leave).toHaveBeenCalledWith(false)
  })

  it('shows progress while saving and ignores it while the failure is shown', async () => {
    const { quit } = makeQuit()
    quit.start()
    quit.progress(3, 8)
    expect(shown()).toMatchObject({ phase: 'running', chunksDone: 3, chunksTotal: 8 })
    await vi.advanceTimersByTimeAsync(SAVE_DEADLINE_MS)
    const calls = quitView.render.mock.calls.length

    quit.progress(4, 8)

    expect(quitView.render).toHaveBeenCalledTimes(calls)
    expect(shown()).toMatchObject({ phase: 'failed' })
  })

  it('waits for the running save on retry and measures 10 seconds again', async () => {
    const { quit, session, saveSession, leave } = makeQuit()
    quit.start()
    await vi.advanceTimersByTimeAsync(SAVE_DEADLINE_MS)

    quitView.callbacks?.retry()
    expect(shown()).toMatchObject({ phase: 'running' })
    await vi.advanceTimersByTimeAsync(9_999)
    expect(shown()).toMatchObject({ phase: 'running' })
    await vi.advanceTimersByTimeAsync(1)
    expect(shown()).toMatchObject({ phase: 'failed', reason: SLOW_REASON })
    expect(saveSession).toHaveBeenCalledTimes(1)

    session.resolve()
    await settle()
    expect(leave).toHaveBeenCalledTimes(1)
  })

  it('saves the world and the settings again on retry after a failure', async () => {
    const saveSession = vi.fn<() => Promise<void>>()
      .mockRejectedValueOnce(new StorageError({ operation: 'commitBatch', cause: 'quota' }))
      .mockResolvedValue()
    const { quit, saveSettings, leave } = makeQuit({ saveSession })
    quit.start()
    await settle()
    expect(shown()).toMatchObject({ phase: 'failed', step: 0, reason: SESSION_SAVE_STORAGE_FAILURE_MESSAGE })
    expect(leave).not.toHaveBeenCalled()

    quitView.callbacks?.retry()
    await settle()

    expect(saveSession).toHaveBeenCalledTimes(2)
    expect(saveSettings.mock.calls).toEqual([[false], [true]])
    expect(leave).toHaveBeenCalledTimes(1)
  })

  it('names the settings step when only the settings fail, and returns to the first step on retry', async () => {
    const saveSettings = vi.fn<(again: boolean) => Promise<void>>().mockRejectedValue(new Error('settings'))
    const { quit, session } = makeQuit({ saveSettings })
    quit.start()
    session.resolve()
    await settle()
    expect(shown()).toMatchObject({ phase: 'failed', step: 1, reason: SETTINGS_FAILURE_MESSAGE })
    quitView.render.mockClear()

    quitView.callbacks?.retry()

    expect(quitView.render.mock.calls[0]).toEqual([undefined])
    expect(quitView.render.mock.calls[1]?.[0]).toMatchObject({ phase: 'running', step: 0 })
  })

  it('waits for both saves and gives both reasons, the world first', async () => {
    const saveSettings = vi.fn<(again: boolean) => Promise<void>>().mockRejectedValue(new Error('settings'))
    const { quit, session } = makeQuit({ saveSettings })
    quit.start()
    await settle()
    expect(shown()).toMatchObject({ phase: 'running' })

    session.reject(new Error('world'))
    await settle()

    expect(shown()).toMatchObject({ phase: 'failed', step: 0, reason: `${SESSION_SAVE_FAILURE_MESSAGE} ${SETTINGS_FAILURE_MESSAGE}` })
  })

  it('stays when neither the save nor the export worked, and leaves once an export does', async () => {
    const exportWorld = vi.fn<() => Promise<Result.Result<void, string>>>()
      .mockResolvedValueOnce(Result.fail('too large'))
      .mockResolvedValue(Result.succeed(undefined))
    const { quit, session, leave } = makeQuit({ exportWorld })
    quit.start()
    session.reject(new Error('world'))
    await settle()

    quitView.callbacks?.exportThenQuit()
    expect(shown()).toMatchObject({ phase: 'running' })
    await settle()
    expect(shown()).toMatchObject({ phase: 'failed', reason: 'too large' })
    expect(leave).not.toHaveBeenCalled()

    quitView.callbacks?.exportThenQuit()
    await settle()
    expect(leave).toHaveBeenCalledTimes(1)
  })

  it('starts from the failure of the last automatic save without saving', () => {
    const { quit, saveSession } = makeQuit({ saveFailure: () => ({ error: new StorageError({ operation: 'commitBatch', cause: 'quota' }) }) })
    quit.start()
    expect(shown()).toMatchObject({ phase: 'failed', step: 0, reason: SESSION_SAVE_STORAGE_FAILURE_MESSAGE })
    expect(saveSession).not.toHaveBeenCalled()
  })

  it('leaves without saving when the player confirms it', async () => {
    const { quit, leave } = makeQuit()
    quit.start()
    await vi.advanceTimersByTimeAsync(SAVE_DEADLINE_MS)
    quitView.callbacks?.quitWithoutSaving()
    expect(leave).toHaveBeenCalledTimes(1)
    expect(leave).toHaveBeenCalledWith(true)
  })

  it('keeps the only row of a multiplayer session', async () => {
    const { quit, session } = makeQuit({
      multiplayer: () => true,
      saveSettings: vi.fn<(again: boolean) => Promise<void>>().mockRejectedValue(new Error('settings')),
    })
    quit.start()
    session.resolve()
    await settle()
    expect(shown()).toMatchObject({ mode: 'multiplayer', phase: 'failed', step: 0, reason: SETTINGS_FAILURE_MESSAGE })
  })

  it('neither leaves nor times out after it is disposed', async () => {
    const { quit, session, leave } = makeQuit()
    quit.start()
    quit.dispose()
    const calls = quitView.render.mock.calls.length
    await vi.advanceTimersByTimeAsync(SAVE_DEADLINE_MS)
    session.resolve()
    await settle()
    expect(quitView.render).toHaveBeenCalledTimes(calls)
    expect(leave).not.toHaveBeenCalled()
  })

  it('asks before the page closes from the start until it leaves', async () => {
    const { quit, session, closes, closedFreelyOnLeave } = makeQuit()
    expect(closes()).toBe(true)

    quit.start()
    expect(closes()).toBe(false)
    await vi.advanceTimersByTimeAsync(SAVE_DEADLINE_MS)
    expect(closes()).toBe(false)
    quitView.callbacks?.exportThenQuit()
    expect(closes()).toBe(false)

    session.resolve()
    await settle()
    expect(closedFreelyOnLeave).toEqual([true])
  })

  it.each<[string, (quit: ReturnType<typeof makeQuit>) => void]>([
    ['the player leaves without saving', () => quitView.callbacks?.quitWithoutSaving()],
    ['it is disposed', ({ quit }) => quit.dispose()],
  ])('stops asking once %s', async (_name, end) => {
    const made = makeQuit()
    made.quit.start()
    await vi.advanceTimersByTimeAsync(SAVE_DEADLINE_MS)

    end(made)

    expect(made.closes()).toBe(true)
  })

  it('explains a slow save in the language of the player', () => {
    expect(slowSaveReason('en')).toBe(SCREEN_STRINGS['save.reason.other'].en)
    expect(slowSaveReason('ja')).toBe(SLOW_REASON)
  })
})
