import { DEFAULT_DAY_LENGTH_SECS, TICKS_PER_SECOND } from '@nerima-games/mc-sim'
import { expect, type Page } from '@playwright/test'

import { callQa } from './qa'
import { waitForSimulationProgress } from './simulation-wait'
import { setBlock, startWorld, travel } from './world'

/** Entities stand on single blocks this high up, so only sky and those blocks are behind them. */
export const STAGE_Y = 200

const EYE_HEIGHT = 1.62
// Enough for the renderer, which uploads at most four chunks a frame, to draw the stage.
const SETTLE_FRAMES = 20
const DAY_TICKS = DEFAULT_DAY_LENGTH_SECS * TICKS_PER_SECOND
export const MIDNIGHT = 0
export const NOON: number = DAY_TICKS / 2

type Clip = { readonly x: number; readonly y: number; readonly width: number; readonly height: number }

const debugCommand = (page: Page, operation: string, input: unknown): Promise<void> =>
  page.evaluate(async (command) => {
    const qa = Reflect.get(window, '__NERIMA_GAMES_QA__') as {
      readonly dispatch: (namespace: string, operation: string, input: unknown) => Promise<{ _tag: string; error?: unknown }>
    }
    const result = await qa.dispatch('world.debug', command.operation, command.input)
    if (result._tag !== 'Success') throw new Error(`world.debug.${command.operation} failed: ${JSON.stringify(result.error)}`)
  }, { operation, input })

export const setTime = (page: Page, ticks: number): Promise<void> => debugCommand(page, 'setTime', ticks)

export const give = (page: Page, item: string): Promise<void> => debugCommand(page, 'give', { item, count: 1 })

/** Spawns an entity on the floor `distance` blocks in front of a player who looks toward -Z. */
export const spawnAhead = (page: Page, kind: string, distance: number): Promise<void> =>
  debugCommand(page, 'spawn', { kind, x: 0, y: 0, z: -distance })

/** Starts a creative world and returns the corner of the chunk the player is in. */
export const startStage = async (page: Page): Promise<{ readonly x: number; readonly z: number }> => {
  await startWorld(page, `entity-stage-${crypto.randomUUID()}`)
  await expect(page.locator('#loading-root [data-mx-ui="S04"]')).toBeHidden()
  const { pose } = await callQa<{ readonly pose: { readonly feetPosition: { readonly x: number; readonly z: number } } }>(page, 'gameplay.snapshot')
  return { x: Math.floor(pose.feetPosition.x / 16) * 16, z: Math.floor(pose.feetPosition.z / 16) * 16 }
}

const settle = async (page: Page): Promise<void> => {
  const readFrames = async (): Promise<number> => Number(await page.locator('body').getAttribute('data-frames'))
  const before = await readFrames()
  await waitForSimulationProgress(page, async () => {
    const frames = await readFrames()
    return { frames, value: frames }
  }, (frames) => frames >= before + SETTLE_FRAMES, { description: 'the stage to be drawn' })
}

type StageCell = { readonly x: number; readonly z: number }
type StageTarget = { readonly distance: number; readonly height: number }

/** Stands on a cell that `standOnStage` has floored and looks at a point ahead. */
export const lookOnStage = async (page: Page, cell: StageCell, target: StageTarget): Promise<void> => {
  await travel(page, {
    x: cell.x,
    z: cell.z,
    pose: {
      y: STAGE_Y + 1,
      yawRadians: 0,
      pitchRadians: Math.atan2(target.height - EYE_HEIGHT, target.distance),
    },
  })
  await settle(page)
}

/** Floors `length` blocks toward -Z from the given cell, stands on the first and looks at a point ahead. */
export const standOnStage = async (page: Page, cell: StageCell, length: number, target: StageTarget): Promise<void> => {
  for (let step = 0; step < length; step += 1) {
    await setBlock(page, { block: 'stone', x: cell.x, y: STAGE_Y, z: cell.z - step })
  }
  await lookOnStage(page, cell, target)
}

/** The RGBA bytes of one rectangle of the page. */
export const readPixels = async (page: Page, clip: Clip): Promise<ReadonlyArray<number>> => {
  const image = (await page.screenshot({ clip, scale: 'css' })).toString('base64')
  return page.evaluate(async (base64) => {
    const picture = new Image()
    picture.src = `data:image/png;base64,${base64}`
    await picture.decode()
    const context = new OffscreenCanvas(picture.width, picture.height).getContext('2d')
    if (context === null) throw new Error('Cannot inspect screenshot')
    context.drawImage(picture, 0, 0)
    return [...context.getImageData(0, 0, picture.width, picture.height).data]
  }, image)
}

const CHANNEL_NOISE = 8

/** How many pixels of two captures of the same rectangle differ by more than rendering noise. */
export const changedPixels = (before: ReadonlyArray<number>, after: ReadonlyArray<number>): number => {
  let changed = 0
  for (let offset = 0; offset < before.length; offset += 4) {
    if ([0, 1, 2].some((channel) => Math.abs(before[offset + channel]! - after[offset + channel]!) > CHANNEL_NOISE)) changed += 1
  }
  return changed
}

export const meanBrightness = (pixels: ReadonlyArray<number>): number => {
  let total = 0
  for (let offset = 0; offset < pixels.length; offset += 4) {
    total += pixels[offset]! + pixels[offset + 1]! + pixels[offset + 2]!
  }
  return total / (pixels.length / 4 * 3)
}
