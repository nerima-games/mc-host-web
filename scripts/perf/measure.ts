import { randomUUID } from 'node:crypto'
import { execFile } from 'node:child_process'
import { mkdir, readdir, writeFile } from 'node:fs/promises'
import { loadavg } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { chromium, errors } from '@playwright/test'
import { measureFrameWindow, readGraphicsEnvironment, rotateView } from '../../perf/browser'
import { classifyRun, frameMetrics, type Run } from '../../perf/contract'
import { prepareConditions, type PerfAdapter } from '../../perf/conditions'
import { outputDirectory, writeResults } from '../../perf/output'
import { readPowerLog } from '../../perf/power'
import { verifyGpu, verifyRotation, verifyServedBuild } from '../../perf/verify'

const execute = promisify(execFile)
const chromeArguments = ['--disable-frame-rate-limit', '--disable-gpu-vsync', '--use-angle=metal']
let adapterPath: string | undefined
let outputArgs: Array<string> = []
let baseUrl = 'http://127.0.0.1:4173/mc-host-web/'
let smoke = false
for (let i = 2; i < process.argv.length; i += 1) {
  const arg = process.argv[i]
  if (arg === '--smoke') smoke = true
  else if (arg === '--out' && process.argv[i + 1]) outputArgs = ['--out', process.argv[++i]!]
  else if (arg === '--url' && process.argv[i + 1]) baseUrl = process.argv[++i]!
  else if (arg === '--adapter' && process.argv[i + 1]) adapterPath = process.argv[++i]!
  else throw new Error(`unknown or incomplete argument: ${String(arg)}`)
}

const directory = outputDirectory(outputArgs)
await mkdir(directory, { recursive: true })
const existing = await readdir(directory)
if (existing.some(name => /^(?:raw|checks|R[1-5](?:-\d+)?(?:\.raw)?)\.json$/.test(name))) throw new Error('output directory already contains measurement files')
const adapter: PerfAdapter = adapterPath === undefined ? {} : (await import(pathToFileURL(resolve(adapterPath)).href) as { default: PerfAdapter }).default

const snapshot = async () => {
  const [uptime, processes] = await Promise.all([
    execute('/usr/bin/uptime', []),
    execute('/bin/ps', ['-Arc', '-o', 'pid,pcpu,comm']),
  ])
  return { at: Date.now(), load: loadavg(), uptime: uptime.stdout, processes: processes.stdout.split('\n').slice(0, 21) }
}
const { stdout: revision } = await execute('jj', ['--ignore-working-copy', 'log', '-r', '@-', '--no-graph', '-T', 'commit_id'])
const commit = revision.trim()
const browser = await chromium.launch({ headless: true, channel: 'chromium', args: chromeArguments })
const runs: Array<Run> = []
const raw: Array<{ readonly id: 'R1' | 'R2'; readonly [key: string]: unknown }> = []
try {
  for (const distance of smoke ? [5] : [5, 8]) {
    for (let iteration = 0; iteration < (smoke ? 1 : 5); iteration += 1) {
      const id = `perf-${randomUUID()}`
      const resultId = distance === 5 ? 'R1' : 'R2'
      const unknownEnvironment = { backend: 'unverified' as const, renderer: null, vendor: null, userAgent: '', chromeArguments }
      const unsetConditions = { fixedPose: 'unset' as const, freezeAdaptive: 'unset' as const, teleport: 'unset' as const, realInput: 'unset' as const }
      let record: { readonly id: 'R1' | 'R2'; readonly [key: string]: unknown } | undefined
      const context = await browser.newContext({ viewport: { width: 1280, height: 720 } })
      try {
        const page = await context.newPage()
        const response = await context.request.get(new URL('version.json', baseUrl).toString())
        // A preview server answers a missing file with an HTML page, which is not a manifest.
        const manifest: unknown = response.ok() ? await response.json().catch(() => null) : null
        const build = { commit, servedBuildVerified: verifyServedBuild(manifest, commit), served: manifest }
        await page.goto(baseUrl)
        await page.locator('[data-menu-entry="settings"]').click()
        await page.locator('[data-render-distance]').fill(String(distance))
        await page.locator('[data-settings-close]').click()
        const url = new URL(baseUrl)
        url.search = new URLSearchParams({ session: id, create: '1', name: id, mode: 'survival' }).toString()
        await page.goto(url.toString())
        await page.locator('body[data-mc-compose-boot="running"]').waitFor({ state: 'attached' })
        await page.locator('#game-canvas[data-world-source="generated"]').waitFor()
        const conditions = await prepareConditions(page, adapter)
        const environment = await readGraphicsEnvironment(page, chromeArguments)
        await page.locator('#game-canvas').click()
        await page.waitForFunction(() => document.pointerLockElement?.id === 'game-canvas')
        const before = await snapshot()
        const started = new Date()
        if (!smoke) await page.waitForTimeout(10_000)
        const loads: Array<{ at: number; values: Array<number> }> = []
        const timer = setInterval(() => { loads.push({ at: Date.now(), values: loadavg() }) }, 1_000)
        let window
        let rotation
        try {
          ;[window, rotation] = await Promise.all([measureFrameWindow(page, smoke ? 25_000 : 50_000), rotateView(page)])
        } finally {
          clearInterval(timer)
        }
        const finished = new Date()
        const after = await snapshot()
        const power = await readPowerLog(started, finished)
        const metrics = frameMetrics(window.timestamps)
        const gpu = verifyGpu(environment)
        const scenario = verifyRotation(rotation, window.timestamps)
        const common = { commit, runId: id, measuredAt: finished.getTime(), gpu, scenario, servedBuildVerified: build.servedBuildVerified, valid: power.valid && metrics !== undefined, environment, conditions }
        const run: Run = { ...common, id: resultId, value: metrics?.fps ?? 0 }
        record = { id: resultId, verdict: classifyRun(run), smoke, gpu, scenario, rotation, build, conditions, environment, before, after, loads, otherHeavyWork: 'unverified', power, window, metrics, error: metrics === undefined ? 'invalid frame timestamps' : null }
        runs.push(run)
        runs.push({ ...common, id: 'R3', distance: distance as 5 | 8, value: metrics?.p99 ?? 0 })
      } catch (error) {
        if (!(error instanceof errors.TimeoutError)) throw error
        const run: Run = { id: resultId, commit, runId: id, measuredAt: Date.now(), value: 0, gpu: 'unverified', scenario: 'unverified', servedBuildVerified: false, valid: false, environment: unknownEnvironment, conditions: unsetConditions }
        runs.push(run, { ...run, id: 'R3', distance: distance as 5 | 8 })
        record = { id: resultId, verdict: classifyRun(run), smoke, build: { commit, servedBuildVerified: false }, conditions: unsetConditions, environment: unknownEnvironment, error: String(error) }
      } finally {
        await context.close()
      }
      if (record === undefined) throw new Error('measurement did not produce a record')
      raw.push(record)
      await writeFile(join(directory, `${resultId}-${iteration + 1}.raw.json`), `${JSON.stringify(record, null, 2)}\n`, { flag: 'wx' })
    }
  }
} finally {
  await browser.close()
}
await mkdir(directory, { recursive: true })
await writeFile(join(directory, 'raw.json'), `${JSON.stringify(raw, null, 2)}\n`, { flag: 'wx' })
for (const id of ['R1', 'R2', 'R3', 'R4', 'R5'] as const) {
  const samples = id === 'R3' ? raw : id === 'R1' || id === 'R2' ? raw.filter(run => run.id === id) : []
  await writeFile(join(directory, `${id}.raw.json`), `${JSON.stringify(samples, null, 2)}\n`, { flag: 'wx' })
}
await writeResults(directory, { commit, now: Date.now(), runs })
