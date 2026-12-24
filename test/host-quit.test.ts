import type { QuitViewModel } from '@nerima-games/mx-ui'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const view = vi.hoisted(() => ({ models: [] as Array<QuitViewModel | undefined> }))

vi.mock('@nerima-games/mx-ui', async (importOriginal) => ({
  ...await importOriginal<typeof import('@nerima-games/mx-ui')>(),
  applyUiLanguage: () => ({ _tag: 'Success' }),
  createQuitView: () => ({ root: {}, render: (model: QuitViewModel | undefined) => { view.models.push(model) }, destroy: () => {} }),
}))
vi.mock('effect', async (importOriginal) => {
  const effect = await importOriginal<typeof import('effect')>()
  return { ...effect, Result: { ...effect.Result, getOrThrow: (result: unknown) => result } }
})

import { createHostQuit } from '../apps/web/entrypoints/host-quit'

const makeQuit = (multiplayer = false) => {
  const parent = { hidden: true } as HTMLElement
  const quit = createHostQuit({
    document: {} as Document,
    parent,
    worldName: () => 'World',
    multiplayer: () => multiplayer,
    language: () => 'ja',
  })
  return { quit, parent }
}

beforeEach(() => { view.models.length = 0 })

describe('host quit screen', () => {
  it('follows the chunk progress and moves on once the session is saved', () => {
    const { quit, parent } = makeQuit()
    quit.start()
    quit.progress(2, 5)
    quit.sessionSaved()

    expect(parent.hidden).toBe(false)
    expect(view.models.at(-1)).toMatchObject({ mode: 'single', phase: 'running', step: 1, worldName: 'World', chunksDone: 2, chunksTotal: 5 })
  })

  it('names the multiplayer steps for a multiplayer session', () => {
    const { quit } = makeQuit(true)
    quit.start()
    expect(view.models.at(-1)).toMatchObject({ mode: 'multiplayer', step: 0 })
  })

  it('closes after an aborted save and ignores a save that reports afterwards', () => {
    const { quit, parent } = makeQuit()
    quit.start()
    quit.abort()
    quit.progress(1, 2)
    quit.sessionSaved()

    expect(parent.hidden).toBe(true)
    expect(view.models.at(-1)).toBeUndefined()
    expect(view.models).toHaveLength(2)
  })

  it('stays closed for the progress of an autosave', () => {
    const { quit, parent } = makeQuit()
    quit.progress(1, 2)
    expect(parent.hidden).toBe(true)
    expect(view.models).toHaveLength(0)
  })
})
