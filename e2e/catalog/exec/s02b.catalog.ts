import { expect, type Page } from '@playwright/test'
import { BLOCK_TYPES, blockIdOf, propertyOfBlockId, type BlockType } from '@nerima-games/mc-kernel'
import { Option, Result } from 'effect'

import { lockPointer, lookAt } from '../../drivers/input'
import { test } from '../cases/measured.ts'
import { openSave, type CatalogScene } from './sky-scene'

const idOf = (block: BlockType) =>Option.getOrThrow(blockIdOf(block))
const VISIBLE = BLOCK_TYPES.filter((block) => block !== 'air')

/** A full cube has to show on every face; any other shape only has to show from somewhere. */
const isFullCube = (block: BlockType): boolean =>
  // A portal is a flat sheet, seen edge-on from four sides, although the kernel gives it a full cube's shape.
  block !== 'nether_portal'
  && Result.getOrThrow(propertyOfBlockId(idOf(block), 'renderKind')) === 'cube'
  && Result.getOrThrow(propertyOfBlockId(idOf(block), 'collisionShape')) === 'full'

const FEET = { x: 8.5, y: 200, z: 8.5 }
const EYE = { x: FEET.x, y: FEET.y + 1.62, z: FEET.z }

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

const LIGHTS = [
  { name: 'noon', ticks: 6000, sealed: false },
  { name: 'dusk', ticks: 12500, sealed: false },
  { name: 'night', ticks: 18000, sealed: false },
  { name: 'sealed', ticks: 6000, sealed: true },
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

const openScene = async (page: Page, block: BlockType | undefined, light: Light): Promise<void> => {
  const copies = block === undefined
    ? []
    : COPIES.map(({ cell }) => [cell[0], cell[1], cell[2], idOf(block)] as const)
  await openSave(page, [], { blocks: [...room(light.sealed), ...copies], feetPosition: FEET, ticks: light.ticks })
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

/** Share of pixels that differ between two captures. */
const changedShare = (page: Page, shot: Buffer, other: Buffer): Promise<number> => page.evaluate(async (images) => {
  const pixels = await Promise.all(images.map(async (data) => {
    // The page's content security policy refuses to fetch a data URL.
    const bytes = Uint8Array.from(atob(data), (char) => char.charCodeAt(0))
    const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }))
    const context = new OffscreenCanvas(bitmap.width, bitmap.height).getContext('2d')!
    context.drawImage(bitmap, 0, 0)
    return context.getImageData(0, 0, bitmap.width, bitmap.height).data
  }))
  const [first, second] = pixels as [Uint8ClampedArray, Uint8ClampedArray]
  let changed = 0
  for (let at = 0; at < first.length; at += 4) {
    const delta = Math.abs(first[at]! - second[at]!) + Math.abs(first[at + 1]! - second[at + 1]!) + Math.abs(first[at + 2]! - second[at + 2]!)
    if (delta > 24) changed += 1
  }
  return changed / (first.length / 4)
}, [shot.toString('base64'), other.toString('base64')])

/** mc-render's chunk shader swaps the flame's picture on this schedule, so two captures match only on the same picture. */
const FLAME = { picturesPerSecond: 2, pictures: 4 }
const FLAME_ATTEMPTS = 10

/** Counts the flame's pictures since the renderer's clock started. With `picture`, first waits until that one has just come up. */
const flameCount = (page: Page, picture?: number): Promise<number> => page.evaluate(({ picturesPerSecond, pictures, wanted }) => {
  const read = (): number => {
    const secs = document.querySelector('[data-texture-animation-secs]')?.getAttribute('data-texture-animation-secs')
    const count = Math.floor(Number(secs ?? Number.NaN) * picturesPerSecond)
    if (Number.isNaN(count)) throw new Error('the renderer reports no texture animation time')
    return count
  }
  if (wanted === undefined) return read()
  return new Promise<number>((resolve, reject) => {
    const deadline = performance.now() + 30_000
    let previous = read()
    const tick = (): void => {
      const count = read()
      // One more frame, so that the picture is on screen and not only on the renderer's clock.
      if (count !== previous && count % pictures === wanted) requestAnimationFrame(() => { resolve(count) })
      else if (performance.now() > deadline) reject(new Error(`flame picture ${String(wanted)} did not come up in 30 s`))
      else requestAnimationFrame(tick)
      previous = count
    }
    requestAnimationFrame(tick)
  })
}, { ...FLAME, wanted: picture })

const captureFlame = async (page: Page, picture: number): Promise<Buffer> => {
  for (let attempt = 0; attempt < FLAME_ATTEMPTS; attempt += 1) {
    const count = await flameCount(page, picture)
    const shot = await page.screenshot({ clip: CLIP })
    if (await flameCount(page) === count) return shot
  }
  throw new Error(`no capture of flame picture ${String(picture)} finished before the next one in ${String(FLAME_ATTEMPTS)} attempts`)
}

const capture = (page: Page, block: BlockType | undefined, copy: number): Promise<Buffer> =>
  block === 'fire' ? captureFlame(page, copy % FLAME.pictures) : page.screenshot({ clip: CLIP })

for (const block of VISIBLE) {
  for (const light of LIGHTS) {
    // Only daylight tells a block from its background, so only those tests count towards G-01's appearance.
    const tag = light.name === 'noon' ? ['@catalog:t3/X-16', '@catalog:t2/G-01/S02b'] : ['@catalog:t3/X-16']
    test(`t3/X-16 faces at ${light.name}: ${block}`, { tag }, async ({ page }, info) => {
      const empty: Buffer[] = []
      if (light.name === 'noon') {
        await openScene(page, undefined, light)
        for (const [index, { cell }] of COPIES.entries()) {
          await aim(page, cell)
          empty.push(await capture(page, undefined, index))
        }
      }
      await openScene(page, block, light)
      const problems: string[] = []
      const hidden: string[] = []
      for (const [index, { face, cell }] of COPIES.entries()) {
        await aim(page, cell)
        const shot = await capture(page, block, index)
        const again = await capture(page, block, index)
        await info.attach(`${block}-${light.name}-${face}`, { body: shot, contentType: 'image/png' })
        const flicker = await changedShare(page, shot, again)
        if (flicker > 0.02) problems.push(`${face}: ${(flicker * 100).toFixed(1)}% of pixels change between two captures`)
        const background = empty[index]
        if (background === undefined) continue
        const changed = await changedShare(page, shot, background)
        info.annotations.push({ type: 'face', description: `${face} changed=${changed.toFixed(3)} flicker=${flicker.toFixed(3)}` })
        if (changed < 0.02) hidden.push(`${face}: not visible`)
      }
      if (isFullCube(block) || hidden.length === COPIES.length) problems.push(...hidden)
      expect(problems).toEqual([])
    })
  }
}

// A skipped test keeps a case with no failing block at not-run: what is left has no judge yet.
test('t3/X-16 not covered', { tag: ['@catalog:t3/X-16', '@catalog:t2/G-01/S02b'] }, () => {
  test.skip(true, 'not checked: tile identification, transparency and HUD overlap (no reference images), faces in dusk, night and unlit scenes')
})
