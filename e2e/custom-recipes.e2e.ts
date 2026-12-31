import { expect, type Locator, type Page } from '@playwright/test'
import { test } from './catalog/cases/measured'

import { callQa } from './helpers/qa'
import { startGameSession } from './helpers/session'
import { titleSettingsButton } from './helpers/title'

const STONE_TO_DIAMOND = {
  id: 'demo:stone_to_diamond',
  value: { type: 'minecraft:crafting_shapeless', ingredients: ['minecraft:stone', 'minecraft:stone'], result: { id: 'minecraft:diamond' } },
}
const packOf = (entries: ReadonlyArray<unknown>): unknown => ({ pack: 'demo:gems', format: 107.1, priority: 0, entries })

const packStatus = (page: Page): Locator => page.locator('[data-recipe-pack-status]')
const packError = (page: Page): Locator => page.locator('[data-recipe-pack-error]')
const removeButton = (page: Page): Locator => page.locator('[data-recipe-pack-remove]')

const openTitleSettings = async (page: Page): Promise<void> => {
  await page.goto('/')
  await titleSettingsButton(page).click()
  await expect(page.getByTestId('settings-root')).toBeVisible()
}

const choosePack = async (page: Page, name: string, document: unknown): Promise<void> => {
  const chooser = page.waitForEvent('filechooser')
  await page.locator('[data-recipe-pack-choose]').click()
  await (await chooser).setFiles({ name, mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(document)) })
}

const openInventoryWithTwoStones = async (page: Page, sessionId: string): Promise<Locator> => {
  await startGameSession(page, sessionId)
  await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')
  await callQa(page, 'gameplay.seedCreativeBreakEncounter')
  await page.keyboard.press('KeyE')
  const inventory = page.locator('#inventory-root')
  await expect(inventory).toBeVisible()
  return inventory
}

const craftable = (inventory: Locator, recipeId: string): Locator =>
  inventory.locator(`[data-mx-ui="recipe-book-craftable"] [data-recipe-id="${recipeId}"]:visible`)

test('a recipe pack chosen on this device can be crafted and is in the recipe book', { tag: '@ledger:gap/modding' }, async ({ page }) => {
  await openTitleSettings(page)
  await expect(packStatus(page)).toHaveText('No recipe pack is installed.')
  await choosePack(page, 'gems.json', packOf([STONE_TO_DIAMOND]))
  await expect(packStatus(page)).toContainText('demo:gems is installed (1 recipe).')
  await expect(packError(page)).toBeEmpty()

  const inventory = await openInventoryWithTwoStones(page, 'custom-recipes')
  await expect(craftable(inventory, STONE_TO_DIAMOND.id)).toHaveCount(1)

  const stones = inventory.locator('[data-region="hotbar"] [data-slot-index="0"]')
  const cells = inventory.locator('[data-region="crafting-grid"] [data-mx-ui="slot"]')
  const output = inventory.locator('[data-mx-ui="crafting-output"]')
  await expect(stones).toHaveAttribute('aria-label', /: 石、2 個$/)
  await stones.click()
  for (const cellIndex of [0, 1]) await cells.nth(cellIndex).click({ button: 'right' })
  await expect(output).toHaveAttribute('aria-label', /: ダイヤモンド、1 個$/)
  await output.click()
  await expect(stones).toHaveAttribute('aria-label', /: ダイヤモンド、1 個$/)
})

test('a refused file says why and leaves the installed pack, which can be removed', async ({ page }) => {
  await openTitleSettings(page)
  await choosePack(page, 'gems.json', packOf([STONE_TO_DIAMOND]))
  await expect(packStatus(page)).toContainText('demo:gems is installed')

  await choosePack(page, 'broken.json', packOf([STONE_TO_DIAMOND, STONE_TO_DIAMOND]))
  await expect(packError(page)).toHaveText(/^broken\.json was not installed\. .*demo:stone_to_diamond/)
  await expect(packStatus(page)).toContainText('demo:gems is installed')
  await page.locator('[data-settings-close]').click()
  await titleSettingsButton(page).click()
  await expect(packError(page)).toBeEmpty()

  await page.reload()
  await titleSettingsButton(page).click()
  await expect(packStatus(page)).toContainText('demo:gems is installed')
  await removeButton(page).click()
  await expect(packStatus(page)).toHaveText('No recipe pack is installed.')
  await expect(removeButton(page)).toHaveCount(0)
  await expect(page.locator('[data-recipe-pack-choose]')).toBeFocused()

  const inventory = await openInventoryWithTwoStones(page, 'no-custom-recipes')
  await expect(craftable(inventory, 'minecraft:stone-button')).toHaveCount(1)
  await expect(craftable(inventory, STONE_TO_DIAMOND.id)).toHaveCount(0)
})
