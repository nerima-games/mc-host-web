import { expect, test, type Page } from '@playwright/test'
import {
  ATLAS_COLUMNS,
  ATLAS_PIXELS,
  generateTerrainAtlas,
  TILE_BY_BLOCK_NAME,
  TILE_CELL_PIXELS,
  TILE_GUTTER_PIXELS,
  TILE_PIXELS,
} from '@nerima-games/mc-render'
import { Result } from 'effect'
import { PNG } from 'pngjs'

import { E2E_DEBUG_BASE_URL } from '../../playwright.config'
import { blockAtlas, bundledAtlasPng } from '../helpers/atlas'
import { callQa } from '../helpers/qa'
import { startGameSession } from '../helpers/session'
import { recordStateChanges, setBlock, startWorld, stateChangesOf, travel } from '../helpers/world'

const TAGS = ['@audit:W0-ART/terrain-atlas', '@ledger:content/texture-atlas']

type Rgb = readonly [number, number, number]

const tilePixels = (atlas: ArrayLike<number>, tile: number): number[] => {
  const left = (tile % ATLAS_COLUMNS) * TILE_CELL_PIXELS + TILE_GUTTER_PIXELS
  const top = Math.floor(tile / ATLAS_COLUMNS) * TILE_CELL_PIXELS + TILE_GUTTER_PIXELS
  return Array.from({ length: TILE_PIXELS * TILE_PIXELS * 4 }, (_, index) => {
    const pixel = Math.floor(index / 4)
    const x = left + (pixel % TILE_PIXELS)
    const y = top + Math.floor(pixel / TILE_PIXELS)
    return atlas[(y * ATLAS_PIXELS + x) * 4 + (index % 4)]!
  })
}

const averageColor = (rgba: ReadonlyArray<number>): Rgb => {
  const mean = (channel: number): number => {
    const values = rgba.filter((_, index) => index % 4 === channel)
    return values.reduce((sum, value) => sum + value, 0) / values.length
  }
  return [mean(0), mean(1), mean(2)]
}

/** Light and face shading scale all three channels alike, so the hue is compared without the brightness. */
const hueDistance = (left: Rgb, right: Rgb): number => {
  const share = (color: Rgb): number[] => color.map((channel) => channel / (color[0] + color[1] + color[2]))
  const other = share(right)
  return Math.hypot(...share(left).map((channel, index) => channel - other[index]!))
}

const captureAtlasUpload = async (page: Page): Promise<void> => {
  await page.addInitScript((size) => {
    const texSubImage2D = WebGL2RenderingContext.prototype.texSubImage2D
    WebGL2RenderingContext.prototype.texSubImage2D = function (this: WebGL2RenderingContext, ...args: unknown[]): void {
      const data = args[8]
      if (args[1] === 0 && args[4] === size && args[5] === size && data instanceof Uint8Array) {
        Reflect.set(window, '__TERRAIN_ATLAS_UPLOAD__', { data: data.slice(), flipY: this.getParameter(this.UNPACK_FLIP_Y_WEBGL) })
      }
      Reflect.apply(texSubImage2D, this, args)
    }
  }, ATLAS_PIXELS)
}

test('uploads the bundled terrain atlas to the GPU', { tag: TAGS }, async ({ page }, testInfo) => {
  await captureAtlasUpload(page)
  await startGameSession(page)
  await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')
  await expect(page.locator('#game-canvas')).toHaveAttribute('data-atlas-size', `${ATLAS_PIXELS}x${ATLAS_PIXELS}`)

  // three.js uploads the atlas with the first chunk it draws, which can follow the end of the boot.
  await page.waitForFunction(() => Reflect.has(window, '__TERRAIN_ATLAS_UPLOAD__'))
  const upload = await page.evaluate(() => {
    const captured = Reflect.get(window, '__TERRAIN_ATLAS_UPLOAD__') as { data: Uint8Array; flipY: boolean }
    let binary = ''
    for (let offset = 0; offset < captured.data.length; offset += 0x8000) {
      binary += String.fromCharCode(...captured.data.subarray(offset, offset + 0x8000))
    }
    return { base64: btoa(binary), flipY: captured.flipY }
  })
  const uploaded = Buffer.from(upload.base64, 'base64')
  const bundled = PNG.sync.read(bundledAtlasPng('block-textures'))

  expect([bundled.width, bundled.height]).toEqual([ATLAS_PIXELS, ATLAS_PIXELS])
  expect(uploaded.length).toBe(bundled.data.length)
  expect(upload.flipY).toBe(true)
  for (const block of ['stone', 'dirt', 'oak_planks', 'end_stone_bricks', 'torch'] as const) {
    const tile = TILE_BY_BLOCK_NAME[block].side
    expect(tilePixels(uploaded, tile), block).toEqual(tilePixels(bundled.data, tile))
  }

  recordStateChanges(testInfo, await stateChangesOf(page))
})

test('stops the boot when the terrain atlas cannot be loaded', { tag: TAGS }, async ({ page }, testInfo) => {
  await blockAtlas(page, 'block-textures')
  await startGameSession(page)

  await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'failed')
  await expect(page.locator('#boot-status')).toContainText('boot failed')
  await expect(page.locator('#loading-root [data-screen="S04"][data-screen-state="failed"]')).toBeVisible()
  await expect(page.locator('#game-canvas')).not.toHaveAttribute('data-atlas-size')
  recordStateChanges(testInfo, 0)
})

test.describe('one block seen from the front', () => {
  test.use({ baseURL: E2E_DEBUG_BASE_URL })

  test('shows the bundled art instead of the diagnostic pattern', { tag: TAGS }, async ({ page }, testInfo) => {
    const block = 'end_stone_bricks'
    const tile = TILE_BY_BLOCK_NAME[block].side
    const diagnostic = Result.getOrThrow(generateTerrainAtlas())
    const bundledColor = averageColor(tilePixels(PNG.sync.read(bundledAtlasPng('block-textures')).data, tile))
    const diagnosticColor = averageColor(tilePixels(diagnostic.data, tile))

    await startWorld(page, `terrain-atlas-${crypto.randomUUID()}`)
    const { pose } = await callQa<{ readonly pose: { readonly feetPosition: { readonly x: number; readonly z: number } } }>(page, 'gameplay.snapshot')
    const x = Math.floor(pose.feetPosition.x / 16) * 16 + 8
    const z = Math.floor(pose.feetPosition.z / 16) * 16 + 8
    await setBlock(page, { block: 'stone', x, y: 200, z })
    await setBlock(page, { block, x, y: 202, z: z - 2 })
    await travel(page, { x, z, pose: { y: 201, yawRadians: 0, pitchRadians: 0 } })

    // The block fills the middle of the view; this part of it is clear of the crosshair and the arm.
    const shownColor = async (): Promise<Rgb> => {
      const screenshot = PNG.sync.read(await page.screenshot({ clip: { x: 510, y: 270, width: 100, height: 150 } }))
      return averageColor([...screenshot.data])
    }
    await expect.poll(async () => hueDistance(await shownColor(), bundledColor)).toBeLessThan(0.05)
    const shown = await shownColor()
    expect(hueDistance(shown, bundledColor)).toBeLessThan(hueDistance(shown, diagnosticColor))

    recordStateChanges(testInfo, await stateChangesOf(page))
  })
})
