import { expect, test } from '@playwright/test'
import { openFixture } from '../helpers/open-fixture'

// docs/ux/50 section 2, UX#3: with no input at all, five operations are visible
// (docs/ux/20 S05: look, walk, dig, inventory, pause).
test('five controls are visible before any input', { tag: ['@ux:3', '@measured'] }, async ({ page }, testInfo) => {
  await openFixture(page, 'F01')
  const guide = page.locator('#session-onboarding [data-mx-ui="S05"]:visible')
  const rows = await guide.locator('[role="checkbox"]:visible').count()
  const qaCommands = await page.evaluate(() => (window.__NERIMA_GAMES_QA__ as { stateChangingQaCommands: number } | undefined)?.stateChangingQaCommands)
  testInfo.annotations.push({ type: 'status-value', description: String(rows) })
  testInfo.annotations.push({ type: 'status-threshold', description: '5' })
  testInfo.annotations.push({ type: 'status-unit', description: '行' })
  testInfo.annotations.push({ type: 'qa-state-changes', description: String(qaCommands) })
  await expect(guide).toHaveCount(1)
  expect(rows).toBe(5)
  for (const action of ['look', 'move', 'mine', 'inventory', 'pause']) {
    const row = guide.getByTestId(`row-S05-${action}`)
    await expect(row).toBeVisible()
    await expect(row.locator('strong')).not.toBeEmpty()
    await expect(row.locator('strong + span')).not.toBeEmpty()
    await expect(row.locator('kbd')).not.toBeEmpty()
    const bounds = await row.boundingBox()
    expect(bounds).not.toBeNull()
    expect(bounds!.x).toBeGreaterThanOrEqual(0)
    expect(bounds!.y).toBeGreaterThanOrEqual(0)
    expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(page.viewportSize()!.width)
    expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(page.viewportSize()!.height)
  }
  await expect(page.locator('#session-onboarding [data-mx-ui="onboarding"]:visible')).toHaveCount(0)
  expect(qaCommands).toBe(0)
})
