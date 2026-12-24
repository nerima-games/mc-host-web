import { expect, test } from '@playwright/test'

import { startGameSession } from './helpers/session'

/**
 * mc-render asks for `antialias: false`, but a canvas keeps the attributes of
 * its first getContext call. The host creates that context, so the attribute
 * has to be passed there. Otherwise the drawing context uses 4x MSAA.
 */
test('the drawing WebGL context is created without antialiasing', async ({ page }) => {
  await startGameSession(page)
  await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')

  const antialias = await page.evaluate(() => {
    const canvas = document.getElementById('game-canvas')
    if (!(canvas instanceof HTMLCanvasElement)) return 'no-canvas'
    const gl = canvas.getContext('webgl2') ?? canvas.getContext('webgl')
    if (gl === null) return 'no-context'
    return gl.getContextAttributes()?.antialias ?? 'no-attributes'
  })

  expect(antialias).toBe(false)
})
