import { expect, test } from '@playwright/test'
import { callQa } from './helpers/qa'
import { clearDatabase } from './helpers/database'
import { autoStartSessions } from './helpers/session'

test('starts a new default-seed world with bonus chest enabled and no eligible site', async ({ page }) => {
  const errors: Array<string> = []
  page.on('pageerror', (error) => errors.push(error.message))
  await clearDatabase(page)
  await autoStartSessions(page)
  await page.goto('/?session=bonus-chest-e2e&create=1&name=Bonus&mode=survival&bonusChest=true')
  await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')
  const snapshot = await callQa<{ containerStorage: { containers: ReadonlyArray<unknown> } }>(page, 'gameplay.snapshot')
  expect(snapshot.containerStorage.containers).toEqual([])
  expect(errors).toEqual([])
})
