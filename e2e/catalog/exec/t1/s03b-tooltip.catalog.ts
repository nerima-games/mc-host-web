import { readFile } from 'node:fs/promises'
import path from 'node:path'

import { expect } from '@playwright/test'

import { approvedBaseline, compareImages, MAX_DIFFERENCE } from '../../../screens/compare'
import { test } from '../../cases/measured'
import { openScene } from '../save-fixture'
import { prepareInventoryInput } from './inventory-input'

test.use({ viewport: { width: 640, height: 360 } })

test('F-08 an item tooltip shows its name, durability and enchantments', { tag: ['@catalog:t1/F-08'] }, async ({ page }) => {
  await openScene(page, 'F01', { slots: [{ item: 'iron_sword', enchantments: { sharpness: 5 } }] })
  await prepareInventoryInput(page)
  await page.keyboard.press('KeyE')
  const inventory = page.locator('#inventory-root')
  await expect(inventory).toBeVisible()
  await inventory.locator('[data-region="hotbar"] [data-slot-index="0"]').hover()
  const tooltip = inventory.locator('[data-mx-ui="slot-tooltip"]:visible')
  await expect(tooltip).toHaveCount(1)
  await expect(tooltip).toContainText('鉄の剣')
  await expect(tooltip).toContainText('耐久度: 100%')
  await expect(tooltip).toContainText('sharpness 5')
  const image = await page.screenshot()
  await test.info().attach('F-08-tooltip.png', { body: image, contentType: 'image/png' })
  const directory = path.join('e2e', 'catalog', 'exec', 't1', 'baselines', 's03b-items')
  const [baseline, approvals] = await Promise.all(['F-08-tooltip.png', 'approvals.json'].map((file) => readFile(path.join(directory, file)).catch(() => undefined)))
  const approval = baseline === undefined || approvals === undefined ? undefined : approvedBaseline(JSON.parse(approvals.toString('utf8')), 'F-08-tooltip', baseline)
  expect(approval, 'F-08-tooltip: no approved baseline').toBeDefined()
  if (approval !== undefined && baseline !== undefined) expect(compareImages(image, baseline).fraction).toBeLessThanOrEqual(MAX_DIFFERENCE)
})
