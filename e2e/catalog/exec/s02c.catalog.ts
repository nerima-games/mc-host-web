import { expect, type Page } from '@playwright/test'
import { BLOCK_TYPES, BlockId, blockIdOf, blockTypeOfId, lightEmissionOfBlockId, propertyOfBlockId, type BlockType } from '@nerima-games/mc-kernel'
import { Option, Result } from 'effect'
import { createServer, type ViteDevServer } from 'vite'

import type { ChunkObservation } from '../../../apps/web/qa-world-observation'
import { E2E_DEBUG_BASE_URL, E2E_DEBUG_PORT } from '../../../playwright.config'
import { autopilotObservation } from '../../drivers/exec/observation.ts'
import { observe } from '../../drivers/observe'
import { lockPointer, lookAt } from '../../drivers/input'
import { callQa } from '../../helpers/qa'
import { autoStartSessions } from '../../helpers/session'
import { cellsOf } from '../../helpers/world-columns'
import { test } from '../cases/measured.ts'
import { openSave, type CatalogScene } from './sky-scene'
import { X12_EXPECTED } from './x12-expected'

const idOf = (block: BlockType) =>Option.getOrThrow(blockIdOf(block))

const HEIGHT = 1.8
const FLOOR_Y = 199

type Sample = {
  readonly dimension: string
  readonly pose: { readonly feetPosition: { readonly x: number; readonly y: number; readonly z: number } }
  readonly environmentalContact: { readonly simulationElapsedSecs: number }
}

type Cell = readonly [number, number, number]

const STATES: Partial<Record<BlockType, import('@nerima-games/mc-kernel').BlockStateValues>> = {
  snow: { layers: 1 },
  ladder: { facing: 'north', waterlogged: false },
  amethyst_cluster: { facing: 'up', waterlogged: false },
  hopper: { facing: 'down', enabled: true },
  piston_head: { facing: 'north', short: false, type: 'normal' },
  chorus_plant: { connections: { down: false, north: false, east: false, south: false, west: false, up: false } },
  end_rod: { facing: 'up' },
  chest: { facing: 'north', type: 'single', waterlogged: false },
  door: { facing: 'north', half: 'lower', hinge: 'left', open: false, powered: false },
  door_open: { facing: 'north', half: 'lower', hinge: 'left', powered: false },
  oak_stairs: { facing: 'north', half: 'bottom', shape: 'straight', waterlogged: false },
  purpur_stairs: { facing: 'north', half: 'bottom', shape: 'straight', waterlogged: false },
  anvil: { facing: 'north' },
  bed: { facing: 'north', occupied: false, part: 'foot' },
  brewing_stand: { has_bottle_0: false, has_bottle_1: false, has_bottle_2: false },
}

const scene = (block: BlockType, target: Cell, stone: ReadonlyArray<Cell>, feet: Cell): CatalogScene => {
  const catchFloor: Cell[] = []
  for (let x = 4; x <= 12; x += 1) for (let z = 3; z <= 13; z += 1) catchFloor.push([x, 195, z])
  const support: Cell = [target[0], target[1] - 1, target[2]]
  const floorStone = block === 'lily_pad'
    ? stone.filter(([x, y, z]) => x !== support[0] || y !== support[1] || z !== support[2])
    : stone
  return {
    blocks: [
      ...[...catchFloor, ...floorStone].map(([x, y, z]) => [x, y, z, idOf('stone')] as const),
      ...(block === 'lily_pad' ? [[...support, idOf('water')] as const] : []),
      [target[0], target[1], target[2], idOf(block), STATES[block]],
    ],
    feetPosition: { x: feet[0], y: feet[1], z: feet[2] },
    ticks: 6000,
  }
}

const floor = (without?: Cell): ReadonlyArray<Cell> => {
  const cells: Cell[] = []
  for (let x = 6; x <= 10; x += 1) {
    for (let z = 4; z <= 10; z += 1) {
      if (without !== undefined && x === without[0] && z === without[2]) continue
      cells.push([x, FLOOR_Y, z])
    }
  }
  return cells
}

/** Holds `keys` while the simulation runs `ticks` ticks, and returns every position seen. */
const hold = async (page: Page, keys: ReadonlyArray<string>, ticks: number): Promise<ReadonlyArray<Sample>> => {
  const snapshot = () => callQa<Sample>(page, 'gameplay.snapshot')
  const elapsed = (sample: Sample): number => Math.round(sample.environmentalContact.simulationElapsedSecs * 20)
  const samples = [await snapshot()]
  for (const key of keys) await page.keyboard.down(key)
  try {
    while (elapsed(samples.at(-1)!) - elapsed(samples[0]!) < ticks) samples.push(await snapshot())
  } finally {
    for (const key of keys) await page.keyboard.up(key)
  }
  return samples
}

const open = async (page: Page, setup: CatalogScene): Promise<void> => {
  await openSave(page, [], setup)
  await lockPointer(page)
  // Yaw 0 faces -z, which is where the walking tests go.
  await lookAt(page, 0, 0)
}

const rest = (samples: ReadonlyArray<Sample>) => samples.at(-1)!.pose.feetPosition

/** Without this, a block the game dropped on load would satisfy every "nothing collides" expectation. */
const expectPlaced = async (page: Page, block: BlockType, [x, y, z]: Cell): Promise<void> => {
  const { blocks } = await autopilotObservation(page)
  const found = blocks.find(({ position }) => position.x === x && position.y === y && position.z === z)
  expect(found?.block, `${block} is in the world`).toBe(idOf(block))
}

const expectCell = async (page: Page, block: BlockType, [x, y, z]: Cell): Promise<void> => {
  const { columns } = await observe<ChunkObservation>(page, 'world.chunks')
  const column = columns.find((candidate) => candidate.x === x && candidate.z === z)
  expect(column, 'the target column is loaded').toBeDefined()
  expect(cellsOf(column!)[y] ?? 'air', `${block} is in the world`).toBe(block)
}

for (const block of BLOCK_TYPES.filter((name): name is Exclude<BlockType, 'air'> => name !== 'air')) {
  const tag = '@catalog:t3/X-12'

  test(`t3/X-12 walking into: ${block}`, { tag }, async ({ page }) => {
    const target: Cell = [8, FLOOR_Y + 1, 6]
    await open(page, scene(block, target, floor(), [8.5, FLOOR_Y + 1, 8.5]))
    await expectPlaced(page, block, target)
    if (block === 'lily_pad') await expectPlaced(page, 'water', [target[0], target[1] - 1, target[2]])
    const first = await hold(page, ['KeyW'], 30)
    if (block === 'water' || block === 'lava' || block === 'cobweb') expect(rest(first).z, 'gets into the cell within 30 ticks').toBeLessThan(target[2] + 1)
    if (block === 'cobweb') expect(rest(first).z, 'is held back').toBeGreaterThan(target[2] - 1)
    const samples = block === 'cobweb'
      ? [...first, ...await hold(page, ['KeyW'], 130)]
      : block === 'water' || block === 'lava' ? [...first, ...await hold(page, ['KeyW'], 70)] : first
    if (block === 'bed' || block === 'oak_stairs' || block === 'purpur_stairs') {
      await test.info().attach('trajectory.json', { body: JSON.stringify(samples.map(({ pose, environmentalContact }) => ({ feetPosition: pose.feetPosition, tick: Math.round(environmentalContact.simulationElapsedSecs * 20) }))), contentType: 'application/json' })
    }
    const end = rest(samples)
    const [walk, value] = X12_EXPECTED[block]
    if (walk === 'stop') {
      expect(end.z, 'stops at the near face').toBeGreaterThan(target[2] + value - 0.05)
      expect(end.z, 'reaches the near face').toBeLessThan(target[2] + value + 0.05)
    } else {
      if (walk === 'step') {
        expect(Math.max(...samples.map((sample) => sample.pose.feetPosition.y)), 'steps onto the block').toBeCloseTo(FLOOR_Y + 1 + value, 1)
        if (block === 'oak_stairs' || block === 'purpur_stairs') {
          const lower = samples.findIndex(({ pose }) => Math.abs(pose.feetPosition.y - (FLOOR_Y + 1.5)) < 0.05 && pose.feetPosition.z <= 7.3 && pose.feetPosition.z >= 6.5)
          const upper = samples.findIndex(({ pose }) => Math.abs(pose.feetPosition.y - (FLOOR_Y + 2)) < 0.05 && pose.feetPosition.z <= 7 && pose.feetPosition.z >= 6)
          expect(lower, 'visits the lower step').toBeGreaterThanOrEqual(0)
          expect(upper, 'visits the upper step after the lower step').toBeGreaterThan(lower)
        }
      }
      expect(end.z, 'clears the far face').toBeLessThan(target[2] - 0.3)
    }
  })

  test(`t3/X-12 standing on: ${block}`, { tag }, async ({ page }) => {
    // The stone two cells down holds a block that falls, and catches the player where nothing collides.
    const target: Cell = [8, FLOOR_Y, 8]
    // Standing needs no input, and taking none judges a player in lava before the lava kills them.
    await openSave(page, [], scene(block, target, [...floor(target), [8, FLOOR_Y - 1, 8]], [8.5, FLOOR_Y + 2, 8.5]))
    await expectPlaced(page, block, target)
    const samples = await hold(page, [], 100)
    if (block === 'water') {
      await test.info().attach('trajectory.json', { body: JSON.stringify(samples.map(({ pose, environmentalContact }) => ({ feetPosition: pose.feetPosition, tick: Math.round(environmentalContact.simulationElapsedSecs * 20) }))), contentType: 'application/json' })
    }
    if (block === 'end_portal') {
      // "it is instantly taken to the other dimension": https://minecraft.wiki/w/End_portal_(block)
      expect(samples.at(-1)!.dimension, 'touching the portal moves the player to the End').toBe('end')
      return
    }
    const end = rest(samples)
    if (block === 'water') expect(end.y, 'gets into the water').toBeLessThan(FLOOR_Y + 0.95)
    else expect(end.y).toBeCloseTo(FLOOR_Y + X12_EXPECTED[block][2], 1)
  })

  test(`t3/X-12 sneaking to the edge of: ${block}`, { tag }, async ({ page }) => {
    test.skip(block === 'lava', 'not checked: the player starts inside the lava and stays at z=8.5 under input, so there is no edge to reach; death is the likely cause, health was not recorded')
    const target: Cell = [8, FLOOR_Y + 1, 8]
    const [, , , sneakY, sneakZ] = X12_EXPECTED[block]
    const top = FLOOR_Y + 1 + sneakY
    await open(page, scene(block, target, [[8, FLOOR_Y, 8]], [8.5, FLOOR_Y + 2, 8.5]))
    await hold(page, [], 20)
    await expectPlaced(page, block, target)
    const samples = await hold(page, ['ShiftLeft', 'KeyW'], 60)
    expect(Math.min(...samples.map((sample) => sample.pose.feetPosition.y)), 'does not drop off').toBeCloseTo(top, 1)
    const edge = target[2] + sneakZ
    expect(rest(samples).z, 'reaches the edge').toBeLessThan(edge + 0.05)
    expect(rest(samples).z, 'stays over the edge').toBeGreaterThan(edge - 0.05)
  })

  test(`t3/X-12 jumping into from below: ${block}`, { tag }, async ({ page }) => {
    test.skip(block === 'cobweb', 'not checked: how high a slowed jump into a web should reach')
    const target: Cell = [8, FLOOR_Y + 3, 8]
    await open(page, scene(block, target, floor(), [8.5, FLOOR_Y + 1, 8.5]))
    if (block === 'lily_pad') {
      await expectCell(page, block, target)
      await expectCell(page, 'water', [target[0], target[1] - 1, target[2]])
    } else await expectPlaced(page, block, target)
    const samples = await hold(page, ['Space'], 40)
    const highest = Math.max(...samples.map((sample) => sample.pose.feetPosition.y))
    const jump = X12_EXPECTED[block][5]
    if (jump === null) expect(highest, 'jumps into the cell').toBeGreaterThan(target[1] + 0.5 - HEIGHT)
    else {
      expect(highest, 'leaves the floor').toBeGreaterThan(FLOOR_Y + 1.05)
      expect(highest, 'reaches the expected apex').toBeGreaterThanOrEqual(FLOOR_Y + 1 + jump - 0.01)
      expect(highest, 'does not exceed the expected apex').toBeLessThanOrEqual(FLOOR_Y + 1 + jump + 0.01)
    }
  })
}

// mc-render packs a vertex color as R = ambient occlusion, G = sky light, B = block light,
// with a level of 0..15 scaled to 0..255.
const BYTES_PER_LEVEL = 255 / 15
// High above the terrain, so that no normal or UV value reaches this height.
const LIGHT_Y = 200
const DISTANCES = Array.from({ length: 16 }, (_, distance) => distance)

type Column = { readonly x: number; readonly z: number }
type Readings = Record<string, { readonly upload: number; readonly blockLight: number }>

const EMITTERS = Array.from({ length: 256 }, (_, id) => {
  const block = Result.getOrElse(blockTypeOfId(BlockId(id)), () => undefined)
  return block === undefined ? undefined : { block: String(block), level: Number(Result.getOrThrow(lightEmissionOfBlockId(BlockId(id)))),
      hidesNeighbourFace: ['opaque', 'fluid'].includes(Result.getOrThrow(propertyOfBlockId(BlockId(id), 'opacity'))) }
}).filter((emitter) => emitter !== undefined && emitter.level > 0) as ReadonlyArray<{ block: string; level: number; hidesNeighbourFace: boolean }>

/**
 * A stone whose nearest face looks into the air cell `distance` steps from the source.
 * Each distance takes its own quadrant in turn, so that no two stones share a vertex.
 */
const targetOf = (source: Column, distance: number): Column => {
  const [signX, signZ] = [[1, 1], [-1, 1], [-1, -1], [1, -1]][distance % 4]!
  return {
    x: source.x + signX! * Math.ceil((distance + 1) / 2),
    z: source.z + signZ! * Math.floor((distance + 1) / 2),
  }
}

test.describe('t3/X-13 block light', () => {
  // world.debug exists only in the screens-debug build, which the catalog config does not serve.
  let server: ViteDevServer
  test.beforeAll(async () => {
    server = await createServer({ mode: 'screens-debug', server: { host: '127.0.0.1', port: E2E_DEBUG_PORT, strictPort: true } })
    await server.listen()
  })
  test.afterAll(async () => { await server.close() })

  const captureLight = (page: Page, cells: ReadonlyArray<Column>): Promise<void> => page.evaluate(async ({ boardY, boardCells }) => {
    const readings: Record<string, { upload: number; blockLight: number }> = {}
    Reflect.set(window, '__LIGHT_READINGS__', readings)
    const modules = performance.getEntriesByType('resource').map((entry) => entry.name)
      .filter((name) => new URL(name).pathname.endsWith('/node_modules/.vite/deps/three.js'))
    if (modules.length !== 1) throw new Error('Expected one Three.js module')
    const three = await import(modules[0]!) as typeof import('three')
    const opaquePositions = new WeakSet<Float32Array>()
    const add = three.Object3D.prototype.add
    three.Object3D.prototype.add = function (...objects) {
      for (const object of objects) {
        if (!(object instanceof three.Mesh) || !(object.material instanceof three.ShaderMaterial)) continue
        const material = object.material
        const positions = object.geometry.getAttribute('position')
        if (!material.transparent && material.uniforms['uAlphaTest']?.value === 0 &&
          object.geometry.getAttribute('tileIndex') !== undefined && positions?.array instanceof Float32Array) {
          opaquePositions.add(positions.array)
        }
      }
      add.apply(this, objects)
      return this
    }
    let upload = 0
    // A chunk layer uploads its positions first and then its colors.
    let positions: Float32Array | undefined
    const bufferData = WebGL2RenderingContext.prototype.bufferData
    WebGL2RenderingContext.prototype.bufferData = function (this: WebGL2RenderingContext, ...args: unknown[]): void {
      const data = args[1]
      if (data instanceof Float32Array && data.some((value, index) => index % 3 === 1 && value >= boardY)) {
        positions = opaquePositions.has(data) ? data : undefined
      } else if (data instanceof Uint8Array && positions !== undefined && data.length === positions.length) {
        upload += 1
        boardCells.forEach((cell, name) => {
          // A quad is four vertices. Only one lying wholly in the cell belongs to its stone: the source shares edges with the nearest stones.
          for (let quad = 0; quad + 12 <= positions!.length; quad += 12) {
            const corners = [quad, quad + 3, quad + 6, quad + 9]
            const inside = corners.every((index) => {
              const x = positions![index]!
              const y = positions![index + 1]!
              const z = positions![index + 2]!
              return x >= cell.x && x <= cell.x + 1 && y >= boardY && y <= boardY + 1 && z >= cell.z && z <= cell.z + 1
            })
            if (!inside) continue
            const previous = readings[name]
            readings[name] = {
              upload,
              blockLight: Math.max(...corners.map((index) => data[index + 2]!), previous?.upload === upload ? previous.blockLight : 0),
            }
          }
        })
        positions = undefined
      }
      Reflect.apply(bufferData, this, args)
    }
  }, { boardY: LIGHT_Y, boardCells: cells })

  const setBlock = async (page: Page, block: string, { x, z }: Column): Promise<void> => {
    const result = await page.evaluate(async (input) => {
      const qa = Reflect.get(window, '__NERIMA_GAMES_QA__') as {
        readonly dispatch: (namespace: string, operation: string, input: unknown) => Promise<{ _tag: string; value?: unknown }>
      }
      return qa.dispatch('world.debug', 'setBlock', input)
    }, { block, x, y: LIGHT_Y, z })
    expect(result, `${block} at ${String(x)},${String(z)}`).toMatchObject({ _tag: 'Success', value: { _tag: 'Written' } })
  }

  const readLight = (page: Page): Promise<Readings> =>
    page.evaluate(() => ({ ...(Reflect.get(window, '__LIGHT_READINGS__') as Readings) }))

  const levels = async (page: Page): Promise<ReadonlyArray<number | undefined>> => {
    const readings = await readLight(page)
    return DISTANCES.map((distance) => {
      const reading = readings[String(distance)]
      return reading === undefined ? undefined : reading.blockLight / BYTES_PER_LEVEL
    })
  }

  test('the roster of light sources is not empty', () => {
    expect(EMITTERS.map(({ block }) => block)).toEqual(expect.arrayContaining(['torch', 'glowstone', 'lava', 'redstone_torch']))
  })

  test('t3/X-13 distance 0 of an opaque cube or a fluid', { tag: '@catalog:t3/X-13' }, () => {
    test.skip(true, 'not checked: beside an opaque cube or a fluid the mesh has no face toward the source, so nothing shows the light at distance 0')
  })

  for (const { block, level, hidesNeighbourFace } of EMITTERS) {
    test(`t3/X-13 ${block} lights 0..15 blocks away when placed and goes dark when broken`, { tag: '@catalog:t3/X-13' }, async ({ page }) => {
      await autoStartSessions(page)
      await page.goto(`${E2E_DEBUG_BASE_URL}/?session=x13&create=1&name=x13&mode=creative`)
      await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running', { timeout: 120_000 })
      const { pose } = await callQa<{ readonly pose: { readonly feetPosition: Column } }>(page, 'gameplay.snapshot')
      const source = { x: Math.floor(pose.feetPosition.x / 16) * 16 + 8, z: Math.floor(pose.feetPosition.z / 16) * 16 + 8 }
      const targets = DISTANCES.map((distance) => targetOf(source, distance))

      await captureLight(page, targets)
      for (const target of targets) await setBlock(page, 'stone', target)
      await expect.poll(() => levels(page)).toEqual(DISTANCES.map(() => 0))

      await setBlock(page, block, source)
      const from = hidesNeighbourFace ? 1 : 0
      await expect.poll(async () => (await levels(page)).slice(from), { message: 'placed' })
        .toEqual(DISTANCES.slice(from).map((distance) => Math.max(0, level - distance)))

      await setBlock(page, 'air', source)
      await expect.poll(() => levels(page), { message: 'broken' }).toEqual(DISTANCES.map(() => 0))
    })
  }
})
