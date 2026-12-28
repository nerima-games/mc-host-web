import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { availableParallelism } from 'node:os'
import { stripVTControlCharacters } from 'node:util'

import { chromium, expect, firefox, webkit } from '@playwright/test'

import { E2E_DEBUG_PORT, E2E_DEV_PORT, E2E_MULTIPLAYER_PORT, E2E_PERF_DEBUG_PORT, E2E_PORT } from '../../../playwright.config'
import matrix, { CHROMIUM_ONLY } from '../../../playwright.matrix.config'
import { test } from '../cases/measured'

/**
 * Catalog cases t2/G-22 and t2/M-09: the browser specs that gate every change also
 * hold in Firefox, in WebKit and on a busy machine. Each test here is one whole
 * Playwright run of `playwright.matrix.config.ts`, so its failures name the specs.
 */

const ENGINES = { chromium, firefox, webkit } as const

/** The specs whose verdict depends on how many ticks pass while a key or button is held. */
const TIMED_SPECS = [
  'boat-water',
  'bow-projectile',
  'brewing-effects',
  'environmental-contact-damage',
  'fall-damage',
  'farming',
  'fishing',
  'furnace',
  'health-regeneration',
  'minecart-corners',
  'movement-jump-sprint',
  'nether-portal',
  'redstone-components',
  'sleep',
  'swimming',
] as const

type Case = {
  readonly tag: string
  readonly name: string
  readonly engine: keyof typeof ENGINES
  /** Only these specs; the whole suite, debug specs included, when empty. */
  readonly specs: ReadonlyArray<string>
  /** Busy processes for each processor core. */
  readonly load: number
}

const CASES: ReadonlyArray<Case> = [
  { tag: '@catalog:t2/M-09', name: 'M-09 the timed browser tests pass under a low load', engine: 'chromium', specs: TIMED_SPECS, load: 0.5 },
  { tag: '@catalog:t2/M-09', name: 'M-09 the timed browser tests pass under a middle load', engine: 'chromium', specs: TIMED_SPECS, load: 1 },
  { tag: '@catalog:t2/M-09', name: 'M-09 the timed browser tests pass under a high load', engine: 'chromium', specs: TIMED_SPECS, load: 2 },
  { tag: '@catalog:t2/G-22', name: 'G-22 the existing browser tests pass in Firefox', engine: 'firefox', specs: [], load: 0 },
  { tag: '@catalog:t2/G-22', name: 'G-22 the existing browser tests pass in WebKit', engine: 'webkit', specs: [], load: 0 },
  { tag: '@catalog:t2/G-22', name: 'G-22 the existing browser tests pass on a busy machine', engine: 'chromium', specs: [], load: 1 },
]

type Spec = {
  readonly title: string
  readonly file: string
  readonly ok: boolean
  readonly tests: ReadonlyArray<{
    readonly projectName: string
    readonly status: 'expected' | 'unexpected' | 'flaky' | 'skipped'
    readonly annotations: ReadonlyArray<{ readonly type: string; readonly description?: string }>
    readonly results: ReadonlyArray<{ readonly error?: { readonly message?: string } }>
  }>
}
type Suite = { readonly specs?: ReadonlyArray<Spec>; readonly suites?: ReadonlyArray<Suite> }
type Report = Suite & { readonly errors: ReadonlyArray<{ readonly message?: string }> }

const specsOf = (suite: Suite): ReadonlyArray<Spec> => [...(suite.specs ?? []), ...(suite.suites ?? []).flatMap(specsOf)]

const firstLines = (text: string): string => stripVTControlCharacters(text).replace(/\s+/g, ' ').slice(0, 300)

// A second set of servers runs beside the one this catalog run already has. Its ports lie below
// the outer ones (20000 and up) and below those Linux gives to outgoing connections (32768 and up).
const PORT_BASE = 10_000
const PORT_COUNT = 10_000
const childPorts = Object.fromEntries(Object.entries({
  E2E_PORT, E2E_DEV_PORT, E2E_MULTIPLAYER_PORT, E2E_DEBUG_PORT, E2E_PERF_DEBUG_PORT,
}).map(([name, port]) => [name, String(PORT_BASE + (port % PORT_COUNT))]))

const finished = (child: ChildProcess): Promise<number | null> => new Promise((resolve, reject) => {
  child.once('error', reject)
  child.once('exit', resolve)
})

// Every run takes longer than the catalog's limit for one test. It keeps the gate's
// retries for its own specs, so repeating the whole run would only double the time.
test.describe.configure({ retries: 0, timeout: 4 * 60 * 60_000 })

for (const { tag, name, engine, specs, load } of CASES) {
  test(name, { tag: [tag] }, async () => {
    const testInfo = test.info()
    // The specs cannot mute WebKit, and the busy processes would take over someone's desk.
    test.skip(process.env['CI'] === undefined, 'runs only on a CI machine')
    test.skip(!existsSync(ENGINES[engine].executablePath()), `${engine} is not installed`)
    const report = testInfo.outputPath('report.json')
    const projects = specs.length === 0
      ? (matrix.projects ?? []).flatMap(({ name: project }) => project?.startsWith(`${engine}-`) === true ? [project] : [])
      : [`${engine}-webgl`]
    const leftOut = engine === 'chromium' ? [] : CHROMIUM_ONLY
    const busy = Array.from({ length: Math.round(load * availableParallelism()) }, () =>
      spawn(process.execPath, ['--eval', 'for (;;) {}'], { stdio: 'ignore' }))
    try {
      const run = spawn(
        'pnpm',
        ['exec', 'playwright', 'test', ...specs.map((spec) => `/${spec}\\.e2e\\.ts$`), '--config=playwright.matrix.config.ts', ...projects.map((project) => `--project=${project}`)],
        {
          stdio: 'inherit',
          env: { ...process.env, ...childPorts, MATRIX_REPORT: report, MATRIX_OUTPUT: testInfo.outputPath('run') },
        },
      )
      await finished(run)
    } finally {
      for (const child of busy) child.kill('SIGKILL')
    }

    const { errors, ...suite } = JSON.parse(readFileSync(report, 'utf8')) as Report
    expect(errors.map(({ message }) => firstLines(message ?? '')), 'the run itself had no error').toEqual([])
    const all = specsOf(suite)
    const ran = new Set(all.map(({ file }) => file.replace(/^.*\/|\.e2e\.ts$/g, '')))
    expect(specs.filter((spec) => !ran.has(spec)), 'every named spec ran').toEqual([])
    const found = new Set(all.flatMap(({ tests }) => tests).map(({ projectName }) => projectName))
    expect(projects.filter((project) => !found.has(project)), 'every project found tests').toEqual([])
    // As in the gate, only the specs with a status check report how often they changed the state.
    const counts = all.flatMap(({ tests }) => tests).flatMap(({ annotations }) =>
      annotations.filter(({ type }) => type === 'qa-state-changes').slice(-1).map(({ description }) => Number(description)))
    testInfo.annotations.push({ type: 'qa-state-changes', description: String(counts.reduce((sum, count) => sum + count, 0)) })
    // The status report counts a flaky test as failed. Playwright calls it ok, so it is counted here.
    const isFlaky = ({ tests }: Spec): boolean => tests.some(({ status }) => status === 'flaky')
    const failures = all.filter((spec) => !spec.ok || isFlaky(spec)).map(({ file, title, tests }) =>
      `${file}: ${title}: ${firstLines(tests.flatMap(({ results }) => results).find(({ error }) => error !== undefined)?.error?.message ?? 'no error message')}`)
    const flaky = all.filter(isFlaky).map(({ file, title }) => `${file}: ${title}`)
    const unmeasured = [...new Set(all.flatMap(({ file, title, tests }) => tests.flatMap(({ annotations }) => annotations)
      .filter(({ type }) => type === 'unmeasured').map(({ description }) => `${file}: ${title}: ${description ?? ''}`)))]
    await testInfo.attach('summary', { contentType: 'application/json', body: JSON.stringify({ tests: all.length, failures, flaky, leftOut, unmeasured }, null, 2) })
    expect(failures, `${String(failures.length)} of ${String(all.length)} tests failed or passed only on a retry`).toEqual([])
  })
}
