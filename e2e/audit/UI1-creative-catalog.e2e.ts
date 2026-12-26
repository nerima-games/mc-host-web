import { expect, test } from '@playwright/test'

import { callQa } from '../helpers/qa'
import { completeOnboardingBeforeStart } from '../helpers/screens'
import { recordStateChanges, startWorld, stateChangesOf } from '../helpers/world'

type Snapshot = { readonly inventory: { readonly slots: ReadonlyArray<{ readonly item: string; readonly count: number } | null> } }

test('S27 で検索すると絞り込まれる', { tag: '@audit:UI1/creative-catalog' }, async ({ page }, testInfo) => {
  await completeOnboardingBeforeStart(page)
  await startWorld(page, 'audit-ui1-creative')
  await page.keyboard.press('KeyE')
  const screen = page.locator('[data-screen="S27"]')
  await expect(screen).toBeVisible()

  const items = screen.locator('[data-mx-ui="creative-item"]:visible')
  const all = await items.count()
  const search = screen.locator('[data-mx-ui="creative-search"]')
  // "e" is also the key that closes the screen.
  await search.click()
  await page.keyboard.type('Diamond Pickaxe')
  await expect(items).toHaveCount(1)
  expect(all).toBeGreaterThan(1)
  await expect(screen).toBeVisible()

  const countOf = async (item: string): Promise<number> => {
    const { inventory } = await callQa<Snapshot>(page, 'gameplay.snapshot')
    return inventory.slots.reduce((total, slot) => total + (slot?.item === item ? slot.count : 0), 0)
  }
  const before = await countOf('diamond_pickaxe')
  await items.first().click()
  await expect.poll(() => countOf('diamond_pickaxe')).toBe(before + 1)
  await expect(search).toHaveValue('Diamond Pickaxe')
  await expect(items).toHaveCount(1)
  recordStateChanges(testInfo, await stateChangesOf(page))
})
