import { expect, test } from '@playwright/test'
import { startGameSession } from './helpers/session'

test('shows live debug information after F3', async ({ page }) => {
  await startGameSession(page)
  await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')
  await page.locator('#game-canvas').focus()
  await page.keyboard.press('F3')
  const overlay = page.locator('[data-mx-ui="debug-overlay"]')
  await expect(overlay).toBeVisible()
  await expect(overlay).toContainText('FPS')
  // Visibility alone holds for text laid out below the screen.
  await expect(overlay.getByText('FPS').first()).toBeInViewport()
})
