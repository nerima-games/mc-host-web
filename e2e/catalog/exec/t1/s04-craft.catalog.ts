import { expect } from '@playwright/test'

import { test } from '../../cases/measured'
import { openScene } from '../save-fixture'

test('G-01 four planks make a crafting table in the inventory grid', { tag: ['@catalog:t1/G-01'] }, async ({ page }) => {
  await openScene(page, 'F01', { slots: [{ item: 'oak_planks', count: 4 }] })
  await page.keyboard.press('KeyE')
  const inventory = page.locator('#inventory-root')
  await expect(inventory).toBeVisible()
  const source = inventory.locator('[data-region="hotbar"] [data-slot-index="0"]')
  const cells = inventory.locator('[data-region="crafting-grid"] [data-mx-ui="slot"]')
  await expect(cells).toHaveCount(4)
  await source.click()
  for (let index = 0; index < 4; index += 1) await cells.nth(index).click({ button: 'right' })
  const output = inventory.locator('[data-mx-ui="crafting-output"]')
  await expect(output).toHaveAttribute('aria-label', /: 工作台、1 個$/)
  await output.click()
  await expect(inventory.locator('[data-mx-ui="inventory-status"]')).toContainText('Crafted 1 工作台')
})
