import { expect, test, type Page } from '@playwright/test'

import { startGameSession } from './helpers/session'

type Size = { readonly width: number; readonly height: number }

/** How the HUD departs from its place at the bottom centre, clear of the other controls. */
const faults = (page: Page): Promise<ReadonlyArray<string>> => page.evaluate(() => {
  const rect = (selector: string): DOMRect => {
    const element = document.querySelector(selector)
    if (element === null) throw new Error(`missing ${selector}`)
    return element.getBoundingClientRect()
  }
  const found: Array<string> = []
  const hotbar = rect('[data-mx-ui="hotbar"]')
  if (hotbar.top < window.innerHeight / 2) found.push(`hotbar top ${String(Math.round(hotbar.top))}`)
  // A small landscape touch screen centres the HUD between the two button groups instead.
  const between = window.innerWidth < 600 && window.innerHeight < 500 && document.querySelector('#touch-controls:not([hidden])') !== null
  const centre = between ? (rect('.touch-movement').right + rect('.touch-actions').left) / 2 : window.innerWidth / 2
  if (Math.abs(hotbar.left + hotbar.width / 2 - centre) > 2) found.push('hotbar off centre')
  if (hotbar.bottom > window.innerHeight) found.push('hotbar below the viewport')
  const covering = [
    '[data-mx-ui="heart-row"] [data-mx-ui="icon"]',
    '[data-mx-ui="shank-row"] [data-mx-ui="icon"]',
    '[data-mx-ui="heart-row"] [data-mx-ui="icon"] *',
    '[data-mx-ui="shank-row"] [data-mx-ui="icon"] *',
    '[data-mx-ui="slot"]',
    '[data-mx-ui="experience"]',
    '[data-mx-ui="hotbar"]',
  ].flatMap((selector) => [...document.querySelectorAll(selector)])
  const others = [...document.querySelectorAll([
    '.touch-control',
    '[data-mx-ui="crosshair"]',
    '[data-mx-ui="goal-tracker"]',
    '#session-onboarding [data-mx-ui="onboarding"]',
    '#session-onboarding [data-session-action="show-controls"]',
  ].join(', '))].filter((element) => element.getClientRects().length > 0)
  for (const row of ['heart-row', 'shank-row']) {
    const tops = [...document.querySelectorAll(`[data-mx-ui="${row}"] [data-mx-ui="icon"]`)].map((icon) => Math.round(icon.getBoundingClientRect().top))
    if (new Set(tops).size > 1) found.push(`${row} wraps`)
  }
  for (const element of covering) {
    const own = element.getBoundingClientRect()
    if (own.left < -1 || own.right > window.innerWidth + 1) found.push(`${element.closest('[data-mx-ui]')?.getAttribute('data-mx-ui') ?? ''} off screen`)
    if (own.bottom > hotbar.bottom + 1) found.push(`${element.getAttribute('data-mx-ui') ?? ''} below the hotbar`)
    for (const other of others) {
      const box = other.getBoundingClientRect()
      if (Math.min(own.right, box.right) - Math.max(own.left, box.left) > 0 && Math.min(own.bottom, box.bottom) - Math.max(own.top, box.top) > 0) {
        const name = other.getAttribute('data-mx-ui') ?? other.getAttribute('data-touch-action') ?? 'show-controls'
        found.push(`${element.getAttribute('data-mx-ui') ?? ''} covers ${name}`)
      }
    }
  }
  // Both are hidden at boot, so they are shown for the measurement and hidden again in the same task.
  const shown = [...document.querySelectorAll<HTMLElement>([
    '[data-mx-ui="sunset-warning"]',
    '[data-screen="S19"]',
    '[data-screen="S19"] [role="log"]',
    '[data-screen="S19"] input',
  ].join(', '))].flatMap((element) => [element, element.parentElement?.parentElement].filter((node): node is HTMLElement => node?.hidden === true))
  for (const element of shown) element.hidden = false
  // The disconnect dialog shares the column with the chat and is never open while typing.
  const dialog = document.querySelector<HTMLElement>('[data-screen="S19"] [role="alertdialog"]')
  if (dialog === null) throw new Error('missing the S19 dialog')
  const dialogWasHidden = dialog.hidden
  dialog.hidden = true
  const overlap = (one: DOMRect, other: DOMRect): boolean =>
    Math.min(one.right, other.right) - Math.max(one.left, other.left) > 0 && Math.min(one.bottom, other.bottom) - Math.max(one.top, other.top) > 0
  // mx-ui writes the warning's place inline on every render, so the measurement writes the same styles.
  const warning = document.querySelector<HTMLElement>('[data-mx-ui="sunset-warning"]')
  const label = warning?.querySelector<HTMLElement>('[data-mx-ui="sunset-warning-label"]')
  if (warning === null || label === null || label === undefined) throw new Error('missing the sunset warning')
  const before = { style: warning.style.cssText, state: warning.getAttribute('data-state'), label: label.textContent }
  label.textContent = '日没まで 0:40'
  const placements = {
    expanded: { top: '88px', left: '50%', right: 'auto', transform: 'translateX(-50%)', width: 'min(512px, calc(100vw - 32px))' },
    collapsed: { top: '24px', left: 'auto', right: '24px', transform: 'none', width: 'auto' },
  }
  for (const [state, placement] of Object.entries(placements)) {
    warning.setAttribute('data-state', state)
    Object.assign(warning.style, placement)
    const box = warning.getBoundingClientRect()
    if (overlap(box, rect('[data-mx-ui="goal-tracker"]'))) found.push(`${state} sunset warning covers the goal panel`)
    const reopen = document.querySelector('#session-onboarding [data-session-action="show-controls"]')
    if (reopen !== null && overlap(box, reopen.getBoundingClientRect())) found.push(`${state} sunset warning covers show-controls`)
  }
  warning.style.cssText = before.style
  if (before.state === null) warning.removeAttribute('data-state')
  else warning.setAttribute('data-state', before.state)
  label.textContent = before.label
  if (overlap(rect('[data-screen="S19"] input'), rect('[data-mx-ui="hotbar"]'))) found.push('chat input covers the hotbar')
  dialog.hidden = dialogWasHidden
  for (const element of shown) element.hidden = true
  return [...new Set(found)]
})

const expectPlaced = async (page: Page, sizes: ReadonlyArray<Size>): Promise<void> => {
  await startGameSession(page)
  await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')
  await expect(page.locator('[data-mx-ui="heart-row"] [data-mx-ui="icon"]').first()).toBeVisible()
  await page.locator('#session-onboarding [data-onboarding-action="PersistQuickControlsDismissal"]').click()
  for (const size of sizes) {
    await page.setViewportSize(size)
    expect.soft(await faults(page), `${String(size.width)}x${String(size.height)}`).toEqual([])
  }
}

test('the HUD sits at the bottom centre', async ({ page }) => {
  await expectPlaced(page, [
    { width: 1440, height: 900 },
    { width: 1280, height: 720 },
    { width: 800, height: 320 },
    { width: 568, height: 320 },
    { width: 320, height: 568 },
  ])
})

test.describe('with touch controls', () => {
  test.use({ hasTouch: true })

  test('the HUD sits between or above the touch buttons', async ({ page }) => {
    await expectPlaced(page, [
      { width: 844, height: 390 },
      { width: 667, height: 375 },
      { width: 568, height: 320 },
      { width: 390, height: 844 },
      { width: 320, height: 568 },
    ])
  })
})
