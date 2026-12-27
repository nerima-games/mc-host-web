import { StoragePort, makeInMemoryStorage } from '@nerima-games/mc-save'
import { Context, Effect, Result } from 'effect'
import { describe, expect, it, vi } from 'vitest'

import { createHostFrameBoundary } from '../apps/web/entrypoints/host-frame'
import { createHostQuit, SAVE_DEADLINE_MS } from '../apps/web/entrypoints/host-quit'
import { createHostSaveState, createHostSessionSave } from '../apps/web/entrypoints/host-save-snapshot'
import { createSessionPublisher } from '../apps/web/session-publisher'
import { savedArchive } from './helpers/chunk-archive'

vi.mock('@nerima-games/mx-ui', async (importOriginal) => {
  const { Result } = await import('effect')
  return {
    ...await importOriginal<typeof import('@nerima-games/mx-ui')>(),
    applyUiLanguage: () => Result.succeed(undefined),
    createQuitView: () => ({ root: {}, render: () => {}, destroy: () => {} }),
  }
})
vi.mock('../apps/web/session-publisher', () => ({ createSessionPublisher: vi.fn(() => () => {}) }))

describe('saving from the quit screen', () => {
  it('takes long slices until the session is saved, past the deadline too', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    let finishSession = (): void => {}
    const leave = vi.fn()
    const quit = createHostQuit({
      document: {} as Document,
      window: new EventTarget() as Window,
      parent: { hidden: true } as HTMLElement,
      worldName: () => 'World',
      multiplayer: () => false,
      language: () => 'ja',
      lastSavedAt: () => undefined,
      saveFailure: () => undefined,
      saveSession: () => new Promise<void>((resolve) => { finishSession = resolve }),
      saveSettings: async () => {},
      exportWorld: async () => Result.succeed(undefined),
      leave,
      schedule: (callback, delay) => setTimeout(callback, delay) as unknown as number,
      cancel: (timer) => { clearTimeout(timer) },
    })
    const storageContext = Context.make(StoragePort, Effect.runSync(makeInMemoryStorage))
    const saveState = createHostSaveState()
    createHostSessionSave({
      quit,
      onFailure: () => {},
      archive: savedArchive(),
      dimensionContexts: () => [],
      currentGeneration: saveState.dirtyGeneration.get,
      savedGeneration: saveState.savedGeneration,
      frameBoundary: createHostFrameBoundary().frameBoundary,
      snapshot: () => { throw new Error('nothing is saved here') },
      sessionId: 'quit-budget',
      sessionMetadata: () => ({ name: 'World', mode: 'survival', difficulty: 'normal' }),
      baseRevision: undefined,
      loadedSession: false,
      journalStorage: () => { throw new Error('journal is not used') },
      journalPersistent: false,
      worldLockHeld: () => false,
      journalEnabled: () => false,
      finishFrame: () => {},
      superseded: () => false,
      storageContext,
      runStorage: (effect) => Effect.runPromise(effect),
    })
    const budget = vi.mocked(createSessionPublisher).mock.lastCall?.[0].yieldBudgetMillis

    expect(budget?.()).toBe(2)
    quit.start()
    expect(budget?.()).toBe(100)
    await vi.advanceTimersByTimeAsync(SAVE_DEADLINE_MS)
    expect(budget?.()).toBe(100)
    expect(leave).not.toHaveBeenCalled()
    finishSession()
    await vi.advanceTimersByTimeAsync(0)
    expect(leave).toHaveBeenCalledOnce()
    expect(budget?.()).toBe(2)
    vi.useRealTimers()
  })
})
