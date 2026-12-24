/** What the host's chunk meshes hold, read from mc-render's own statistics. */
import { expect, type Page } from '@playwright/test'

import type { PerfMeshes } from '../apps/web/qa-perf'
import { test } from './catalog/cases/measured'
import { callQa } from './helpers/qa'
import { startGameSession } from './helpers/session'

// Above any terrain, so nothing but the blocks placed here changes.
const BOARD_Y = 200

type Mesh = PerfMeshes['meshes'][string]
type Cell = readonly [x: number, y: number, z: number]

const setBlock = async (page: Page, block: string, [x, y, z]: Cell): Promise<void> => {
  const result = await page.evaluate(async (input) => {
    const qa = Reflect.get(window, '__NERIMA_GAMES_QA__') as {
      readonly dispatch: (namespace: string, operation: string, input: unknown) => Promise<{ _tag: string; value?: unknown }>
    }
    return qa.dispatch('world.debug', 'setBlock', input)
  }, { block, x, y, z })
  expect(result, `${block} at ${x},${y},${z}`).toMatchObject({ _tag: 'Success', value: { _tag: 'Written' } })
}

/** The player's chunk after boot, and the middle cell of the board above it. */
const startAtBoard = async (page: Page): Promise<{ readonly key: string; readonly middle: Cell; readonly mesh: () => Promise<Mesh> }> => {
  await startGameSession(page, `meshes-${crypto.randomUUID()}`)
  await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')
  const { center } = await callQa<PerfMeshes>(page, 'perf.meshes')
  const key = `${center.cx},${center.cz}`
  const mesh = async (): Promise<Mesh> => (await callQa<PerfMeshes>(page, 'perf.meshes')).meshes[key]!
  await expect.poll(async () => (await mesh()) !== undefined).toBe(true)
  return { key, middle: [center.cx * 16 + 8, BOARD_Y, center.cz * 16 + 8], mesh }
}

test('solid ground and water are counted in separate meshes', { tag: ['@ledger:perf/fr-3.3'] }, async ({ page }) => {
  const { middle: [x, y, z], mesh } = await startAtBoard(page)
  const start = (await mesh()).quads

  await setBlock(page, 'stone', [x - 4, y, z])
  await expect.poll(async () => (await mesh()).quads.opaque).toBe(start.opaque + 6)
  expect((await mesh()).quads.water).toBe(start.water)

  // Glass around and below keeps the water from flowing.
  for (const [dx, dy, dz] of [[1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, -1, 0]] as const) {
    await setBlock(page, 'glass', [x + 3 + dx, y + dy, z + dz])
  }
  await setBlock(page, 'water', [x + 3, y, z])
  await expect.poll(async () => (await mesh()).quads.water).toBeGreaterThan(start.water)
  expect((await mesh()).quads.opaque).toBe(start.opaque + 6)
})

test('the six face directions darken by the same rule', { tag: ['@ledger:perf/fr-3.4'] }, async ({ page }) => {
  const { middle: [x, y, z], mesh } = await startAtBoard(page)
  const start = (await mesh()).ambientOcclusion
  type Direction = keyof typeof start
  const directions = Object.keys(start) as ReadonlyArray<Direction>
  expect(directions).toHaveLength(6)
  const added = async (): Promise<ReadonlyArray<ReadonlyArray<number>>> => {
    const now = (await mesh()).ambientOcclusion
    return directions.map((direction) => now[direction].map((count, level) => count - start[direction][level]!))
  }

  // One block at each corner of the middle one: the shape looks the same from all six sides.
  await setBlock(page, 'stone', [x, y, z])
  for (const dx of [-1, 1]) for (const dy of [-1, 1]) for (const dz of [-1, 1]) {
    await setBlock(page, 'stone', [x + dx, y + dy, z + dz])
  }
  // Nine blocks show nine faces each way.
  await expect.poll(async () => (await added()).map((counts) => counts.reduce((sum, count) => sum + count, 0))).toEqual(directions.map(() => 9))
  const counts = await added()
  for (const [index, direction] of directions.entries()) expect(counts[index], direction).toEqual(counts[0])
  expect(counts[0]!.slice(1).some((count) => count > 0), 'some faces are occluded').toBe(true)
})

test('changing one block re-meshes only the box around it', { tag: ['@ledger:perf/fr-4.1'] }, async ({ page }) => {
  const { key, middle: [x, y, z], mesh } = await startAtBoard(page)
  const [localX, localZ] = [x - Number(key.split(',')[0]) * 16, z - Number(key.split(',')[1]) * 16]
  const opaque = (await mesh()).quads.opaque
  const box = { min: [localX - 1, y - 1, localZ - 1], max: [localX + 2, y + 2, localZ + 2] }

  for (const [block, faces] of [['stone', 6], ['air', 0], ['stone', 6]] as const) {
    await setBlock(page, block, [x, y, z])
    await expect.poll(async () => {
      const { quads, remesh } = await mesh()
      return { opaque: quads.opaque, remesh }
    }, { message: block }).toEqual({ opaque: opaque + faces, remesh: { kind: 'partial', region: box } })
  }
})
