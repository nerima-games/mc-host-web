import { expect, test } from '@playwright/test'
import { callQa } from './helpers/qa'
import { clearDatabase } from './helpers/database'
import { autoStartSessions } from './helpers/session'

test('starts a new default-seed world with the bonus chest beside the land spawn', async ({ page }) => {
  const errors: Array<string> = []
  page.on('pageerror', (error) => errors.push(error.message))
  await clearDatabase(page)
  await autoStartSessions(page)
  await page.goto('/?session=bonus-chest-e2e&create=1&name=Bonus&mode=survival&bonusChest=true')
  await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')
  const snapshot = await callQa<{ containerStorage: { containers: ReadonlyArray<{ id: string; kind: string }> } }>(page, 'gameplay.snapshot')
  expect(snapshot.containerStorage.containers.map(({ id, kind }) => ({ id, kind })))
    .toEqual([{ id: 'overworld:80,64,32', kind: 'chest' }])
  expect(errors).toEqual([])
})
