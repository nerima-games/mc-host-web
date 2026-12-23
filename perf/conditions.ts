import type { PerfConditions, Run } from './contract'

const ZERO = 0
const ONE = 1
const TELEPORT_DISTANCE = 200
const PLACE_TOLERANCE = 0.01
const HEIGHT_TOLERANCE = 0.5
// The pose a perf-debug build gives a new world; y is left to physics.
const FIXED_POSE = { pitch: -0.16, 'x': 8, 'z': 32 } as const
const FIXED_SEED = '20260728'
const TELEPORT_OPERATION = 'perf.debug.teleport'
// Either name means the host gained adaptive quality, so an unchanged canvas no longer proves it was frozen.
const ADAPTIVE_OPERATIONS = ['perf.adaptive', 'perf.debug.freezeAdaptive'] as const

export type PlayerObservation = {
  readonly 'x': number
  readonly 'y': number
  readonly 'z': number
  readonly yaw: number
  readonly pitch: number
  readonly dimension: string
  readonly health: number
  readonly dead: boolean
}

export type CanvasObservation = {
  readonly width: string | null
  readonly height: string | null
  readonly renderQuality: string | null
  readonly streamRadius: string | null
}

export type InputObservation = { readonly events: number; readonly untrusted: number }

export type TeleportObservation = {
  readonly dx: number
  readonly dz: number
  readonly before: PlayerObservation | null
  readonly after: PlayerObservation | null
  readonly commandsBefore: number | null
  readonly commandsAfter: number | null
}

/** Everything read from the browser for one run; `null` marks a read that failed. */
export type ConditionEvidence = {
  readonly catalog: ReadonlyArray<string> | null
  readonly start: {
    readonly worldSource: string | null
    readonly worldSeed: string | null
    readonly player: PlayerObservation | null
  } | null
  readonly window: {
    /** `frames` holds the fixed pose around the measured frames; a `soak` walks, so only its start is fixed. */
    readonly kind: 'frames' | 'soak'
    readonly distance: number
    readonly before: PlayerObservation | null
    readonly after: PlayerObservation | null
    readonly canvas: ReadonlyArray<CanvasObservation>
    readonly input: InputObservation | null
    readonly commandsBefore: number | null
    readonly commandsAfter: number | null
    readonly scenario: Run['scenario']
  } | null
  /** Every move this verdict has to cover. */
  readonly teleports: ReadonlyArray<TeleportObservation>
}

const near = (actual: number, expected: number): boolean => Math.abs(actual - expected) <= PLACE_TOLERANCE

const atFixedPose = (player: PlayerObservation | null): player is PlayerObservation =>
  player !== null && near(player.x, FIXED_POSE.x) && near(player.z, FIXED_POSE.z) && near(player.pitch, FIXED_POSE.pitch)
    && near(Math.atan2(Math.sin(player.yaw), Math.cos(player.yaw)), ZERO)

const heldPose = (before: PlayerObservation | null, after: PlayerObservation | null): boolean =>
  atFixedPose(before) && atFixedPose(after) && Math.abs(after.y - before.y) <= HEIGHT_TOLERANCE
    && !before.dead && !after.dead && before.health === after.health

const fixedPose = ({ catalog, start, window }: ConditionEvidence): boolean => {
  if (!catalog?.includes(TELEPORT_OPERATION) || !start || !window) { return false }
  const started = start.worldSource === 'generated' && start.worldSeed === FIXED_SEED && atFixedPose(start.player)
  return started && (window.kind === 'soak' || heldPose(window.before, window.after))
}

const freezeAdaptive = ({ catalog, window }: ConditionEvidence): boolean => {
  if (!catalog || !window || ADAPTIVE_OPERATIONS.some(name => catalog.includes(name))) { return false }
  const states = new Set(window.canvas.map(state => JSON.stringify([state.width, state.height, state.renderQuality, state.streamRadius])))
  return states.size === ONE && window.canvas.slice(ZERO, ONE).every(first => first.width !== null && first.height !== null
    && first.renderQuality === 'high' && first.streamRadius === String(window.distance))
}

const moved = ({ dx, dz, before, after, commandsBefore, commandsAfter }: TeleportObservation): boolean => {
  const oneAxis = (Math.abs(dx) === TELEPORT_DISTANCE && dz === ZERO) || (dx === ZERO && Math.abs(dz) === TELEPORT_DISTANCE)
  return oneAxis && before !== null && after !== null && near(after.x - before.x, dx) && near(after.z - before.z, dz)
    && before.dimension === after.dimension && !before.dead && !after.dead
    && commandsBefore !== null && commandsAfter === commandsBefore + ONE
}

const teleported = ({ catalog, teleports }: ConditionEvidence): boolean =>
  catalog !== null && catalog.includes(TELEPORT_OPERATION) && teleports.length > ZERO && teleports.every(moved)

const realInput = ({ window }: ConditionEvidence): boolean => {
  if (!window?.input) { return false }
  return window.input.events > ZERO && window.input.untrusted === ZERO
    && window.commandsBefore !== null && window.commandsAfter === window.commandsBefore && window.scenario === 'verified'
}

const state = (met: boolean): 'set' | 'unset' => {
  if (met) { return 'set' }
  return 'unset'
}

/** The only place that reports a condition as `set`. */
export const verifyConditions = (evidence: ConditionEvidence): PerfConditions => ({
  fixedPose: state(fixedPose(evidence)),
  freezeAdaptive: state(freezeAdaptive(evidence)),
  realInput: state(realInput(evidence)),
  teleport: state(teleported(evidence)),
})
