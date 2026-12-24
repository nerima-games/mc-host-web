import { expect, type Page } from '@playwright/test'

import { waitForSimulationProgress } from './simulation-wait'

const grantPointerLock = async (page: Page): Promise<void> => {
  await page.evaluate(() => {
    const gameCanvas = document.querySelector('#game-canvas')
    if (gameCanvas === null) {
      throw new Error('Game canvas is unavailable')
    }
    Object.defineProperty(document, 'pointerLockElement', {
      configurable: true,
      get: () => gameCanvas,
    })
    document.dispatchEvent(new Event('pointerlockchange'))
  })
}

const releasePointerLock = async (page: Page): Promise<void> => {
  await page.evaluate(() => {
    Object.defineProperty(document, 'pointerLockElement', { configurable: true, get: () => null })
    document.dispatchEvent(new Event('pointerlockchange'))
  })
}

export const openTargetedChest = async (page: Page): Promise<void> => {
  const canvas = page.locator('#game-canvas')
  await canvas.hover()
  await grantPointerLock(page)
  await canvas.click({ button: 'right' })
  await expect(page.locator('[data-mx-ui="chest-storage"]')).toBeVisible()
  // Opening the chest makes the game release the pointer lock, which the faked
  // lock cannot observe. While it still reads as locked, the mouse travelling to
  // a button in the chest turns the view.
  await releasePointerLock(page)
}

export const mineCurrentTarget = async (page: Page): Promise<void> => {
  const canvas = page.locator('#game-canvas')
  const requestedBefore = Number(await canvas.getAttribute('data-breaks-requested'))
  const completedBefore = Number(await canvas.getAttribute('data-breaks-completed'))
  await canvas.hover()
  await grantPointerLock(page)
  await page.mouse.down({ button: 'left' })
  // Mining accumulates progress over simulated frames — see
  // waitForSimulationProgress.
  try {
    await waitForSimulationProgress(
      page,
      () => canvas.evaluate((element) => ({
        frames: Number(document.body.getAttribute('data-frames')),
        value: element.getAttribute('data-breaks-requested'),
      })),
      (value) => value === String(requestedBefore + 1),
      { description: 'mining break request' },
    )
  } finally {
    await page.mouse.up({ button: 'left' })
  }
  await waitForSimulationProgress(
    page,
    () => canvas.evaluate((element) => ({
      frames: Number(document.body.getAttribute('data-frames')),
      value: element.getAttribute('data-breaks-completed'),
    })),
    (value) => value === String(completedBefore + 1),
    { description: 'mining break completion' },
  )
}
