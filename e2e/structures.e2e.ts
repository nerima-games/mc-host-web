/**
 * Generated structures as the host loaded them. Coordinates are places of the
 * host's fixed world seed 20260728.
 */
import { expect, test } from '@playwright/test'

import { cellsOf } from './helpers/world-columns'
import { sliceOf } from './helpers/world-slice'
import { observeAt, startWorld } from './helpers/world'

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

// Untagged: `worldgen/structures` also asks for loot in the chests, which waits for mc-sim's structure loot rolls.
for (const { name, chests, bounds, slice } of STRUCTURES) {
  test(`loads the ${name} with its chests`, async ({ page }) => {
    await startWorld(page, `structure-${crypto.randomUUID()}`)

    const columns = await observeAt(page, Math.floor((bounds.minX + bounds.maxX) / 2), bounds.z)

    expect(sliceOf(columns, LEGEND, bounds)).toEqual(slice)
    expect(columns.flatMap(cellsOf).filter((block) => block === 'chest')).toHaveLength(chests)
  })
}
