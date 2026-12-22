import { expect, type Page } from '@playwright/test'

import { startGameSession } from '../helpers/session'
import { dismissOnboarding, freezeScreen } from '../helpers/screens'

export type ScreenEntry = {
  readonly screen: `S${string}`
  readonly state: string
  readonly title: string
  readonly board: { readonly png: string; readonly tweaks: Readonly<Record<string, string | boolean>> }
  readonly spec: string
  readonly how: string
  readonly world: 'hidden' | 'shown'
  readonly touch?: true
  readonly arrange: (page: Page) => Promise<void>
}

export const SCREEN_CATALOG_COMPLETE = false

export const SCREEN_CATALOG: readonly ScreenEntry[] = [{
  screen: 'S08',
  state: 'default',
  title: 'S08 Inventory · default',
  board: { png: 'docs/ux/design/png/S08-Inventory.png', tweaks: {} },
  spec: 'docs/ux/20-screens-play.md#S08',
  how: 'Start a survival session and open the inventory.',
  world: 'hidden',
  arrange: async (page) => {
    await startGameSession(page)
    await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')
    await dismissOnboarding(page)
    await page.keyboard.press('e')
    await expect(page.locator('body')).toHaveAttribute('data-inventory-open', 'true')
    await freezeScreen(page)
  },
}]
