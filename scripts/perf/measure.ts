import { randomUUID } from 'node:crypto'
import { execFile } from 'node:child_process'
import { mkdir, readdir, writeFile } from 'node:fs/promises'
import { loadavg } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { chromium, errors } from '@playwright/test'
import { autoStartSessions } from '../../e2e/helpers/session'
import { CANVAS_CENTER_X, TURN_PIXELS, measureFrameWindow, readGraphicsEnvironment, rotateView, sweepView } from '../../perf/browser'
import { classifyRun, frameMetrics, type Run } from '../../perf/contract'
import { verifyConditions, type ConditionEvidence, type TeleportObservation } from '../../perf/conditions'
import { observeTeleport, readReadiness, readCatalog, readPlayer, readStart, readStateChangingCommands, startWindowRecording, stopWindowRecording } from '../../perf/observe'
import { outputDirectory, writeResults } from '../../perf/output'
import { measureSoak } from './measure-soak'
import { readPowerLog } from '../../perf/power'
import { observeLoad, validLoad, type LoadEvidence } from '../../perf/load'
import { lookUntilReady, makeViewTurner, measureMovement, offsetOf, prepareRing, type ViewSide } from '../../perf/scenarios'
import { verifyGpu, verifyRotation, verifyServedBuild } from '../../perf/verify'
import { titleSettingsButton } from '../../e2e/helpers/title'

const execute = promisify(execFile)
const chromeArguments = ['--disable-frame-rate-limit', '--disable-gpu-vsync', '--use-angle=metal', '--mute-audio']
// Short enough that the reading of a move's duration is not quantized by a whole turn.
const READINESS_POLL_MS = 100
let outputArgs: Array<string> = []
let baseUrl = 'http://127.0.0.1:4173/mc-host-web/'
let smoke = false
let soak = false
for (let i = 2; i < process.argv.length; i += 1) {
  const arg = process.argv[i]
  if (arg === '--smoke') smoke = true
  else if (arg === '--out' && process.argv[i + 1]) outputArgs = ['--out', process.argv[++i]!]
  else if (arg === '--scenario' && process.argv[i + 1] === 'soak') { soak = true; i += 1 }
  else if (arg === '--url' && process.argv[i + 1]) baseUrl = process.argv[++i]!
  else throw new Error(`unknown or incomplete argument: ${String(arg)}`)
}

const directory = outputDirectory(outputArgs)
await mkdir(directory, { recursive: true })
const existing = await readdir(directory)
if (existing.some(name => /^(?:raw|checks|(?:R[1-6]|soak)(?:-\d+)?(?:\.raw)?)\.json$/.test(name))) throw new Error('output directory already contains measurement files')

const { stdout: revision } = await execute('jj', ['--ignore-working-copy', 'log', '-r', '@-', '--no-graph', '-T', 'commit_id'])
const commit = revision.trim()
if (soak) {
  if (smoke) throw new Error('--smoke does not apply to the soak scenario')
  await measureSoak({ baseUrl, chromeArguments, commit, directory })
  process.exit(0)
}

const snapshot = async () => {
  const [uptime, processes] = await Promise.all([
    execute('/usr/bin/uptime', []),
    execute('/bin/ps', ['-Arc', '-o', 'pid,pcpu,comm']),
  ])
  return { at: Date.now(), load: loadavg(), uptime: uptime.stdout, processes: processes.stdout.split('\n').slice(0, 21) }
}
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
      const firstRun = runs.length
      const observation = observeLoad()
      let load: LoadEvidence
      try {
        const page = await context.newPage()
        const response = await context.request.get(new URL('version.json', baseUrl).toString())
        // A preview server answers a missing file with an HTML page, which is not a manifest.
        const manifest: unknown = response.ok() ? await response.json().catch(() => null) : null
        const build = { commit, servedBuildVerified: verifyServedBuild(manifest, commit), served: manifest }
        await autoStartSessions(page)
        await page.goto(baseUrl)
        await titleSettingsButton(page).click()
        await page.locator('[data-render-distance]').fill(String(distance))
        await page.locator('[data-adjust-graphics]').uncheck()
        await page.locator('[data-settings-close]').click()
        const url = new URL(baseUrl)
        url.search = new URLSearchParams({ session: id, create: '1', name: id, mode: 'survival' }).toString()
        await page.goto(url.toString())
        await page.locator('body[data-mc-compose-boot="running"]').waitFor({ state: 'attached' })
        await page.locator('#game-canvas[data-world-source="generated"]').waitFor()
        const catalog = await readCatalog(page)
        const start = await readStart(page)
        const environment = await readGraphicsEnvironment(page, chromeArguments)
        await page.locator('#game-canvas').click()
        await page.waitForFunction(() => document.pointerLockElement?.id === 'game-canvas')
        const before = await snapshot()
        const started = new Date()
        const sweep = (from: ViewSide) => from === 'center' ? sweepView(page, CANVAS_CENTER_X, 1) : sweepView(page, CANVAS_CENTER_X + TURN_PIXELS, -1)
        const ready = await prepareRing({
          now: () => performance.now(),
          ready: async () => (await readReadiness(page, distance)).ready,
          settle: async () => { if (!smoke) await page.waitForTimeout(10_000) },
          sweep,
        })
        const playerBefore = await readPlayer(page)
        const commandsBefore = await readStateChangingCommands(page)
        await startWindowRecording(page)
        const loads: Array<{ at: number; values: Array<number> }> = []
        const timer = setInterval(() => { loads.push({ at: Date.now(), values: loadavg() }) }, 1_000)
        let window
        let rotation
        try {
          ;[window, rotation] = await Promise.all([measureFrameWindow(page, smoke ? 25_000 : 50_000), rotateView(page, CANVAS_CENTER_X + TURN_PIXELS, -1)])
        } finally {
          clearInterval(timer)
        }
        const finished = new Date()
        const recording = await stopWindowRecording(page)
        const playerAfter = await readPlayer(page)
        const commandsAfter = await readStateChangingCommands(page)
        const after = await snapshot()
        const power = await readPowerLog(started, finished)
        const metrics = frameMetrics(window.timestamps)
        const gpu = verifyGpu(environment)
        const scenario = verifyRotation(rotation, window.timestamps)
        // After the window, so that the chunks the moves add cannot weigh on the measured frames or the pose.
        const view = makeViewTurner(sweep)
        const teleports: Array<TeleportObservation> = []
        // Recorded only: seconds until the nine columns around each destination were ready.
        const nearSeconds: Array<number | null> = []
        let sentAt = 0
        const movement = await measureMovement(
          async (direction, blocks) => {
            const teleport = await observeTeleport(page, offsetOf(direction, blocks))
            teleports.push(teleport)
            nearSeconds.push(null)
            sentAt = teleport.sentAt
            return sentAt
          },
          (deadline) => lookUntilReady({
            now: () => performance.now(),
            pause: () => page.waitForTimeout(READINESS_POLL_MS),
            ready: async () => {
              const readiness = await readReadiness(page, distance)
              if (readiness.near) nearSeconds[nearSeconds.length - 1] ??= (performance.now() - sentAt) / 1_000
              return readiness.ready
            },
            turn: view.turn,
          }, deadline),
        )
        const moved = { at: new Date(), movement, nearSeconds, player: await readPlayer(page), power: await readPowerLog(started, new Date()), teleports }
        const evidence: ConditionEvidence = {
          catalog,
          start,
          // R1 to R3 rest on the first move alone: dying during a later wait says nothing about the window.
          teleports: teleports.slice(0, 1),
          window: { ...recording, kind: 'frames', after: playerAfter, before: playerBefore, commandsAfter, commandsBefore, distance, scenario },
        }
        const conditions = verifyConditions(evidence)
        const movementConditions = verifyConditions({ ...evidence, teleports })
        const common = { commit, runId: id, measuredAt: finished.getTime(), gpu, scenario, servedBuildVerified: build.servedBuildVerified, valid: power.valid && metrics !== undefined && ready, environment, conditions }
        const run: Run = { ...common, id: resultId, value: metrics?.fps ?? 0 }
        record = { id: resultId, verdict: classifyRun(run), smoke, gpu, scenario, rotation, build, conditions, evidence, moved, movementConditions, ringReady: ready, stateChangingQaCommands: teleports.at(-1)?.commandsAfter ?? null, environment, before, after, loads, otherHeavyWork: 'unverified', power, window, metrics, error: metrics === undefined ? 'invalid frame timestamps' : ready ? null : 'render ring not ready' }
        runs.push(run)
        runs.push({ ...common, id: 'R3', distance: distance as 5 | 8, value: metrics?.p99 ?? 0 })
        runs.push({ ...common, id: 'R4', distance: distance as 5 | 8, value: Math.max(...Object.values(movement)), movement, conditions: movementConditions, measuredAt: moved.at.getTime(), valid: moved.power.valid && ready })
      } catch (error) {
        if (!(error instanceof errors.TimeoutError)) throw error
        const run: Run = { id: resultId, commit, runId: id, measuredAt: Date.now(), value: 0, gpu: 'unverified', scenario: 'unverified', servedBuildVerified: false, valid: false, environment: unknownEnvironment, conditions: unsetConditions }
        runs.push(run, { ...run, id: 'R3', distance: distance as 5 | 8 }, { ...run, id: 'R4', distance: distance as 5 | 8 })
        record = { id: resultId, verdict: classifyRun(run), smoke, build: { commit, servedBuildVerified: false }, conditions: unsetConditions, environment: unknownEnvironment, error: String(error) }
      } finally {
        load = observation.finish()
        await context.close()
      }
      if (record === undefined) throw new Error('measurement did not produce a record')
      const { output: _output, ...power } = await readPowerLog(new Date(load.start), new Date(load.end))
      for (let index = firstRun; index < runs.length; index += 1) {
        const run = runs[index]!
        runs[index] = { ...run, valid: run.valid && validLoad(load) && power.valid, load, power }
      }
      record = { ...record, load, windowPower: power, verdict: classifyRun(runs[firstRun]!) }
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
  const samples = id === 'R3' || id === 'R4' ? raw : id === 'R1' || id === 'R2' ? raw.filter(run => run.id === id) : []
  await writeFile(join(directory, `${id}.raw.json`), `${JSON.stringify(samples, null, 2)}\n`, { flag: 'wx' })
}
await writeResults(directory, { commit, now: Date.now(), runs })
