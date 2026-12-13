import { describe, expect, it, vi } from 'vitest'
import { Effect, Exit } from 'effect'
import { MonotonicTimeSecs } from '@nerima-games/mc-kernel'
import { runHostSessionFrame } from '../apps/web/entrypoints/host-frame'

// Only the fields the freeze guard and the first reads touch are real; a frame that
// gets past the guard runs into the missing ones, which these tests do not look at.
const frameWith = (isFrozen: (() => boolean) | undefined, readNow: () => MonotonicTimeSecs) =>
  runHostSessionFrame({ frameBoundary: { frame: (body: Effect.Effect<unknown>) => body }, isFrozen, readNow } as never)

describe('runHostSessionFrame while frozen', () => {
  it('returns before reading the clock or touching any frame state', async () => {
    const readNow = vi.fn(() => MonotonicTimeSecs(1))
    const exit = await Effect.runPromiseExit(frameWith(() => true, readNow))
    expect(Exit.isSuccess(exit)).toBe(true)
    expect(readNow).not.toHaveBeenCalled()
  })

  it.each([
    ['not frozen', () => false],
    ['without a frozen probe', undefined],
  ])('runs the frame when %s', async (_name, isFrozen) => {
    const readNow = vi.fn(() => MonotonicTimeSecs(1))
    await Effect.runPromiseExit(frameWith(isFrozen, readNow))
    expect(readNow).toHaveBeenCalledOnce()
  })
})
