import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Result } from 'effect'
import { describe, expect, it } from 'vitest'
import { CATALOG_STREAMS } from '../e2e/catalog/cases/generate.ts'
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
    expect(qaStateChanges([report([counted('2'), counted('3')], ['ux:4', 'audit:HW2/gamepad'])])).toMatchObject({ kind: 'counted', total: 5 })
    expect(qaStateChanges([report([passed])])).toMatchObject({ kind: 'invalid', failures: [{ id: 'ux/4', file: 'e2e/pause.e2e.ts', line: 5 }] })
    expect(qaStateChanges([report([counted('-1')])])).toMatchObject({ kind: 'invalid' })
    expect(qaStateChanges([report([counted('9007199254740993')])])).toMatchObject({ kind: 'invalid' })
    expect(qaStateChanges([report([skipped])])).toMatchObject({ kind: 'counted', total: 0, unmeasured: ['ux/4'] })
    expect(qaStateChanges([report([passed], [])])).toEqual({ kind: 'no-targets' })
  })

  it('publishes failed and skipped checks when their QA counts are missing', () => {
    const counted = { ...passed, annotations: [{ type: 'qa-state-changes', description: '3' }] }
    const variants = [
      { ...failed, annotations: [{ type: 'status-value', description: '2' }] },
      skipped,
      flaky,
    ]
    const dir = mkdtempSync(join(tmpdir(), 'status-missing-'))
    try {
      for (const test of variants) {
        const input = join(dir, `${test.status}.json`)
        const output = join(dir, `${test.status}-checks.json`)
        const data = { suites: [
          ...report([test]).suites,
          ...report([counted], ['ledger:survival/placement']).suites,
        ] }
        writeFileSync(input, JSON.stringify(data))
        const notice = execFileSync(process.execPath, ['scripts/status/playwright-to-status.ts', 'ci', output, input], { encoding: 'utf8' })
        const checks = JSON.parse(readFileSync(output, 'utf8')) as { id: string; verdict: string }[]
        expect(checks).toMatchObject([
          { id: 'ux/4', verdict: test.status === 'skipped' ? 'missing' : 'fail' },
          { id: 'ledger/survival/placement', verdict: 'pass' },
        ])
        expect(readFileSync(`${output}.qa`, 'utf8')).toBe('3')
        expect(notice).toContain('QA count unavailable for: ux/4')
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('reads the final attempt annotations once and falls back when absent', () => {
    const steps = { type: 'status-steps', description: JSON.stringify([
      { name: 'a', result: 'pass', ms: 1 },
      { name: 'b', result: 'skip', ms: 2 },
      { name: 'c', result: 'pass', ms: 3 },
    ]) }
    const input = { ...passed, annotations: [steps], results: [{ status: 'passed', annotations: [steps] }] }
    const check = convert([report([input])], 'ci', measuredAt)[0]!
    expect(check.steps?.map((step) => step.id)).toEqual(['1', '2'])
    expect(check.reason).toBe('skip した step: 1 件 (b)')
    const last = { ...passed, annotations: [{ type: 'status-value', description: '9' }], results: [
      { status: 'failed', annotations: [{ type: 'status-value', description: '8' }] },
      { status: 'passed', annotations: [{ type: 'status-value', description: '2' }] },
    ] }
    expect(convert([report([last])], 'ci', measuredAt)[0]?.value).toBe(2)
    expect(convert([report([{ ...passed, annotations: [{ type: 'status-value', description: '7' }] }])], 'ci', measuredAt)[0]?.value).toBe(7)
  })

  it('ignores untagged tests, uses the last QA value, and maps ledger group', () => {
    const counted = { ...passed, annotations: [
      { type: 'qa-state-changes', description: '1' },
      { type: 'qa-state-changes', description: '4' },
    ] }
    const reports = [report([counted], ['ledger:survival/placement']), report([passed], [])]
    expect(qaStateChanges(reports)).toMatchObject({ kind: 'counted', total: 4 })
    expect(convert(reports, 'ci', measuredAt)).toMatchObject([
      { id: 'ledger/survival/placement', group: 'ledger' },
    ])
  })

  it('accepts the dotted performance IDs of the parity ledger', () => {
    const ids = [
      '0.1', '0.2', '0.3', '1.1', '1.2', '1.3', '1.4', '2.1', '2.2', '2.3', '2.4',
      '3.1', '3.2', '3.3', '3.4', '3.5', '4.1', '4.2', '4.3', '4.4', '4.5', '4.6',
    ].map((number) => `perf/fr-${number}`)
    const checks = convert([report([passed], ids.map((id) => `ledger:${id}`))], 'ci', measuredAt)
    expect(checks.map((check) => check.id)).toEqual(ids.map((id) => `ledger/${id}`))
  })

  it('ignores malformed IDs', () => {
    const tags = [
      'ledger:', 'ledger:.', 'ledger:.1', 'ledger:perf/.1', 'ledger:perf/fr-0.', 'ledger:perf/fr-0..1',
      'ledger:perf/fr.1', 'ledger:perf/fr-0./1', 'ledger:../secret', 'ledger:/perf', 'ledger:perf/fr_0',
      'ledger:perf/fr 0', 'unknown:perf/fr-0.1',
    ]
    expect(convert([report([passed], tags)], 'ci', measuredAt)).toEqual([])
  })

  it('refuses output and fails when a passed tagged test has no valid QA count', () => {
    const dir = mkdtempSync(join(tmpdir(), 'status-convert-'))
    try {
      for (const counts of [['0', '2'], ['0', undefined], [undefined, '2'], ['0', '-1'], ['0', '9007199254740993']] as const) {
        const input = join(dir, 'report.json')
        const output = join(dir, `checks-${counts.join('-')}.json`)
        const tests = counts.map((count) => count === undefined ? passed : {
          ...passed, annotations: [{ type: 'qa-state-changes', description: count }],
        })
        writeFileSync(input, JSON.stringify(report(tests)))
        const run = spawnSync(process.execPath, ['scripts/status/playwright-to-status.ts', 'ci', output, input], { encoding: 'utf8' })
        const complete = counts.every((count) => count !== undefined && count !== '-1' && count !== '9007199254740993')
        expect(run.status).toBe(complete ? 0 : 1)
        expect(existsSync(output)).toBe(complete)
        expect(existsSync(`${output}.qa`)).toBe(complete)
        if (complete) expect(readFileSync(`${output}.qa`, 'utf8')).toBe('2')
        else expect(run.stdout).toContain('::error file=e2e/pause.e2e.ts,line=5::ux/4')
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('fails with the file and line of the test whose QA count was removed from a passing run', () => {
    // The table in the design: one passed test's annotation removed, the others kept.
    const dir = mkdtempSync(join(tmpdir(), 'status-removed-'))
    try {
      const input = join(dir, 'report.json')
      const output = join(dir, 'checks.json')
      const counted = { ...passed, annotations: [{ type: 'qa-state-changes', description: '3' }] }
      writeFileSync(input, JSON.stringify(report([counted, passed])))
      const run = spawnSync(process.execPath, ['scripts/status/playwright-to-status.ts', 'ci', output, input], { encoding: 'utf8' })
      expect(run.status).toBe(1)
      expect(run.stdout).toContain('::error file=e2e/pause.e2e.ts,line=5::ux/4 pause: qa-state-changes 注記が無い')
      expect(existsSync(output)).toBe(false)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('fails ci and release when no test is tagged, and writes an empty nightly run', () => {
    const dir = mkdtempSync(join(tmpdir(), 'status-empty-'))
    try {
      const input = join(dir, 'report.json')
      writeFileSync(input, JSON.stringify(report([passed], [])))
      for (const workflow of ['ci', 'release'] as const) {
        const output = join(dir, `${workflow}.json`)
        const run = spawnSync(process.execPath, ['scripts/status/playwright-to-status.ts', workflow, output, input], { encoding: 'utf8' })
        expect(run.status).toBe(1)
        expect(existsSync(output)).toBe(false)
      }
      const output = join(dir, 'nightly.json')
      const run = spawnSync(process.execPath, ['scripts/status/playwright-to-status.ts', 'nightly', output, input], { encoding: 'utf8' })
      expect(run.status).toBe(0)
      expect(readFileSync(output, 'utf8')).toBe('[]')
      expect(readFileSync(`${output}.qa`, 'utf8')).toBe('0')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('checks only the QA counts with the check command and passes a run with no tagged test', () => {
    const dir = mkdtempSync(join(tmpdir(), 'status-check-'))
    try {
      const good = join(dir, 'good.json')
      const bad = join(dir, 'bad.json')
      const untagged = join(dir, 'untagged.json')
      writeFileSync(good, JSON.stringify(report([{ ...passed, annotations: [{ type: 'qa-state-changes', description: '1' }] }])))
      writeFileSync(bad, JSON.stringify(report([passed])))
      writeFileSync(untagged, JSON.stringify(report([passed], [])))
      const check = (...files: string[]) => spawnSync(process.execPath, ['scripts/status/playwright-to-status.ts', 'check', ...files], { encoding: 'utf8' })
      expect(check(good, untagged).status).toBe(0)
      expect(check(good, untagged).stdout).toBe('')
      expect(check(bad).status).toBe(1)
      expect(check(bad).stdout).toContain('::error file=e2e/pause.e2e.ts,line=5::')
      expect(check(join(dir, 'missing.json')).status).not.toBe(0)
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
    expect(qaStateChanges([actual])).toMatchObject({ kind: 'counted', total: 0 })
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

  it('only emits audit and journey/full checks from their authorized workflows, and rolls catalog cases up for nightly', () => {
    const input = report([passed], ['ux:4', 'journey:J01', 'journey:full', 'catalog:t1/B-12', 'audit:HW2/gamepad'])
    const ids = (workflow: 'ci' | 'nightly' | 'release') => convert([input], workflow, measuredAt).map((c) => c.id)
    expect(ids('ci')).toEqual(['ux/4', 'journey/J1', 'audit/HW2/gamepad'])
    expect(ids('release')).toEqual(['ux/4', 'journey/J1', 'journey/full'])
    // A case tag is not a check: nightly gets the 20 catalog checks, never `catalog/t1/B-12`.
    expect(ids('nightly')).toEqual(['ux/4', 'journey/J1', ...CATALOG_STREAMS.map((stream) => `catalog/${stream}`)])
  })

  it('leaves every non-catalog check unchanged when catalog tags are present', () => {
    const plain = report([passed], ['ux:4'])
    const tagged = report([passed], ['ux:4', 'catalog:t1/B-12'])
    const withoutCatalog = (checks: ReturnType<typeof convert>) => checks.filter((check) => !check.id.startsWith('catalog/'))
    expect(withoutCatalog(convert([tagged], 'nightly', measuredAt))).toEqual(convert([plain], 'nightly', measuredAt).filter((check) => !check.id.startsWith('catalog/')))
    expect(convert([tagged], 'ci', measuredAt)).toEqual(convert([plain], 'ci', measuredAt))
  })
})
