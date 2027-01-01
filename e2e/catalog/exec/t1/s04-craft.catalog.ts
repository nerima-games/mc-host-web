import { expect, type Page } from '@playwright/test'

import { ensurePointerLock, lookAtPoint } from '../../../drivers/navigate'
import { observe } from '../../../drivers/observe'
import { test } from '../../cases/measured'
import { openScene } from '../save-fixture'
import { waitForWorld } from '../sky-scene'
import { prepareInventoryInput } from './inventory-input'

const inventoryCount = async (page: Page, item: string): Promise<number> => {
  const snapshot = await observe<{ readonly inventory: { readonly slots: ReadonlyArray<{ readonly item: string; readonly count: number } | null> } }>(page, 'gameplay.snapshot')
  return snapshot.inventory.slots.reduce((sum, slot) => sum + (slot?.item === item ? slot.count : 0), 0)
}

test('G-01 four planks make a crafting table in the inventory grid', { tag: ['@catalog:t1/G-01'] }, async ({ page }) => {
  await openScene(page, 'F01', { slots: [{ item: 'oak_planks', count: 4 }] })
  await prepareInventoryInput(page)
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
  await expect.poll(() => inventoryCount(page, 'crafting_table')).toBe(1)
})

test('G-05 shift clicking the output crafts every available recipe', { tag: ['@catalog:t1/G-05'] }, async ({ page }) => {
  await openScene(page, 'F01', { slots: [{ item: 'oak_log', count: 3 }] })
  await waitForWorld(page)
  await ensurePointerLock(page)
  await page.keyboard.press('KeyE')
  const inventory = page.locator('#inventory-root')
  await expect(inventory).toBeVisible()
  await inventory.locator('[data-region="hotbar"] [data-slot-index="0"]').click()
  await inventory.locator('[data-region="crafting-grid"] [data-slot-index="0"]').click()
  await expect(inventory.locator('[data-region="crafting-grid"] [data-slot-index="0"]')).toHaveAttribute('aria-label', /: オークの原木、3 個$/)
  const output = inventory.locator('[data-mx-ui="crafting-output"]')
  await expect(output).toHaveAttribute('aria-label', /: オークの板材、4 個$/)
  await output.click({ modifiers: ['Shift'] })
  await expect.poll(async () => {
    const snapshot = await observe<{ readonly inventory: { readonly slots: ReadonlyArray<{ readonly item: string; readonly count: number } | null> } }>(page, 'gameplay.snapshot')
    return snapshot.inventory.slots.reduce((sum, slot) => sum + (slot?.item === 'oak_planks' ? slot.count : 0), 0)
  }).toBe(12)
  await expect(inventory.locator('[data-region="crafting-grid"] [data-slot-index="0"]')).toHaveAttribute('aria-label', /空き/)
})

test('G-04 the recipe book marks available recipes and fills the grid', { tag: ['@catalog:t1/G-04'] }, async ({ page }) => {
  await openScene(page, 'F01', { slots: [{ item: 'oak_log' }] })
  await prepareInventoryInput(page)
  await page.keyboard.press('KeyE')
  const screen = page.locator('[data-screen="S08"]')
  await expect(screen).toBeVisible()
  const entries = (state: 'craftable' | 'uncraftable', output: RegExp) =>
    screen.locator(`[data-mx-ui="recipe-book-${state}"] [data-mx-ui="recipe-book-entry"]:visible`)
      .filter({ has: page.locator('[data-mx-ui="recipe-book-output"]', { hasText: output }) })
  const planks = entries('craftable', /^オークの板材 ×/)
  await expect(planks).not.toHaveCount(0)
  await expect(planks.first()).not.toHaveCSS('border-top-style', 'dashed')
  await expect(entries('uncraftable', /^オークの板材 ×/)).toHaveCount(0)
  const unavailable = entries('uncraftable', /^ダイヤモンドのつるはし ×/)
  await expect(unavailable).toHaveCount(1)
  await expect(unavailable).toHaveCSS('border-top-style', 'dashed')
  await expect(entries('craftable', /^ダイヤモンドのつるはし ×/)).toHaveCount(0)
  await planks.first().locator('[data-mx-ui="recipe-book-place"][data-grid-width="2"]').click()
  await expect(screen.locator('[data-region="crafting-grid"] [data-mx-ui="slot"][aria-label$=": オークの原木、1 個"]')).toHaveCount(1)
  await expect(screen.locator('[data-mx-ui="crafting-output"]')).toHaveAttribute('aria-label', /: オークの板材、4 個$/)
})

test('G-02 a crafting table makes a wooden pickaxe in its 3x3 grid', { tag: ['@catalog:t1/G-02'] }, async ({ page }) => {
  const floor = Array.from({ length: 15 }, (_, x) => Array.from({ length: 15 }, (_, z) => ({
    dimension: 'overworld' as const, at: { x: x + 1, y: 199, z: z + 1 }, block: 'stone' as const,
  }))).flat()
  await openScene(page, 'F01', {
    slots: [{ item: 'oak_planks', count: 3 }, { item: 'stick', count: 2 }],
    blocks: [...floor, { dimension: 'overworld', at: { x: 8, y: 200, z: 6 }, block: 'crafting_table' }],
    state: { player: { feetPosition: { x: 8.5, y: 200, z: 8.5 }, yawRadians: 0, pitchRadians: 0 } },
  })
  await waitForWorld(page)
  await expect(page.locator('#game-canvas')).toHaveAttribute('data-player-grounded', 'true')
  await ensurePointerLock(page)
  await lookAtPoint(page, { x: 8.5, y: 200.5, z: 6.5 })
  await page.mouse.down({ button: 'right' })
  await page.mouse.up({ button: 'right' })
  const inventory = page.locator('#inventory-root')
  await expect(inventory).toHaveAttribute('aria-label', 'Crafting Table')
  const cells = inventory.locator('[data-region="crafting-grid"] [data-mx-ui="slot"]')
  await expect(cells).toHaveCount(9)
  await inventory.locator('[data-region="hotbar"] [data-slot-index="0"]').click()
  for (const index of [0, 1, 2]) await cells.nth(index).click({ button: 'right' })
  await inventory.locator('[data-region="hotbar"] [data-slot-index="1"]').click()
  for (const index of [4, 7]) await cells.nth(index).click({ button: 'right' })
  const output = inventory.locator('[data-mx-ui="crafting-output"]')
  await expect(output).toHaveAttribute('aria-label', /: 木のつるはし、1 個$/)
  await output.click()
  await expect(inventory.locator('[data-mx-ui="inventory-status"]')).toContainText('Crafted 1 木のつるはし')
  await expect.poll(() => inventoryCount(page, 'wooden_pickaxe')).toBe(1)
})
