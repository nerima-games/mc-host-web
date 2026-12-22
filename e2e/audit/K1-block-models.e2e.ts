/**
 * Reads the vertices the host uploads to WebGL, so the assertion is about the
 * mesh on screen rather than about a mesher called from the test.
 *
 * The board sits high above the terrain: no colour, UV or normal attribute can
 * reach those heights, so every captured triple is a position.
 */
import { expect, test } from '@playwright/test'

import { E2E_DEBUG_BASE_URL } from '../../playwright.config'
import { callQa } from '../helpers/qa'
import { startGameSession } from '../helpers/session'

const BOARD_Y = 200
const BOARD_LOCAL_Z = 8

// `stone` is the control: it shows the capture reports a full cube as a cube.
const BOARD = [
  { block: 'stone', localX: 1 },
  { block: 'torch', localX: 4 },
  { block: 'door', localX: 7 },
  { block: 'oak_stairs', localX: 10 },
] as const

type Vertex = readonly [number, number, number]

test.use({ baseURL: E2E_DEBUG_BASE_URL })

test('draws torches, doors and stairs as their own shapes instead of cubes', { tag: '@audit:K1/block-models' }, async ({ page }, testInfo) => {
  await page.addInitScript(({ boardY }) => {
    const captured: Array<[number, number, number]> = []
    Reflect.set(window, '__K1_VERTICES__', captured)
    const bufferData = WebGL2RenderingContext.prototype.bufferData
    WebGL2RenderingContext.prototype.bufferData = function (this: WebGL2RenderingContext, ...args: unknown[]): void {
      const data = args[1]
      if (data instanceof Float32Array) {
        for (let index = 0; index + 2 < data.length; index += 3) {
          const y = data[index + 1]!
          if (y >= boardY && y <= boardY + 2) captured.push([data[index]!, y, data[index + 2]!])
        }
      }
      Reflect.apply(bufferData, this, args)
    }
  }, { boardY: BOARD_Y })

  await startGameSession(page, `block-models-${crypto.randomUUID()}`)
  await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')

  const { pose } = await callQa<{ readonly pose: { readonly feetPosition: { readonly x: number; readonly z: number } } }>(page, 'gameplay.snapshot')
  const originX = Math.floor(pose.feetPosition.x / 16) * 16
  const originZ = Math.floor(pose.feetPosition.z / 16) * 16
  const cells = BOARD.map(({ block, localX }) => ({ block, x: originX + localX, z: originZ + BOARD_LOCAL_Z }))

  for (const cell of cells) {
    await page.evaluate(async (input) => {
      const qa = Reflect.get(window, '__NERIMA_GAMES_QA__') as {
        readonly dispatch: (namespace: string, operation: string, input: unknown) => Promise<{ _tag: string; value?: { _tag?: string }; error?: unknown }>
      }
      const result = await qa.dispatch('world.debug', 'setBlock', input)
      if (result._tag !== 'Success' || result.value?._tag !== 'Written') throw new Error(`setBlock failed: ${JSON.stringify(result)}`)
    }, { block: cell.block, x: cell.x, y: BOARD_Y, z: cell.z })
  }

  const verticesByBlock = async (): Promise<Record<string, Vertex[]>> => {
    const captured = await page.evaluate(() => Reflect.get(window, '__K1_VERTICES__') as Vertex[])
    return Object.fromEntries(cells.map((cell) => {
      const inside = captured.filter(([x, , z]) => x >= cell.x && x <= cell.x + 1 && z >= cell.z && z <= cell.z + 1)
      const relative = inside.map(([x, y, z]): Vertex => [x - cell.x, y - BOARD_Y, z - cell.z])
      return [cell.block, [...new Map(relative.map((vertex) => [vertex.join(','), vertex])).values()]]
    }))
  }

  await expect.poll(async () => Object.values(await verticesByBlock()).filter((vertices) => vertices.length === 0).length).toBe(0)
  const vertices = await verticesByBlock()

  const unitCube = [0, 1].flatMap((x) => [0, 1].flatMap((y) => [0, 1].map((z) => `${x},${y},${z}`)))
  expect(vertices['stone']!.map((vertex) => vertex.join(',')).sort()).toEqual(unitCube.sort())
  for (const block of ['torch', 'door', 'oak_stairs']) {
    expect(
      vertices[block]!.filter((vertex) => vertex.some((coordinate) => !Number.isInteger(coordinate))),
      `${block} has vertices off the cube corners`,
    ).not.toEqual([])
  }

  const changes = await page.evaluate(() => (Reflect.get(window, '__NERIMA_GAMES_QA__') as { readonly stateChangingQaCommands: number }).stateChangingQaCommands)
  testInfo.annotations.push({ type: 'qa-state-changes', description: String(changes) })
})
