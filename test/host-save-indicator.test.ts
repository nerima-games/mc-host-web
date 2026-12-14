import { describe, expect, it, vi } from 'vitest'
import { createHostSaveIndicator, requestHostSave } from '../apps/web/entrypoints/host-save-indicator'

describe('save indicator presentation', () => {
  it('records save transitions while presentation is frozen', () => {
    const render = vi.fn()
    const setStatus = vi.fn()
    let frozen = true
    const indicator = { render } as unknown as Parameters<typeof createHostSaveIndicator>[0]
    const enter = createHostSaveIndicator(indicator, setStatus, () => !frozen)
    for (const state of ['saving', 'saved', 'failed'] as const) {
      enter(state)
      expect(setStatus).toHaveBeenLastCalledWith(expect.objectContaining({ state }))
      expect(render).not.toHaveBeenCalled()
    }
    frozen = false
    enter('saved')
    expect(render).toHaveBeenCalledTimes(1)
    expect(setStatus).toHaveBeenLastCalledWith(expect.objectContaining({ state: 'saved' }))
  })
})

describe('requestHostSave', () => {
  const saveContext = (suspended: boolean) => {
    const requestSave = vi.fn(() => Promise.resolve())
    const enterSaveState = vi.fn()
    return {
      requestSave,
      enterSaveState,
      context: {
        dirtyGeneration: () => 2,
        savedGeneration: () => 1,
        saveStatus: () => ({ state: 'saved' as const, sinceSecs: 0 }),
        enterSaveState,
        requestSave,
        suspended,
      },
    }
  }

  it('writes and shows the save states for a dirty world', async () => {
    const { context, requestSave, enterSaveState } = saveContext(false)
    await requestHostSave(context)
    expect(requestSave).toHaveBeenCalledTimes(1)
    expect(enterSaveState.mock.calls).toEqual([['saving'], ['saved']])
  })

  it('fails without writing or showing a save state while suspended', async () => {
    const { context, requestSave, enterSaveState } = saveContext(true)
    await expect(requestHostSave(context)).rejects.toThrow('saving is suspended')
    expect(requestSave).not.toHaveBeenCalled()
    expect(enterSaveState).not.toHaveBeenCalled()
  })
})
