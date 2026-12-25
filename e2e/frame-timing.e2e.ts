/** The timings one frame leaves behind, and the graphics that follow them. */
import { expect } from '@playwright/test'

import type { AdaptiveObservation } from '../apps/web/entrypoints/host-graphics-quality'
import { test } from './catalog/cases/measured'
import { changeGraphics, chooseGraphics, waitForFrames } from './helpers/graphics'
import { callQa } from './helpers/qa'
import { startGameSession } from './helpers/session'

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
