/**
 * Reads the vertex colors the host uploads to WebGL. mc-render packs them as
 * R = ambient occlusion, G = sky light and B = block light, so the blue channel
 * shows a light source on its own, whatever the time of day.
 */
import { expect, type Page } from '@playwright/test'
import { test } from './catalog/cases/measured'
import { callQa } from './helpers/qa'
import { startGameSession } from './helpers/session'

// High above the terrain: no normal or UV value reaches this height, so a float
// upload with such a value is a position buffer.
const BOARD_Y = 200

type Cell = { readonly name: string; readonly x: number; readonly z: number }
type Reading = { readonly upload: number; readonly blockLight: number }
type Readings = Record<string, Reading>

const captureChunkLight = async (page: Page, cells: ReadonlyArray<Cell>): Promise<void> => {
  await page.evaluate(({ boardY, boardCells }) => {
    const readings: Record<string, { upload: number; blockLight: number }> = {}
    Reflect.set(window, '__LIGHT_READINGS__', readings)
    let upload = 0
    // A chunk layer uploads its positions first and then its colors.
    let positions: Float32Array | undefined
    const bufferData = WebGL2RenderingContext.prototype.bufferData
    WebGL2RenderingContext.prototype.bufferData = function (this: WebGL2RenderingContext, ...args: unknown[]): void {
      const data = args[1]
      if (data instanceof Float32Array && data.some((value, index) => index % 3 === 1 && value >= boardY)) {
        positions = data
      } else if (data instanceof Uint8Array && positions !== undefined && data.length === positions.length) {
        upload += 1
        for (const cell of boardCells) {
          for (let index = 0; index < positions.length; index += 3) {
            const x = positions[index]!
            const y = positions[index + 1]!
            const z = positions[index + 2]!
            if (x < cell.x || x > cell.x + 1 || y < boardY || y > boardY + 1 || z < cell.z || z > cell.z + 1) continue
            const previous = readings[cell.name]
            readings[cell.name] = {
              upload,
              blockLight: Math.max(data[index + 2]!, previous?.upload === upload ? previous.blockLight : 0),
            }
          }
        }
        positions = undefined
      }
      Reflect.apply(bufferData, this, args)
    }
  }, { boardY: BOARD_Y, boardCells: cells })
}

const setBlock = async (page: Page, block: string, x: number, z: number): Promise<void> => {
  const result = await page.evaluate(async (input) => {
    const qa = Reflect.get(window, '__NERIMA_GAMES_QA__') as {
      readonly dispatch: (namespace: string, operation: string, input: unknown) => Promise<{ _tag: string; value?: unknown }>
    }
    return qa.dispatch('world.debug', 'setBlock', input)
  }, { block, x, y: BOARD_Y, z })
  expect(result, `${block} at ${String(x)},${String(z)}`).toMatchObject({ _tag: 'Success', value: { _tag: 'Written' } })
}

const readLight = (page: Page): Promise<Readings> =>
  page.evaluate(() => ({ ...(Reflect.get(window, '__LIGHT_READINGS__') as Readings) }))

test('light from one chunk brightens and releases the mesh of the next', { tag: ['@ledger:perf/fr-3.5'] }, async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(`${error.name}: ${error.message}`))
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text())
  })
  await startGameSession(page)
  await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')

  const { pose } = await callQa<{ readonly pose: { readonly feetPosition: { readonly x: number; readonly z: number } } }>(page, 'gameplay.snapshot')
  const originX = Math.floor(pose.feetPosition.x / 16) * 16
  const originZ = Math.floor(pose.feetPosition.z / 16) * 16
  const z = originZ + 8
  // The source sits three cells west of the chunk border, local x 13 of the chunk to the west,
  // so changing it does not mark the stones' neighbouring chunk dirty.
  const source = { x: originX - 3, z }
  // One cell of air lies between the source and the near stone.
  const near = { name: 'near', x: originX + 1, z }
  // 18 cells from the source, so it is out of reach but in the same chunk mesh.
  const far = { name: 'far', x: originX + 15, z }

  await captureChunkLight(page, [near, far])
  await setBlock(page, 'stone', near.x, near.z)
  await setBlock(page, 'stone', far.x, far.z)
  await expect.poll(async () => Object.keys(await readLight(page)).sort()).toEqual(['far', 'near'])
  const dark = await readLight(page)
  expect(dark['near']!.blockLight).toBe(0)
  expect(dark['far']!.blockLight).toBe(0)

  await setBlock(page, 'glowstone', source.x, source.z)
  await expect.poll(async () => (await readLight(page))['near']!.blockLight).toBeGreaterThan(0)
  const lit = await readLight(page)
  expect(lit['far']!.upload).toBeGreaterThan(dark['far']!.upload)
  expect(lit['far']!.blockLight).toBe(0)

  await setBlock(page, 'air', source.x, source.z)
  await expect.poll(async () => (await readLight(page))['near']!.blockLight).toBe(0)
  const released = await readLight(page)
  expect(released['far']!.upload).toBeGreaterThan(lit['far']!.upload)
  expect(released['far']!.blockLight).toBe(0)

  expect(errors).toEqual([])
})
