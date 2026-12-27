/**
 * Level of detail at a render distance of 8 chunks: full detail below 4 chunks,
 * one step coarser from 4 and coarsest at 8, by the larger of the two axes.
 */
import { expect, type Page } from '@playwright/test'

import type { PerfMeshes } from '../apps/web/qa-perf'
import { test } from './catalog/cases/measured'
import { callQa } from './helpers/qa'
import { titleSettingsButton } from './helpers/title'
import { startWorld, travel } from './helpers/world'

const RENDER_DISTANCE = 8
const COLUMNS = (2 * RENDER_DISTANCE + 1) ** 2
// The first frame waits for every column of the radius to be meshed under software WebGL.
const MESHING_MS = 120_000

type Meshes = PerfMeshes['meshes']
type Center = PerfMeshes['center']

const distanceOf = (key: string, center: Center): number => {
  const [cx, cz] = key.split(',').map(Number) as [number, number]
  return Math.max(Math.abs(cx - center.cx), Math.abs(cz - center.cz))
}

const levelAt = (distance: number): number => {
  if (distance < 4) return 0
  return distance < 8 ? 1 : 2
}

/** The meshes around the player, once every column is there at the level its distance asks for. */
const settledMeshes = async (page: Page, at: Center): Promise<Meshes> => {
  let meshes: Meshes = {}
  await expect.poll(async () => {
    const read = await callQa<PerfMeshes>(page, 'perf.meshes')
    meshes = read.meshes
    const wrong = Object.entries(meshes).filter(([key, { lod }]) => lod !== levelAt(distanceOf(key, read.center)))
    return { center: read.center, columns: Object.keys(meshes).length, wrong: wrong.map(([key, { lod }]) => `${key}: ${lod}`) }
  }, { timeout: MESHING_MS }).toEqual({ center: at, columns: COLUMNS, wrong: [] })
  return meshes
}

test('far chunks are simplified by distance while their water keeps full detail', {
  tag: ['@ledger:perf/fr-3.1', '@ledger:perf/fr-3.2'],
}, async ({ page }) => {
  test.setTimeout(3 * MESHING_MS)
  await page.goto('/')
  await titleSettingsButton(page).click()
  await page.locator('[data-render-distance]').fill(String(RENDER_DISTANCE))
  await expect(page.locator('body')).toHaveAttribute('data-player-settings-persistence', 'saved')
  await startWorld(page, `lod-${crypto.randomUUID()}`, 'normal', MESHING_MS)

  // Column 8,8 is ocean, and so is much of what surrounds it.
  await travel(page, { x: 8, z: 8 })
  const before = await settledMeshes(page, { cx: 0, cz: 0 })

  // Five chunks on, some coarse chunks are near and some near chunks are coarse.
  await travel(page, { x: 5 * 16 + 8, z: 8 })
  const after = await settledMeshes(page, { cx: 5, cz: 0 })

  // The outermost ring has no neighbour on one side, which changes its water on its own. It is also the only
  // ring at the coarsest level, so test/host-level-of-detail.test.ts compares the water of that level.
  const inner = Object.keys(before).filter((key) =>
    distanceOf(key, { cx: 0, cz: 0 }) < RENDER_DISTANCE && distanceOf(key, { cx: 5, cz: 0 }) < RENDER_DISTANCE)
  const changedLevel = inner.filter((key) => before[key]!.lod !== after[key]!.lod && before[key]!.quads.water > 0)
  expect(changedLevel.length).toBeGreaterThan(0)
  for (const key of changedLevel) expect(after[key]!.quads.water, `water of ${key}`).toBe(before[key]!.quads.water)

  const solid = (meshes: Meshes): number => changedLevel.reduce((sum, key) => sum + meshes[key]!.quads.opaque, 0)
  expect(solid(after), 'the ground of the same chunks does change with the level').not.toBe(solid(before))
})
