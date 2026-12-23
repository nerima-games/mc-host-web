import { expect, test } from '@playwright/test'
import { startGameSession } from '../helpers/session'
import { recordStateChanges, stateChangesOf } from '../helpers/world'

test('the terrain atlas is mipmapped', { tag: '@audit:RN5/texture-filtering' }, async ({ page }, testInfo) => {
  await startGameSession(page)
  await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')

  const canvas = page.locator('#game-canvas')
  await expect(canvas).toHaveAttribute('data-atlas-filtering', 'nearest-mipmap-linear')
  await expect(canvas).toHaveAttribute('data-atlas-size', /^\d+x\d+$/u)

  recordStateChanges(testInfo, await stateChangesOf(page))
})
