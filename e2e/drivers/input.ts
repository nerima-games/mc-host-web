import type { Page } from '@playwright/test'
import { pose } from './observe'

export const lockPointer = async (page: Page): Promise<void> => {
  await page.locator('#game-canvas').click()
  await page.waitForFunction(() => document.pointerLockElement === document.querySelector('#game-canvas'))
}

export const moveLook = async (page: Page, x: number, y: number): Promise<void> => {
  await page.mouse.move(x, y, { steps: 20 })
}

/**
 * The pose once every mouse move so far has turned the view. A QA read runs at the start of a
 * frame, before that frame applies the mouse, so only the second read is sure to include it.
 */
const settledPose = async (page: Page): ReturnType<typeof pose> => {
  await pose(page)
  return pose(page)
}

/** Returns where the mouse ends up across the page, so that a caller can turn on from there. */
export const lookAt = async (page: Page, yaw: number, pitch: number): Promise<number> => {
  let x = 640
  let y = 360
  await page.mouse.move(x, y)
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const current = await settledPose(page)
    const yawDelta = Math.atan2(Math.sin(yaw - current.yawRadians), Math.cos(yaw - current.yawRadians))
    const pitchDelta = pitch - current.pitchRadians
    if (Math.abs(yawDelta) < 0.02 && Math.abs(pitchDelta) < 0.02) return x
    x -= yawDelta / 0.0022
    y -= pitchDelta / 0.0022
    await page.mouse.move(x, y, { steps: 10 })
  }
  throw new Error('lookAt did not converge')
}

export const escapePointerLock = async (page: Page): Promise<void> => {
  await page.evaluate(() => document.exitPointerLock())
}
