import { CAMERA_FOV_DEGREES } from '@nerima-games/mc-render'
import { expect, type Page } from '@playwright/test'
import { PNG } from 'pngjs'

import { callQa } from './qa'
import { setBlock, travel } from './world'

// mc-render's sky puts the sun (radius 8) and the moon (radius 5) 160 blocks away.
const ORBIT = 160
export const SUN_RADIUS = 8
export const MOON_RADIUS = 5
export type Clip = Readonly<{ x: number; y: number; width: number; height: number }>
const VIEW: Clip = { x: 440, y: 160, width: 300, height: 300 }
// Halfway between sunrise and noon, when the sun stands 45 degrees up on the +x side.
export const MORNING = 9_000
const MORNING_ELEVATION = Math.PI / 4

export const focalLengthOf = (fovDegrees: number): number => 360 / Math.tan((fovDegrees / 2) * (Math.PI / 180))

export const diskPixels = (radius: number, fovDegrees: number = CAMERA_FOV_DEGREES): number =>
  Math.PI * ((radius / ORBIT) * focalLengthOf(fovDegrees)) ** 2

export const debug = (page: Page, operation: 'setTime' | 'give', input: unknown): Promise<void> =>
  page.evaluate(async (command) => {
    const qa = Reflect.get(window, '__NERIMA_GAMES_QA__') as {
      readonly dispatch: (namespace: string, operation: string, input: unknown) => Promise<{ _tag: string; error?: unknown }>
    }
    const result = await qa.dispatch('world.debug', command.operation, command.input)
    if (result._tag !== 'Success') throw new Error(`${command.operation} failed: ${JSON.stringify(result)}`)
  }, { operation, input })

export const setTime = (page: Page, ticks: number): Promise<void> => debug(page, 'setTime', ticks)

/** The look that shows the morning sun at one pixel of the canvas. */
export const lookWithMorningSunAt = (pixel: Readonly<{ x: number; y: number }>, fovDegrees: number): { yawRadians: number; pitchRadians: number } => {
  const focalLength = focalLengthOf(fovDegrees)
  const length = Math.hypot(pixel.x - 640, pixel.y - 360, focalLength)
  const right = (pixel.x - 640) / length
  const up = (360 - pixel.y) / length
  const ahead = focalLength / length
  const pitchRadians = Math.asin(Math.sin(MORNING_ELEVATION) / Math.hypot(up, ahead)) - Math.atan2(up, ahead)
  const level = ahead * Math.cos(pitchRadians) - up * Math.sin(pitchRadians)
  return { yawRadians: Math.atan2(right, level) - Math.PI / 2, pitchRadians }
}

/** Stands the player above the clouds, so that none of them crosses the sun or the moon. */
export const standAboveClouds = async (page: Page): Promise<(look: { yawRadians: number; pitchRadians: number }) => Promise<void>> => {
  await expect(page.locator('#loading-root [data-mx-ui="S04"]')).toBeHidden()
  const { pose } = await callQa<{ readonly pose: { readonly feetPosition: { readonly x: number; readonly z: number } } }>(page, 'gameplay.snapshot')
  const x = Math.floor(pose.feetPosition.x / 16) * 16 + 8
  const z = Math.floor(pose.feetPosition.z / 16) * 16 + 8
  await setBlock(page, { block: 'stone', x, y: 200, z })
  return (look) => travel(page, { x, z, pose: { y: 201, ...look } })
}

/** The area, in CSS pixels, brighter in red than the sky behind it, leaving out the crosshair. */
export const litPixels = async (page: Page, minimumRed: number, clip: Clip = VIEW): Promise<number> => {
  const { data, width, height } = PNG.sync.read(await page.screenshot({ clip }))
  const density = width / clip.width
  let lit = 0
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const besideCrosshair = Math.abs(clip.x + x / density - 640) < 24 && Math.abs(clip.y + y / density - 360) < 24
      if (!besideCrosshair && data[(y * width + x) * 4]! > minimumRed) lit += 1
    }
  }
  return lit / density ** 2
}
