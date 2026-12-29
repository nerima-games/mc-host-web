import { randomUUID } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { loadavg } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { SAVE_STORE_NAME } from '@nerima-games/mc-save'
import { chromium } from '@playwright/test'
import { STORAGE_NAMESPACE } from '../../apps/web/storage-namespace'
import { readGraphicsEnvironment } from '../../perf/browser'
import { classifyRun } from '../../perf/contract'
import { makeDriver } from '../../perf/driver'
import { makeDriverIo } from '../../perf/driver-io'
import type { ConditionEvidence } from '../../perf/conditions'
import { drainFrames, startFrameCounter } from './frame-counter'
import { observeTeleport, readCatalog, readStart, readStateChangingCommands, readWindowRecording, startWindowRecording, stopWindowRecording, readGameLoop } from '../../perf/observe'
import { writeResults } from '../../perf/output'
import { readPowerLog } from '../../perf/power'
import { observeLoad, validLoad, type LoadEvidence } from '../../perf/load'
import { type SavedExpectation, inspectSavedWorld } from '../../apps/web/entrypoints/inspect-saved-session'
import { pauseAndReadExpectation, readStoredRecords, saveAndQuit } from '../../perf/saved-world'
import { BINS_PER_MILLISECOND, HISTOGRAM_BINS, STEP_LIMIT_MS, makeFailureLog, runSoak, soakEvidence, soakRuns } from '../../perf/soak'
import { verifyGpu, verifyServedBuild } from '../../perf/verify'
import { titleSettingsButton } from '../../e2e/helpers/title'
import { autoStartSessions } from '../../e2e/helpers/session'

const DISTANCE = 5
const TELEPORT_BLOCKS = 200
const bounded = async <A>(work: Promise<A>, limitMs: number): Promise<A> => {
  const abort = new AbortController()
  try {
    return await Promise.race([work, sleep(limitMs, undefined, { signal: abort.signal }).then(() => { throw new Error(`no answer within ${String(limitMs)} ms`) })])
  } finally {
    abort.abort()
  }
}

export const measureSoak = async ({ baseUrl, commit, directory, chromeArguments }: {
  readonly baseUrl: string
  readonly commit: string
  readonly directory: string
  readonly chromeArguments: ReadonlyArray<string>
}): Promise<void> => {
  // A browser of its own: `gc` and precise memory readings are only wanted here.
  const args = [...chromeArguments, '--js-flags=--expose-gc', '--enable-precise-memory-info']
  const browser = await chromium.launch({ headless: true, channel: 'chromium', args })
  try {
    const sessionId = `perf-${randomUUID()}`
    const context = await browser.newContext({ viewport: { width: 1280, height: 720 } })
    const page = await context.newPage()
    const failures = makeFailureLog()
    page.on('pageerror', (error) => { failures.record('error', String(error)) })
    page.on('console', (message) => { if (message.type() === 'error') failures.record('error', message.text()) })
    page.on('crash', () => { failures.record('crash', 'the page crashed') })
    const response = await context.request.get(new URL('version.json', baseUrl).toString())
    const manifest: unknown = response.ok() ? await response.json().catch(() => null) : null
    const build = { commit, servedBuildVerified: verifyServedBuild(manifest, commit), served: manifest }
    // Read on a blank page, so that a run which fails to boot still shows which GPU it failed on.
    await page.setContent('<canvas id="game-canvas"></canvas>')
    const environment = await readGraphicsEnvironment(page, args)
    let catalog: ConditionEvidence['catalog'] = null
    let start: ConditionEvidence['start'] = null
    let teleports: ConditionEvidence['teleports'] = []
    let commandsBefore: number | null = null
    let origin = 0
    const driver = makeDriver(makeDriverIo(page))
    const loads: Array<{ at: number; values: Array<number> }> = []
    const heapSamples: Array<{ at: number; bytes: number }> = []
    const observation = observeLoad()
    let load!: LoadEvidence
    const outcome = await runSoak<SavedExpectation>({
      bounded,
      failures,
      start: async () => {
        await autoStartSessions(page)
        await page.goto(baseUrl)
        await titleSettingsButton(page).click()
        await page.locator('[data-render-distance]').fill(String(DISTANCE))
        await page.locator('[data-adjust-graphics]').uncheck()
        await page.locator('[data-settings-close]').click()
        const url = new URL(baseUrl)
        url.search = new URLSearchParams({ session: sessionId, create: '1', name: sessionId, mode: 'survival' }).toString()
        await page.goto(url.toString())
        await page.locator('body[data-mc-compose-boot="running"]').waitFor({ state: 'attached' })
        await page.locator('#game-canvas[data-world-source="generated"]').waitFor()
        catalog = await readCatalog(page)
        start = await readStart(page)
        // Before the two hours, so that a run which later crashes still has these verdicts.
        teleports = [await observeTeleport(page, { dx: TELEPORT_BLOCKS, dz: 0 }), await observeTeleport(page, { dx: -TELEPORT_BLOCKS, dz: 0 })]
        await page.locator('#game-canvas').click()
        await page.waitForFunction(() => document.pointerLockElement?.id === 'game-canvas')
        commandsBefore = await readStateChangingCommands(page)
        await startWindowRecording(page)
        await startFrameCounter(page, { bins: HISTOGRAM_BINS, perMillisecond: BINS_PER_MILLISECOND })
        origin = performance.now()
      },
      drive: driver.step,
      waypoints: driver.waypoints,
      waitUntil: async (elapsedMs) => { await sleep(Math.max(0, origin + elapsedMs - performance.now())) },
      sampleHeap: async () => {
        const bytes = await page.evaluate(() => {
          const collect = (window as { gc?: () => void }).gc
          if (!collect) return null
          collect()
          return (performance as { memory?: { usedJSHeapSize: number } }).memory?.usedJSHeapSize ?? null
        }) ?? Number.NaN
        heapSamples.push({ at: Date.now(), bytes })
        return bytes
      },
      collect: async () => {
        loads.push({ at: Date.now(), values: loadavg() })
        const recording = await readWindowRecording(page)
        return {
          ...recording,
          boot: await page.locator('body').getAttribute('data-mc-compose-boot'),
          commands: await readStateChangingCommands(page),
          frames: await drainFrames(page),
          gameLoop: await readGameLoop(page),
        }
      },
      settle: async () => {
        await driver.release()
        // Recording ends before the screens change, so that leaving the game is not part of the window.
        await stopWindowRecording(page)
        return pauseAndReadExpectation(page)
      },
      saveAndQuit: async () => saveAndQuit(page),
      inspectSave: async (expected) => inspectSavedWorld({ expected, sessionId, records: await readStoredRecords(page, { name: STORAGE_NAMESPACE, store: SAVE_STORE_NAME }) }),
      reopen: async () => {
        const reopened = new URL(baseUrl)
        reopened.search = new URLSearchParams({ session: sessionId }).toString()
        await page.goto(reopened.toString(), { timeout: STEP_LIMIT_MS })
        await page.locator('body[data-mc-compose-boot="running"]').waitFor({ state: 'attached', timeout: STEP_LIMIT_MS })
        await page.locator('#game-canvas[data-world-source="persisted"]').waitFor({ timeout: STEP_LIMIT_MS })
      },
    }).finally(() => { load = observation.finish() })
    const finished = new Date(load.end)
    const { output: _output, ...power } = await readPowerLog(new Date(load.start), finished)
    const evidence = soakEvidence({ catalog, commandsBefore, failures: failures.count(), outcome, start, teleports })
    const { runs: measured, conditions } = soakRuns(
      { commit, runId: sessionId, measuredAt: finished.getTime(), gpu: verifyGpu(environment), servedBuildVerified: build.servedBuildVerified, environment, powerValid: power.valid && validLoad(load) },
      outcome,
      { evidence, failures: failures.count() },
    )
    const runs = measured.map(run => ({ ...run, load, power }))
    const record = { id: 'soak', verdicts: runs.map((run) => classifyRun(run)), build, conditions, evidence, environment, outcome, failures: failures.entries(), deaths: driver.deaths(), waypoints: driver.waypoints(), heapSamples, loads, load, power }
    const json = `${JSON.stringify(record, null, 2)}\n`
    await writeFile(join(directory, 'soak-1.raw.json'), json, { flag: 'wx' })
    await Promise.all(['raw.json', 'R5.raw.json', 'R6.raw.json'].map((name) => writeFile(join(directory, name), json, { flag: 'wx' })))
    await writeResults(directory, { commit, now: Date.now(), runs })
  } finally {
    await browser.close()
  }
}
