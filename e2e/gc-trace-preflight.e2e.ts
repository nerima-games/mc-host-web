import { expect, test } from '@playwright/test'
import { startGameSession } from './helpers/session'
import { collectMajorGc, finishGcTrace, startGcTrace } from './helpers/gc-trace'

test('records a forced major GC on the frame renderer thread', async ({ page }, testInfo) => {
  await startGameSession(page)
  await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')
  await startGcTrace(page)
  await page.waitForTimeout(1500)
  await page.evaluate(() => {
    const retained = Array.from({ length: 200_000 }, (_, index) => ({ index, value: `preflight-${index}` }))
    Object.assign(window, { __s04GcPreflight: retained })
  })
  await page.evaluate(() => performance.mark('s04-control-before'))
  await collectMajorGc()
  await page.evaluate(() => performance.mark('s04-control-after'))
  await page.waitForTimeout(1500)
  const summary = await finishGcTrace(page, testInfo, 'preflight')
  expect(summary.threadVerified).toBe(true)
  expect(summary.windowVerified).toBe(true)
  expect(summary.taskVerified).toBe(true)
  expect(summary.dataLoss).toBe(false)
  expect(summary.maximumBuffer).toBeLessThan(1)
  expect(summary.forcedMajorCount).toBeGreaterThan(0)
  expect(summary.marks).toBeGreaterThanOrEqual(2)
  expect(Math.abs(Number(summary.marks) - Number(summary.frameDelta))).toBeLessThanOrEqual(2)
  expect(summary.renderer).toMatchObject({ width: 1280, height: 720, renderer: expect.any(String) })
})
