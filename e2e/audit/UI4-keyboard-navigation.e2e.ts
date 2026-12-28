import { expect, test, type Page } from '@playwright/test'
import { callQa } from '../helpers/qa'
import { startGameSession } from '../helpers/session'

const openStation = async (page: Page): Promise<void> => {
  await page.evaluate(() => {
    const canvas = document.querySelector<HTMLCanvasElement>('#game-canvas')!
    Object.defineProperty(document, 'pointerLockElement', { configurable: true, get: () => canvas })
    document.dispatchEvent(new Event('pointerlockchange'))
    const bounds = canvas.getBoundingClientRect()
    canvas.dispatchEvent(new MouseEvent('mousedown', {
      bubbles: true, button: 2, clientX: bounds.left + bounds.width / 2, clientY: bounds.top + bounds.height / 2,
    }))
  })
}

test('arrow keys move focus in inventory and upgrade stations', { tag: '@audit:UI4/keyboard-navigation' }, async ({ page }, testInfo) => {
  await startGameSession(page)
  await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')
  await page.keyboard.press('KeyE')
  const inventory = page.locator('[data-mx-ui="inventory"]')
  await expect(inventory).toBeVisible()
  const firstSlot = inventory.locator('[data-mx-ui="slot"][data-focus-group="hotbar"][data-focus-index="0"]')
  await firstSlot.focus()
  await page.evaluate(() => document.addEventListener('keydown', (event) => {
    if (event.key === 'ArrowRight') document.body.dataset['arrowPrevented'] = String(event.defaultPrevented)
  }, { once: true }))
  await page.keyboard.press('ArrowRight')
  await expect(page.locator('body')).toHaveAttribute('data-arrow-prevented', 'true')
  await expect(inventory.locator('[data-mx-ui="slot"][data-focus-group="hotbar"][data-focus-index="1"]')).toBeFocused()
  await startGameSession(page, 'keyboard-stations')
  await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')
  await callQa(page, 'gameplay.seedItemUpgradeEncounter')
  await openStation(page)
  const enchanting = page.locator('[data-mx-ui="enchanting-table"]')
  await expect(enchanting).toBeVisible()
  const enchantingScreen = page.locator('[data-screen="S21"]')
  await enchantingScreen.locator('[data-region="hotbar"] [data-slot-index="0"]').click({ modifiers: ['Shift'] })
  await enchantingScreen.locator('[data-region="hotbar"] [data-slot-index="1"]').click({ modifiers: ['Shift'] })
  const offer = page.locator('[data-mx-ui="enchanting-screen-offer"][data-operation-target="offer-1"]')
  await offer.focus()
  await page.keyboard.press('ArrowUp')
  await expect(enchanting.locator('[data-operation-target="item"]')).toBeFocused()
  await enchanting.locator('[data-operation-target="item"]').click()
  await enchantingScreen.locator('[data-region="hotbar"] [data-slot-index="0"]').click()
  await enchanting.locator('[data-operation-target="lapis"]').click()
  await enchantingScreen.locator('[data-region="hotbar"] [data-slot-index="1"]').click()
  await callQa(page, 'gameplay.switchItemUpgradeStationToAnvil')
  await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
  await openStation(page)
  const anvil = page.locator('[data-mx-ui="anvil"]')
  await expect(anvil).toBeVisible()
  const anvilScreen = page.locator('[data-screen="S22"]')
  await anvilScreen.locator('[data-region="hotbar"] [data-slot-index="0"]').click({ modifiers: ['Shift'] })
  await anvilScreen.locator('[data-region="hotbar"] [data-slot-index="2"]').click({ modifiers: ['Shift'] })
  const name = anvil.locator('[data-operation-target="name"]')
  await name.fill('abc')
  await page.keyboard.press('ArrowLeft')
  await expect(name).toBeFocused()
  await expect.poll(() => name.evaluate((element: HTMLInputElement) => element.selectionStart)).toBe(2)
  await anvil.locator('[data-operation-target="secondary-input"]').focus()
  await page.keyboard.press('ArrowRight')
  await expect(anvil.locator('[data-operation-target="output"]')).toBeFocused()
  const changes = await page.evaluate(() => (window.__NERIMA_GAMES_QA__ as { stateChangingQaCommands: number } | undefined)?.stateChangingQaCommands)
  expect(changes).toBe(2)
  testInfo.annotations.push({ type: 'qa-state-changes', description: String(changes) })
})
