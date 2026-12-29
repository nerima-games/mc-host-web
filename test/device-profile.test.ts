import { describe, expect, it } from 'vitest'

import { deviceProfiles, profileLaunchArgs, profileStatusTag, readFrameCount, renderedColumnsComplete, summarizeTimings } from '../e2e/helpers/device-profile'
import { convert } from '../scripts/status/playwright-to-status'

describe('device profiles', () => {
  it.each(deviceProfiles)('preserves base launch arguments for $name', (profile) => {
    const base = ['--mute-audio', '--use-angle=swiftshader']
    expect(profileLaunchArgs(base, profile)).toEqual(expect.arrayContaining(base))
  })

  it('distinguishes an absent frame count from zero', () => {
    expect(readFrameCount(null)).toBeUndefined()
    expect(readFrameCount('')).toBeUndefined()
    expect(readFrameCount('0')).toBe(0)
    expect(readFrameCount('12')).toBe(12)
    expect(readFrameCount('invalid')).toBeUndefined()
  })

  it('preserves the five profile measurements as separate nightly status checks', () => {
    const specs = deviceProfiles.map((profile, index) => ({
      title: profile.name, file: 'nightly/lowspec.nightly.ts', line: 1,
      tags: [profileStatusTag(profile).slice(1)],
      tests: [{ status: 'expected', results: [{ status: 'passed', annotations: [
        { type: 'status-value', description: JSON.stringify({ profile: profile.name, bootMs: index + 1 }) },
      ] }] }],
    }))
    const checks = convert([{ suites: [{ specs }] }], 'nightly', '2026-12-30T00:00:00Z')
      .filter((check) => check.id.startsWith('ledger/perf/lowspec/'))
    expect(checks).toHaveLength(5)
    expect(new Set(checks.map((check) => check.id)).size).toBe(5)
    expect(checks.map((check) => JSON.parse(String(check.value)))).toEqual(
      deviceProfiles.map((profile, index) => ({ profile: profile.name, bootMs: index + 1 })),
    )
  })

  it('reports tick quantiles and ticks per frame without treating missing samples as zero', () => {
    expect(summarizeTimings([], [])).toEqual({ median: undefined, p95: undefined, ticksPerFrame: undefined })
    expect(summarizeTimings([5, 1, 3, 2, 4], [0, 1, 2])).toEqual({ median: 3, p95: 5, ticksPerFrame: 1 })
    expect(summarizeTimings([9, 1], [])).toEqual({ median: 5, p95: 9, ticksPerFrame: undefined })
  })

  it('requires every expected column to be uploaded or empty', () => {
    expect(renderedColumnsComplete({ '0,0': 'uploaded', '0,1': 'empty' }, 2)).toBe(true)
    expect(renderedColumnsComplete({ '0,0': 'uploaded' }, 2)).toBe(false)
    expect(renderedColumnsComplete({ '0,0': 'uploaded', '0,1': 'meshed' }, 2)).toBe(false)
    expect(renderedColumnsComplete({ '0,0': 'uploaded', '0,1': 'unobservable' }, 2)).toBe(false)
  })
})
