import { describe, expect, it, vi } from 'vitest'
import { createHostSaveIndicator } from '../apps/web/entrypoints/host-save-indicator'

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
