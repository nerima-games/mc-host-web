import { expect, type Page } from '@playwright/test'

import { startGameSession } from './session'
import { callQa } from './qa'
import { ONBOARDING_COMPLETED_KEY } from '../../apps/web/onboarding-progress'

const HIDDEN_WORLD = '#game-canvas { visibility: hidden !important; } body { background: #202020 !important; }'

/** The element a capture waits for: the entry's own root when it has one, else the screen and state attributes. */
export const screenRootSelector = (screen: string, state: string, root?: string): string =>
  root ?? `[data-screen="${screen}"][data-screen-state="${state}"]`

export type CanvasPoint = { readonly x: number; readonly y: number }

export const completeOnboardingBeforeStart = async (page: Page): Promise<void> => {
  await page.addInitScript((key) => { localStorage.setItem(key, 'true') }, ONBOARDING_COMPLETED_KEY)
}

export const reloadWithCompletedOnboarding = async (page: Page): Promise<void> => {
  await callQa(page, 'persistence.flush')
  await page.evaluate((key) => { localStorage.setItem(key, 'true') }, ONBOARDING_COMPLETED_KEY)
  await page.reload()
  await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')
  await expect(page.locator('[data-mx-ui="S05"]')).toBeHidden()
}

export const startWorld = async (page: Page): Promise<void> => {
  await completeOnboardingBeforeStart(page)
  await startGameSession(page)
  await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')
  // The loading screen stays up for a minimum time after boot and would cover the capture.
  await expect(page.locator('#loading-root [data-mx-ui="S04"]')).toBeHidden()
}

const grantPointerLock = (page: Page): Promise<void> => page.evaluate(() => {
  const canvas = document.querySelector<HTMLCanvasElement>('#game-canvas')
  if (canvas === null) throw new Error('missing game canvas')
  Object.defineProperty(document, 'pointerLockElement', { configurable: true, get: () => canvas })
  document.dispatchEvent(new Event('pointerlockchange'))
})

// The cursor moves before the synthetic lock: a move made afterwards is read as a look delta.
export const lockOnCanvas = async (page: Page, position?: CanvasPoint): Promise<void> => {
  await page.locator('#game-canvas').hover(position === undefined ? {} : { position })
  await grantPointerLock(page)
}

export const useTargetedBlock = (page: Page, position?: CanvasPoint): Promise<void> =>
  page.locator('#game-canvas').click({ button: 'right', ...(position === undefined ? {} : { position }) })

export const freezeScreen = async (page: Page): Promise<void> => {
  const result = await page.evaluate(async () => {
    const qa = Reflect.get(window, '__NERIMA_GAMES_QA__') as {
      dispatch: (namespace: string, operation: string, input: null) => Promise<unknown>
    }
    return qa.dispatch('screens.debug', 'freeze', null)
  })
  expect(result).toMatchObject({ _tag: 'Success' })
}

export const captureStableScreen = async (
  page: Page, root: string, label: string, world: 'hidden' | 'shown',
): Promise<Buffer> => {
  await expect(page.locator(root).first()).toBeVisible()
  await page.evaluate(async () => { await document.fonts.ready })
  const capture = () => page.screenshot({ animations: 'disabled', caret: 'hide', style: world === 'hidden' ? HIDDEN_WORLD : '' })
  let previous = await capture()
  for (let attempt = 0; attempt < 10; attempt += 1) {
    const current = await capture()
    if (current.equals(previous)) return current
    previous = current
  }
  throw new Error(`Screenshot did not stabilize: ${label}`)
}

export type VisibleText =
  | { readonly kind: 'missing'; readonly reason: string }
  | { readonly kind: 'observed'; readonly text: readonly string[] }

export const readVisibleText = async (page: Page): Promise<VisibleText> => page.evaluate(async () => {
  const qa = window.__NERIMA_GAMES_QA__
  if (qa === undefined) return { kind: 'missing', reason: 'QA transport is unavailable' }
  const catalog = await qa.dispatch('runtime', 'qaCatalog', null)
  if (catalog._tag !== 'Success' || !Array.isArray(catalog.value) || !catalog.value.every((value) => typeof value === 'string')) {
    throw new Error('Invalid QA catalog')
  }
  if (!catalog.value.includes('ui.visibleText')) return { kind: 'missing', reason: 'ui.visibleText is not registered' }
  const result = await qa.dispatch('ui', 'visibleText', null)
  if (result._tag !== 'Success' || !Array.isArray(result.value) || !result.value.every((value) => typeof value === 'string')) {
    throw new Error('ui.visibleText failed or returned invalid text')
  }
  return { kind: 'observed', text: result.value }
})
