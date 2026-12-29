import { expect, type Page } from '@playwright/test'
import { BLOCK_TYPES, blockIdOf, type BlockType } from '@nerima-games/mc-kernel'
import { Option } from 'effect'

import { autopilotObservation } from '../../drivers/exec/observation.ts'
import { ensurePointerLock, lookAtPoint } from '../../drivers/navigate.ts'
import { test } from '../cases/measured.ts'
import { readSave } from './read-save'
import { openSave, type CatalogScene } from './sky-scene'

type Cell = readonly [number, number, number]

const FLOOR_Y = 199
const Y = FLOOR_Y + 1
const idOf = (block: BlockType): number => Option.getOrThrow(blockIdOf(block))
const chunksOf = <A>(all: ReadonlyArray<A>, size: number): ReadonlyArray<ReadonlyArray<A>> =>
  Array.from({ length: Math.ceil(all.length / size) }, (_, index) => all.slice(index * size, (index + 1) * size))

/** What a plant stands on, so that it cannot vanish for want of soil. */
const SOIL: Partial<Record<BlockType, BlockType>> = {
  sapling: 'dirt', dandelion: 'dirt', poppy: 'dirt', brown_mushroom: 'dirt', red_mushroom: 'dirt', tall_grass: 'dirt', fern: 'dirt',
  sugar_cane: 'dirt', cactus: 'sand', wheat_crop: 'farmland', potato_crop: 'farmland', nether_wart_crop: 'soul_sand',
  chorus_flower: 'end_stone', chorus_plant: 'end_stone', fire: 'netherrack',
}

const gameSeconds = async (page: Page): Promise<number> => (await autopilotObservation(page)).tick / 20
const playFor = async (page: Page, seconds: number): Promise<void> => {
  const until = await gameSeconds(page) + seconds
  await expect.poll(() => gameSeconds(page), { intervals: [100], timeout: 600_000 }).toBeGreaterThanOrEqual(until)
}

const rightClickAt = async (page: Page, target: { readonly x: number; readonly y: number; readonly z: number }): Promise<void> => {
  await page.keyboard.press('Digit1')
  await ensurePointerLock(page)
  await lookAtPoint(page, target)
  await page.mouse.down({ button: 'right' })
  await page.mouse.up({ button: 'right' })
}

const SOURCE: Cell = [8, Y, 8]
/** The cell the player looks across to reach the source. */
const SIGHT: Cell = [9, Y, 9]
const keyOf = (cell: Cell): string => cell.join(',')

/** Four channels leave the source; every wall cell along them, up to `reach` steps out, holds a block under test. */
const channels = (reach: number): { readonly open: ReadonlySet<string>; readonly walls: ReadonlyArray<{ readonly cell: Cell; readonly beside: Cell }> } => {
  const open = new Set([keyOf(SOURCE), keyOf(SIGHT)])
  const walls = new Map<string, { readonly cell: Cell; readonly beside: Cell }>()
  for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
    for (let step = 1; step <= reach; step += 1) {
      const beside: Cell = [8 + dx * step, Y, 8 + dz * step]
      open.add(keyOf(beside))
      for (const side of [-1, 1]) {
        const cell: Cell = [beside[0] + dz * side, Y, beside[2] + dx * side]
        if (keyOf(cell) !== keyOf(SIGHT) && !walls.has(keyOf(cell))) walls.set(keyOf(cell), { cell, beside })
      }
    }
  }
  return { open, walls: [...walls.values()] }
}

/** Java Edition's flowing water and lava break these and take their place. Any other judged block stops them. */
const WASHED_AWAY: ReadonlySet<BlockType> = new Set<BlockType>([
  'torch', 'cobweb', 'sapling', 'dandelion', 'poppy', 'brown_mushroom', 'red_mushroom', 'tall_grass', 'fern', 'rail', 'powered_rail',
  'wheat_crop', 'potato_crop', 'nether_wart_crop', 'redstone_wire', 'redstone_torch', 'redstone_wall_torch', 'lever', 'stone_button',
  'repeater', 'comparator', 'fire', 'wither_skeleton_skull',
])
const FLUIDS: ReadonlyArray<BlockType> = ['water', 'lava']
const NO_EXPECTATION: ReadonlyArray<BlockType> = [
  'sugar_cane', 'cactus', 'lily_pad', 'kelp', 'seagrass', 'amethyst_cluster', 'piston_head', 'chorus_flower', 'chorus_plant', 'end_rod', 'end_crystal',
]
const CHANGED_BY_LAVA: ReadonlyArray<BlockType> = [
  'oak_log', 'oak_planks', 'oak_leaves', 'oak_stairs', 'door', 'door_open', 'bookshelf', 'coal_block', 'tnt', 'ice',
]
const SOLID_BLOCKS = BLOCK_TYPES.filter((block) => block !== 'air' && !FLUIDS.includes(block))

for (const { fluid, bucket, reach, unjudged } of [
  { fluid: 'water', bucket: 'water_bucket', reach: 6, unjudged: NO_EXPECTATION },
  // Lava spreads three blocks in the overworld; the last one is left out.
  { fluid: 'lava', bucket: 'lava_bucket', reach: 2, unjudged: [...NO_EXPECTATION, ...CHANGED_BY_LAVA] },
] as const) {
  const { open, walls } = channels(reach)
  const judged = SOLID_BLOCKS.filter((block) => !(unjudged as ReadonlyArray<BlockType>).includes(block))

  for (const [index, blocks] of chunksOf(judged, walls.length).entries()) {
    test(`t3/X-14 ${fluid} beside ${blocks[0]!} to ${blocks.at(-1)!} (group ${String(index + 1)})`, { tag: '@catalog:t3/X-14' }, async ({ page }) => {
      const placed = blocks.map((block, at) => ({ block, ...walls[at]! }))
      const slab: Array<CatalogScene['blocks'][number]> = []
      for (let x = 1; x <= 15; x += 1) {
        for (let z = 1; z <= 15; z += 1) {
          slab.push([x, FLOOR_Y, z, idOf('stone')])
          if (!open.has(keyOf([x, Y, z]))) slab.push([x, Y, z, idOf('stone')])
        }
      }
      await openSave(page, [{ item: bucket }], {
        blocks: [
          ...slab,
          ...placed.flatMap(({ block, cell: [x, , z] }) => [
            [x, FLOOR_Y, z, idOf(SOIL[block] ?? 'stone')] as const,
            [x, Y, z, idOf(block)] as const,
          ]),
        ],
        feetPosition: { x: 10.5, y: Y + 1, z: 10.5 },
        ticks: 6000,
      })
      await rightClickAt(page, { x: 8.5, y: Y, z: 8.5 })
      await expect(page.locator('body'), 'the bucket is emptied').toHaveAttribute('data-bucket-result', /.+/)
      // The slowest flow here, lava over two blocks, takes three seconds.
      await playFor(page, 30)
      const world = await readSave(page)
      const blockAt = ([x, y, z]: Cell) => {
        const found = world.blockAt('overworld', { x, y, z })
        return found === 'not-saved' ? found : found.block
      }
      expect(blockAt(SOURCE), 'the fluid is poured').toBe(fluid)
      for (const { block, cell, beside } of placed) {
        expect.soft(blockAt(beside), `${fluid} reaches the cell beside ${block}`).toBe(fluid)
        if (WASHED_AWAY.has(block)) expect.soft(blockAt(cell), `${block} is washed away`).not.toBe(block)
        else expect.soft(blockAt(cell), `${block} stops the ${fluid}`).toBe(block)
      }
    })
  }

  test(`t3/X-14 ${fluid} beside blocks with no expectation`, { tag: '@catalog:t3/X-14' }, () => {
    test.skip(true, `not checked: what ${fluid} should do to ${[...FLUIDS, ...unjudged].join(', ')} is not settled here (some fluid interactions, water plants, blocks that burn or melt, odd shapes)`)
  })
}

/** Blast resistance of 100 and more in Java Edition. Everything else is 9 or less, which a blast beside it always breaks. */
const BLAST_PROOF: ReadonlySet<BlockType> = new Set<BlockType>([
  'obsidian', 'bedrock', 'water', 'lava', 'anvil', 'enchanting_table', 'ender_chest',
  'end_portal_frame', 'end_portal_frame_filled', 'end_portal', 'end_gateway',
])
/** An explosion that never happened would leave every blast-proof block in place, so a glass block has to go as well. */
const CONTROL = 'glass'
const CENTRE: Cell = [8, Y, 8]
const SIDES: ReadonlyArray<Cell> = [[7, Y, 8], [9, Y, 8], [8, Y, 7], [8, Y, 9]]
const CONTROL_CELL: Cell = [7, Y, 7]
const worn = (name: 'helmet' | 'chestplate' | 'leggings' | 'boots') => ({ item: `netherite_${name}` as const, enchantments: { protection: 4 } })
const ARMOR = { head: worn('helmet'), chest: worn('chestplate'), legs: worn('leggings'), feet: worn('boots') }

for (const source of ['tnt', 'creeper'] as const) {
  for (const blocks of chunksOf(BLOCK_TYPES.filter((block) => block !== 'air'), SIDES.length)) {
    test(`t3/X-15 ${source} beside ${blocks.join(', ')}`, { tag: '@catalog:t3/X-15' }, async ({ page }) => {
      const floor = Array.from({ length: 256 }, (_, index) => [index % 16, FLOOR_Y, Math.floor(index / 16), idOf('obsidian')] as const)
      const placed = blocks.map((block, at) => ({ block, cell: SIDES[at]! }))
      await openSave(page, source === 'tnt' ? [{ item: 'flint_and_steel' }] : [], {
        blocks: [
          ...floor,
          ...placed.flatMap(({ block, cell: [x, y, z] }) => [
            [x, FLOOR_Y, z, idOf(SOIL[block] ?? 'obsidian')] as const,
            [x, y, z, idOf(block)] as const,
          ]),
          [...CONTROL_CELL, idOf(CONTROL)],
          ...(source === 'tnt' ? [[...CENTRE, idOf('tnt')] as const] : []),
        ],
        // Beyond the block between them, close enough to light the TNT from above or to set the creeper off.
        feetPosition: { x: 8.5, y: Y, z: 10.7 },
        ticks: source === 'tnt' ? 6000 : 0,
        equipment: ARMOR,
        mobs: source === 'tnt' ? [] : [{ id: 'catalog-mob', kind: 'creeper', feetPosition: { x: 8.5, y: Y, z: 8.5 }, healthPoints: 20 }],
      })
      if (source === 'tnt') await rightClickAt(page, { x: 8.5, y: Y + 1, z: 8.4 })
      // Twice the fuse of TNT, the longer of the two.
      await playFor(page, 8)
      const world = await readSave(page)
      const blockAt = ([x, y, z]: Cell) => {
        const found = world.blockAt('overworld', { x, y, z })
        return found === 'not-saved' ? found : found.block
      }
      expect(blockAt(CONTROL_CELL), `the ${source} explodes`).not.toBe(CONTROL)
      for (const { block, cell } of placed) {
        if (BLAST_PROOF.has(block)) expect.soft(blockAt(cell), `${block} withstands the blast`).toBe(block)
        else expect.soft(blockAt(cell), `${block} is destroyed`).not.toBe(block)
      }
    })
  }
}
