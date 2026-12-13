import { expect, test } from '@playwright/test'
import { clearDatabase } from '../helpers/database'

type Timing = { shownAt: number | null; firstFrameAt: number | null; interruptions: number }

declare global {
  interface Window { __ux02?: Timing }
}

// docs/ux/50 section 2, UX#2: the loading overlay (S04, `data-mx-ui="loading"`)
// is up within 500 ms of pressing create and does not disappear before the
// first frame. `data-screen="S04"` and `ui.lastScreenTimings` do not exist in
// the host, so the overlay and `data-frames` stand in for them.
test('loading overlay shows within 500 ms and stays until the first frame', { tag: ['@ux:2', '@measured'] }, async ({ page }, testInfo) => {
  await page.addInitScript(() => {
    const timing: Timing = { shownAt: null, firstFrameAt: null, interruptions: 0 }
    window.__ux02 = timing
    let wasVisible = false
    const sample = (): void => {
      const overlay = document.querySelector('[data-mx-ui="loading"]')
      const visible = overlay !== null && !overlay.hasAttribute('hidden')
      if (timing.firstFrameAt === null) {
        if (Number(document.body?.getAttribute('data-frames')) > 0) timing.firstFrameAt = Date.now()
        else {
          if (visible && timing.shownAt === null) timing.shownAt = Date.now()
          if (wasVisible && !visible) timing.interruptions += 1
          wasVisible = visible
        }
      }
      requestAnimationFrame(sample)
    }
    requestAnimationFrame(sample)
  })
  await clearDatabase(page)
  await page.goto('/')
  await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')
  await page.getByRole('button', { name: 'シングルプレイ' }).click()
  await page.getByRole('button', { name: '新しいワールドを作成' }).click()
  const clickedAt = Date.now()
  await page.getByRole('button', { name: '作成', exact: true }).click()
  await page.waitForFunction(() => window.__ux02?.firstFrameAt != null, null, { timeout: 90_000 })
  const timing = await page.evaluate(() => window.__ux02 as Timing)
  const qaCommands = await page.evaluate(() => (window.__NERIMA_GAMES_QA__ as { stateChangingQaCommands: number } | undefined)?.stateChangingQaCommands)
  const shownAfterMs = timing.shownAt === null ? null : timing.shownAt - clickedAt
  testInfo.annotations.push({ type: 'status-value', description: shownAfterMs === null ? '表示なし' : String(shownAfterMs) })
  testInfo.annotations.push({ type: 'status-threshold', description: '500 ms 以内・途切れ 0 回' })
  testInfo.annotations.push({ type: 'status-unit', description: 'ms' })
  testInfo.annotations.push({ type: 'qa-state-changes', description: String(qaCommands) })
  expect(shownAfterMs).not.toBeNull()
  expect(shownAfterMs).toBeLessThanOrEqual(500)
  expect(timing.interruptions).toBe(0)
  expect(qaCommands).toBe(0)
})
