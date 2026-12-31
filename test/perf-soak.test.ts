import { describe, expect, it } from 'vitest'
import { checks, classifyRun } from '../perf/contract'
import { type Collected, HISTOGRAM_BINS, makeFailureLog, makeFrameHistogram, runSoak, soakEvidence, soakRuns, type SoakDeps } from '../perf/soak'

const player = { x: 8, y: 48, z: 32, yaw: 0, pitch: -0.16, dimension: 'overworld', health: 20, dead: false }
const load = { start: 1, end: 2, samples: [{ at: 1, one: 2, five: 2 }, { at: 2, one: 2, five: 2 }] }
const power = { source: 'pmset -g log', first: 0, start: 1, end: 2, coverage: 'verified', overlap: false, valid: true, error: null }
const collected: Collected = {
  boot: 'running',
  canvas: [{ width: '1280', height: '720', renderQuality: 'high', adaptiveQuality: 'off', streamRadius: '5' }],
  commands: 2,
  frames: [[167, 3_600]],
  gameLoop: { frames: 3_600, paused: false },
  input: { events: 100, untrusted: 0 },
}
/** A collector whose game has advanced by a minute of frames at each call, changed as `change` says. */
const minutes = (change: (minute: number) => Partial<Collected> = () => ({})) => {
  let minute = 0
  return async (): Promise<Collected> => {
    minute += 1
    return { ...collected, gameLoop: { frames: minute * 3_600, paused: false }, ...change(minute) }
  }
}
const teleport = { dx: 200, dz: 0, before: player, after: { ...player, x: 208 }, commandsBefore: 0, commandsAfter: 1 }

type Fake = Partial<SoakDeps<string>> & { readonly walks?: boolean }

const erred = () => {
  const failures = makeFailureLog()
  failures.record('error', 'console')
  return failures
}

/** Runs the two hours at once: the clock never waits. */
const soak = async ({ walks = true, ...changes }: Fake = {}) => {
  let drives = 0
  const failures = changes.failures ?? makeFailureLog()
  const outcome = await runSoak<string>({
    bounded: (work) => work,
    collect: minutes(),
    drive: async () => { drives += 1 },
    inspectSave: async () => [],
    reopen: async () => {},
    sampleHeap: async () => 100,
    start: async () => {},
    saveAndQuit: async () => {},
    settle: async () => 'expected',
    waitUntil: async () => {},
    waypoints: () => walks ? Math.floor(drives / 100) : 0,
    ...changes,
    failures,
  })
  const evidence = soakEvidence({
    catalog: ['perf.debug.teleport'],
    commandsBefore: 2,
    failures: failures.count(),
    outcome,
    start: { worldSeed: '20260728', worldSource: 'generated', player },
    teleports: [teleport],
  })
  const { runs } = soakRuns(
    { commit: 'a', runId: 'one', measuredAt: 1, gpu: 'verified', servedBuildVerified: true, powerValid: true, environment: { backend: 'metal', renderer: 'Metal', vendor: null, userAgent: '', chromeArguments: [] } },
    outcome,
    { evidence, failures: failures.count() },
  )
  const [ratio, errors] = runs.map(run => ({ ...run, load, power }))
  return { outcome, failures, ratio: ratio!, errors: errors! }
}

describe('performance soak', () => {
  it('gives an eligible pair from two sound hours', async () => {
    const { outcome, ratio, errors } = await soak()
    expect(outcome).toMatchObject({ completed: true, driverErrors: 0, abortedBy: null })
    expect(outcome.heap.before).toHaveLength(60)
    expect(outcome.heap.after).toHaveLength(60)
    expect(outcome.segmentP99).toEqual(Array(12).fill(16.7))
    expect([ratio.value, errors.value]).toEqual([1, 0])
    expect([classifyRun(ratio), classifyRun(errors)]).toEqual(['eligible', 'eligible'])
  })

  it.each([
    ['a problem in the stored world', { inspectSave: async () => ['the saved pose differs'] }],
    ['a save that does not finish', { saveAndQuit: async () => { throw new Error('slow') } }],
    ['a world that does not reopen', { reopen: async () => { throw new Error('slow') } }],
  ] satisfies ReadonlyArray<readonly [string, Fake]>)('counts %s once', async (_name, change) => {
    const { ratio, errors } = await soak(change)
    expect([ratio.value, errors.value]).toEqual([1, 1])
    expect(classifyRun(errors)).toBe('eligible')
  })

  it.each([
    ['a failed boot', { boot: 'failed' }],
    ['a stopped boot', { boot: 'stopped' }],
    ['a minute without a frame', { frames: [] }],
    ['a replaced page', { input: null, canvas: [] }],
    ['a game loop that stopped while the page still animates', { gameLoop: { frames: 7_200, paused: false } }],
  ] satisfies ReadonlyArray<readonly [string, Partial<Collected>]>)('ends on %s and keeps the run eligible', async (_name, change) => {
    const { outcome, ratio, errors } = await soak({ collect: minutes((minute) => minute > 2 ? change : {}) })
    expect(outcome.completed).toBe(false)
    expect([ratio.value, errors.value]).toEqual([0, 1])
    expect(classifyRun(errors)).toBe('eligible')
  })

  it('counts a page crash once although the next read fails too', async () => {
    const failures = makeFailureLog()
    let samples = 0
    const { errors } = await soak({
      failures,
      sampleHeap: async () => {
        if ((samples += 1) === 30) {
          failures.record('crash', 'the page crashed')
          throw new Error('target closed')
        }
        return 100
      },
    })
    expect(errors.value).toBe(1)
    expect(errors.valid).toBe(true)
  })

  it('gives no ratio after a crash that follows more errors than the log keeps', async () => {
    const failures = makeFailureLog()
    for (let index = 0; index < 100; index += 1) failures.record('error', 'loop')
    const { outcome, ratio, errors } = await soak({ failures, collect: minutes((minute) => minute > 119 ? { input: null } : {}) })
    expect(outcome).toMatchObject({ drivenToEnd: true, crashed: true })
    expect([ratio.value, errors.value]).toEqual([0, 101])
  })

  it('does not count the minutes a pause screen holds the game', async () => {
    const paused = { gameLoop: { frames: 7_200, paused: true } }
    const resumed = await soak({ collect: minutes((minute) => minute > 2 && minute < 6 ? paused : {}) })
    expect(resumed.errors.value).toBe(0)
    const stopped = await soak({ collect: minutes((minute) => minute < 3 ? {} : { gameLoop: { frames: 7_200, paused: minute < 6 } }) })
    expect([stopped.outcome.completed, stopped.errors.value]).toEqual([false, 1])
  })

  it.each([
    ['a crash before the two hours began', { start: async () => { throw new Error('boot did not finish') } }],
    ['a crash before the first minute', { collect: async () => { throw new Error('target closed') } }],
    ['console errors and no waypoint passed', { walks: false, failures: erred() }],
  ] satisfies ReadonlyArray<readonly [string, Fake]>)('keeps %s among the runs the verdict is made of', async (_name, change) => {
    const failed = await soak(change)
    expect(classifyRun(failed.errors)).toBe('reference')
    const sound = await soak()
    const others = Array.from({ length: 5 }, (_unused, index) => [sound.ratio, sound.errors].map((run) => ({ ...run, runId: `sound-${String(index)}` }))).flat()
    const verdicts = checks({ commit: 'a', now: 2, runs: [...others, failed.ratio, failed.errors] })
    expect(verdicts.find((check) => check.id === 'perf/R6')?.verdict).toBe('fail')
    expect(verdicts.find((check) => check.id === 'perf/R5')?.verdict).toBe('unmeasurable')
  })

  it('ends a run that fails to start, without driving or checking a save', async () => {
    let driven = 0
    const { outcome, ratio, errors } = await soak({ start: async () => { throw new Error('no teleport') }, drive: async () => { driven += 1 } })
    expect(outcome).toMatchObject({ completed: false, drivenToEnd: false, crashed: true, abortedBy: 'Error: no teleport' })
    expect([driven, ratio.value, errors.value, errors.observedFailures]).toEqual([0, 0, 1, 1])
    expect(errors.valid).toBe(true)
  })

  it('leaves a run without failures unverified when only the driver stops', async () => {
    const { errors } = await soak({ walks: false, drive: async () => { throw new Error('lost') } })
    expect(errors.value).toBe(0)
    expect(classifyRun(errors)).toBe('reference')
  })

  it('does not pass a run whose save was never checked', async () => {
    const { errors } = await soak({ settle: async () => { throw new Error('no pause screen') } })
    expect(errors.value).toBe(0)
    expect(classifyRun(errors)).toBe('invalid')
  })

  it('is invalid without a forced collection', async () => {
    const { ratio } = await soak({ sampleHeap: async () => Number.NaN })
    expect(classifyRun(ratio)).toBe('invalid')
  })

  it('keeps the histogram at one size and the failure texts bounded', () => {
    const histogram = makeFrameHistogram()
    histogram.add(Array.from({ length: 99 }, () => [167, 1_000] as const))
    histogram.add([[500, 1_001]])
    expect(histogram.size).toBe(HISTOGRAM_BINS)
    expect(histogram.p99()).toBe(50)
    histogram.reset()
    expect(histogram.p99()).toBeUndefined()
    const failures = makeFailureLog()
    for (let index = 0; index < 1_000; index += 1) failures.record('error', 'loop')
    expect([failures.count(), failures.entries().length]).toEqual([1_000, 100])
  })
})
