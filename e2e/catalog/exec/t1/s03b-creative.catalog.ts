import { expect } from '@playwright/test'

import { observe } from '../../../drivers/observe'
import { test } from '../../cases/measured'
import { openScene } from '../save-fixture'
import { prepareInventoryInput } from './inventory-input'

type Snapshot = {
  readonly inventory: { readonly slots: ReadonlyArray<{ readonly item: string; readonly count: number } | null> }
}

test('F-09 creative inventory lists and searches items', { tag: ['@catalog:t1/F-09'] }, async ({ page }) => {
  await openScene(page, 'F01', { mode: 'creative', slots: [] })
  await prepareInventoryInput(page)
  await page.keyboard.press('KeyE')
  const screen = page.locator('[data-screen="S27"]')
  await expect(screen).toBeVisible()
  const items = screen.locator('[data-mx-ui="creative-item"]:visible')
  expect(await items.count()).toBeGreaterThan(1)
  const search = screen.locator('[data-mx-ui="creative-search"]')
  await search.click()
  await page.keyboard.type('Diamond Pickaxe')
  await expect(items).toHaveCount(1)
  await items.first().click()
  await expect.poll(async () => {
    const snapshot = await observe<Snapshot>(page, 'gameplay.snapshot')
    return snapshot.inventory.slots.reduce((sum, item) => sum + (item?.item === 'diamond_pickaxe' ? item.count : 0), 0)
  }).toBe(1)
  await expect(search).toHaveValue('Diamond Pickaxe')
  await expect(items).toHaveCount(1)
})
