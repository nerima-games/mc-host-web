import { type CanvasObservation, type ConditionEvidence, type InputObservation, type TeleportObservation, verifyConditions } from './conditions'
import type { PerfConditions, Run } from './contract'
import { measureHeap } from './scenarios'

const ZERO = 0
const ONE = 1
const P99 = 0.99
const SOAK_SECONDS = 7_200
const COLLECT_EVERY = 60
const SEGMENT_SECONDS = 600
const HEAP_SAMPLES = 60
export const STEP_LIMIT_MS = 60_000
// Booting, two teleports and arming the recorders; a hung page must still leave a result.
const START_LIMIT_MS = 300_000
/** One bin per 0.1 ms up to one second; slower frames share the last bin. */
export const HISTOGRAM_BINS = 10_001
export const BINS_PER_MILLISECOND = 10
const DETAIL_LIMIT = 100
const DESCRIPTION_LIMIT = 500
const SOAK_DISTANCE = 5

export type FailureKind = 'error' | 'crash' | 'corrupt-save'
export type FailureLog = {
  readonly record: (kind: FailureKind, detail: string) => void
  readonly count: () => number
  /** Whether any crash was recorded, including one past the kept entries. */
  readonly crashed: () => boolean
  readonly entries: () => ReadonlyArray<{ readonly kind: FailureKind; readonly detail: string }>
}

/** Counts every failure; only the first few keep their text, so a looping error cannot fill memory. */
export const makeFailureLog = (): FailureLog => {
  let total = ZERO
  let crashSeen = false
  const kept: Array<{ kind: FailureKind; detail: string }> = []
  return {
    count: () => total,
    crashed: () => crashSeen,
    entries: () => kept,
    record: (kind, detail) => {
      total += ONE
      crashSeen ||= kind === 'crash'
      if (kept.length < DETAIL_LIMIT) { kept.push({ detail, kind }) }
    },
  }
}

export type FrameHistogram = {
  readonly add: (bins: ReadonlyArray<readonly [bin: number, count: number]>) => void
  readonly p99: () => number | undefined
  readonly reset: () => void
  readonly size: number
}

export const makeFrameHistogram = (): FrameHistogram => {
  const counts = new Uint32Array(HISTOGRAM_BINS)
  return {
    add: (bins) => {
      for (const [bin, count] of bins) { counts[bin] = (counts[bin] ?? ZERO) + count }
    },
    p99: () => {
      const total = counts.reduce((sum, count) => sum + count, ZERO)
      if (total === ZERO) { return }
      const rank = Math.ceil(total * P99)
      let seen = ZERO
      return counts.findIndex((count) => { seen += count; return seen >= rank }) / BINS_PER_MILLISECOND
    },
    reset: () => { counts.fill(ZERO) },
    size: counts.length,
  }
}

/** What Node copies out of the page every minute, so a crash cannot take it away. */
export type Collected = {
  readonly canvas: ReadonlyArray<CanvasObservation>
  readonly input: InputObservation | null
  readonly commands: number | null
  readonly boot: string | null
  /** Frame intervals since the previous collection, as histogram bins. */
  readonly frames: ReadonlyArray<readonly [bin: number, count: number]>
  /** The game's own frame count and pause screen; the page can animate while the game loop is stopped. */
  readonly gameLoop: { readonly frames: number; readonly paused: boolean }
}

export type SoakDeps<Expected> = {
  /** Brings the game up and arms the recorders; a failure here counts like one in the two hours. */
  readonly start: () => Promise<void>
  /** Resolves once this much time has passed since the start of the soak. */
  readonly waitUntil: (elapsedMs: number) => Promise<void>
  /** Rejects when `work` takes longer than `limitMs`. */
  readonly bounded: <Value>(work: Promise<Value>, limitMs: number) => Promise<Value>
  readonly drive: () => Promise<void>
  readonly waypoints: () => number
  /** Heap bytes right after a forced collection; `NaN` when the page has no `gc`. */
  readonly sampleHeap: () => Promise<number>
  readonly collect: () => Promise<Collected>
  /** Stops the input, pauses and reads what the save has to hold. */
  readonly settle: () => Promise<Expected>
  readonly saveAndQuit: () => Promise<void>
  /** The problems found in the stored world; empty when it is sound. */
  readonly inspectSave: (expected: Expected) => Promise<ReadonlyArray<string>>
  readonly reopen: () => Promise<void>
  readonly failures: FailureLog
}

export type SoakOutcome = {
  /** The two hours and every step after them ran to the end. */
  readonly completed: boolean
  /** Whether the two hours themselves ran to the end. */
  readonly drivenToEnd: boolean
  readonly ratio: number | null
  readonly heap: { readonly before: ReadonlyArray<number>; readonly after: ReadonlyArray<number> }
  readonly heapAvailable: boolean
  readonly last: (Omit<Collected, 'frames' | 'boot'>) | null
  readonly segmentP99: ReadonlyArray<number | null>
  /** Waypoints passed in each completed ten-minute segment. */
  readonly segmentWaypoints: ReadonlyArray<number>
  readonly driverErrors: number
  readonly abortedBy: string | null
  readonly crashed: boolean
}

const describe = (error: unknown): string => String(error).slice(ZERO, DESCRIPTION_LIMIT)

/** What the soak has gathered so far. */
type Progress = {
  abortedBy: string | null
  completed: boolean
  drivenToEnd: boolean
  driverErrors: number
  gameFrames: number
  readonly heap: { readonly after: Array<number>; readonly before: Array<number> }
  heapAvailable: boolean
  readonly histogram: FrameHistogram
  last: SoakOutcome['last']
  ratio: number | null
  second: number
  readonly segmentP99: Array<number | null>
  readonly segmentWaypoints: Array<number>
  waypointsAtSegmentStart: number
}

const initialProgress = (): Progress => ({
  abortedBy: null,
  completed: false,
  drivenToEnd: false,
  driverErrors: ZERO,
  gameFrames: ZERO,
  heap: { after: [], before: [] },
  heapAvailable: true,
  histogram: makeFrameHistogram(),
  last: null,
  ratio: null,
  second: ZERO,
  segmentP99: [],
  segmentWaypoints: [],
  waypointsAtSegmentStart: ZERO,
})

const closeSegment = (waypoints: number, progress: Progress): void => {
  progress.segmentP99.push(progress.histogram.p99() ?? null)
  progress.histogram.reset()
  progress.segmentWaypoints.push(waypoints - progress.waypointsAtSegmentStart)
  progress.waypointsAtSegmentStart = waypoints
}

const assertRunning = ({ boot, frames }: Collected): void => {
  if (boot === 'failed' || boot === 'stopped') { throw new Error(`boot ${boot}`) }
  if (frames.length === ZERO) { throw new Error('no frame for a minute') }
}

// A paused game draws nothing, so a paused minute proves nothing: the count it has to beat is carried over.
const assertGameAdvanced = ({ frames, paused }: Collected['gameLoop'], progress: Progress): void => {
  if (paused) { return }
  if (frames <= progress.gameFrames) { throw new Error('the game loop stopped') }
  progress.gameFrames = frames
}

const collect = async <Expected>(deps: SoakDeps<Expected>, progress: Progress, elapsed: number): Promise<void> => {
  const collected = await deps.bounded(deps.collect(), STEP_LIMIT_MS)
  const { boot: _boot, frames, ...copy } = collected
  if (copy.input === null) { throw new Error('the page was replaced') }
  progress.last = copy
  progress.histogram.add(frames)
  if (elapsed % SEGMENT_SECONDS === ZERO) { closeSegment(deps.waypoints(), progress) }
  assertRunning(collected)
  assertGameAdvanced(collected.gameLoop, progress)
}

// `measureHeap` calls this once for every second, which makes it the soak's clock.
const step = async <Expected>(deps: SoakDeps<Expected>, progress: Progress): Promise<void> => {
  if (progress.second > ZERO && progress.second % COLLECT_EVERY === ZERO) { await collect(deps, progress, progress.second) }
  progress.second += ONE
  try {
    await deps.bounded(deps.drive(), STEP_LIMIT_MS)
  } catch {
    // A driver that stops is judged by its waypoints, not counted as a game failure.
    progress.driverErrors += ONE
  }
}

const sample = async <Expected>(deps: SoakDeps<Expected>, progress: Progress): Promise<number> => {
  const bytes = await deps.bounded(deps.sampleHeap(), STEP_LIMIT_MS)
  if (!Number.isFinite(bytes)) { progress.heapAvailable = false }
  if (progress.second <= SEGMENT_SECONDS) {
    progress.heap.before.push(bytes)
  } else {
    progress.heap.after.push(bytes)
  }
  return bytes
}

const drive = async <Expected>(deps: SoakDeps<Expected>, progress: Progress): Promise<void> => {
  try {
    await deps.bounded(deps.start(), START_LIMIT_MS)
    const { ratio } = await measureHeap(deps.waitUntil, () => sample(deps, progress), () => step(deps, progress))
    progress.ratio = ratio ?? null
    progress.drivenToEnd = true
    await collect(deps, progress, SOAK_SECONDS)
  } catch (error) {
    progress.abortedBy = describe(error)
    // The page's own crash event already counted a crash that ends the run this way.
    if (!deps.failures.crashed()) { deps.failures.record('crash', progress.abortedBy) }
  }
}

/** One step after the two hours; a failure ends the run and counts when it has a kind. */
const attempt = async <Expected, Value>(
  deps: SoakDeps<Expected>,
  progress: Progress,
  { kind, work }: { readonly kind: FailureKind | null; readonly work: () => Promise<Value> },
): Promise<{ value: Value } | null> => {
  try {
    return { value: await deps.bounded(work(), STEP_LIMIT_MS) }
  } catch (error) {
    progress.abortedBy = describe(error)
    if (kind !== null) { deps.failures.record(kind, progress.abortedBy) }
    return null
  }
}

const checkSave = async <Expected>(deps: SoakDeps<Expected>, progress: Progress): Promise<void> => {
  // A pause that cannot be read leaves the save unchecked, which is not a pass.
  const expected = await attempt(deps, progress, { kind: null, work: deps.settle })
  if (!expected || !await attempt(deps, progress, { kind: 'corrupt-save', work: deps.saveAndQuit })) { return }
  const problems = await attempt(deps, progress, { kind: null, work: () => deps.inspectSave(expected.value) })
  if (!problems) { return }
  if (problems.value.length > ZERO) { deps.failures.record('corrupt-save', problems.value.join('; ')) }
  progress.completed = await attempt(deps, progress, { kind: 'corrupt-save', work: deps.reopen }) !== null
}

export const runSoak = async <Expected>(deps: SoakDeps<Expected>): Promise<SoakOutcome> => {
  const progress = initialProgress()
  await drive(deps, progress)
  if (progress.abortedBy === null) { await checkSave(deps, progress) }
  return {
    abortedBy: progress.abortedBy,
    completed: progress.completed,
    crashed: deps.failures.crashed(),
    drivenToEnd: progress.drivenToEnd,
    driverErrors: progress.driverErrors,
    heap: progress.heap,
    heapAvailable: progress.heapAvailable,
    last: progress.last,
    ratio: progress.ratio,
    segmentP99: progress.segmentP99,
    segmentWaypoints: progress.segmentWaypoints,
  }
}

// A run without a failure only shows the scenario if it walked the whole way through.
const scenarioOf = (outcome: SoakOutcome, failures: number): 'unverified' | 'verified' => {
  const ran = outcome.drivenToEnd || failures > ZERO
  if (ran && outcome.segmentWaypoints.every((passed) => passed >= ONE)) { return 'verified' }
  return 'unverified'
}

/** The evidence a soak has, taken from the last copy that left the page. */
export const soakEvidence = (input: {
  readonly catalog: ConditionEvidence['catalog']
  readonly start: ConditionEvidence['start']
  readonly teleports: ReadonlyArray<TeleportObservation>
  readonly commandsBefore: number | null
  readonly outcome: SoakOutcome
  readonly failures: number
}): ConditionEvidence => {
  const { outcome, failures } = input
  return {
    catalog: input.catalog,
    start: input.start,
    teleports: input.teleports,
    window: {
      after: null,
      before: null,
      canvas: outcome.last?.canvas ?? [],
      commandsAfter: outcome.last?.commands ?? null,
      commandsBefore: input.commandsBefore,
      distance: SOAK_DISTANCE,
      input: outcome.last?.input ?? null,
      kind: 'soak',
      scenario: scenarioOf(outcome, failures),
    },
  }
}

export type SoakContext = Pick<Run, 'commit' | 'runId' | 'measuredAt' | 'gpu' | 'servedBuildVerified' | 'environment'> & { readonly powerValid: boolean }

// A crashed or cut-short run has no ratio, and zero reads as unmeasurable.
const heapValue = (outcome: SoakOutcome): number => {
  if (!outcome.drivenToEnd || outcome.crashed) { return ZERO }
  return outcome.ratio ?? ZERO
}

/** R5 and R6 from the one run. */
export const soakRuns = (
  context: SoakContext,
  outcome: SoakOutcome,
  { evidence, failures }: { readonly evidence: ConditionEvidence; readonly failures: number },
): { readonly runs: ReadonlyArray<Run>; readonly conditions: PerfConditions } => {
  const { powerValid, ...identity } = context
  const conditions = verifyConditions(evidence)
  const sampled = outcome.heap.before.length === HEAP_SAMPLES && outcome.heap.after.length === HEAP_SAMPLES
  const valid = powerValid && outcome.heapAvailable && ((outcome.completed && sampled) || failures > ZERO)
  const common = { ...identity, conditions, scenario: evidence.window?.scenario ?? 'unverified', valid }
  return {
    conditions,
    runs: [
      { ...common, id: 'R5', observedFailures: failures, value: heapValue(outcome) },
      { ...common, id: 'R6', observedFailures: failures, value: failures },
    ],
  }
}
