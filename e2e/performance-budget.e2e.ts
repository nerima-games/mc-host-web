import { expect, type Page } from '@playwright/test'
import { catalogTags, test } from './catalog/cases/measured'

import type { AdaptiveObservation } from '../apps/web/entrypoints/host-graphics-quality'
import { changeGraphics, chooseGraphics, waitForFrames } from './helpers/graphics'
import { callQa } from './helpers/qa'
import { startGameSession } from './helpers/session'

const CATALOG_TAGS = catalogTags('performance-budget')

const SAMPLE_INTERVAL_MS = 250
const SAMPLE_DURATION_MS = 8_000

// Headless CI renders WebGL through SwiftShader. These budgets intentionally
// reject a stopped or effectively unusable loop without pretending software
// rendering has desktop-GPU throughput.
const MINIMUM_AVERAGE_FPS = 8
const MAXIMUM_STALL_MS = 2_000
const MAXIMUM_HEAP_GROWTH_BYTES = 192 * 1024 * 1024

interface PerformanceSample {
  readonly frames: number
  readonly fps: number
  readonly heapBytes: number | null
  readonly observedAt: number
}

const readSample = (page: Page): Promise<PerformanceSample> =>
  page.evaluate(() => {
    const frames = Number(document.body.dataset['frames'])
    const fps = Number(document.querySelector('#fps-value')?.textContent)
    const memory = performance as Performance & {
      readonly memory?: { readonly usedJSHeapSize?: number }
    }
    const heapBytes = memory.memory?.usedJSHeapSize

    return {
      frames,
      fps,
      heapBytes: typeof heapBytes === 'number' ? heapBytes : null,
      observedAt: performance.now(),
    }
  })

const measureSustainedPerformance = async (page: Page): Promise<void> => {
  await startGameSession(page, `performance-${crypto.randomUUID()}`)
  await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')
  await expect(page.locator('#game-canvas')).toHaveAttribute('data-world-source', 'generated')

  const fpsReadout = page.locator('#fps-value[data-fps-source="mx-ui-frame-dt"]')
  await expect(fpsReadout).not.toHaveText('0', { timeout: 15_000 })

  // Exclude startup compilation, chunk creation, and the first FPS window from
  // the measured interval. The gate covers steady interactive play, not boot.
  await page.waitForTimeout(2_000)

  const samples: Array<PerformanceSample> = [await readSample(page)]
  const sampleCount = Math.ceil(SAMPLE_DURATION_MS / SAMPLE_INTERVAL_MS)
  for (let index = 0; index < sampleCount; index += 1) {
    await page.waitForTimeout(SAMPLE_INTERVAL_MS)
    samples.push(await readSample(page))
  }

  const first = samples[0]
  const last = samples.at(-1)
  expect(first).toBeDefined()
  expect(last).toBeDefined()
  if (first === undefined || last === undefined) return

  const elapsedSeconds = (last.observedAt - first.observedAt) / 1_000
  const measuredAverageFps = (last.frames - first.frames) / elapsedSeconds
  const displayedAverageFps =
    samples.reduce((total, sample) => total + sample.fps, 0) / samples.length

  expect(last.frames).toBeGreaterThan(first.frames)
  expect(measuredAverageFps).toBeGreaterThanOrEqual(MINIMUM_AVERAGE_FPS)
  expect(displayedAverageFps).toBeGreaterThanOrEqual(MINIMUM_AVERAGE_FPS)

  let lastProgressAt = first.observedAt
  let previousFrames = first.frames
  let longestStallMs = 0
  for (const sample of samples.slice(1)) {
    if (sample.frames > previousFrames) lastProgressAt = sample.observedAt
    longestStallMs = Math.max(longestStallMs, sample.observedAt - lastProgressAt)
    previousFrames = sample.frames
  }
  expect(longestStallMs).toBeLessThanOrEqual(MAXIMUM_STALL_MS)

  if (first.heapBytes !== null && last.heapBytes !== null) {
    expect(last.heapBytes - first.heapBytes).toBeLessThanOrEqual(MAXIMUM_HEAP_GROWTH_BYTES)
  }
}

test.describe('browser performance budget', () => {
  test('desktop 1280x720 sustains an interactive frame rate', { tag: CATALOG_TAGS.concat('@ledger:perf/fr-0.3') }, async ({ page }) => {
    await measureSustainedPerformance(page)
  })

  test.describe('touch mobile 390x844', () => {
    test.use({ hasTouch: true, viewport: { width: 390, height: 844 } })

    test('sustains an interactive frame rate', { tag: CATALOG_TAGS.concat('@ledger:perf/fr-0.3') }, async ({ page }) => {
      await measureSustainedPerformance(page)
    })
  })
})

test('every stage of the running game leaves a timing entry, for one frame at a time', {
  tag: ['@ledger:perf/fr-0.2'],
}, async ({ page }) => {
  await startGameSession(page, `stages-${crypto.randomUUID()}`)
  await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')
  const stages = (await page.locator('body').getAttribute('data-stage-order'))!.split(' ')
  expect(stages.length).toBeGreaterThan(1)

  const seen = await page.evaluate(async ({ ids, frames }) => {
    const known = new Set(ids)
    const names = new Set<string>()
    let mostRuns = 0
    let totalMs = 0
    for (let frame = 0; frame < frames; frame += 1) {
      await new Promise((resolve) => { requestAnimationFrame(resolve) })
      const runs = new Map<string, number>()
      for (const { duration, name } of performance.getEntriesByType('measure')) {
        if (!known.has(name)) continue
        names.add(name)
        totalMs += duration
        runs.set(name, (runs.get(name) ?? 0) + 1)
      }
      mostRuns = Math.max(mostRuns, ...runs.values())
    }
    return { names: [...names], mostRuns, totalMs }
  }, { ids: stages, frames: 60 })

  expect(seen.names.sort()).toEqual([...stages].sort())
  expect(seen.totalMs).toBeGreaterThan(0)
  // A frame catches up at most ten ticks; more runs than that means entries outlive their frame.
  expect(seen.mostRuns).toBeLessThanOrEqual(10)
})

test('slow frames lower the graphics by one preset, and the setting turns that off', {
  tag: ['@ledger:perf/fr-1.2', '@ledger:ux/graphics-presets-adaptive'],
}, async ({ page }) => {
  test.setTimeout(120_000)
  const canvas = page.locator('#game-canvas')
  // Software WebGL stays far below the 50 FPS that every preset is held to.
  await chooseGraphics(page, { quality: 'medium', adaptive: true })
  await startGameSession(page, `adaptive-${crypto.randomUUID()}`)
  await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')
  await expect(canvas).toHaveAttribute('data-render-quality', 'low', { timeout: 30_000 })
  const lowered = await callQa<AdaptiveObservation>(page, 'perf.adaptive')
  expect(lowered).toMatchObject({ enabled: true, step: 1, reason: 'downgrade' })
  expect(lowered.lastChangeAtMs).toBeGreaterThan(0)

  await changeGraphics(page, { adaptive: false })
  await expect(canvas).toHaveAttribute('data-render-quality', 'medium')
  await waitForFrames(page, 60, 30_000)
  await expect(canvas).toHaveAttribute('data-render-quality', 'medium')
  expect(await callQa<AdaptiveObservation>(page, 'perf.adaptive')).toEqual({ enabled: false, step: 0, lastChangeAtMs: null, reason: null })
})
