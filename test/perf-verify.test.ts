import { describe, expect, it } from 'vitest'
import { classifyRun, type Run } from '../perf/contract'
import { classifyBackend } from '../perf/environment'
import { verifyGpu, verifyRotation, verifyServedBuild } from '../perf/verify'

const environment = (renderer: string | null) => ({ backend: classifyBackend(renderer), renderer, vendor: null, userAgent: '', chromeArguments: [] })
const reference = 'ANGLE (Apple, ANGLE Metal Renderer: Apple M4 Max, Unspecified Version)'
const window = [0, 25_000]
// Eleven reads of a full turn, wrapping past -pi as the game's yaw may.
const turn = (radians: number) => Array.from({ length: 11 }, (_, index) => Math.atan2(Math.sin(-radians * index / 10), Math.cos(-radians * index / 10)))
const fullTurn = { yaws: turn(Math.PI * 2), finishedAt: 21_000 }

const run: Run = {
  id: 'R1', commit: 'a'.repeat(40), runId: 'run', measuredAt: 0, value: 100, valid: true,
  gpu: verifyGpu(environment(reference)), scenario: verifyRotation(fullTurn, window),
  servedBuildVerified: verifyServedBuild({ commit: 'a'.repeat(40) }, 'a'.repeat(40)),
  load: { start: 1, end: 2, samples: [{ at: 1, one: 2, five: 2 }, { at: 2, one: 2, five: 2 }] },
  power: { source: 'pmset -g log', first: 0, start: 1, end: 2, coverage: 'verified', overlap: false, valid: true, error: null },
  environment: environment(reference),
  conditions: { fixedPose: 'set', freezeAdaptive: 'set', teleport: 'set', realInput: 'set' },
}

describe('perf run verification', () => {
  it('makes a run eligible only when every check passes', () => {
    expect(classifyRun(run)).toBe('eligible')
  })

  it('rejects any GPU other than the T0 reference on Metal', () => {
    for (const renderer of [null, '', 'Apple M4 Max', 'ANGLE (Apple, ANGLE Metal Renderer: Apple M4, Unspecified Version)', 'ANGLE (Apple, ANGLE Metal Renderer: Apple M2 Pro, Unspecified Version)', 'ANGLE (SwiftShader, ANGLE Metal Renderer: Apple M4 Max)']) {
      const gpu = verifyGpu(environment(renderer))
      expect(gpu).toBe('unverified')
      expect(classifyRun({ ...run, gpu })).toBe('reference')
    }
  })

  it('rejects a rotation that is incomplete, unread, reversed midway or outside the window', () => {
    const invalid = [
      { yaws: [], finishedAt: 21_000 },
      { yaws: [0], finishedAt: 21_000 },
      { yaws: turn(Math.PI * 2 * 0.95), finishedAt: 21_000 },
      { yaws: [...turn(Math.PI), ...turn(Math.PI).reverse()], finishedAt: 21_000 },
      { yaws: [...turn(Math.PI * 2), null], finishedAt: 21_000 },
      { yaws: [...turn(Math.PI * 2), Number.NaN], finishedAt: 21_000 },
      { yaws: turn(Math.PI * 2), finishedAt: 25_001 },
      { yaws: turn(Math.PI * 2), finishedAt: Number.NaN },
    ]
    for (const rotation of invalid) {
      const scenario = verifyRotation(rotation, window)
      expect(scenario).toBe('unverified')
      expect(classifyRun({ ...run, scenario })).toBe('reference')
    }
    expect(verifyRotation(fullTurn, [])).toBe('unverified')
  })

  it('rejects a served build whose manifest does not name the measured commit', () => {
    const commit = 'a'.repeat(40)
    for (const manifest of [null, undefined, '<!doctype html>', {}, { commit: 'b'.repeat(40) }, { commit: commit.slice(0, 8) }, [commit]]) {
      const servedBuildVerified = verifyServedBuild(manifest, commit)
      expect(servedBuildVerified).toBe(false)
      expect(classifyRun({ ...run, servedBuildVerified })).toBe('reference')
    }
    expect(verifyServedBuild({ commit: '' }, '')).toBe(false)
  })
})
