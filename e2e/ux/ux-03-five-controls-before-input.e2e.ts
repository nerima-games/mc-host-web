import { expect, test } from '@playwright/test'
import { openFixture } from '../helpers/open-fixture'
import { startWorld as startCreativeWorld } from '../helpers/world'
import { startGameSession } from '../helpers/session'

// docs/ux/50 section 2, UX#3: with no input at all, five operations are visible
// (docs/ux/20 S05: look, walk, dig, inventory, pause).
test('five controls are visible before any input', { tag: ['@ux:3', '@measured'] }, async ({ page }, testInfo) => {
  await openFixture(page, 'F01')
  await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')
  const guide = page.locator('#session-onboarding [data-mx-ui="S05"]:visible')
  const rows = await guide.locator('[role="checkbox"]:visible').count()
  await testInfo.attach('before-input', { body: await page.screenshot(), contentType: 'image/png' })
  const qaCommands = await page.evaluate(() => (window.__NERIMA_GAMES_QA__ as { stateChangingQaCommands: number } | undefined)?.stateChangingQaCommands)
  testInfo.annotations.push({ type: 'status-value', description: String(rows) })
  testInfo.annotations.push({ type: 'status-threshold', description: '5' })
  testInfo.annotations.push({ type: 'status-unit', description: '行' })
  testInfo.annotations.push({ type: 'qa-state-changes', description: String(qaCommands) })
  await expect(guide).toHaveCount(1)
  expect(rows).toBe(5)
  for (const [action, name, how] of [
    ['look', '見回す', /マウスを動かす/u],
    ['move', '歩く', /移動.*ジャンプ/u],
    ['mine', '掘る・叩く', /左ボタンを押し続ける/u],
    ['inventory', '持ち物とクラフト', /インベントリを開く/u],
    ['pause', '一時停止・設定', /メニューを開く/u],
  ] as const) {
    const row = guide.getByTestId(`row-S05-${action}`)
    await expect(row).toBeVisible()
    await expect(row.locator('strong')).toHaveText(name)
    await expect(row.locator('strong + span')).toHaveText(how)
    await expect(row.locator('kbd')).not.toBeEmpty()
    const bounds = await row.boundingBox()
    expect(bounds).not.toBeNull()
    expect(bounds!.x).toBeGreaterThanOrEqual(0)
    expect(bounds!.y).toBeGreaterThanOrEqual(0)
    expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(page.viewportSize()!.width)
    expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(page.viewportSize()!.height)
  }
  for (const key of ['W', 'A', 'S', 'D']) await expect(guide.getByTestId('row-S05-move').locator('kbd')).toContainText(key)
  await expect(guide.getByTestId('row-S05-inventory').locator('kbd')).toHaveText('E')
  await expect(guide.getByTestId('row-S05-pause').locator('kbd')).toContainText('Esc')
  await expect(page.locator('#session-onboarding [data-mx-ui="onboarding"]:visible')).toHaveCount(0)
  expect(qaCommands).toBe(0)
})

test('a real start click also shows the five guide actions', async ({ page }) => {
  await page.goto('/?session=guide-click&create=1&name=guide-click&mode=survival')
  const start = page.getByTestId('btn-S04-start')
  await expect(start).toBeVisible({ timeout: 30_000 })
  await start.click()
  await expect(page.locator('[data-screen="S04"]')).toHaveCount(0)
  const guide = page.locator('#session-onboarding [data-mx-ui="S05"]:visible')
  await expect(guide).toHaveCount(1)
  await expect(guide.locator('[role="checkbox"]:visible')).toHaveCount(5)
})

test('the old guide dismissal does not complete the creative first steps', async ({ page }) => {
  await page.addInitScript(() => { localStorage.setItem('tsumiki-lands:quick-controls-dismissed', 'true') })
  await startCreativeWorld(page, 'guide-creative')
  await expect(page.locator('[data-mx-ui="S05"]:visible [role="checkbox"]')).toHaveCount(5)
})

test('the guide reflects a changed movement binding', async ({ page }) => {
  await startGameSession(page, 'guide-bindings')
  await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')
  const keys = page.getByTestId('row-S05-move').locator('kbd')
  await expect(keys).toContainText('W')
  await page.keyboard.press('Escape')
  await page.getByTestId('options-button').click()
  await page.locator('[data-binding-action="moveForward"]').click()
  await page.keyboard.press('KeyP')
  await expect(page.locator('[data-binding-action="moveForward"]')).toHaveText('KeyP')
  await expect(keys).toContainText('P')
  await expect(page.locator('body')).toHaveAttribute('data-player-settings-persistence', 'saved')
  await page.locator('[data-settings-close]').click()
  await page.getByTestId('resume-button').click()
  await expect(keys).toBeVisible()
  await expect(keys).toContainText('P')
})
