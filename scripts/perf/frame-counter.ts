import type { Page } from '@playwright/test'

const FRAMES_KEY = '__PERF_SOAK_FRAMES__'

/**
 * Counts frame intervals in a fixed-size array, so two hours of frames do not
 * show up in the heap ratio. No named inner function: see `startWindowRecording`.
 */
export const startFrameCounter = async (page: Page, { bins, perMillisecond }: { bins: number; perMillisecond: number }): Promise<void> =>
  page.evaluate((options) => {
    const counter = {
      counts: new Uint32Array(options.bins),
      previous: null as number | null,
      sample(timestamp: number) {
        if (this.previous !== null) {
          const bin = Math.min(options.bins - 1, Math.max(0, Math.round((timestamp - this.previous) * options.perMillisecond)))
          this.counts[bin] = (this.counts[bin] ?? 0) + 1
        }
        this.previous = timestamp
        requestAnimationFrame((next) => { this.sample(next) })
      },
    }
    requestAnimationFrame((first) => { counter.sample(first) })
    Reflect.set(window, options.key, () => {
      const taken: Array<[number, number]> = []
      for (const [bin, count] of counter.counts.entries()) {
        if (count > 0) { taken.push([bin, count]) }
      }
      counter.counts.fill(0)
      return taken
    })
  }, { bins, key: FRAMES_KEY, perMillisecond })

/** The intervals counted since the previous call, as `[bin, count]`. */
export const drainFrames = async (page: Page): Promise<ReadonlyArray<readonly [bin: number, count: number]>> => page.evaluate((key) => {
  const drain = Reflect.get(window, key) as (() => Array<[number, number]>) | undefined
  return drain?.() ?? []
}, FRAMES_KEY)
