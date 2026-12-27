import { afterEach, describe, expect, it, vi } from 'vitest'
import { installMonitor, type Monitor } from '../e2e/catalog/exec/frame-monitor.ts'

type Answer = (drawnFrames: number, x?: number) => Promise<void>

/** Runs the monitor against a stubbed page; the test decides when each reading is answered, and from which frame. */
const start = (): { readonly monitor: Monitor; readonly frame: () => void; readonly answers: Answer[]; readonly failures: Array<() => Promise<void>>; readonly boot: () => void } => {
  let next: () => void = () => { throw new Error('no animation frame was requested') }
  const answers: Answer[] = []
  const failures: Array<() => Promise<void>> = []
  const page: { __s16?: Monitor; __NERIMA_GAMES_QA__?: unknown } = {}
  vi.stubGlobal('window', page)
  vi.stubGlobal('document', { body: { dataset: {} } })
  vi.stubGlobal('requestAnimationFrame', (callback: () => void) => { next = callback })
  installMonitor()
  return {
    monitor: page.__s16!,
    frame: () => { next() },
    answers,
    failures,
    boot: () => {
      page.__NERIMA_GAMES_QA__ = {
        dispatch: () => new Promise((resolve) => {
          failures.push(async () => {
            resolve({ _tag: 'Failure', error: 'unavailable' })
            await new Promise((settled) => { setTimeout(settled, 0) })
          })
          answers.push(async (drawnFrames, x = 0) => {
            resolve({ _tag: 'Success', value: {
              pose: { feetPosition: { x, y: 64, z: 0 }, yawRadians: 0, pitchRadians: 0 },
              drawnFrames,
            } })
            await new Promise((settled) => { setTimeout(settled, 0) })
          })
        }),
      }
    },
  }
}

describe('the frame monitor of the random play', () => {
  afterEach(() => { vi.unstubAllGlobals() })

  it('counts two overlapping readings of the same frame once', async () => {
    const { monitor, frame, answers, boot } = start()
    boot()
    frame()
    frame()
    await answers[0]!(1)
    await answers[1]!(1)
    expect(monitor).toMatchObject({ frames: 2, samples: 1, missed: { booting: 0, reading: 0, repeated: 1 } })
  })

  it('records drawn, skipped and paused frames without changing the sample denominator', async () => {
    const { monitor, frame, answers, boot } = start()
    const body = document.body as unknown as { dataset: Record<string, string> }
    boot()
    body.dataset['frames'] = '3'
    body.dataset['skippedFrames'] = '2'
    body.dataset['sessionPaused'] = 'true'
    frame()
    await answers[0]!(3)
    frame()
    await answers[1]!(3)
    expect(monitor).toMatchObject({ frames: 2, samples: 1, drawnFrames: 3, skippedFrames: 2, pausedFrames: 2, missed: { booting: 0, reading: 0, repeated: 1 } })
    expect(monitor.frames).toBe(monitor.samples + monitor.missed.booting + monitor.missed.reading + monitor.missed.repeated)
  })

  it('accounts for a failed snapshot as well as reporting the failure', async () => {
    const { monitor, frame, failures, boot } = start()
    boot()
    frame()
    await failures[0]!()
    expect(monitor).toMatchObject({ frames: 1, samples: 0, pending: 0, failed: 1 })
    expect(monitor.violations).toEqual(['snapshot failed: "unavailable"'])
  })

  it('counts two overlapping readings of different frames twice', async () => {
    const { monitor, frame, answers, boot } = start()
    boot()
    frame()
    frame()
    await answers[0]!(1)
    await answers[1]!(2)
    expect(monitor).toMatchObject({ frames: 2, samples: 2, missed: { repeated: 0 } })
  })

  it('counts a frame read again after an older answer arrives late only once', async () => {
    const { monitor, frame, answers, boot } = start()
    boot()
    frame()
    frame()
    await answers[1]!(2)
    await answers[0]!(1)
    expect(monitor).toMatchObject({ samples: 1, missed: { repeated: 1 } })
  })

  it('counts a frame once when it is read again after the first reading ended, as in a paused game', async () => {
    const { monitor, frame, answers, boot } = start()
    boot()
    frame()
    await answers[0]!(1)
    frame()
    await answers[1]!(1)
    expect(monitor).toMatchObject({ frames: 2, samples: 1, missed: { repeated: 1 } })
  })

  it('keeps at most two readings under way and counts every other frame as missed', async () => {
    const { monitor, frame, answers, boot } = start()
    frame()
    boot()
    frame()
    frame()
    frame()
    expect(answers).toHaveLength(2)
    expect(monitor).toMatchObject({ frames: 4, samples: 0, missed: { booting: 1, reading: 1, repeated: 0 } })
    expect(monitor.pending).toBe(2)
    expect(monitor.frames).toBe(monitor.samples + monitor.pending + monitor.failed + monitor.missed.booting + monitor.missed.reading + monitor.missed.repeated)
    await answers[0]!(1)
    frame()
    expect(answers).toHaveLength(3)
  })

  it('checks the pose of a reading it does not count', async () => {
    const { monitor, frame, answers, boot } = start()
    boot()
    frame()
    frame()
    await answers[0]!(1)
    await answers[1]!(1, Number.NaN)
    expect(monitor.samples).toBe(1)
    expect(monitor.violations).toEqual(['non-finite pose: NaN,64,0,0,0'])
  })
})
