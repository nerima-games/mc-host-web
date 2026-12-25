import { Effect, Exit, Fiber } from 'effect'
import { describe, expect, it, vi } from 'vitest'

import { reportFrameFailure } from '../apps/web/entrypoints/host-preview'

describe('a failed frame', () => {
  it.each([
    ['a typed failure', Effect.fail(new Error('chunk meshing'))],
    ['a defect', Effect.die(new Error('defect'))],
  ])('reports %s and keeps the frame failed', async (_name, frame) => {
    const failBoot = vi.fn()
    const exit = await Effect.runPromiseExit(reportFrameFailure(frame, failBoot))
    expect(failBoot).toHaveBeenCalledExactlyOnceWith('a frame failed', expect.any(Error))
    expect(Exit.isFailure(exit)).toBe(true)
  })

  it('stays silent when the preview interrupts the frame to stop', async () => {
    const failBoot = vi.fn()
    const fiber = Effect.runFork(reportFrameFailure(Effect.never, failBoot))
    await Effect.runPromise(Fiber.interrupt(fiber))
    expect(failBoot).not.toHaveBeenCalled()
  })
})
