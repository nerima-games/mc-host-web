import { expect, test } from '@playwright/test'
import { openFixture } from '../helpers/open-fixture'

// docs/ux/50 section 2, UX#3: with no input at all, five operations are visible
// (docs/ux/20 S05: look, walk, dig, inventory, pause).
test('five controls are visible before any input', { tag: ['@ux:3', '@measured'] }, async ({ page }, testInfo) => {
  await openFixture(page, 'F01')
  const rows = await page.locator('[data-onboarding-control="true"]:visible').count()
  const qaCommands = await page.evaluate(() => (window.__NERIMA_GAMES_QA__ as { stateChangingQaCommands: number } | undefined)?.stateChangingQaCommands)
  testInfo.annotations.push({ type: 'status-value', description: String(rows) })
  testInfo.annotations.push({ type: 'status-threshold', description: '5' })
  testInfo.annotations.push({ type: 'status-unit', description: '行' })
  testInfo.annotations.push({ type: 'qa-state-changes', description: String(qaCommands) })
  expect(rows).toBe(5)
  expect(qaCommands).toBe(0)
})
