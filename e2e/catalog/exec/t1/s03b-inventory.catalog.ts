import { expect, type Page } from '@playwright/test'

import { observe } from '../../../drivers/observe'
import { test } from '../../cases/measured'
import { openScene } from '../save-fixture'
import { prepareInventoryInput } from './inventory-input'

type Stack = { readonly item: string; readonly count: number } | null
type Snapshot = { readonly inventory: { readonly slots: ReadonlyArray<Stack> } }
const slots = async (page: Page): Promise<ReadonlyArray<Stack>> => (await observe<Snapshot>(page, 'gameplay.snapshot')).inventory.slots

test('F-02 inventory moves, splits and shift-clicks stacks across 36 slots', { tag: ['@catalog:t1/F-02'] }, async ({ page }) => {
  await openScene(page, 'F01', { slots: [{ item: 'oak_planks', count: 8 }] })
  await prepareInventoryInput(page)
  await page.keyboard.press('KeyE')
  const inventory = page.locator('#inventory-root')
  await expect(inventory).toBeVisible()
  const hotbar = inventory.locator('[data-region="hotbar"] [data-slot-index]')
  const main = inventory.locator('[data-region="main"] [data-slot-index]')
  await expect(hotbar).toHaveCount(9)
  await expect(main).toHaveCount(27)
  expect(await slots(page)).toHaveLength(36)
  await hotbar.nth(0).dragTo(main.nth(0))
  await expect.poll(async () => (await slots(page))[9]).toMatchObject({ item: 'oak_planks', count: 8 })
  await main.nth(0).click({ button: 'right' })
  await expect.poll(async () => (await slots(page))[9]).toMatchObject({ item: 'oak_planks', count: 4 })
  await hotbar.nth(1).click({ button: 'right' })
  await main.nth(0).click()
  await expect.poll(async () => (await slots(page))[9]).toMatchObject({ item: 'oak_planks', count: 7 })
  await expect.poll(async () => (await slots(page))[1]).toMatchObject({ item: 'oak_planks', count: 1 })
  await main.nth(0).click({ modifiers: ['Shift'] })
  await expect.poll(async () => (await slots(page))[9]).toBeNull()
  const final = await slots(page)
  expect(final.slice(0, 9).reduce((sum, stack) => sum + (stack?.item === 'oak_planks' ? stack.count : 0), 0)).toBe(8)
})

test('F-02 full stacks keep the 64, 16 and 1 item limits', { tag: ['@catalog:t1/F-02'] }, async ({ page }) => {
  await openScene(page, 'F01', { slots: [
    { item: 'stone', count: 64 }, { item: 'stone' },
    { item: 'ender_pearl', count: 16 }, { item: 'ender_pearl' },
    { item: 'iron_sword' }, { item: 'iron_sword' },
  ] })
  await prepareInventoryInput(page)
  await page.keyboard.press('KeyE')
  const inventory = page.locator('#inventory-root')
  await expect(inventory).toBeVisible()
  const hotbar = inventory.locator('[data-region="hotbar"] [data-slot-index]')
  for (const { destination, item, limit } of [
    { destination: 0, item: 'stone', limit: 64 },
    { destination: 2, item: 'ender_pearl', limit: 16 },
    { destination: 4, item: 'iron_sword', limit: 1 },
  ]) {
    const source = destination + 1
    await hotbar.nth(source).click()
    await expect.poll(async () => (await slots(page))[source]).toBeNull()
    await hotbar.nth(destination).click()
    await expect.poll(async () => (await slots(page))[destination]).toMatchObject({ item, count: limit })
    await expect.poll(async () => (await slots(page))[source]).toBeNull()
    await hotbar.nth(source).click()
    await expect.poll(async () => (await slots(page))[destination]).toMatchObject({ item, count: limit })
    await expect.poll(async () => (await slots(page))[source]).toMatchObject({ item, count: 1 })
  }
})
