import { expect, it } from 'vitest'

import { countInternalIds } from '../e2e/helpers/internal-ids'

it.each([
  ['minecraft:stone', 1],
  ['holding oak_log', 1],
  ['id mod2:iron_ore and end_portal', 2],
  ['日没まで 0:40', 0],
  ['Next automatic retry in 0:30', 0],
  ['Saved at 14:02', 0],
])('counts the internal ids in %s', (line, count) => {
  expect(countInternalIds([line])).toBe(count)
})
