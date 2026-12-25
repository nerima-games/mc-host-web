/** How many of the meshed chunks the camera leaves out of a frame. */
import { expect } from '@playwright/test'

import type { PerfChunks } from '../apps/web/qa-perf'
import { test } from './catalog/cases/measured'
import { callQa } from './helpers/qa'
import { startGameSession } from './helpers/session'

test('the share of chunks outside the view is measured on a drawn frame', {
  tag: ['@ledger:performance/frustum-cull-ratio'],
}, async ({ page }, testInfo) => {
  await startGameSession(page, `culling-${crypto.randomUUID()}`)
  await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')
  // Radius 1 around the player; most of the eight neighbours lie behind or beside the view.
  await expect.poll(async () => (await callQa<PerfChunks>(page, 'perf.chunks'))?.meshed ?? 0).toBeGreaterThanOrEqual(9)
  const chunks = (await callQa<PerfChunks>(page, 'perf.chunks'))!
  expect(chunks.visible).toBeGreaterThan(0)
  expect(chunks.culled).toBeGreaterThan(0)
  expect(chunks.visible + chunks.culled).toBe(chunks.meshed)
  expect(chunks.cullRatio).toBeCloseTo(chunks.culled / chunks.meshed, 10)
  // The ratio is recorded, not judged: the ledger sets no limit for it.
  testInfo.annotations.push({ type: 'status-value', description: (chunks.cullRatio! * 100).toFixed(1) })
  testInfo.annotations.push({ type: 'status-unit', description: '% of chunks culled' })
})
