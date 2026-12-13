import { expect, test } from '@playwright/test'
import { clearDatabase } from '../helpers/database'

// docs/ux/50 section 2, UX#1: with no saved data the title offers exactly one
// new-world button and no input field.
test('title offers one new-world button and no input', { tag: ['@ux:1', '@measured'] }, async ({ page }, testInfo) => {
  await clearDatabase(page)
  await page.goto('/')
  await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')
  // Count only after the title has rendered and settled, so an empty page cannot satisfy "0 inputs".
  await expect(page.getByRole('button').first()).toBeVisible()
  await page.evaluate(() => new Promise<void>((resolve) => { requestAnimationFrame(() => { requestAnimationFrame(() => { resolve() }) }) }))
  const buttons = await page.getByRole('button', { name: '新しいワールド' }).count()
  const inputs = await page.locator('input:visible, select:visible, textarea:visible').count()
  // No QA command is issued here, and the title route does not install the QA transport.
  const qaCommands = await page.evaluate(() => (window.__NERIMA_GAMES_QA__ as { stateChangingQaCommands?: number } | undefined)?.stateChangingQaCommands ?? 0)
  testInfo.annotations.push({ type: 'status-value', description: String(buttons) })
  testInfo.annotations.push({ type: 'status-threshold', description: '主ボタン 1 個・入力 0 個' })
  testInfo.annotations.push({ type: 'status-unit', description: '個' })
  testInfo.annotations.push({ type: 'qa-state-changes', description: String(qaCommands) })
  expect(buttons).toBe(1)
  expect(inputs).toBe(0)
  expect(qaCommands).toBe(0)
})
