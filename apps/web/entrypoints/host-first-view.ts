type FenceContext = Pick<
  WebGL2RenderingContext,
  'fenceSync' | 'clientWaitSync' | 'deleteSync' | 'SYNC_GPU_COMMANDS_COMPLETE' | 'SYNC_FLUSH_COMMANDS_BIT' | 'TIMEOUT_EXPIRED'
>

/**
 * How much of the first view is on screen, from 0 to 1. It is 1 only when every
 * chunk resident at the first call has been meshed and the GPU has finished
 * drawing them, first use of their shaders included. The browser holds the next
 * frames back until that work is done, and a held frame reads no input.
 *
 * The chunk queue is first in, first out, so a chunk edited meanwhile cannot
 * delay the ones already waiting: the count of frames is an upper bound. A paused
 * frame draws nothing, so only drawn frames count.
 */
export const createFirstView = (options: {
  readonly context: FenceContext | null
  readonly residentChunks: () => number
  readonly framesDrawn: () => number
  readonly chunksPerFrame: number
}): (() => number) => {
  const { context, residentChunks, framesDrawn, chunksPerFrame } = options
  let framesNeeded: number | undefined
  let fence: WebGLSync | null | undefined
  return () => {
    framesNeeded ??= Math.max(1, Math.ceil(residentChunks() / chunksPerFrame))
    const drawn = framesDrawn()
    if (drawn < framesNeeded) return drawn / (framesNeeded + 1)
    if (context === null || fence === null) return 1
    fence ??= context.fenceSync(context.SYNC_GPU_COMMANDS_COMPLETE, 0)
    // A lost context gives no fence, or a failed wait; neither may hold the player back.
    if (fence !== null && context.clientWaitSync(fence, context.SYNC_FLUSH_COMMANDS_BIT, 0) === context.TIMEOUT_EXPIRED) {
      return framesNeeded / (framesNeeded + 1)
    }
    context.deleteSync(fence)
    fence = null
    return 1
  }
}
