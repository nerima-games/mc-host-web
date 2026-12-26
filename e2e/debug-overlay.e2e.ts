import { expect } from '@playwright/test'
import { test } from './catalog/cases/measured'
import { observeBoot } from './helpers/boot-observation'
import { startGameSession } from './helpers/session'
import { observeAt, startWorld } from './helpers/world'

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

test('the F3 screen follows the player to another chunk and biome, and closes again', {
  tag: ['@ledger:ux/f3-overlay'],
}, async ({ page }) => {
  await observeBoot(page)
  await startWorld(page, `f3-${crypto.randomUUID()}`)
  const overlay = page.locator('[data-mx-ui="debug-overlay"]')
  await expect(overlay).toBeHidden()
  await page.locator('#game-canvas').focus()
  await page.keyboard.press('F3')
  await expect(overlay).toBeVisible()

  const biomes = new Set<string>()
  for (const { x, z } of [{ x: -248, z: -120 }, { x: 264, z: -56 }]) {
    const biome = (await observeAt(page, x, z)).find((column) => column.x === x && column.z === z)?.biome
    expect(biome, `the biome of the loaded column at ${x},${z}`).toBeDefined()
    biomes.add(biome!)
    await expect(overlay).toContainText(new RegExp(`(?:Biome|バイオーム): ${biome!}\n`))
    await expect(overlay).toContainText(new RegExp(`(?:Chunk|チャンク): ${Math.floor(x / 16)}, ${Math.floor(z / 16)}\n`))
    await expect(overlay).toContainText(new RegExp(`(?:Coordinates|座標): ${x + 0.5}, [-.\\d]+, ${z + 0.5}\n`))
  }
  expect(biomes.size, 'the two places have different biomes').toBe(2)
  await expect(page.locator('#game-canvas')).toHaveAttribute('data-render-quality', 'low')
  await expect(overlay).toContainText(/(?:Quality|画質): (?:Low|低)/)

  await page.keyboard.press('F3')
  await expect(overlay).toBeHidden()
})
