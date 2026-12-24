import { StoragePort, makeInMemoryStorage } from '@nerima-games/mc-save'
import { Context, Effect } from 'effect'
import { describe, expect, it, vi } from 'vitest'

import { createHostFrameBoundary } from '../apps/web/entrypoints/host-frame'
import { createHostQuit } from '../apps/web/entrypoints/host-quit'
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
  it('takes long slices only while the player waits for the session to be saved', () => {
    const quit = createHostQuit({
      document: {} as Document,
      parent: { hidden: true } as HTMLElement,
      worldName: () => 'World',
      multiplayer: () => false,
      language: () => 'ja',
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
      storageContext,
      runStorage: (effect) => Effect.runPromise(effect),
    })
    const budget = vi.mocked(createSessionPublisher).mock.lastCall?.[0].yieldBudgetMillis

    expect(budget?.()).toBe(2)
    quit.start()
    expect(budget?.()).toBe(100)
    quit.sessionSaved()
    expect(budget?.()).toBe(2)
    quit.start()
    quit.abort()
    expect(budget?.()).toBe(2)
  })
})
