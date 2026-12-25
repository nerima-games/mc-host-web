import { expect, test } from '@playwright/test'
import { callQa } from './helpers/qa'
import { startGameSession } from './helpers/session'
import { openWorldList } from './helpers/title'

for (const target of ['instance', 'prototype'] as const) {
  test(`G22STORAGE replaced on the ${target} without keeping it`, async ({ page }) => {
    await page.addInitScript((where) => {
      const estimate = async () => ({ usage: 95_000_000_000, quota: 100_000_000_000 })
      const persisted = async () => false
      if (where === 'instance') {
        navigator.storage.estimate = estimate
        navigator.storage.persisted = persisted
      } else Object.assign(StorageManager.prototype, { estimate, persisted })
    }, target)
    await page.setViewportSize({ width: 844, height: 390 })
    await page.goto('/')
    await openWorldList(page)
    await page.waitForTimeout(1_000)
    const result = await page.evaluate(async () => ({
      now: await navigator.storage.estimate(),
      own: Object.keys(navigator.storage),
      shown: [...document.querySelectorAll('[role="progressbar"]')].map((bar) => bar.getAttribute('aria-valuenow')),
    }))
    console.log(`CAUSE ${test.info().project.name} storage ${target} ${JSON.stringify(result)}`)
  })
}

for (const icon of ['as it is', 'not draggable'] as const) {
  test(`G22DRAG a stack is dragged with its picture ${icon}`, async ({ page }) => {
    test.setTimeout(3 * 60_000)
    await startGameSession(page)
    await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running', { timeout: 120_000 })
    await callQa(page, 'gameplay.seedCreativeBreakEncounter')
    const inventory = page.locator('#inventory-root')
    const source = inventory.locator('[data-region="hotbar"] [data-slot-index="0"]')
    const destination = inventory.locator('[data-region="main"] [data-slot-index="0"]')
    await page.keyboard.press('KeyE')
    await source.waitFor()
    if (icon === 'not draggable') await inventory.evaluate((root) => { for (const image of root.querySelectorAll('img')) image.draggable = false })
    await source.dragTo(destination)
    await page.waitForTimeout(3_000)
    console.log(`CAUSE ${test.info().project.name} drag ${icon} ${JSON.stringify([await source.getAttribute('aria-label'), await destination.getAttribute('aria-label')])}`)
  })
}
