import { expect, test, type Page } from '@playwright/test'

import {
  callQa,
  frameStats,
  readGameFrames,
  readHeapBytes,
  runContext,
  sessionUrl,
  startFrameRecorder,
  stopFrameRecorder,
  writeResult,
} from './harness'

const SOAK_SECONDS = Number(process.env['PERF_SOAK_SECONDS'] ?? 600)
const SAMPLE_SECONDS = 10
const HOP_SECONDS = 60
const FLUSH_SECONDS = 120
const HOP_BLOCKS = 96
const STALL_SECONDS = 20
// A flush late in a session can take minutes (measured); the wait is bounded, never skipped.
const FLUSH_TIMEOUT_MS = 900_000
const DATABASE_NAME = 'nerima-games-minecraft'
const SOAK_RADIUS = process.env['PERF_SOAK_RADIUS'] === undefined ? undefined : Number(process.env['PERF_SOAK_RADIUS'])

interface PoseSnapshot { readonly pose: { readonly feetPosition: { readonly x: number; readonly z: number } } }

/** Reads every record of the save store; a record that cannot be cloned out or has no payload counts as corrupt. */
const scanSaveStore = (page: Page, sessionId: string): Promise<{ records: number; sessionRecords: number; corrupt: Array<string>; hasHead: boolean }> =>
  page.evaluate(({ databaseName, session }) => new Promise((resolve, reject) => {
    const open = indexedDB.open(databaseName)
    open.addEventListener('error', () => reject(open.error), { once: true })
    open.addEventListener('success', () => {
      const database = open.result
      const stores = [...database.objectStoreNames]
      if (stores.length === 0) { database.close(); resolve({ records: 0, sessionRecords: 0, corrupt: ['no object store'], hasHead: false }); return }
      const transaction = database.transaction(stores, 'readonly')
      const corrupt: Array<string> = []
      let records = 0
      let sessionRecords = 0
      let hasHead = false
      let pending = stores.length
      for (const name of stores) {
        const cursor = transaction.objectStore(name).openCursor()
        cursor.addEventListener('success', () => {
          const current = cursor.result
          if (current === null) { pending -= 1; return }
          records += 1
          const record = current.value as { key?: unknown; value?: unknown; payload?: unknown }
          const key = String(record.key ?? current.key)
          if (key.includes(encodeURIComponent(session))) {
            sessionRecords += 1
            if (key.endsWith('/head')) hasHead = true
            const body = record.value ?? record.payload ?? record
            if (body === undefined || body === null) corrupt.push(key)
          }
          current.continue()
        })
        cursor.addEventListener('error', () => corrupt.push(`${name}: ${String(cursor.error)}`))
      }
      transaction.addEventListener('complete', () => { database.close(); resolve({ records, sessionRecords, corrupt, hasHead }) })
      transaction.addEventListener('error', () => reject(transaction.error))
    })
  }), { databaseName: DATABASE_NAME, session: sessionId }) as Promise<{ records: number; sessionRecords: number; corrupt: Array<string>; hasHead: boolean }>

test(`soak ${String(SOAK_SECONDS)} s`, async ({ page, browser }) => {
  test.setTimeout((SOAK_SECONDS + 600) * 1000)
  const sessionId = `perf-soak-${crypto.randomUUID()}`
  const errors: Array<string> = []
  let crashes = 0
  let closed = false
  page.on('pageerror', (error) => errors.push(`pageerror: ${error.message}`))
  page.on('console', (message) => { if (message.type() === 'error') errors.push(`console: ${message.text()}`) })
  page.on('crash', () => { crashes += 1 })
  page.on('close', () => { closed = true })
  let qaCommands = 0

  await page.goto(sessionUrl(sessionId, SOAK_RADIUS))
  await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running', { timeout: 60_000 })
  await page.waitForTimeout(30_000)
  const context = await runContext(page, browser.version())
  const heapStart = await readHeapBytes(page)

  const samples: Array<{ t: number; frames: number; fps: number; heapBytes: number }> = []
  const allDts: Array<number> = []
  const flushMs: Array<{ atSeconds: number; ms: number }> = []
  let lastFrames = await readGameFrames(page)
  let lastProgressAt = Date.now()
  const startedAt = Date.now()
  let nextHop = HOP_SECONDS
  let nextFlush = FLUSH_SECONDS
  let stalled = false

  await page.keyboard.down('KeyW')
  await page.keyboard.down('ShiftLeft')
  await startFrameRecorder(page)
  try {
    while (!closed && Date.now() - startedAt < SOAK_SECONDS * 1000) {
      const windowStartedAt = Date.now()
      while (Date.now() - windowStartedAt < SAMPLE_SECONDS * 1000) {
        await page.keyboard.press('Space')
        await page.waitForTimeout(1000)
      }
      const windowSeconds = (Date.now() - windowStartedAt) / 1000
      const elapsed = (Date.now() - startedAt) / 1000
      const frames = await readGameFrames(page)
      const dts = await stopFrameRecorder(page)
      await startFrameRecorder(page)
      allDts.push(...dts)
      const heapBytes = await page.evaluate(() => (performance as Performance & { memory?: { usedJSHeapSize?: number } }).memory?.usedJSHeapSize ?? Number.NaN)
      samples.push({ t: elapsed, frames, fps: (frames - lastFrames) / windowSeconds, heapBytes })
      if (frames > lastFrames) lastProgressAt = Date.now()
      lastFrames = frames
      if (Date.now() - lastProgressAt > STALL_SECONDS * 1000) { stalled = true; errors.push(`frames did not advance for ${String(STALL_SECONDS)} s at t=${elapsed.toFixed(0)}`); break }
      try {
        if (elapsed >= nextHop) { nextHop += HOP_SECONDS; qaCommands += 1; await callQa(page, 'gameplay.perfTeleport', HOP_BLOCKS) }
        if (elapsed >= nextFlush) {
          nextFlush += FLUSH_SECONDS
          qaCommands += 1
          const flushStartedAt = Date.now()
          await callQa(page, 'persistence.flush', null, FLUSH_TIMEOUT_MS)
          flushMs.push({ atSeconds: Math.round(elapsed), ms: Date.now() - flushStartedAt })
        }
      } catch (error) {
        stalled = true
        errors.push(`QA call failed at t=${elapsed.toFixed(0)}: ${String(error)}`)
        break
      }
    }
  } finally {
    if (!closed) {
      await page.keyboard.up('KeyW').catch(() => undefined)
      await page.keyboard.up('ShiftLeft').catch(() => undefined)
    }
  }
  const durationSeconds = (Date.now() - startedAt) / 1000
  const crashed = crashes > 0 || closed

  let heapEnd = Number.NaN
  let endFlushMs: number | undefined
  let poseBefore: PoseSnapshot['pose'] | undefined
  let integrity: { records: number; sessionRecords: number; corrupt: Array<string>; hasHead: boolean } | undefined
  let reload: { bootState: string | null; worldSource: string | null; moved: number | null } | undefined
  if (!crashed && !stalled) {
    try {
      heapEnd = await readHeapBytes(page)
      await page.waitForTimeout(1000)
      poseBefore = (await callQa<PoseSnapshot>(page, 'gameplay.snapshot')).pose
      qaCommands += 1
      const endFlushStartedAt = Date.now()
      await callQa(page, 'persistence.flush', null, FLUSH_TIMEOUT_MS)
      endFlushMs = Date.now() - endFlushStartedAt
      integrity = await scanSaveStore(page, sessionId)
      writeResult('soak-partial', { integrity, poseBefore, heapEnd, durationSeconds })
      try {
        await page.goto(`/?${new URLSearchParams({ session: sessionId }).toString()}`)
        await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running', { timeout: 60_000 })
        const poseAfter = (await callQa<PoseSnapshot>(page, 'gameplay.snapshot')).pose
        reload = {
          bootState: await page.locator('body').getAttribute('data-mc-compose-boot'),
          worldSource: await page.locator('#game-canvas').getAttribute('data-world-source'),
          moved: Math.hypot(poseAfter.feetPosition.x - poseBefore.feetPosition.x, poseAfter.feetPosition.z - poseBefore.feetPosition.z),
        }
      } catch (error) {
        errors.push(`reload failed: ${String(error)}`)
        reload = { bootState: 'failed', worldSource: null, moved: null }
      }
    } catch (error) {
      errors.push(`end-of-soak checks failed: ${String(error)}`)
    }
  }

  const corruptSaves = crashed || integrity === undefined || reload === undefined
    ? null
    : integrity.corrupt.length + (integrity.hasHead ? 0 : 1)
      + (reload.worldSource === 'persisted' && (reload.moved ?? Infinity) < 2 ? 0 : 1)
  writeResult('soak', {
    kind: 'soak',
    context,
    requestedSeconds: SOAK_SECONDS,
    durationSeconds,
    errors: errors.length,
    errorSamples: errors.slice(0, 20),
    crashes: crashed ? Math.max(crashes, 1) : 0,
    stalled,
    corruptSaves,
    integrity,
    endFlushMs,
    flushMs,
    reload,
    qaStateChangingCommands: qaCommands,
    frames: frameStats(allDts),
    minWindowFps: Math.min(...samples.map((sample) => sample.fps)),
    heapBytes: { start: heapStart, end: heapEnd, ratio: heapEnd / heapStart },
    samples,
  })

  expect(crashed).toBe(false)
})
