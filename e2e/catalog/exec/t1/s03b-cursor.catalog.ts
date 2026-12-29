import { expect } from '@playwright/test'

import { observe } from '../../../drivers/observe'
import { test } from '../../cases/measured'
import { openScene } from '../save-fixture'
import { prepareInventoryInput } from './inventory-input'

type Snapshot = {
  readonly inventory: { readonly slots: ReadonlyArray<{ readonly item: string; readonly count: number } | null> }
}

for (const key of ['KeyE', 'Escape'] as const) {
  test(`F-03 ${key} returns a held stack when inventory closes`, { tag: ['@catalog:t1/F-03'] }, async ({ page }) => {
    await openScene(page, 'F01', { slots: [{ item: 'oak_log', count: 3 }] })
    await prepareInventoryInput(page)
    await page.keyboard.press('KeyE')
    const inventory = page.locator('#inventory-root')
    await expect(inventory).toBeVisible()
    const slot = inventory.locator('[data-region="hotbar"] [data-slot-index="0"]')
    await expect(slot).toHaveAttribute('aria-label', /: オークの原木、3 個$/)
    await slot.click()
    await expect(slot).toHaveAttribute('aria-label', /空き/)
    await page.keyboard.press(key)
    await expect(inventory).toBeHidden()
    await expect.poll(async () => {
      const snapshot = await observe<Snapshot>(page, 'gameplay.snapshot')
      return snapshot.inventory.slots.reduce((sum, item) => sum + (item?.item === 'oak_log' ? item.count : 0), 0)
    }).toBe(3)
  })
}
