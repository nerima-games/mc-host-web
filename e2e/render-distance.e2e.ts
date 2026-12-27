import { expect, type Page } from '@playwright/test'

import { test } from './catalog/cases/measured'
import { startGameSession } from './helpers/session'
import { titleSettingsButton } from './helpers/title'

test.use({ trace: 'retain-on-failure' })

const boot = async (page: Page, sessionId: string, timeout?: number, difficulty?: 'peaceful'): Promise<void> => {
  await startGameSession(page, sessionId, difficulty)
  await expect(page.locator('body')).toHaveAttribute(
    'data-mc-compose-boot',
    'running',
    timeout === undefined ? undefined : { timeout },
  )
}

test.describe('render distance', () => {
  for (const { distance, columns } of [{ distance: 5, columns: 121 }, { distance: 8, columns: 289 }]) {
    test(`render distance ${String(distance)} meshes ${String(columns)} columns and keeps drawing`, {
      tag: [`@ledger:performance/fps-rd${String(distance)}`],
    }, async ({ page }, testInfo) => {
      test.setTimeout(180_000)
      await page.goto('/')
      await titleSettingsButton(page).click()
      await page.locator('[data-render-distance]').fill(String(distance))
      await expect(page.locator('body')).toHaveAttribute('data-player-settings-persistence', 'saved')
      // The first frame waits for every column of the radius to be meshed.
      await boot(page, `ledger-rd${String(distance)}`, 120_000)

      const canvas = page.locator('#game-canvas')
      await expect(canvas).toHaveAttribute('data-stream-radius', String(distance))
      await expect(canvas).toHaveAttribute('data-chunks-meshed', String(columns), { timeout: 120_000 })

      // Frame rate is recorded, not judged: DoD-5 owns the threshold and measures it on a GPU.
      const sample = await page.evaluate(() => new Promise<{
        frames: number
        millis: number
        before: string | null
        after: string | null
        startedAt: number
        endedAt: number
        frameObservations: Array<{ observedAt: number; previous: string | null; current: string | null }>
        stages: Array<{ name: string; startTime: number; duration: number }>
      }>((resolve) => {
        const before = document.body.getAttribute('data-frames')
        const framesBefore = Number(before)
        const frameObservations: Array<{ observedAt: number; previous: string | null; current: string | null }> = []
        const stages: Array<{ name: string; startTime: number; duration: number }> = []
        const frameObserver = new MutationObserver((records) => {
          const observedAt = performance.now()
          for (const record of records) {
            frameObservations.push({ observedAt, previous: record.oldValue, current: document.body.getAttribute('data-frames') })
          }
        })
        frameObserver.observe(document.body, { attributes: true, attributeFilter: ['data-frames'], attributeOldValue: true })
        const stageObserver = new PerformanceObserver((list) => {
          for (const entry of list.getEntries()) stages.push({ name: entry.name, startTime: entry.startTime, duration: entry.duration })
        })
        stageObserver.observe({ entryTypes: ['measure'] })
        const startedAt = performance.now()
        setTimeout(() => {
          const after = document.body.getAttribute('data-frames')
          const endedAt = performance.now()
          for (const record of frameObserver.takeRecords()) {
            frameObservations.push({ observedAt: endedAt, previous: record.oldValue, current: after })
          }
          for (const entry of stageObserver.takeRecords()) stages.push({ name: entry.name, startTime: entry.startTime, duration: entry.duration })
          frameObserver.disconnect()
          stageObserver.disconnect()
          resolve({ frames: Number(after) - framesBefore, millis: endedAt - startedAt, before, after, startedAt, endedAt, frameObservations, stages })
        }, 3_000)
      }))
      await testInfo.attach('frame-observation.json', { body: JSON.stringify(sample), contentType: 'application/json' })
      expect(sample.frames).toBeGreaterThan(0)
      testInfo.annotations.push({ type: 'status-value', description: (sample.frames * 1000 / sample.millis).toFixed(1) })
      testInfo.annotations.push({ type: 'status-unit', description: 'fps (SwiftShader)' })
    })
  }
})
