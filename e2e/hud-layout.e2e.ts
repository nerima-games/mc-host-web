import { expect, test, type Page } from '@playwright/test'

import { startGameSession } from './helpers/session'
import { reloadWithCompletedOnboarding } from './helpers/screens'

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
    '[data-mx-ui="S05"]',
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

/**
 * What the notices around the HUD cover when they are all up at once. The frame loop rewrites
 * them, so they are shown, measured and restored in one task.
 */
const noticeFaults = (page: Page): Promise<ReadonlyArray<string>> => page.evaluate(() => {
  const found: Array<string> = []
  const hotbarTop = (): number => {
    const hotbar = document.querySelector('[data-mx-ui="hotbar"]')
    if (hotbar === null) throw new Error('missing the hotbar')
    return Math.round(hotbar.getBoundingClientRect().top)
  }
  const texts = {
    'projectile-hud': 'Arrows 1',
    'swimming-hud': '8 / 10',
    'status-effects-hud': 'speed: 4s | regeneration: 1s',
    'multiplayer-status': 'Connected to multiplayer server (overworld)',
    'fps-counter': 'FPS: 60',
  }
  const notices = Object.entries(texts).map(([id, text]) => {
    const element = document.getElementById(id)
    if (element === null) throw new Error(`missing #${id}`)
    return { id, element, text, hidden: element.hidden, content: [...element.childNodes] }
  })
  for (const notice of notices) notice.element.hidden = true
  const before = hotbarTop()
  for (const notice of notices) {
    notice.element.textContent = notice.text
    notice.element.hidden = false
  }
  if (hotbarTop() !== before) found.push(`hotbar moved ${String(hotbarTop() - before)}`)
  const others = [...document.querySelectorAll([
    '[data-mx-ui="hotbar"]',
    '[data-mx-ui="heart-row"] [data-mx-ui="icon"]',
    '[data-mx-ui="shank-row"] [data-mx-ui="icon"]',
    '[data-mx-ui="experience"]',
    '[data-mx-ui="time-cue"]',
    '[data-mx-ui="crosshair"]',
    '[data-mx-ui="goal-tracker"]',
    '#session-onboarding [data-mx-ui="onboarding"]',
    '[data-mx-ui="S05"]',
    '#session-onboarding [data-session-action="show-controls"]',
    '.touch-control',
  ].join(', '))].filter((element) => element.getClientRects().length > 0)
  const name = (element: Element): string => element.id !== ''
    ? element.id
    : element.getAttribute('data-mx-ui') ?? element.getAttribute('data-touch-action') ?? 'show-controls'
  const coordinates = (box: DOMRect): string => [box.left, box.top, box.right, box.bottom].map(Math.round).join(',')
  // The open guide scrolls inside its container, so only the part inside it is on screen.
  const visible = (element: Element): DOMRect => {
    const box = element.getBoundingClientRect()
    if (element.getAttribute('data-mx-ui') !== 'onboarding') return box
    const clip = element.closest('#session-onboarding')
    if (clip === null) throw new Error('missing the guide container')
    const frame = clip.getBoundingClientRect()
    const left = Math.max(box.left, frame.left)
    const top = Math.max(box.top, frame.top)
    return new DOMRect(left, top, Math.min(box.right, frame.right) - left, Math.min(box.bottom, frame.bottom) - top)
  }
  for (const [index, notice] of notices.entries()) {
    const own = notice.element.getBoundingClientRect()
    if (own.left < 0 || own.top < 0 || own.right > window.innerWidth || own.bottom > window.innerHeight) found.push(`${notice.id} off screen`)
    for (const other of [...others, ...notices.slice(index + 1).map((later) => later.element)]) {
      const box = visible(other)
      const width = Math.min(own.right, box.right) - Math.max(own.left, box.left)
      const height = Math.min(own.bottom, box.bottom) - Math.max(own.top, box.top)
      if (width > 0 && height > 0) found.push(`${notice.id} covers ${name(other)} ${String(Math.round(width))}x${String(Math.round(height))} [${coordinates(own)}] [${coordinates(box)}]`)
    }
  }
  for (const notice of notices) {
    notice.element.replaceChildren(...notice.content)
    notice.element.hidden = notice.hidden
  }
  return [...new Set(found)]
})

const expectPlaced = async (page: Page, sizes: ReadonlyArray<Size>): Promise<void> => {
  await startGameSession(page)
  await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')
  await expect(page.locator('[data-mx-ui="heart-row"] [data-mx-ui="icon"]').first()).toBeVisible()
  await expect(page.locator('[data-mx-ui="S05"]')).toBeVisible()
  for (const size of sizes) {
    await page.setViewportSize(size)
    expect.soft(await faults(page), `${String(size.width)}x${String(size.height)}, guide open, HUD`).toEqual([])
    expect.soft(await noticeFaults(page), `${String(size.width)}x${String(size.height)}, guide open`).toEqual([])
    const guideRows = page.locator('[data-mx-ui="S05"] [role="checkbox"]')
    expect.soft(await guideRows.count(), `${String(size.width)}x${String(size.height)}, guide rows`).toBe(5)
    const clippedRows = await guideRows.evaluateAll((rows) => rows.filter((row) => {
      const guide = row.closest('[data-mx-ui="S05"]')
      if (guide === null) return true
      const bounds = row.getBoundingClientRect()
      const frame = guide.getBoundingClientRect()
      return row.scrollWidth > row.clientWidth || bounds.left < frame.left || bounds.right > frame.right || bounds.top < frame.top || bounds.bottom > frame.bottom
        || bounds.right > window.innerWidth || bounds.bottom > window.innerHeight
    }).map((row) => {
      const bounds = row.getBoundingClientRect()
      const frame = row.closest('[data-mx-ui="S05"]')?.getBoundingClientRect()
      return {
        row: row.getAttribute('data-testid'),
        width: row.clientWidth,
        scrollWidth: row.scrollWidth,
        bounds: [bounds.left, bounds.top, bounds.right, bounds.bottom].map(Math.round),
        frame: frame === undefined ? undefined : [frame.left, frame.top, frame.right, frame.bottom].map(Math.round),
      }
    }))
    expect.soft(clippedRows, `${String(size.width)}x${String(size.height)}, clipped guide rows`).toEqual([])
  }
  await page.setViewportSize({ width: 1440, height: 900 })
  await reloadWithCompletedOnboarding(page)
  for (const size of sizes) {
    await page.setViewportSize(size)
    expect.soft(await faults(page), `${String(size.width)}x${String(size.height)}`).toEqual([])
    expect.soft(await noticeFaults(page), `${String(size.width)}x${String(size.height)}, guide dismissed`).toEqual([])
  }
}

test('the HUD sits at the bottom centre', async ({ page }) => {
  await expectPlaced(page, [
    { width: 1440, height: 900 },
    { width: 1280, height: 720 },
    { width: 800, height: 320 },
    { width: 568, height: 320 },
    { width: 480, height: 640 },
    { width: 320, height: 568 },
  ])
})

test.describe('with touch controls', () => {
  test.use({ hasTouch: true })

  test('the HUD sits between or above the touch buttons', async ({ page }) => {
    await expectPlaced(page, [
      { width: 844, height: 390 },
      { width: 736, height: 414 },
      { width: 667, height: 375 },
      { width: 640, height: 360 },
      { width: 600, height: 340 },
      { width: 568, height: 320 },
      { width: 390, height: 844 },
      { width: 320, height: 568 },
    ])
  })
})
