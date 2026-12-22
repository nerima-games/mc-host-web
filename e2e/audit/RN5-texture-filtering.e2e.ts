import { expect, test } from '@playwright/test'
import { startGameSession } from '../helpers/session'

test('the terrain atlas is mipmapped', { tag: '@audit:RN5/texture-filtering' }, async ({ page }) => {
  await startGameSession(page)
  await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')

  const canvas = page.locator('#game-canvas')
  await expect(canvas).toHaveAttribute('data-atlas-filtering', 'nearest-mipmap-linear')
  await expect(canvas).toHaveAttribute('data-atlas-size', /^\d+x\d+$/u)
})
