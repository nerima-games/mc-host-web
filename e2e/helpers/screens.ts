import { expect, type Page } from '@playwright/test'

const HIDDEN_WORLD = '#game-canvas { visibility: hidden !important; } body { background: #202020 !important; }'

export const dismissOnboarding = async (page: Page): Promise<void> => {
  const guide = page.locator('#session-onboarding [data-mx-ui="onboarding"]')
  await guide.locator('[data-onboarding-action="PersistQuickControlsDismissal"]').click()
  await expect(guide).toBeHidden()
}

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
  page: Page, screen: string, state: string, world: 'hidden' | 'shown',
): Promise<Buffer> => {
  await expect(page.locator(`[data-screen="${screen}"][data-screen-state="${state}"]`).first()).toBeVisible()
  await page.evaluate(async () => { await document.fonts.ready })
  const capture = () => page.screenshot({ animations: 'disabled', caret: 'hide', style: world === 'hidden' ? HIDDEN_WORLD : '' })
  let previous = await capture()
  for (let attempt = 0; attempt < 10; attempt += 1) {
    const current = await capture()
    if (current.equals(previous)) return current
    previous = current
  }
  throw new Error(`Screenshot did not stabilize: ${screen}/${state}`)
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
