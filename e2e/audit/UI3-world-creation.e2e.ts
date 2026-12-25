import { expect, test } from '@playwright/test'

import { callQa } from '../helpers/qa'
import { autoStartSessions } from '../helpers/session'
import { openWorldList, worldRow } from '../helpers/title'

const NAME = '監査のワールド'
const SEED = '-1234567'

test('a world is created with a seed, difficulty and type, and deleted by its name', { tag: '@audit:UI3/world-creation' }, async ({ page }, testInfo) => {
  await autoStartSessions(page)
  await page.goto('/')
  await page.getByTestId('btn-S01-primary').click()
  const form = page.locator('[data-screen="S02"]')
  await form.getByTestId('input-S02-name').fill(NAME)
  const hard = form.getByRole('radio', { name: 'ハード', exact: true })
  await hard.click()
  await expect(hard).toHaveAttribute('aria-checked', 'true')
  await form.locator('details > summary').click()
  await form.getByTestId('input-S02-seed').fill(SEED)
  await expect(form.getByRole('radio', { name: '標準', exact: true })).toHaveAttribute('aria-checked', 'true')
  // mc-worldgen generates no flat world.
  await expect(form.getByRole('radio', { name: '平坦', exact: true })).toBeDisabled()
  await form.getByTestId('btn-S02-create').click()

  await page.waitForURL(/\?session=/u)
  await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')
  await expect(page.locator('#game-canvas')).toHaveAttribute('data-world-seed', SEED)
  expect(await callQa<{ readonly difficulty: string }>(page, 'gameplay.snapshot')).toMatchObject({ difficulty: 'hard' })
  const changes = await page.evaluate(() => (window.__NERIMA_GAMES_QA__ as { stateChangingQaCommands: number } | undefined)?.stateChangingQaCommands)
  expect(changes).toBe(0)

  await page.keyboard.press('Escape')
  await page.getByTestId('save-quit-button').click()
  await openWorldList(page)
  const row = worldRow(page, NAME)
  await expect(row).toContainText('ハード')
  await row.getByRole('button', { name: '削除する', exact: true }).click()
  const confirm = page.getByTestId('btn-S03-confirm-delete')
  await expect(confirm).toBeDisabled()
  await page.getByTestId('input-S03-confirm-name').fill(NAME)
  await confirm.click()
  await expect(row).toHaveCount(0)

  await page.reload()
  await expect(page.locator('[data-screen="S01"]')).toHaveAttribute('data-screen-state', 'firstRun')
  testInfo.annotations.push({ type: 'qa-state-changes', description: String(changes) })
})
