import { expect, test } from '@playwright/test'
import { startGameSession } from '../helpers/session'

// Untagged: the audit also needs held blocks and non-tool items, which the host does not draw yet.
test('an empty hand draws the first-person arm', async ({ page }) => {
  await startGameSession(page)
  await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')

  await expect(page.locator('#game-canvas')).toHaveAttribute('data-first-person-hand', 'arm')
})
