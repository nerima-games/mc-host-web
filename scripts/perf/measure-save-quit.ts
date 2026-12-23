// Measures t1/R-08 on the T0 machine and writes `save-quit.json`, the records that
// `scripts/status/catalog-to-status.ts --t0` reads. It needs a served perf-debug build.
import { randomUUID } from 'node:crypto'
import { execFile } from 'node:child_process'
import { mkdir, writeFile } from 'node:fs/promises'
import { cpus, loadavg } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { chromium, type Page } from '@playwright/test'
import type { SaveEnvelope } from '@nerima-games/mc-save'

import { STORAGE_NAMESPACE } from '../../apps/web/storage-namespace'
import { readFixture } from '../../e2e/helpers/open-fixture'
import { readGraphicsEnvironment } from '../../perf/browser'
import { outputDirectory } from '../../perf/output'
import { readPowerLog } from '../../perf/power'
import { verifyGpu, verifyServedBuild } from '../../perf/verify'
import { changedWorldRecords, countChanged, headKeyOf, SAVE_QUIT_SESSION_ID, savedChunkKeys } from '../../test/fixtures/save-quit-world'
import { afterPress, holdAutosave, idleSave, recordRuns } from './save-quit-run'

const RUNS = 5
const DISTANCE = 5
// `AUTOSAVE_INTERVAL_MS` of apps/web/main.ts; if they part, no run becomes a sample.
const AUTOSAVE_INTERVAL_MS = 5_000
const SEED = '20260728'
const PROBE_BLOCKS = 200
const BATCH = 25
const INPUT_KEY = '__PERF_INPUT__'
const OPEN_LIMIT_MS = 300_000
// Far past the 10 s at which the spec calls a save failed, so that a slow save still gets a time.
const SAVE_LIMIT_MS = 120_000
const chromeArguments = ['--disable-frame-rate-limit', '--disable-gpu-vsync', '--use-angle=metal', '--mute-audio']

let baseUrl = 'http://127.0.0.1:4173/mc-host-web/'
let outputArgs: string[] = []
for (let index = 2; index < process.argv.length; index += 2) {
  const [name, value] = [process.argv[index], process.argv[index + 1]]
  if (name === '--url' && value) baseUrl = value
  else if (name === '--out' && value) outputArgs = [name, value]
  else throw new Error('usage: measure-save-quit.ts [--url <base>] [--out <dir>]')
}
const directory = outputDirectory(outputArgs)

const records = changedWorldRecords(readFixture('F01'))
const { stdout } = await promisify(execFile)('jj', ['--ignore-working-copy', 'log', '-r', '@-', '--no-graph', '-T', 'commit_id'])
const commit = stdout.trim()

const readPage = (page: Page) => page.evaluate(async () => {
  const qa = Reflect.get(window, '__NERIMA_GAMES_QA__') as {
    stateChangingQaCommands: number
    dispatch: (namespace: string, operation: string, input: unknown) => Promise<{ value?: { pose?: { feetPosition: { x: number; y: number; z: number }; yawRadians: number; pitchRadians: number } } }>
  }
  const pose = (await qa.dispatch('gameplay', 'snapshot', null)).value?.pose
  if (pose === undefined) throw new Error('the gameplay snapshot has no pose')
  const canvas = document.querySelector('#game-canvas')!
  return {
    pose,
    commands: qa.stateChangingQaCommands,
    seed: canvas.getAttribute('data-world-seed'),
    canvas: ['width', 'height', 'data-render-quality', 'data-stream-radius'].map((name) => canvas.getAttribute(name)),
  }
})

/** Whether the build moves the player on command: a throwaway world, left before the measured one is written. */
const probeTeleport = async (page: Page): Promise<boolean> => {
  const id = `probe-${randomUUID()}`
  await page.goto(`${baseUrl}?${new URLSearchParams({ session: id, create: '1', name: id, mode: 'survival' }).toString()}`)
  await page.locator('body[data-mc-compose-boot="running"]').waitFor({ state: 'attached' })
  const before = await readPage(page)
  await page.evaluate(async (dx) => {
    const qa = Reflect.get(window, '__NERIMA_GAMES_QA__') as { dispatch: (namespace: string, operation: string, input: unknown) => Promise<unknown> }
    await qa.dispatch('perf.debug', 'teleport', { dx, dz: 0 })
  }, PROBE_BLOCKS)
  const after = await readPage(page)
  return after.commands === before.commands + 1 && Math.abs(after.pose.feetPosition.x - before.pose.feetPosition.x - PROBE_BLOCKS) < 0.01
}

/** Writes the records from outside the game, in the layout mc-save's adapter creates. */
const inject = async (page: Page): Promise<void> => {
  const blank = new URL('__perf__/blank', baseUrl).toString()
  await page.route(blank, (route) => route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><title>Blank</title>' }))
  await page.goto(blank)
  for (let start = 0; start < records.length; start += BATCH) {
    await page.evaluate(({ databaseName, entries }) => new Promise<void>((resolve, reject) => {
      const open = indexedDB.open(databaseName, 2)
      open.addEventListener('upgradeneeded', () => {
        if (!open.result.objectStoreNames.contains('saves')) open.result.createObjectStore('saves', { keyPath: 'key' }).createIndex('by-insertion', 'seq')
      })
      open.addEventListener('error', () => reject(open.error))
      open.addEventListener('success', () => {
        const transaction = open.result.transaction('saves', 'readwrite')
        for (const entry of entries) transaction.objectStore('saves').put(entry)
        transaction.addEventListener('complete', () => { open.result.close(); resolve() })
        transaction.addEventListener('abort', () => reject(transaction.error))
      })
    }), { databaseName: STORAGE_NAMESPACE, entries: records.slice(start, start + BATCH) })
  }
}

const readRecords = (page: Page, keys: ReadonlyArray<string>): Promise<Array<{ key: string; envelope: SaveEnvelope }>> =>
  page.evaluate(({ databaseName, wanted }) => new Promise((resolve, reject) => {
    const open = indexedDB.open(databaseName)
    open.addEventListener('error', () => reject(open.error))
    open.addEventListener('success', () => {
      const transaction = open.result.transaction('saves', 'readonly')
      const requests = wanted.map((key) => transaction.objectStore('saves').get(key))
      transaction.addEventListener('complete', () => { open.result.close(); resolve(requests.map((request) => request.result)) })
      transaction.addEventListener('abort', () => reject(transaction.error))
    })
  }), { databaseName: STORAGE_NAMESPACE, wanted: [...keys] })

const savedKeys = async (page: Page): Promise<ReadonlyArray<string> | null> => {
  const [head] = await readRecords(page, [headKeyOf(SAVE_QUIT_SESSION_ID)])
  return savedChunkKeys(head!.envelope)
}

/** Changed chunks in what was saved after `previous`, read back from storage; 0 without a new revision. */
const savedChanges = async (page: Page, previous: ReadonlyArray<string> | null): Promise<number> => {
  const keys = await savedKeys(page)
  // A chunk key names its revision, so equal keys are the save that was there before the press.
  if (keys === null || JSON.stringify(keys) === JSON.stringify(previous)) return 0
  let changed = 0
  for (let start = 0; start < keys.length; start += BATCH) changed += countChanged(await readRecords(page, keys.slice(start, start + BATCH)))
  return changed
}

const isTrusted = (input: { events: number; untrusted: number } | null): boolean =>
  input !== null && input.events > 0 && input.untrusted === 0

const measureRun = async () => {
  const browser = await chromium.launch({ headless: true, channel: 'chromium', args: chromeArguments })
  try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 720 } })
    const page = await context.newPage()
    const response = await context.request.get(new URL('version.json', baseUrl).toString())
    const servedBuildVerified = verifyServedBuild(response.ok() ? await response.json().catch(() => null) : null, commit)
    await page.goto(baseUrl)
    await page.locator('[data-menu-entry="settings"]').click()
    await page.locator('[data-render-distance]').fill(String(DISTANCE))
    await page.locator('[data-settings-close]').click()
    const teleport = await probeTeleport(page)
    await inject(page)
    await holdAutosave(page, AUTOSAVE_INTERVAL_MS)

    await page.goto(`${baseUrl}?${new URLSearchParams({ session: SAVE_QUIT_SESSION_ID }).toString()}`)
    await page.locator('body[data-mc-compose-boot="running"]').waitFor({ state: 'attached', timeout: OPEN_LIMIT_MS })
    await page.locator('#game-canvas[data-world-source="persisted"]').waitFor({ timeout: OPEN_LIMIT_MS })
    const environment = await readGraphicsEnvironment(page, chromeArguments)
    const opened = await readPage(page)
    await page.evaluate((key) => {
      const input = { events: 0, untrusted: 0 }
      for (const type of ['keydown', 'mousedown', 'click']) {
        window.addEventListener(type, (event) => {
          input.events += 1
          if (!event.isTrusted) input.untrusted += 1
          // The title screen is another document; session storage carries the counts to it.
          sessionStorage.setItem(key, JSON.stringify(input))
        }, true)
      }
    }, INPUT_KEY)
    await page.keyboard.press('Escape')
    await page.getByTestId('save-quit-button').waitFor()
    const paused = await readPage(page)

    // `undefined`: the world dirtied itself, so nothing is pressed and the run is no sample.
    const previous = await idleSave(page, OPEN_LIMIT_MS, () => savedKeys(page))

    const loads = [loadavg()[0]!]
    const before = loads[0]!
    const timer = setInterval(() => { loads.push(loadavg()[0]!) }, 1_000)
    const started = new Date()
    let elapsedMs: number | undefined
    let dirtyChunks = 0
    let input: { events: number; untrusted: number } | null = null
    const failure = previous === undefined ? null : await afterPress(async () => {
      const pressed = performance.now()
      await page.getByTestId('save-quit-button').click()
      await page.getByTestId('title-screen').waitFor({ timeout: SAVE_LIMIT_MS })
      elapsedMs = performance.now() - pressed
      dirtyChunks = await savedChanges(page, previous)
      input = await page.evaluate((key) => JSON.parse(sessionStorage.getItem(key) ?? 'null') as { events: number; untrusted: number } | null, INPUT_KEY)
    })
    clearInterval(timer)
    const finished = new Date()
    const after = loadavg()[0]!
    const power = await readPowerLog(started, finished).catch(() => ({ overlap: null }))

    const same = JSON.stringify(opened.pose) === JSON.stringify(paused.pose)
    const state = (met: boolean): 'set' | 'unset' => (met ? 'set' : 'unset')
    return {
      scenario: 'save-quit',
      runId: `save-quit-${randomUUID()}`,
      commit,
      measuredAt: finished.toISOString(),
      failure,
      machine: cpus()[0]?.model ?? null,
      renderer: environment.renderer,
      chromeArguments,
      viewport: page.viewportSize(),
      load1: { before, peak: Math.max(...loads, after), after },
      power: { overlap: power.overlap },
      conditions: {
        fixedPose: state(opened.seed === SEED && same),
        freezeAdaptive: state(JSON.stringify(opened.canvas) === JSON.stringify(paused.canvas) && paused.canvas[2] === 'high' && paused.canvas[3] === String(DISTANCE)),
        teleport: state(teleport),
        realInput: state(isTrusted(input) && paused.commands === opened.commands),
      },
      gpu: verifyGpu(environment),
      scenarioCheck: dirtyChunks > 0 ? 'verified' : 'unverified',
      servedBuildVerified,
      metrics: elapsedMs === undefined ? {} : { saveAndQuitP95Ms: elapsedMs, dirtyChunks },
    }
  } finally {
    // A crashed browser must not take the run's record with it.
    await browser.close().catch(() => undefined)
  }
}

await mkdir(directory, { recursive: true })
const output = join(directory, 'save-quit.json')
const serialize = (runs: ReadonlyArray<unknown>): string => `${JSON.stringify({ schema: 't0/v1', runs }, null, 2)}\n`
// Claimed first, so that an earlier measurement is never overwritten.
await writeFile(output, serialize([]), { flag: 'wx' })
let began = { at: new Date(), load: 0 }
await recordRuns<object>(RUNS, () => {
  began = { at: new Date(), load: loadavg()[0]! }
  return measureRun()
}, async (failure) => {
  const finished = new Date()
  const after = loadavg()[0]!
  const power = await readPowerLog(began.at, finished).catch(() => ({ overlap: null }))
  // Load and sleep are kept so that the aggregator can still set aside a run the machine spoiled.
  return {
    scenario: 'save-quit',
    runId: `save-quit-${randomUUID()}`,
    commit,
    measuredAt: finished.toISOString(),
    failure,
    load1: { before: began.load, peak: Math.max(began.load, after), after },
    power: { overlap: power.overlap },
    metrics: {},
  }
}, (runs) => {
  console.log(JSON.stringify(runs.at(-1)))
  return writeFile(output, serialize(runs))
})
