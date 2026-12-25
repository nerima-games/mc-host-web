/**
 * Generated structures as the host loaded them. Coordinates are places of the
 * host's fixed world seed 20260728.
 */
import { expect, test, type Page } from '@playwright/test'

import { mineCurrentTarget, openTargetedChest } from './helpers/chest-interaction'
import { callQa, callQaWithFrames } from './helpers/qa'
import { waitForSimulationProgress } from './helpers/simulation-wait'
import { cellsOf } from './helpers/world-columns'
import { sliceOf } from './helpers/world-slice'
import { observeAt, recordStateChanges, startWorld, stateChangesOf, travel } from './helpers/world'

const LEGEND = {
  chest: 'C',
  cobblestone: '#',
  end_portal_frame: 'F',
  end_portal_frame_filled: 'F',
  lava: '~',
  oak_log: 'L',
  oak_planks: 'p',
  oak_stairs: '^',
  prismarine: 'P',
  sandstone: 'S',
}

// Each slice passes through a chest, from the layer above the structure to the layer below it.
const STRUCTURES = [
  {
    name: 'desert temple',
    chests: 4,
    bounds: { z: 2424, minX: -612, maxX: -590, minY: 71, maxY: 82 },
    slice: [
      '.......................',
      '.........SSSSS.........',
      '.......S.......S.......',
      '.....S...........S.....',
      '...S...............S...',
      '.SSSSSSSSSSSSSSSSSSSSS.',
      '........SSSSSSS........',
      '........S.....S........',
      '........SC...CS........',
      '........S.....S........',
      '........SSSSSSS........',
      '.......................',
    ],
  },
  {
    name: 'ocean monument',
    chests: 1,
    bounds: { z: 4320, minX: -2362, maxX: -2344, minY: 41, maxY: 51 },
    slice: [
      '...................',
      '......PPPPPPP......',
      '......P.....P......',
      '......P.....P......',
      '.P....P.....P....P.',
      '.P....P.....P....P.',
      '.P....P.....P....P.',
      '.P....P..C..P....P.',
      '.P....PPPPPPP....P.',
      '.P...............P.',
      '...................',
    ],
  },
  {
    name: 'woodland mansion',
    chests: 1,
    bounds: { z: 3767, minX: 664, maxX: 676, minY: 85, maxY: 91 },
    slice: [
      '.............',
      '.L^^^^^^^^^L.',
      '.L.........L.',
      '.L.........L.',
      '.L....C....L.',
      '.ppppppppppp.',
      '.............',
    ],
  },
  {
    name: 'shipwreck',
    chests: 2,
    bounds: { z: 1367, minX: 139, maxX: 157, minY: 54, maxY: 63 },
    slice: [
      '...................',
      '........^..........',
      '........L..........',
      '........L..^^^^^^..',
      '........L..L....L..',
      '.....C..L..L.C..L..',
      '.^ppppppLpppppppp^.',
      '.L...............L.',
      '.ppppppppppppppppp.',
      '...................',
    ],
  },
  {
    name: 'stronghold',
    chests: 1,
    bounds: { z: 200, minX: 119, maxX: 157, minY: 4, maxY: 14 },
    slice: [
      '.......................................',
      '...........................ppppppppppp.',
      '...........................p.........p.',
      '.#############.............p.........p.',
      '.#...........#.............p.........p.',
      '.#...........##############p.........p.',
      '.#...........#.............p.........p.',
      '.#...........#.............p#ppppppppp.',
      '.#.~.F...F.~.#..C.......#####..........',
      '.############################..........',
      '.......................................',
    ],
  },
] as const

type ChestSnapshot = {
  containerStorage: { containers: Array<{ id: string; slots: Array<{ item: string; count: number } | null> }> }
}

const chestsOf = async (page: Page) =>
  (await callQa<ChestSnapshot>(page, 'gameplay.snapshot')).containerStorage.containers

for (const { name, chests, bounds, slice } of STRUCTURES) {
  test(`loads the ${name} with loot in its chests`, { tag: ['@ledger:worldgen/structures'] }, async ({ page }, testInfo) => {
    await startWorld(page, `structure-${crypto.randomUUID()}`)

    const columns = await observeAt(page, Math.floor((bounds.minX + bounds.maxX) / 2), bounds.z)

    expect(sliceOf(columns, LEGEND, bounds)).toEqual(slice)
    const chestIds = columns.flatMap((column) => cellsOf(column).flatMap((block, y) =>
      block === 'chest' ? [`overworld:${String(column.x)},${String(y)},${String(column.z)}`] : []))
    expect(chestIds).toHaveLength(chests)
    const filled = (await chestsOf(page))
      .filter(({ slots }) => slots.some((slot) => slot !== null))
      .map(({ id }) => id)
    expect(filled).toEqual(expect.arrayContaining(chestIds))
    recordStateChanges(testInfo, await stateChangesOf(page))
  })
}

const reload = async (page: Page): Promise<void> => {
  await callQa(page, 'persistence.flush')
  await page.reload()
  await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')
}

test('keeps the stronghold chest as the player left it across reloads', async ({ page }) => {
  await startWorld(page, `stronghold-chest-${crypto.randomUUID()}`)
  // Two blocks west of the chest at (135, 6, 200), facing east and looking down at it.
  await travel(page, { x: 133, z: 200, pose: { y: 6, yawRadians: -Math.PI / 2, pitchRadians: -0.5 } })

  await openTargetedChest(page)
  const loot = await chestsOf(page)
  expect(loot).toHaveLength(1)
  expect(loot[0]?.slots.filter((slot) => slot !== null).length).toBeGreaterThan(0)
  await page.getByRole('button', { name: 'チェストを閉じる' }).click()

  await reload(page)
  await openTargetedChest(page)
  expect(await chestsOf(page)).toEqual(loot)
  await page.getByRole('button', { name: 'チェストを閉じる' }).click()

  await mineCurrentTarget(page)
  await waitForSimulationProgress(
    page,
    () => callQaWithFrames<ChestSnapshot>(page, 'gameplay.snapshot'),
    (snapshot) => snapshot.containerStorage.containers.length === 0,
    { description: 'stronghold chest destruction' },
  )

  // The saved chunk still has its loot marker, and must not get a second chest's worth of loot.
  await reload(page)
  expect(await chestsOf(page)).toEqual([])
})
