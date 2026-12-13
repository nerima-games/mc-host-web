import { expect, test } from '@playwright/test'
import { lockPointer } from '../drivers/input'
import { openFixture } from '../helpers/open-fixture'

// docs/ux/50 section 2, UX#12: a failed save is shown in Japanese within 10 s.
// The failure is made in the browser, so no QA command is involved.
test('save failure is shown in Japanese within 10 seconds', { tag: ['@ux:12', '@measured'] }, async ({ page }, testInfo) => {
  await openFixture(page, 'F03')
  await lockPointer(page)
  await page.evaluate(() => {
    const refuse = (): never => { throw new DOMException('quota exceeded', 'QuotaExceededError') }
    IDBObjectStore.prototype.put = refuse
    IDBObjectStore.prototype.add = refuse
  })
  const brokenAt = Date.now()
  await page.keyboard.down('KeyW')
  let shownAfterMs: number | null = null
  let message = ''
  while (shownAfterMs === null && Date.now() - brokenAt < 20_000) {
    const state = await page.evaluate(() => {
      const indicator = document.querySelector<HTMLElement>('[data-mx-ui="save-indicator"]')
      const failed = indicator !== null && !indicator.hasAttribute('hidden') && indicator.getAttribute('data-save-state') === 'failed'
      return { failed, text: failed ? indicator.innerText : '' }
    })
    if (state.failed) {
      shownAfterMs = Date.now() - brokenAt
      message = state.text
    } else await page.waitForTimeout(100)
  }
  await page.keyboard.up('KeyW')
  const qaCommands = await page.evaluate(() => (window.__NERIMA_GAMES_QA__ as { stateChangingQaCommands: number } | undefined)?.stateChangingQaCommands)
  testInfo.annotations.push({ type: 'status-value', description: shownAfterMs === null ? '表示なし' : String(shownAfterMs / 1000) })
  testInfo.annotations.push({ type: 'status-threshold', description: '10' })
  testInfo.annotations.push({ type: 'status-unit', description: '秒' })
  testInfo.annotations.push({ type: 'qa-state-changes', description: String(qaCommands) })
  expect(shownAfterMs).not.toBeNull()
  expect(shownAfterMs).toBeLessThanOrEqual(10_000)
  expect(message).toMatch(/[ぁ-んァ-ン]/)
  expect(qaCommands).toBe(0)
})
