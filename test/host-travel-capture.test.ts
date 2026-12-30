import { describe, expect, it, vi } from 'vitest'
import { freezePendingTravel } from '../apps/web/entrypoints/host-frame'

describe('travel capture at presentation', () => {
  it('freezes the pending destination only while the ending is closed', () => {
    const capture = vi.fn(() => true)
    const overlays = {
      travel: { pending: () => ({ destination: 'end', x: 0, z: 0 }) },
      ending: { isOpen: () => false },
    } as Parameters<typeof freezePendingTravel>[0]
    expect(freezePendingTravel(overlays, capture)).toBe(true)
    expect(capture).toHaveBeenCalledExactlyOnceWith('end')
    expect(freezePendingTravel({ ...overlays, ending: { ...overlays.ending, isOpen: () => true } }, capture)).toBe(false)
    expect(freezePendingTravel({ ...overlays, travel: { ...overlays.travel, pending: () => undefined } }, capture)).toBe(false)
    expect(capture).toHaveBeenCalledOnce()
  })
})
