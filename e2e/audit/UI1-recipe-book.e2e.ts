import { expect, test } from '@playwright/test'

import { callQa } from '../helpers/qa'
import { lockOnCanvas, startWorld, useTargetedBlock } from '../helpers/screens'
import { recordStateChanges, stateChangesOf } from '../helpers/world'

test('S09 でレシピ本が開く', { tag: '@audit:UI1/recipe-book' }, async ({ page }, testInfo) => {
  await startWorld(page)
  await callQa(page, 'gameplay.seedCraftingTableEncounter')
  await lockOnCanvas(page)
  await useTargetedBlock(page)
  const screen = page.locator('[data-screen="S09"]')
  await expect(screen).toBeVisible()

  await screen.locator('[data-table-tab="all"]').click()
  const uncraftable = screen.locator('[data-mx-ui="recipe-book-entry"][data-recipe-state="uncraftable"]:visible')
  await screen.locator('[data-mx-ui="table-search"]').fill('ダイヤモンドのつるはし')
  await expect(uncraftable).toHaveCount(1)
  await expect(uncraftable).toHaveCSS('border-top-style', 'dashed')
  await expect(uncraftable.locator('[data-mx-ui="table-recipe-missing"]')).toContainText('ダイヤモンドが 3 足りません')
  recordStateChanges(testInfo, await stateChangesOf(page))
})
