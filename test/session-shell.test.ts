import { afterEach, describe, expect, it, vi } from 'vitest'
import { closeSession, SAVE_QUIESCENCE_DEADLINE_MS, waitForSaveQuiescence } from '../apps/web/session-shell'

describe('save quiescence deadline', () => {
  afterEach(() => { vi.useRealTimers() })

  it('continues in the document only after quiescence', async () => {
    vi.useFakeTimers()
    let finish = (): void => {}
    const idle = new Promise<void>((resolve) => { finish = resolve })
    const result = waitForSaveQuiescence(() => idle, (callback, delay) => Number(setTimeout(callback, delay)), clearTimeout)
    await vi.advanceTimersByTimeAsync(SAVE_QUIESCENCE_DEADLINE_MS - 1)
    finish()
    await expect(result).resolves.toBe(true)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('requires navigation when a save stays active through the deadline', async () => {
    vi.useFakeTimers()
    const result = waitForSaveQuiescence(() => new Promise(() => {}), (callback, delay) => Number(setTimeout(callback, delay)), clearTimeout)
    await vi.advanceTimersByTimeAsync(SAVE_QUIESCENCE_DEADLINE_MS)
    await expect(result).resolves.toBe(false)
  })

  it('does not close the session when a save stays active', async () => {
    vi.useFakeTimers()
    const close = vi.fn(async () => {})
    const navigate = vi.fn()
    const result = closeSession({
      quiesce: () => new Promise(() => {}),
      close,
      navigate,
      schedule: (callback, delay) => Number(setTimeout(callback, delay)),
      cancel: clearTimeout,
    })
    await vi.advanceTimersByTimeAsync(SAVE_QUIESCENCE_DEADLINE_MS)
    await expect(result).resolves.toBe('navigating')
    expect(close).not.toHaveBeenCalled()
    expect(navigate).toHaveBeenCalledOnce()
  })

  it('uses one deadline for the save and the world record queue', async () => {
    vi.useFakeTimers()
    let finishSave = (): void => {}
    const saving = new Promise<void>((resolve) => { finishSave = resolve })
    const close = vi.fn(async () => {})
    const navigate = vi.fn()
    const result = closeSession({
      quiesce: async () => { await saving; await new Promise(() => {}) },
      close,
      navigate,
      schedule: (callback, delay) => Number(setTimeout(callback, delay)),
      cancel: clearTimeout,
    })
    await vi.advanceTimersByTimeAsync(SAVE_QUIESCENCE_DEADLINE_MS - 1)
    finishSave()
    await vi.advanceTimersByTimeAsync(1)
    await expect(result).resolves.toBe('navigating')
    expect(close).not.toHaveBeenCalled()
    expect(navigate).toHaveBeenCalledOnce()
  })

  it('closes the session after quiescence and does not navigate', async () => {
    vi.useFakeTimers()
    const close = vi.fn(async () => {})
    const navigate = vi.fn()
    await expect(closeSession({
      quiesce: async () => {},
      close,
      navigate,
      schedule: (callback, delay) => Number(setTimeout(callback, delay)),
      cancel: clearTimeout,
    })).resolves.toBe('closed')
    expect(close).toHaveBeenCalledOnce()
    expect(navigate).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('uses the same deadline while session cleanup is pending', async () => {
    vi.useFakeTimers()
    let finishCleanup = (): void => {}
    const cleanup = new Promise<void>((resolve) => { finishCleanup = resolve })
    const navigate = vi.fn()
    const result = closeSession({
      quiesce: async () => {},
      close: () => cleanup,
      navigate,
      schedule: (callback, delay) => Number(setTimeout(callback, delay)),
      cancel: clearTimeout,
    })
    await vi.advanceTimersByTimeAsync(SAVE_QUIESCENCE_DEADLINE_MS - 1)
    expect(navigate).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(navigate).toHaveBeenCalledOnce()
    finishCleanup()
    await expect(result).resolves.toBe('navigating')
    expect(navigate).toHaveBeenCalledOnce()
  })
})
