import { expect, test } from '@playwright/test'
import { startGameSession } from '../helpers/session'
import { recordStateChanges, stateChangesOf } from '../helpers/world'

test('the chunk shader time uniform advances between two frames', { tag: '@audit:RN2/animated-textures' }, async ({ page }, testInfo) => {
  await startGameSession(page)
  await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')

  const canvas = page.locator('#game-canvas')
  await expect(canvas).toHaveAttribute('data-texture-animation-secs', /^\d/u)
  const first = Number(await canvas.getAttribute('data-texture-animation-secs'))
  await expect.poll(async () => Number(await canvas.getAttribute('data-texture-animation-secs')))
    .toBeGreaterThan(first)

  recordStateChanges(testInfo, await stateChangesOf(page))
})
