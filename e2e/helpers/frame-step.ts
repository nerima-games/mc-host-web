import type { Page } from '@playwright/test'

/**
 * Holds the page's animation frames. Each call of the returned function lets the
 * game run one frame and resolves once `data-frames` has counted it. No other
 * frame can start until the next call, so a QA read made in between describes
 * exactly that frame, even when the frame yields.
 *
 * A frame requested before the hold still runs by itself, so call the returned
 * function once before relying on a frame count.
 */
export const holdFrames = async (page: Page): Promise<() => Promise<void>> => {
  const held = await page.evaluateHandle(() => {
    const request = window.requestAnimationFrame.bind(window)
    const callbacks: Array<FrameRequestCallback> = []
    window.requestAnimationFrame = (callback) => callbacks.push(callback)
    return { request, callbacks }
  })
  return () => held.evaluate(async ({ request, callbacks }) => {
    const frames = (): string | null => document.body.getAttribute('data-frames')
    const before = frames()
    while (frames() === before) {
      await new Promise<void>((resolve) => {
        request((time) => {
          // Checked again here: a frame that yielded may have finished since, and
          // running the callbacks now would start the next one.
          if (frames() === before) for (const callback of callbacks.splice(0)) callback(time)
          resolve()
        })
      })
    }
  })
}
