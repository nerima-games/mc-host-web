import { expect, type Page } from '@playwright/test'

import type { QualityPreset } from '@nerima-games/mc-render'

import { titleSettingsButton } from './title'

type GraphicsChoice = { readonly quality?: QualityPreset; readonly adaptive?: boolean; readonly fovDegrees?: number }

const choose = async (page: Page, { quality, adaptive, fovDegrees }: GraphicsChoice): Promise<void> => {
  if (quality !== undefined) await page.locator('[data-graphics-quality]').selectOption(quality)
  if (adaptive !== undefined) await page.locator('[data-adjust-graphics]').setChecked(adaptive)
  if (fovDegrees !== undefined) await page.locator('[data-fov]').fill(String(fovDegrees))
  await expect(page.locator('body')).toHaveAttribute('data-player-settings-persistence', 'saved')
  await page.locator('[data-settings-close]').click()
}

/** Sets the graphics on the title screen, for the session opened next. */
export const chooseGraphics = async (page: Page, choice: GraphicsChoice): Promise<void> => {
  await page.goto('/')
  await titleSettingsButton(page).click()
  await choose(page, choice)
}

/** Sets the graphics from the pause screen of the running session and goes back to it. */
export const changeGraphics = async (page: Page, choice: GraphicsChoice): Promise<void> => {
  await page.keyboard.press('Escape')
  await page.getByTestId('options-button').click()
  await choose(page, choice)
  await page.getByTestId('resume-button').click()
  await expect(page.getByTestId('pause-overlay')).toBeHidden()
}

export const waitForFrames = async (page: Page, count: number, timeout: number): Promise<void> => {
  const frames = async (): Promise<number> => Number(await page.locator('body').getAttribute('data-frames'))
  const start = await frames()
  await expect.poll(frames, { timeout }).toBeGreaterThanOrEqual(start + count)
}
