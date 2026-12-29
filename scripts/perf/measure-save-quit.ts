// Measures t1/R-08 on the T0 machine and writes `save-quit.json`, the records that
// `scripts/status/catalog-to-status.ts --t0` reads. It needs a served perf-debug build.
//
// `--case` picks what the press has to save. Only `normal` is t1/R-08; the other
// two are written under their own names, which the aggregator rejects.
//   first-save-after-update  the world was written by the checkout in `--world-from`
//   full-save                another screen saves the world after it was opened
import { randomUUID } from 'node:crypto'
import { execFile } from 'node:child_process'
import { mkdir, writeFile } from 'node:fs/promises'
import { cpus, loadavg } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { chromium, type Page } from '@playwright/test'
import type { SaveEnvelope } from '@nerima-games/mc-save'

import { STORAGE_NAMESPACE } from '../../apps/web/storage-namespace'
import { readFixture } from '../../e2e/helpers/open-fixture'
import { readGraphicsEnvironment } from '../../perf/browser'
import { outputDirectory } from '../../perf/output'
import { readPowerLog } from '../../perf/power'
import { observeLoad } from '../../perf/load'
import { verifyGpu, verifyServedBuild } from '../../perf/verify'
import * as currentWorld from '../../test/fixtures/save-quit-world'
import { afterPress, isSample, recordRuns } from './save-quit-run'
import { titleSettingsButton } from '../../e2e/helpers/title'
import { autoStartSessions } from '../../e2e/helpers/session'

const RUNS = 5
const DISTANCE = 5
const OTHER_SCREEN_REVISION = 'save-quit-perf-other-screen'
const SEED = '20260728'
const PROBE_BLOCKS = 200
const BATCH = 25
const INPUT_KEY = '__PERF_INPUT__'
const OPEN_LIMIT_MS = 300_000
// Far past the 10 s at which the spec calls a save failed, so that a slow save still gets a time.
const SAVE_LIMIT_MS = 120_000
const chromeArguments = ['--disable-frame-rate-limit', '--disable-gpu-vsync', '--use-angle=metal', '--mute-audio']

const { CHANGED_CHUNKS, MARK_BLOCK, MARK_Y, INJECTED_REVISION, SAVE_QUIT_SESSION_ID, checkpointHeadKeyOf, countChanged, headKeyOf, savedChunkKeys, savedWorldRecords } = currentWorld
const CASES = ['normal', 'first-save-after-update', 'full-save'] as const

let baseUrl = 'http://127.0.0.1:4173/mc-host-web/'
let outputArgs: string[] = []
let selected: (typeof CASES)[number] = 'normal'
let worldFrom: string | undefined
for (let index = 2; index < process.argv.length; index += 2) {
  const [name, value] = [process.argv[index], process.argv[index + 1]]
  if (name === '--url' && value) baseUrl = value
  else if (name === '--out' && value) outputArgs = [name, value]
  else if (name === '--case' && CASES.some((known) => known === value)) selected = value as (typeof CASES)[number]
  else if (name === '--world-from' && value) worldFrom = resolve(value)
  else throw new Error(`usage: measure-save-quit.ts [--url <base>] [--out <dir>] [--case ${CASES.join('|')}] [--world-from <checkout>]`)
}
if ((selected === 'first-save-after-update') !== (worldFrom !== undefined)) {
  throw new Error('--world-from <checkout> goes with --case first-save-after-update, and only with it')
}
const directory = outputDirectory(outputArgs)

const commitOf = async (checkout: string): Promise<string> =>
  (await promisify(execFile)('jj', ['--ignore-working-copy', 'log', '-r', '@-', '--no-graph', '-T', 'commit_id'], { cwd: checkout })).stdout.trim()
const commit = await commitOf(process.cwd())
const fixture = readFixture('F01')
// The other checkout's own save code writes the world, in the format its build saves.
const writer = worldFrom === undefined
  ? currentWorld
  : await import(pathToFileURL(join(worldFrom, 'test/fixtures/save-quit-world.ts')).href) as typeof currentWorld
const records = writer.savedWorldRecords(fixture)
const worldCommit = worldFrom === undefined ? commit : await commitOf(worldFrom)
const otherScreen = selected === 'full-save' ? savedWorldRecords(fixture, OTHER_SCREEN_REVISION) : undefined
// The aggregator knows `save-quit` alone, so another case cannot pass t1/R-08.
const scenario = selected === 'normal' ? 'save-quit' : `save-quit/${selected}`
const storedRevision = otherScreen === undefined ? INJECTED_REVISION : OTHER_SCREEN_REVISION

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
    canvas: ['width', 'height', 'data-render-quality', 'data-stream-radius', 'data-adaptive-quality'].map((name) => canvas.getAttribute(name)),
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
const inject = async (page: Page, written: typeof records): Promise<void> => {
  const blank = new URL('__perf__/blank', baseUrl).toString()
  await page.route(blank, (route) => route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><title>Blank</title>' }))
  await page.goto(blank)
  for (let start = 0; start < written.length; start += BATCH) {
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
    }), { databaseName: STORAGE_NAMESPACE, entries: written.slice(start, start + BATCH) })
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

/** Changed chunks the press wrote under its own revision, read back from storage. */
const savedChanges = async (page: Page): Promise<number> => {
  const [head] = await readRecords(page, [headKeyOf(SAVE_QUIT_SESSION_ID)])
  const keys = savedChunkKeys(head!.envelope, storedRevision)
  if (keys === null) return 0
  let changed = 0
  for (let start = 0; start < keys.length; start += BATCH) changed += countChanged(await readRecords(page, keys.slice(start, start + BATCH)))
  return changed
}

/** What storage holds just before the press. */
const readStored = async (page: Page): Promise<{ storedHeadIsInjected: boolean; checkpointHead: boolean }> => {
  const [head, checkpoint] = await readRecords(page, [headKeyOf(SAVE_QUIT_SESSION_ID), checkpointHeadKeyOf(SAVE_QUIT_SESSION_ID)])
  return { storedHeadIsInjected: savedChunkKeys(head!.envelope, storedRevision) === null, checkpointHead: checkpoint !== undefined }
}

const dispatchPerfDebug = (page: Page, operation: 'mark' | 'marked'): Promise<unknown> =>
  page.evaluate(async ({ name, input }) => {
    const qa = Reflect.get(window, '__NERIMA_GAMES_QA__') as { dispatch: (namespace: string, operation: string, input: unknown) => Promise<{ value?: unknown }> }
    return (await qa.dispatch('perf.debug', name, input)).value
  }, { name: operation, input: { y: MARK_Y, block: MARK_BLOCK } })

const isTrusted = (input: { events: number; untrusted: number } | null): boolean =>
  input !== null && input.events > 0 && input.untrusted === 0

const measureRun = async () => {
  const browser = await chromium.launch({ headless: true, channel: 'chromium', args: chromeArguments })
  try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 720 } })
    const page = await context.newPage()
    const response = await context.request.get(new URL('version.json', baseUrl).toString())
    const servedBuildVerified = verifyServedBuild(response.ok() ? await response.json().catch(() => null) : null, commit)
    await autoStartSessions(page)
    await page.goto(baseUrl)
    await titleSettingsButton(page).click()
    await page.locator('[data-render-distance]').fill(String(DISTANCE))
    await page.locator('[data-adjust-graphics]').uncheck()
    await page.locator('[data-settings-close]').click()
    const teleport = await probeTeleport(page)
    await inject(page, records)

    await page.goto(`${baseUrl}?${new URLSearchParams({ session: SAVE_QUIT_SESSION_ID, holdAutosave: '1' }).toString()}`)
    await page.locator('body[data-mc-compose-boot="running"]').waitFor({ state: 'attached', timeout: OPEN_LIMIT_MS })
    await page.locator('#game-canvas[data-world-source="persisted"]').waitFor({ timeout: OPEN_LIMIT_MS })
    const environment = await readGraphicsEnvironment(page, chromeArguments)
    if (otherScreen !== undefined) {
      const other = await context.newPage()
      await inject(other, otherScreen)
      await other.close()
      await page.bringToFront()
    }
    await dispatchPerfDebug(page, 'mark')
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

    const marked = await dispatchPerfDebug(page, 'marked')
    const stored = await readStored(page)
    const unsavedChunks = typeof marked === 'number' && stored.storedHeadIsInjected ? marked : 0

    const loads = [loadavg()[0]!]
    const before = loads[0]!
    const timer = setInterval(() => { loads.push(loadavg()[0]!) }, 1_000)
    let elapsedMs: number | undefined
    let dirtyChunks = 0
    let input: { events: number; untrusted: number } | null = null
    const failure = await afterPress(async () => {
      const pressed = performance.now()
      await page.getByTestId('save-quit-button').click()
      await page.getByTestId('title-screen').waitFor({ timeout: SAVE_LIMIT_MS })
      elapsedMs = performance.now() - pressed
      dirtyChunks = await savedChanges(page)
      input = await page.evaluate((key) => JSON.parse(sessionStorage.getItem(key) ?? 'null') as { events: number; untrusted: number } | null, INPUT_KEY)
    })
    clearInterval(timer)
    const finished = new Date()
    const after = loadavg()[0]!

    const same = JSON.stringify(opened.pose) === JSON.stringify(paused.pose)
    const state = (met: boolean): 'set' | 'unset' => (met ? 'set' : 'unset')
    return {
      scenario,
      runId: `save-quit-${randomUUID()}`,
      commit,
      worldCommit,
      measuredAt: finished.toISOString(),
      failure,
      machine: cpus()[0]?.model ?? null,
      renderer: environment.renderer,
      chromeArguments,
      viewport: page.viewportSize(),
      load1: { before, peak: Math.max(...loads, after), after },
      conditions: {
        fixedPose: state(opened.seed === SEED && same),
        freezeAdaptive: state(JSON.stringify(opened.canvas) === JSON.stringify(paused.canvas) && paused.canvas[2] === 'high' && paused.canvas[3] === String(DISTANCE) && paused.canvas[4] === 'off'),
        teleport: state(teleport),
        realInput: state(isTrusted(input) && paused.commands === opened.commands),
      },
      gpu: verifyGpu(environment),
      scenarioCheck: isSample({ unsavedChunks, ...stored, dirtyChunks }, CHANGED_CHUNKS) ? 'verified' : 'unverified',
      servedBuildVerified,
      metrics: elapsedMs === undefined ? { unsavedChunks } : { saveAndQuitP95Ms: elapsedMs, dirtyChunks, unsavedChunks },
    }
  } finally {
    // A crashed browser must not take the run's record with it.
    await browser.close().catch(() => undefined)
  }
}

await mkdir(directory, { recursive: true })
const output = join(directory, selected === 'normal' ? 'save-quit.json' : `save-quit-${selected}.json`)
const serialize = (runs: ReadonlyArray<unknown>): string => `${JSON.stringify({ schema: 't0/v1', runs }, null, 2)}\n`
// Claimed first, so that an earlier measurement is never overwritten.
await writeFile(output, serialize([]), { flag: 'wx' })
let began = { at: new Date(), load: 0 }
let observation: ReturnType<typeof observeLoad>
await recordRuns<object>(RUNS, () => {
  began = { at: new Date(), load: loadavg()[0]! }
  observation = observeLoad()
  return measureRun().then(async (run) => {
    const load = observation.finish()
    const { output: _output, ...power } = await readPowerLog(new Date(load.start), new Date(load.end))
    return { ...run, load, power }
  })
}, async (failure) => {
  const load = observation.finish()
  const finished = new Date()
  const after = loadavg()[0]!
  const { output: _output, ...power } = await readPowerLog(new Date(load.start), new Date(load.end))
  // Load and sleep are kept so that the aggregator can still set aside a run the machine spoiled.
  return {
    scenario,
    runId: `save-quit-${randomUUID()}`,
    commit,
    measuredAt: finished.toISOString(),
    failure,
    load1: { before: began.load, peak: Math.max(began.load, after), after },
    power,
    load,
    metrics: {},
  }
}, (runs) => {
  console.log(JSON.stringify(runs.at(-1)))
  return writeFile(output, serialize(runs))
})
