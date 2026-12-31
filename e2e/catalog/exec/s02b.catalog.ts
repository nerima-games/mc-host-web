import { expect, type Page } from '@playwright/test'
import { BLOCK_TYPES, blockIdOf, type BlockType } from '@nerima-games/mc-kernel'
import { Option } from 'effect'

import { lockPointer, lookAt } from '../../drivers/input'
import { test } from '../cases/measured.ts'
import { openSave, type CatalogScene } from './sky-scene'

const idOf = (block: BlockType) =>Option.getOrThrow(blockIdOf(block))
const VISIBLE = BLOCK_TYPES.filter((block) => block !== 'air')

const SIX_FACES: ReadonlySet<BlockType> = new Set([
  'stone', 'cobblestone', 'dirt', 'grass_block', 'sand', 'gravel', 'oak_log', 'oak_planks', 'oak_leaves', 'glass',
  'glowstone', 'bedrock', 'piston', 'snow', 'granite', 'diorite', 'andesite', 'deepslate', 'obsidian', 'smooth_basalt',
  'calcite', 'amethyst_block', 'amethyst_cluster', 'sandstone', 'prismarine', 'soul_sand', 'ice', 'farmland',
  'coal_ore', 'iron_ore', 'gold_ore', 'diamond_ore', 'redstone_ore', 'lapis_ore', 'emerald_ore',
  'deepslate_coal_ore', 'deepslate_iron_ore', 'deepslate_gold_ore', 'deepslate_diamond_ore', 'deepslate_redstone_ore',
  'deepslate_lapis_ore', 'deepslate_emerald_ore', 'coal_block', 'iron_block', 'gold_block', 'diamond_block',
  'redstone_block', 'lapis_block', 'emerald_block', 'wheat_crop', 'potato_crop', 'nether_wart_crop', 'redstone_wire',
  'redstone_torch', 'redstone_wall_torch', 'lever', 'stone_button', 'repeater', 'redstone_lamp', 'redstone_lamp_lit',
  'observer', 'comparator', 'dispenser', 'dropper', 'hopper', 'piston_head', 'end_stone', 'end_portal_frame',
  'end_portal_frame_filled', 'chorus_flower', 'chorus_plant', 'dragon_egg', 'end_crystal', 'end_gateway', 'end_rod',
  'end_stone_bricks', 'ender_chest', 'purpur_block', 'purpur_pillar', 'purpur_stairs', 'shulker_box', 'crafting_table',
  'furnace', 'chest', 'door', 'door_open', 'oak_stairs', 'anvil', 'cauldron', 'water_cauldron', 'bed', 'enchanting_table',
  'brewing_stand', 'tnt', 'nether_brick', 'netherrack', 'soul_soil', 'copper_ore', 'deepslate_copper_ore', 'bookshelf',
  'sticky_piston', 'copper_block', 'smoker', 'blast_furnace', 'spruce_log', 'spruce_leaves', 'jungle_log', 'jungle_leaves',
  'acacia_log', 'acacia_leaves',
])

const FEET = { x: 8.5, y: 200, z: 8.5 }
const EYE = { x: FEET.x, y: FEET.y + 1.62, z: FEET.z }

/**
 * Faces that Minecraft's own model leaves out as well, so that a full cube's six faces are too many to
 * ask for. A pair belongs here only when that model covers less than 2% of the picture.
 */
const LEFT_OUT_BY_MINECRAFT: ReadonlyArray<{ readonly block: BlockType, readonly face: string }> = [
  // 26.3 `block/cross.json`: two upright planes without thickness, which cover 0.00% from right below.
  { block: 'amethyst_cluster', face: 'bottom' },
]

/**
 * Six copies around one standpoint, so that looking around shows every face: the four
 * sides level with the eye, the bottom overhead, and the top below and to one side.
 */
const COPIES = [
  { face: 'south', cell: [8, 201, 5] },
  { face: 'north', cell: [8, 201, 11] },
  { face: 'west', cell: [11, 201, 8] },
  { face: 'east', cell: [5, 201, 8] },
  { face: 'bottom', cell: [8, 204, 8] },
  { face: 'top', cell: [11, 199, 11] },
] as const

/** The clock starts at midnight, 6000 ticks before Minecraft's, which starts at sunrise. */
const LIGHTS = [
  { name: 'noon', ticks: 12_000, sealed: false },
  { name: 'dusk', ticks: 18_500, sealed: false },
  { name: 'night', ticks: 0, sealed: false },
  { name: 'sealed', ticks: 12_000, sealed: true },
] as const
type Light = (typeof LIGHTS)[number]

/** The floor under the player, plus a closed stone shell around everything for the unlit level. */
const room = (sealed: boolean): CatalogScene['blocks'] => {
  const stone = idOf('stone')
  const blocks: Array<readonly [number, number, number, number]> = [[8, 199, 8, stone]]
  if (!sealed) return blocks
  for (let x = 2; x <= 14; x += 1) {
    for (let y = 196; y <= 207; y += 1) {
      for (let z = 2; z <= 14; z += 1) {
        if (x === 2 || x === 14 || y === 196 || y === 207 || z === 2 || z === 14) blocks.push([x, y, z, stone])
      }
    }
  }
  return blocks
}

/**
 * A plain board behind each copy, so that no moving cloud or sun is in the picture. The boards are
 * out of the player's reach, which keeps the outline of a targeted block off them.
 */
const BOARDS = [
  { from: [7, 200, 2], to: [9, 202, 2] },
  { from: [7, 200, 14], to: [9, 202, 14] },
  { from: [14, 200, 7], to: [14, 202, 9] },
  { from: [2, 200, 7], to: [2, 202, 9] },
  { from: [7, 208, 7], to: [9, 208, 9] },
  { from: [10, 197, 10], to: [19, 197, 19] },
] as const

const boards = (block: BlockType): CatalogScene['blocks'] => {
  const id = idOf(block === 'emerald_block' ? 'gold_block' : 'emerald_block')
  const blocks: Array<readonly [number, number, number, number]> = []
  for (const { from, to } of BOARDS) {
    for (let x = from[0]; x <= to[0]; x += 1) {
      for (let y = from[1]; y <= to[1]; y += 1) {
        for (let z = from[2]; z <= to[2]; z += 1) blocks.push([x, y, z, id])
      }
    }
  }
  return blocks
}

/** `copies` false leaves only what stands around the block. */
const openScene = async (page: Page, block: BlockType, light: Light, copies: boolean): Promise<void> => {
  await openSave(page, [], {
    blocks: [
      ...room(light.sealed),
      ...(light.name === 'noon' ? boards(block) : []),
      ...(copies ? COPIES.map(({ cell }) => [cell[0], cell[1], cell[2], idOf(block)] as const) : []),
    ],
    feetPosition: FEET,
    ticks: light.ticks,
  })
  await lockPointer(page)
}

const aim = async (page: Page, [x, y, z]: readonly [number, number, number]): Promise<void> => {
  const dx = x + 0.5 - EYE.x
  const dy = y + 0.5 - EYE.y
  const dz = z + 0.5 - EYE.z
  const flat = Math.hypot(dx, dz)
  const pitch = flat === 0 ? Math.sign(dy) * (Math.PI / 2 - 0.01) : Math.atan2(dy, flat)
  await lookAt(page, flat === 0 ? 0 : Math.atan2(-dx, -dz), pitch)
}

/** The middle of the view, clear of the hotbar and the status bars. */
const CLIP = { x: 560, y: 280, width: 160, height: 160 }

/**
 * Share of pixels that differ between two captures. With `solid`, a pixel counts only when all its
 * neighbours differ too: the outline of a targeted block is one pixel wide and shows without the block.
 */
const changedShare = (page: Page, shot: Buffer, other: Buffer, solid = false): Promise<number> => page.evaluate(async ({ images, whole }) => {
  const pixels = await Promise.all(images.map(async (data) => {
    // The page's content security policy refuses to fetch a data URL.
    const bytes = Uint8Array.from(atob(data), (char) => char.charCodeAt(0))
    const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }))
    const context = new OffscreenCanvas(bitmap.width, bitmap.height).getContext('2d')!
    context.drawImage(bitmap, 0, 0)
    return context.getImageData(0, 0, bitmap.width, bitmap.height)
  }))
  const [first, second] = pixels as [ImageData, ImageData]
  const { width, height } = first
  const differs = (x: number, y: number): boolean => {
    if (x < 0 || y < 0 || x >= width || y >= height) return false
    const at = (y * width + x) * 4
    const delta = Math.abs(first.data[at]! - second.data[at]!)
      + Math.abs(first.data[at + 1]! - second.data[at + 1]!)
      + Math.abs(first.data[at + 2]! - second.data[at + 2]!)
    return delta > 24
  }
  const around = whole ? [-1, 0, 1] : [0]
  let changed = 0
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if (around.every((dy) => around.every((dx) => differs(x + dx, y + dy)))) changed += 1
    }
  }
  return changed / (width * height)
}, { images: [shot.toString('base64'), other.toString('base64')], whole: solid })

const capture = async (page: Page, cell: readonly [number, number, number]): Promise<Buffer> => {
  await aim(page, cell)
  return page.screenshot({ clip: CLIP })
}

/** mc-render's chunk shader swaps the pictures of these blocks on this schedule. */
const PICTURES_PER_SECOND: Partial<Record<BlockType, number>> = { fire: 2, lava: 1, nether_portal: 1, end_portal: 1, end_gateway: 1 }
const SAME_PICTURE_ATTEMPTS = 40

/** How many pictures the renderer's clock has started; with `next`, right after another one comes up. */
const startedPictures = (page: Page, picturesPerSecond: number, next: boolean): Promise<number> => page.evaluate(({ perSecond, wait }) => {
  const read = (): number => {
    const secs = document.querySelector('[data-texture-animation-secs]')?.getAttribute('data-texture-animation-secs')
    const count = Math.floor(Number(secs ?? Number.NaN) * perSecond)
    if (Number.isNaN(count)) throw new Error('the renderer reports no texture animation time')
    return count
  }
  const first = read()
  if (!wait) return first
  return new Promise<number>((resolve, reject) => {
    const deadline = performance.now() + 30_000
    const tick = (): void => {
      const count = read()
      // One more frame, so that the picture is on screen and not only on the renderer's clock.
      if (count !== first) requestAnimationFrame(() => { resolve(count) })
      else if (performance.now() > deadline) reject(new Error('the block did not change its picture in 30 s'))
      else requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  })
}, { perSecond: picturesPerSecond, wait: next })

const captureTwice = async (page: Page): Promise<readonly [Buffer, Buffer]> =>
  [await page.screenshot({ clip: CLIP }), await page.screenshot({ clip: CLIP })]

/** Both captures show one picture of the block. A whole cycle apart they would too, but the sky changes meanwhile. */
const captureSamePictureTwice = async (page: Page, picturesPerSecond: number): Promise<readonly [Buffer, Buffer]> => {
  for (let attempt = 0; attempt < SAME_PICTURE_ATTEMPTS; attempt += 1) {
    const picture = await startedPictures(page, picturesPerSecond, true)
    const shots = await captureTwice(page)
    if (await startedPictures(page, picturesPerSecond, false) === picture) return shots
  }
  throw new Error(`two captures never fitted into one picture in ${String(SAME_PICTURE_ATTEMPTS)} attempts`)
}

for (const block of VISIBLE) {
  for (const light of LIGHTS) {
    // Only daylight tells a block from its background, so only those tests count towards G-01's appearance.
    const tag = light.name === 'noon' ? ['@catalog:t3/X-16', '@catalog:t2/G-01/S02b'] : ['@catalog:t3/X-16']
    test(`t3/X-16 faces at ${light.name}: ${block}`, { tag }, async ({ page }, info) => {
      const empty: Buffer[] = []
      if (light.name === 'noon') {
        await openScene(page, block, light, false)
        for (const { cell } of COPIES) empty.push(await capture(page, cell))
      }
      await openScene(page, block, light, true)
      const problems: string[] = []
      const hidden: string[] = []
      const picturesPerSecond = PICTURES_PER_SECOND[block]
      for (const [index, { face, cell }] of COPIES.entries()) {
        await aim(page, cell)
        const [shot, again] = await (picturesPerSecond === undefined ? captureTwice(page) : captureSamePictureTwice(page, picturesPerSecond))
        await info.attach(`${block}-${light.name}-${face}`, { body: shot, contentType: 'image/png' })
        const flicker = await changedShare(page, shot, again)
        if (flicker > 0.02) problems.push(`${face}: ${(flicker * 100).toFixed(1)}% of pixels change between two captures`)
        const background = empty[index]
        if (background === undefined) continue
        const changed = await changedShare(page, shot, background, true)
        info.annotations.push({ type: 'face', description: `${face} changed=${changed.toFixed(3)} flicker=${flicker.toFixed(3)}` })
        if (changed < 0.02) hidden.push(face)
      }
      const wanted = hidden.length === COPIES.length
        ? hidden
        : hidden.filter((face) => SIX_FACES.has(block) && !LEFT_OUT_BY_MINECRAFT.some((pair) => pair.block === block && pair.face === face))
      problems.push(...wanted.map((face) => `${face}: not visible`))
      expect(problems).toEqual([])
    })
  }
}

// A skipped test keeps a case with no failing block at not-run: what is left has no judge yet.
test('t3/X-16 not covered', { tag: ['@catalog:t3/X-16', '@catalog:t2/G-01/S02b'] }, () => {
  test.skip(true, 'not checked: tile identification, transparency and HUD overlap (no reference images), faces in dusk, night and unlit scenes')
})
