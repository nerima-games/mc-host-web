import type { Dimension } from '@nerima-games/mc-kernel'

/**
 * Frames drawn after the last chunk of the view is meshed. The browser holds a
 * frame back while the GPU still works on the ones before it, so by then those
 * chunks are on screen, first use of their shaders included. A WebGL fence does
 * not serve here: Chromium can leave it unsignalled while another tab draws.
 */
const FRAMES_IN_FLIGHT = 2

export const prepareInitialMeshes = async (options: {
  readonly batches: number
  readonly update: () => Promise<boolean>
  readonly complete: () => boolean
  readonly progress: (completed: number, total: number) => void
  readonly yieldToBrowser: () => Promise<void>
}): Promise<'complete' | 'incomplete' | 'failed'> => {
  if (options.complete()) return 'complete'
  const limit = Math.max(1, options.batches * 2)
  for (let batch = 0; batch < limit; batch += 1) {
    if (!await options.update()) return 'failed'
    options.progress(Math.min(batch + 1, options.batches), options.batches)
    await options.yieldToBrowser()
    if (options.complete()) return 'complete'
  }
  return 'incomplete'
}

/**
 * How much of the first view is on screen, from 0 to 1. It is 1 only when every
 * chunk resident when the view began has been meshed and drawn. A held frame
 * reads no input, so the player must not start before that.
 *
 * A change of dimension removes every mesh and queues the chunks of the new
 * one, so the wait starts again from the frames drawn by then.
 *
 * The chunk queue is first in, first out, so a chunk edited meanwhile cannot
 * delay the ones already waiting: the count of frames is an upper bound. A paused
 * frame draws nothing, so only drawn frames count.
 */
export const createFirstView = (options: {
  readonly dimension: () => Dimension
  readonly residentChunks: () => number
  readonly framesDrawn: () => number
  readonly chunksPerFrame: number
  readonly initiallyMeshed?: boolean
}): (() => number) => {
  const { dimension, residentChunks, framesDrawn, chunksPerFrame } = options
  const viewFrom = (firstFrame: number, meshed = false) => ({
    dimension: dimension(),
    firstFrame,
    framesNeeded: (meshed ? 1 : Math.ceil(residentChunks() / chunksPerFrame)) + FRAMES_IN_FLIGHT,
  })
  let view = viewFrom(0, options.initiallyMeshed)
  return () => {
    if (view.dimension !== dimension()) view = viewFrom(framesDrawn())
    return Math.min(1, (framesDrawn() - view.firstFrame) / view.framesNeeded)
  }
}
