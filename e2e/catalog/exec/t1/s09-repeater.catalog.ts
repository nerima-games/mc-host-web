import { expect } from '@playwright/test'

import type { RedstoneEvent } from '../../../../apps/web/qa-t1-history'
import { observe } from '../../../drivers/observe'
import { test } from '../../cases/measured'
import { advance, cell, lever, openCircuit, put, useFloorPart, Y } from './s09-redstone-scene'

type History = { readonly redstone: ReadonlyArray<RedstoneEvent>; readonly redstoneOverflow: boolean }
const at = (event: RedstoneEvent, x: number, y: number, z: number): boolean =>
  event.dimension === 'overworld' && event.position.x === x && event.position.y === y && event.position.z === z && event.lit

for (const delay of [1, 2, 3, 4] as const) {
  test(`O-05 repeater delay ${String(delay)} is measured in ticks`, { tag: ['@catalog:t1/O-05'] }, async ({ page }) => {
    await openCircuit(page, {
      t1History: true,
      player: { x: 7.5, z: 11.5 },
      blocks: [
        lever(cell(7, 9)), put(cell(7, 9, Y + 1), 'redstone_lamp'),
        put(cell(8, 9), 'repeater', { facing: 'east', powered: false, delay, locked: false }),
        put(cell(9, 9), 'redstone_lamp'),
      ],
    })
    await advance(page, 1)
    const before = await observe<History>(page, 'persistence.t1History')
    expect(before.redstoneOverflow).toBe(false)
    await useFloorPart(page, cell(7, 9))
    await advance(page, 2)
    const after = await observe<History>(page, 'persistence.t1History')
    expect(after.redstoneOverflow).toBe(false)
    const events = after.redstone.slice(before.redstone.length)
    const input = events.find((event) => at(event, 7, Y + 1, 9))
    const output = events.find((event) => at(event, 9, Y, 9))
    expect(input, 'input lamp turns on').toBeDefined()
    expect(output, 'output lamp turns on').toBeDefined()
    expect(output!.tick - input!.tick, 'repeater delay in game ticks').toBe(delay * 2)
  })
}
