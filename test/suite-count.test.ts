import { describe, expect, it } from 'vitest'
import { appendCountChecks, checksFromReport, e2eCheckFromReports } from '../scripts/suite-count'

const measuredAt = '2026-12-13T00:00:00.000Z'

describe('suite counts', () => {
  it('counts passed unit tests and files while excluding test/e2e', () => {
    const checks = checksFromReport({
      testResults: [
        { name: '/repo/test/first.test.ts', assertionResults: [{ status: 'passed' }, { status: 'failed' }] },
        { name: 'C:\\repo\\test\\second.test.ts', assertionResults: [{ status: 'passed' }] },
        { name: '/repo/test/e2e/roster.test.ts', assertionResults: [{ status: 'passed' }] },
      ],
    }, measuredAt)

    expect(checks).toMatchObject([
      { id: 'ci/count/tests/mc-host-web', group: 'ci', verdict: 'pass', value: 2, unit: 'tests' },
      { id: 'ci/count/files/mc-host-web', group: 'ci', verdict: 'pass', value: 2, unit: 'files' },
    ])
  })

  it('omits unit counts when a file has no tests or no test passes', () => {
    expect(checksFromReport({
      testResults: [{ name: '/repo/test/empty.test.ts', assertionResults: [] }],
    }, measuredAt)).toEqual([])
    expect(checksFromReport({
      testResults: [{ name: '/repo/test/failing.test.ts', assertionResults: [{ status: 'failed' }] }],
    }, measuredAt)).toEqual([])
  })

  it('counts only E2E tests with passing results across every attempt', () => {
    const reports = [{
      suites: [{
        title: 'root',
        suites: [{
          title: 'nested',
          specs: [{
            title: 'browser flows',
            file: 'flows/world.e2e.ts',
            line: 1,
            tests: [
              { status: 'expected', results: [{ status: 'passed' }] },
              { status: 'expected', results: [{ status: 'failed' }, { status: 'passed' }] },
              { status: 'unexpected', results: [{ status: 'failed' }] },
              { status: 'skipped', results: [{ status: 'skipped' }] },
            ],
          }],
        }],
      }],
    }]

    expect(e2eCheckFromReports(reports, measuredAt)).toMatchObject([
      { id: 'ci/count/e2e/mc-host-web', group: 'ci', verdict: 'pass', value: 1, unit: 'tests' },
    ])
    expect(e2eCheckFromReports([{ suites: [] }], measuredAt)).toEqual([])
  })

  it('preserves converted checks when appending suite counts', () => {
    const unitChecks = checksFromReport({
      testResults: [{ name: '/repo/test/unit.test.ts', assertionResults: [{ status: 'passed' }] }],
    }, measuredAt)
    const existing = [{ id: 'ux/input', verdict: 'pass' }]
    const reports = [{ suites: [{ specs: [{
      title: 'browser flows',
      file: 'flows/world.e2e.ts',
      line: 1,
      tests: [{ status: 'expected', results: [{ status: 'passed' }] }],
    }] }] }]

    expect(appendCountChecks(existing, unitChecks, reports, measuredAt)).toMatchObject([
      { id: 'ux/input', verdict: 'pass' },
      { id: 'ci/count/tests/mc-host-web', value: 1, unit: 'tests' },
      { id: 'ci/count/files/mc-host-web', value: 1, unit: 'files' },
      { id: 'ci/count/e2e/mc-host-web', value: 1, unit: 'tests' },
    ])
  })
})
