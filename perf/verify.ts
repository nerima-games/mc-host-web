import type { Environment } from './environment'
import type { Run } from './contract'

const ZERO = 0
const ONE = 1
const TWO = 2
const FULL_TURN = Math.PI * TWO
// Absorbs floating point error only; mouse positions are whole pixels that add up to at least one turn.
const TURN_EPSILON = 0.001
// The T0 reference machine of mc-compose docs/ux/80-performance.md.
const T0_GPU = /\bANGLE Metal Renderer: Apple M4 Max\b/

export type Rotation = {
  /** Player yaw read from the game, in order; `null` when a read failed. */
  readonly yaws: ReadonlyArray<number | null>
  /** Page clock at the last read. */
  readonly finishedAt: number
}

export const verifyGpu = (environment: Environment): Run['gpu'] => {
  if (environment.backend !== 'metal' || environment.renderer === null || !T0_GPU.test(environment.renderer)) { return 'unverified' }
  return 'verified'
}

/** Signed yaw travelled; consecutive reads must be less than half a turn apart. */
export const turnedRadians = (yaws: Rotation['yaws']): number | null => {
  let total = ZERO
  let previous: number | null = null
  for (const yaw of yaws) {
    if (yaw === null || !Number.isFinite(yaw)) { return null }
    if (previous !== null) { total += Math.atan2(Math.sin(yaw - previous), Math.cos(yaw - previous)) }
    previous = yaw
  }
  return total
}

export const verifyRotation = (rotation: Rotation, timestamps: ReadonlyArray<number>): Run['scenario'] => {
  const turned = turnedRadians(rotation.yaws)
  // An empty window compares false, so it is rejected like a late finish.
  const windowEnd = timestamps.at(-ONE) ?? Number.NaN
  if (turned === null || !(rotation.finishedAt <= windowEnd) || Math.abs(turned) < FULL_TURN - TURN_EPSILON) { return 'unverified' }
  return 'verified'
}

/** Compares the served version.json, written by scripts/write-version-json.ts, with the measured commit. */
export const verifyServedBuild = (manifest: unknown, commit: string): boolean =>
  commit !== '' && typeof manifest === 'object' && manifest !== null && 'commit' in manifest && manifest.commit === commit
