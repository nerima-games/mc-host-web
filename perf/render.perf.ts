import { expect, test, type Page } from '@playwright/test'

import {
  callQa,
  frameStats,
  readGameFrames,
  readHeapBytes,
  ringKeys,
  runContext,
  sessionUrl,
  startFrameRecorder,
  stopFrameRecorder,
  writeResult,
} from './harness'

// Radii come from the environment so one spec file measures any distance.
const RADII = (process.env['PERF_RADII'] ?? '5,8').split(',').map(Number)
const SAMPLE_SECONDS = Number(process.env['PERF_SAMPLE_SECONDS'] ?? 30)
const MOVE_BLOCKS = 200
// A ring that never completes is a result (null), not a crash; the timeout only bounds the wait.
const RING_TIMEOUT_MS = 300_000

for (const radius of RADII) {
  if (!Number.isInteger(radius) || radius < 1) throw new Error(`PERF_RADII entry ${String(radius)} is not a positive integer`)
}

interface Pose { readonly feetPosition: { readonly x: number; readonly z: number } }

const readPose = async (page: Page): Promise<Pose> => {
  const snapshot = await callQa<{ pose: Pose }>(page, 'gameplay.snapshot')
  return snapshot.pose
}

interface Center { readonly x: number; readonly z: number }

const ringComplete = async (page: Page, radius: number, center: Center): Promise<{ complete: boolean }> => {
  const wanted = ringKeys(Math.floor(center.x / 16), Math.floor(center.z / 16), radius)
  const have = new Set(await callQa<ReadonlyArray<string>>(page, 'render.perfChunkKeys'))
  return { complete: wanted.every((key) => have.has(key)) }
}

const waitForRing = async (page: Page, radius: number, center: Center, timeoutMs: number): Promise<number | null> => {
  const startedAt = Date.now()
  for (;;) {
    if ((await ringComplete(page, radius, center)).complete) return Date.now() - startedAt
    if (Date.now() - startedAt > timeoutMs) return null
    await page.waitForTimeout(100)
  }
}

for (const radius of RADII) {
  test(`render distance ${String(radius)}`, async ({ page, browser }) => {
    test.setTimeout(RING_TIMEOUT_MS * 2 + SAMPLE_SECONDS * 1000 + 120_000)
    const pageErrors: Array<string> = []
    page.on('pageerror', (error) => pageErrors.push(error.message))
    let crashed = false
    page.on('crash', () => { crashed = true })

    const bootStartedAt = Date.now()
    await page.goto(sessionUrl(`perf-r${String(radius)}-${crypto.randomUUID()}`, radius))
    await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running', { timeout: 60_000 })
    const bootMs = Date.now() - bootStartedAt

    // The knob is a temporary patch; without it the page ignores the URL and the numbers would belong to another radius.
    const appliedRadius = await page.locator('#game-canvas').getAttribute('data-stream-radius')
    expect(Number(appliedRadius), 'host honoured streamRadius').toBe(radius)

    const start = (await readPose(page)).feetPosition
    const initialRingMs = await waitForRing(page, radius, start, RING_TIMEOUT_MS)
    const context = await runContext(page, browser.version())

    // Settle: let the first render windows and the worker pool warm up.
    await page.waitForTimeout(5_000)
    const heapStart = await readHeapBytes(page)

    // R1/R2/R3: steady-state frame cadence while the player stands still.
    const gameFramesBefore = await readGameFrames(page)
    await startFrameRecorder(page)
    await page.waitForTimeout(SAMPLE_SECONDS * 1000)
    const dts = await stopFrameRecorder(page)
    const gameFramesAfter = await readGameFrames(page)
    const steady = frameStats(dts)
    const gameFps = (gameFramesAfter - gameFramesBefore) / SAMPLE_SECONDS
    const heapAfterSteady = await readHeapBytes(page)

    const result: Record<string, unknown> = {
      kind: 'render',
      radius,
      chunksInRing: (2 * radius + 1) ** 2,
      context,
      bootMs,
      initialRingMs,
      steady: { ...steady, gameFps, sampleSeconds: SAMPLE_SECONDS },
      heapBytes: { start: heapStart, afterSteady: heapAfterSteady },
      pageErrors,
      crashed: false,
    }
    writeResult(`render-r${String(radius)}`, result)

    // R4: teleport 200 blocks and time until the whole visible ring is in the scene.
    // A wedged page must still leave the steady-state numbers behind, so this phase records its failure.
    let target: Center | undefined
    try {
      const streamedBefore = Number(await page.locator('#game-canvas').getAttribute('data-chunks-streamed-in'))
      await startFrameRecorder(page)
      const moveStartedAt = Date.now()
      target = await callQa<Center>(page, 'gameplay.perfTeleport', MOVE_BLOCKS)
      const teleportedMs = Date.now() - moveStartedAt
      let streamedAtMs: number | undefined
      const phaseWatch = (async (): Promise<void> => {
        while (streamedAtMs === undefined && Date.now() - moveStartedAt < RING_TIMEOUT_MS) {
          const streamed = Number(await page.locator('#game-canvas').getAttribute('data-chunks-streamed-in'))
          if (streamed - streamedBefore >= 1) streamedAtMs = Date.now() - moveStartedAt
          await page.waitForTimeout(50)
        }
      })()
      const moveRingWaitMs = await waitForRing(page, radius, target, RING_TIMEOUT_MS)
      const totalRingMs = moveRingWaitMs === null ? null : Date.now() - moveStartedAt
      await phaseWatch
      const moveDts = await stopFrameRecorder(page)
      result['move'] = {
        blocks: MOVE_BLOCKS,
        movedX: target.x - start.x,
        teleportCommandMs: teleportedMs,
        firstChunkStreamedMs: streamedAtMs ?? null,
        ringRenderedMs: totalRingMs,
        frames: frameStats(moveDts),
      }
      result['heapBytes'] = { start: heapStart, afterSteady: heapAfterSteady, afterMove: await readHeapBytes(page) }
    } catch (error) {
      result['moveError'] = String(error)
      result['crashed'] = crashed
    }
    writeResult(`render-r${String(radius)}`, result)
    expect(result['moveError']).toBeUndefined()
    expect(pageErrors).toEqual([])
    expect(Math.abs((target?.x ?? Number.NaN) - start.x - MOVE_BLOCKS)).toBeLessThan(2)
  })
}
