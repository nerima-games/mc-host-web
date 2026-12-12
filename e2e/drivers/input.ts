import type { Page } from '@playwright/test'
import { pose } from './observe'

export const lockPointer = async (page: Page): Promise<void> => {
  await page.locator('#game-canvas').click()
  await page.waitForFunction(() => document.pointerLockElement === document.querySelector('#game-canvas'))
}

export const moveLook = async (page: Page, x: number, y: number): Promise<void> => {
  await page.mouse.move(x, y, { steps: 20 })
}

export const lookAt = async (page: Page, yaw: number, pitch: number): Promise<void> => {
  let x = 640
  let y = 360
  await page.mouse.move(x, y)
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const current = await pose(page)
    const yawDelta = Math.atan2(Math.sin(yaw - current.yawRadians), Math.cos(yaw - current.yawRadians))
    const pitchDelta = pitch - current.pitchRadians
    if (Math.abs(yawDelta) < 0.02 && Math.abs(pitchDelta) < 0.02) return
    x -= yawDelta / 0.0022
    y -= pitchDelta / 0.0022
    await page.mouse.move(x, y, { steps: 10 })
  }
  throw new Error('lookAt did not converge')
}

export const hold = async (page: Page, key: string, ms: number): Promise<void> => {
  await page.keyboard.down(key)
  try { await page.waitForTimeout(ms) } finally { await page.keyboard.up(key) }
}

export const holdMouse = async (page: Page, button: 'left' | 'right' | 'middle', ms: number): Promise<void> => {
  await page.mouse.down({ button })
  try { await page.waitForTimeout(ms) } finally { await page.mouse.up({ button }) }
}

export const clickSlot = async (page: Page, name: string): Promise<void> => {
  await page.getByRole('button', { name, exact: true }).click()
}

export const escapePointerLock = async (page: Page): Promise<void> => {
  await page.keyboard.press('Escape')
  await page.evaluate(() => document.exitPointerLock())
}
