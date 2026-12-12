import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Result } from 'effect'
import { describe, expect, it } from 'vitest'
import { convert, qaStateChanges } from '../scripts/status/playwright-to-status'
import { decodeStatusRun } from './fixtures/status/schema'

const report = (tests: { status: string; results: { status: string }[]; annotations?: { type: string; description: string }[] }[], tags = ['ux:4']) => ({
  suites: [{ specs: [{ title: 'pause', file: 'pause.e2e.ts', line: 5, tags, tests }] }],
})
const passed = { status: 'expected', results: [{ status: 'passed' }] }
const skipped = { status: 'skipped', results: [{ status: 'skipped' }] }
const failed = { status: 'unexpected', results: [{ status: 'failed' }] }
const flaky = { status: 'flaky', results: [{ status: 'failed' }, { status: 'passed' }] }
const measuredAt = '2026-12-12T00:00:00Z'

describe('Playwright status conversion', () => {
  it('combines all tests with the same ID and never passes a flaky or skipped test', () => {
    for (const [tests, verdict] of [
      [[passed, passed], 'pass'],
      [[passed, failed], 'fail'],
      [[passed, flaky], 'fail'],
      [[passed, skipped], 'missing'],
      [[failed, skipped], 'fail'],
    ] as const) {
      const checks = convert([report([...tests]), report([passed])], 'ci', measuredAt)
      expect(checks).toHaveLength(1)
      expect(checks[0]?.verdict).toBe(verdict)
      if (tests.includes(skipped)) expect(checks[0]?.reason).toContain('1 件')
    }
  })

  it('decodes steps, retaining skipped names as a reason without changing the verdict', () => {
    const checks = convert([report([{ ...passed, annotations: [{
      type: 'status-steps',
      description: JSON.stringify([{ name: 'first', result: 'pass', ms: 10 }, { name: 'later', result: 'skip', ms: 5 }]),
    }] }])], 'ci', measuredAt)
    expect(checks[0]?.verdict).toBe('pass')
    expect(checks[0]?.steps).toEqual([{ id: '1', title: 'first', atMs: 0, durationMs: 10, verdict: 'pass' }])
    expect(checks[0]?.reason).toContain('skip した step: 1 件 (later)')
  })

  it('reports unreadable steps without changing the test verdict', () => {
    const checks = convert([report([{ ...passed, annotations: [{ type: 'status-steps', description: '{' }] }])], 'ci', measuredAt)
    expect(checks[0]?.verdict).toBe('pass')
    expect(checks[0]?.steps).toEqual([])
    expect(checks[0]?.reason).toContain('steps を読めなかった')
  })

  it('recognizes missing and measured annotations', () => {
    const checks = convert([report([{ ...passed, annotations: [
      { type: 'status-missing', description: 'screen absent' },
      { type: 'status-value', description: '12' },
      { type: 'status-threshold', description: '< 20' },
      { type: 'status-unit', description: 'ms' },
    ] }])], 'ci', measuredAt)
    expect(checks[0]).toMatchObject({ verdict: 'missing', value: 12, threshold: '< 20', unit: 'ms' })
    expect(checks[0]?.reason).toContain('screen absent')
  })

  it('sums supplied QA counts once per test and refuses missing counts', () => {
    const counted = (count: string) => ({ ...passed, annotations: [{ type: 'qa-state-changes', description: count }] })
    expect(qaStateChanges([report([counted('2'), counted('3')], ['ux:4', 'audit:HW2/gamepad'])])).toBe(5)
    expect(qaStateChanges([report([passed])])).toBeUndefined()
    expect(qaStateChanges([report([counted('-1')])])).toBeUndefined()
    expect(qaStateChanges([report([skipped])])).toBeUndefined()
    expect(qaStateChanges([report([passed], [])])).toBeUndefined()
  })

  it('writes output only when every executed tagged test has a QA count', () => {
    const dir = mkdtempSync(join(tmpdir(), 'status-convert-'))
    try {
      for (const counts of [['0', '2'], ['0', undefined], [undefined, '2'], ['0', '-1']] as const) {
        const input = join(dir, 'report.json')
        const output = join(dir, `checks-${counts.join('-')}.json`)
        const tests = counts.map((count) => count === undefined ? passed : {
          ...passed, annotations: [{ type: 'qa-state-changes', description: count }],
        })
        writeFileSync(input, JSON.stringify(report(tests)))
        const notice = execFileSync(process.execPath, ['scripts/status/playwright-to-status.ts', 'ci', output, input], { encoding: 'utf8' })
        const complete = counts.every((count) => count !== undefined && count !== '-1')
        expect(existsSync(output)).toBe(complete)
        expect(existsSync(`${output}.qa`)).toBe(complete)
        if (complete) expect(readFileSync(`${output}.qa`, 'utf8')).toBe('2')
        else expect(notice).toContain('::notice::')
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('preserves ux-04 status-value as its reported pass/fail indicator', () => {
    for (const [indicator, result] of [['1', passed], ['2', failed]] as const) {
      const checks = convert([report([{ ...result, annotations: [
        { type: 'status-value', description: indicator },
        { type: 'status-threshold', description: '1' },
        { type: 'status-unit', description: 'frames' },
      ] }])], 'ci', measuredAt)
      expect(checks[0]).toMatchObject({ value: Number(indicator), threshold: '1', unit: 'frames', verdict: indicator === '1' ? 'pass' : 'fail' })
    }
  })

  it('converts an actual CI report and passes the receiving schema', () => {
    // CI run 49007918371, shard 4; the fixture contains the ux-04 spec.
    const actual = JSON.parse(readFileSync(new URL('./fixtures/status/playwright-report.json', import.meta.url), 'utf8')) as ReturnType<typeof report>
    expect(qaStateChanges([actual])).toBe(0)
    const checks = convert([actual], 'ci', measuredAt)
    expect(checks).toHaveLength(1)
    expect(checks[0]).toMatchObject({ id: 'ux/4', verdict: 'pass', testRef: { file: 'e2e/ux/ux-04-pause-within-one-frame.e2e.ts', line: 6 } })
    const decoded = decodeStatusRun({
      schema: 'status/v1', repo: 'nerima-games/mc-host-web', workflow: 'ci',
      runId: 1, runUrl: 'https://github.com/nerima-games/mc-host-web/actions/runs/1',
      commit: 'b86fba3aa8f990aa12fc042b3d871a7cd6d01dd8', version: '0.1.0',
      startedAt: measuredAt, finishedAt: measuredAt, environment: { tier: 'CI', browser: 'chromium' },
      stateChangingQaCommands: 0, checks,
    })
    expect(Result.isSuccess(decoded)).toBe(true)
  })

  it('only emits catalog and audit checks from their authorized workflows', () => {
    const input = report([passed], ['ux:4', 'journey:J01', 'journey:full', 'catalog:S01', 'audit:HW2/gamepad'])
    expect(convert([input], 'ci', measuredAt).map((c) => c.id)).toEqual(['ux/4', 'journey/J1', 'audit/HW2/gamepad'])
    expect(convert([input], 'nightly', measuredAt).map((c) => c.id)).toEqual(['ux/4', 'journey/J1', 'catalog/S01'])
    expect(convert([input], 'release', measuredAt).map((c) => c.id)).toEqual(['ux/4', 'journey/J1', 'journey/full'])
  })
})
