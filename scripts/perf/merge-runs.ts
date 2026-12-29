import { Schema } from 'effect'
import { type Run, countsTowardsVerdict } from '../../perf/contract'

const ONE = 1
const SOAK_RUN_LIMIT = 5

const Flag = Schema.Literals(['set', 'unset'])
const Verification = Schema.Literals(['unverified', 'verified'])
const RunSchema = Schema.Struct({
  id: Schema.Literals(['R1', 'R2', 'R3', 'R4', 'R5', 'R6']),
  distance: Schema.optionalKey(Schema.Literals([5, 8])),
  commit: Schema.String,
  runId: Schema.String,
  measuredAt: Schema.Finite,
  value: Schema.Finite,
  observedFailures: Schema.optionalKey(Schema.Finite),
  movement: Schema.optionalKey(Schema.Struct({ east: Schema.Finite, north: Schema.Finite, south: Schema.Finite, west: Schema.Finite })),
  gpu: Verification,
  scenario: Verification,
  servedBuildVerified: Schema.Boolean,
  environment: Schema.Struct({
    backend: Schema.Literals(['metal', 'swiftshader', 'unverified']),
    chromeArguments: Schema.Array(Schema.String),
    renderer: Schema.NullOr(Schema.String),
    userAgent: Schema.String,
    vendor: Schema.NullOr(Schema.String),
  }),
  conditions: Schema.Struct({ fixedPose: Flag, freezeAdaptive: Flag, realInput: Flag, teleport: Flag }),
  valid: Schema.Boolean,
  load: Schema.optionalKey(Schema.Struct({
    start: Schema.Finite,
    end: Schema.Finite,
    samples: Schema.Array(Schema.Struct({ at: Schema.Finite, one: Schema.Finite, five: Schema.Finite })),
  })),
  power: Schema.optionalKey(Schema.Struct({
    source: Schema.Literals(['pmset -g log']),
    start: Schema.Finite,
    end: Schema.Finite,
    coverage: Schema.Literals(['unverified', 'verified']),
    overlap: Schema.NullOr(Schema.Boolean),
    valid: Schema.Boolean,
    error: Schema.NullOr(Schema.String),
  })),
})

export const decodeRuns = (text: string): ReadonlyArray<Run> =>
  Schema.decodeUnknownSync(Schema.Array(RunSchema))(JSON.parse(text)) as ReadonlyArray<Run>

const isSoak = (run: Run): boolean => run.id === 'R5' || run.id === 'R6'

/**
 * R1 to R4 come from one night of frame runs and R5 and R6 from the soaks, so
 * a second night cannot add to the five frame runs, nor a sixth soak let the
 * five be chosen.
 */
export const mergeRuns = ({ frames, soaks }: { readonly frames: ReadonlyArray<Run>; readonly soaks: ReadonlyArray<Run> }): ReadonlyArray<Run> => {
  const runs = [...frames.filter((run) => !isSoak(run)), ...soaks.filter(isSoak)]
  const seen = new Set<string>()
  for (const run of runs) {
    const key = `${run.id} ${String(run.distance)} ${run.runId}`
    if (seen.has(key)) { throw new Error(`duplicate run: ${key}`) }
    seen.add(key)
  }
  const eligibleSoaks = runs.filter((run) => run.id === 'R6' && countsTowardsVerdict(run)).length
  if (eligibleSoaks >= SOAK_RUN_LIMIT + ONE) { throw new Error(`more than ${String(SOAK_RUN_LIMIT)} eligible soak runs`) }
  return runs
}
