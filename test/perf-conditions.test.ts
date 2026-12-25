import { describe, expect, it } from 'vitest'
import { type ConditionEvidence, type PlayerObservation, verifyConditions } from '../perf/conditions'

const player: PlayerObservation = { x: 8, y: 46.4, z: 32, yaw: 0, pitch: -0.16, dimension: 'overworld', health: 20, dead: false }
const canvas = { width: '1280', height: '720', renderQuality: 'high', adaptiveQuality: 'off', streamRadius: '5' }
const evidence = {
  catalog: ['gameplay.snapshot', 'perf.debug.teleport'],
  start: { worldSource: 'generated', worldSeed: '20260728', player },
  window: { kind: 'frames', distance: 5, before: player, after: player, canvas: [canvas, canvas], input: { events: 100, untrusted: 0 }, commandsBefore: 0, commandsAfter: 0, scenario: 'verified' },
  teleports: [{ dx: 0, dz: -200, before: player, after: { ...player, z: -168 }, commandsBefore: 0, commandsAfter: 1 }],
} as const satisfies ConditionEvidence
const all = { fixedPose: 'set', freezeAdaptive: 'set', teleport: 'set', realInput: 'set' }

type Condition = keyof typeof all
const window = (change: Partial<NonNullable<ConditionEvidence['window']>>): ConditionEvidence => ({ ...evidence, window: { ...evidence.window, ...change } })
const start = (change: Partial<NonNullable<ConditionEvidence['start']>>): ConditionEvidence => ({ ...evidence, start: { ...evidence.start, ...change } })
const teleport = (change: Partial<ConditionEvidence['teleports'][number]>): ConditionEvidence => ({ ...evidence, teleports: [{ ...evidence.teleports[0], ...change }] })

const broken: ReadonlyArray<readonly [string, ConditionEvidence, ReadonlyArray<Condition>]> = [
  ['catalog unread', { ...evidence, catalog: null }, ['fixedPose', 'teleport']],
  ['no teleport command', { ...evidence, catalog: ['gameplay.snapshot'] }, ['fixedPose', 'teleport']],
  ['start unread', { ...evidence, start: null }, ['fixedPose']],
  ['persisted world', start({ worldSource: 'persisted' }), ['fixedPose']],
  ['other seed', start({ worldSeed: '1' }), ['fixedPose']],
  ['start pose unread', start({ player: null }), ['fixedPose']],
  ['start yaw', start({ player: { ...player, yaw: 0.02 } }), ['fixedPose']],
  ['moved before the window', window({ before: { ...player, x: 8.02 } }), ['fixedPose']],
  ['moved during the window', window({ after: { ...player, z: 31.9 } }), ['fixedPose']],
  ['pitched', window({ after: { ...player, pitch: -0.1 } }), ['fixedPose']],
  ['unturned', window({ after: { ...player, yaw: Math.PI } }), ['fixedPose']],
  ['sank', window({ after: { ...player, y: 45.8 } }), ['fixedPose']],
  ['hurt', window({ after: { ...player, health: 18 } }), ['fixedPose']],
  ['died', window({ after: { ...player, dead: true } }), ['fixedPose']],
  ['pose unread', window({ after: null }), ['fixedPose']],
  ['no canvas state', window({ canvas: [] }), ['freezeAdaptive']],
  ['resized', window({ canvas: [canvas, { ...canvas, width: '640' }] }), ['freezeAdaptive']],
  ['low quality', window({ canvas: [{ ...canvas, renderQuality: 'low' }] }), ['freezeAdaptive']],
  ['adaptive quality on', window({ canvas: [{ ...canvas, adaptiveQuality: 'on' }] }), ['freezeAdaptive']],
  ['adaptive quality turned on', window({ canvas: [canvas, { ...canvas, adaptiveQuality: 'on' }] }), ['freezeAdaptive']],
  ['adaptive quality unread', window({ canvas: [{ ...canvas, adaptiveQuality: null }] }), ['freezeAdaptive']],
  ['other radius', window({ canvas: [{ ...canvas, streamRadius: '2' }] }), ['freezeAdaptive']],
  ['missing size', window({ canvas: [{ ...canvas, height: null }] }), ['freezeAdaptive']],
  ['input unrecorded', window({ input: null }), ['realInput']],
  ['no input', window({ input: { events: 0, untrusted: 0 } }), ['realInput']],
  ['synthetic input', window({ input: { events: 100, untrusted: 1 } }), ['realInput']],
  ['command in the window', window({ commandsAfter: 1 }), ['realInput']],
  ['command count unread', window({ commandsBefore: null, commandsAfter: null }), ['realInput']],
  ['view did not turn', window({ scenario: 'unverified' }), ['realInput']],
  ['window missing', { ...evidence, window: null }, ['fixedPose', 'freezeAdaptive', 'realInput']],
  ['teleport missing', { ...evidence, teleports: [] }, ['teleport']],
  ['a later move failed', { ...evidence, teleports: [evidence.teleports[0], { ...evidence.teleports[0], after: null }] }, ['teleport']],
  ['short move', teleport({ after: { ...player, z: -167.9 } }), ['teleport']],
  ['other axis moved', teleport({ after: { ...player, x: 9, z: -168 } }), ['teleport']],
  ['wrong distance', teleport({ dz: -100, after: { ...player, z: -68 } }), ['teleport']],
  ['other dimension', teleport({ after: { ...player, z: -168, dimension: 'nether' } }), ['teleport']],
  ['dead on arrival', teleport({ after: { ...player, z: -168, dead: true } }), ['teleport']],
  ['command not counted', teleport({ commandsAfter: 0 }), ['teleport']],
  ['arrival unread', teleport({ after: null }), ['teleport']],
]

describe('performance conditions', () => {
  it('sets every condition from complete observations', () => {
    expect(verifyConditions(evidence)).toEqual(all)
  })

  it('accepts a yaw that is a whole turn from zero', () => {
    expect(verifyConditions(window({ after: { ...player, yaw: -Math.PI * 2 + 0.001 } })).fixedPose).toBe('set')
  })

  it.each(broken)('unsets only what "%s" disproves', (_name, observed, unset) => {
    expect(verifyConditions(observed)).toEqual({ ...all, ...Object.fromEntries(unset.map(condition => [condition, 'unset'])) })
  })
})

it('holds a walking soak to the fixed pose only at its start', () => {
  const walked: ConditionEvidence = { ...evidence, window: { ...evidence.window, kind: 'soak', before: null, after: null } }
  expect(verifyConditions(walked).fixedPose).toBe('set')
  expect(verifyConditions({ ...walked, start: { ...evidence.start, player: { ...player, x: 9 } } }).fixedPose).toBe('unset')
  expect(verifyConditions({ ...evidence, window: { ...evidence.window, before: null, after: null } }).fixedPose).toBe('unset')
})
