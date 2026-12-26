import { expect, type Page } from '@playwright/test'
import type { BlockType } from '@nerima-games/mc-kernel'
import { PNG } from 'pngjs'

import { lookAt } from '../../../drivers/input'
import { lookAtPoint, walkTo } from '../../../drivers/navigate'
import { observe } from '../../../drivers/observe'
import { cellsOf } from '../../../helpers/world-columns'
import type { ChunkObservation } from '../../../../apps/web/qa-world-observation'
import type { BlockAt } from '../../../../test/fixtures/catalog-save'
import { test } from '../../cases/measured'
import { readSave } from '../read-save'
import {
  advance, cell, click, elapsed, expectApprovedImage, expectSignal, lever, openCircuit, put, signal, snapshot, stored,
  useFloorPart, wire, within, Y,
} from './s09-redstone-scene'

const POWERED = 15
/** One frame runs at most ten 0.05 s ticks, so each end of a measured time can be this late. */
const FRAME_SECS = 0.5

const droppedCount = async (page: Page, item: string): Promise<number> =>
  (await snapshot(page)).entities.reduce((total, entity) => total + (entity.item === item ? entity.count ?? 0 : 0), 0)

/** The block the running game holds at a place, whether or not it is saved. */
const blockSeen = async (page: Page, { x, y, z }: BlockAt): Promise<string | undefined> => {
  const column = (await observe<ChunkObservation>(page, 'world.chunks')).columns.find((candidate) => candidate.x === x && candidate.z === z)
  return column === undefined ? undefined : cellsOf(column)[y] ?? 'air'
}

const expectSaved = async (page: Page, expected: ReadonlyArray<readonly [BlockAt, BlockType, string]>): Promise<void> => {
  const world = await readSave(page)
  for (const [at, block, what] of expected) {
    expect.soft(world.blockAt('overworld', at), what).toMatchObject({ block })
  }
}

test('O-01 a wire signal starts at 15 and is gone after 15 blocks', { tag: ['@catalog:t1/O-01'] }, async ({ page }) => {
  const rows = [{ z: 3, length: 15, end: 'redstone_lamp_lit' }, { z: 7, length: 16, end: 'redstone_lamp' }] as const
  await openCircuit(page, {
    player: { x: 2.5, z: 5.5 },
    blocks: rows.flatMap(({ z, length }) => [
      lever(cell(1, z)), ...wire(2, length + 1, z), put(cell(length + 2, z), 'redstone_lamp'),
    ]),
  })
  for (const { z } of rows) await expectSignal(page, cell(2, z), 0, `row ${String(z)} before the lever`)

  for (const { z, length } of rows) {
    await useFloorPart(page, cell(1, z))
    await expectSignal(page, cell(2, z), POWERED, `row ${String(z)}: the wire beside the lever`)
    const levels: (number | null)[] = []
    for (let x = 2; x <= length + 1; x += 1) levels.push(await signal(page, cell(x, z)))
    expect(levels, `row ${String(z)}`).toEqual(Array.from({ length }, (_, index) => POWERED - index))
  }
  await expectSaved(page, rows.map(({ z, length, end }) =>
    [cell(length + 2, z), end, `the lamp after ${String(length)} wires`] as const))

  for (const { z } of rows) {
    await useFloorPart(page, cell(1, z))
    await expectSignal(page, cell(2, z), 0, `row ${String(z)} after the lever is off`)
  }
  await expectSaved(page, rows.map(({ z, length }) =>
    [cell(length + 2, z), 'redstone_lamp', `the lamp after ${String(length)} wires, lever off`] as const))
})

test('O-02 a floor torch and a wall torch invert their block', { tag: ['@catalog:t1/O-02'] }, async ({ page }) => {
  const floorTorch = cell(4, 3, Y + 1)
  const wallTorch = cell(5, 3)
  const lamps = [cell(4, 2, Y + 1), cell(6, 3)]
  await openCircuit(page, {
    player: { x: 2.5, z: 5.5 },
    blocks: [
      lever(cell(2, 3)), ...wire(3, 3, 3), put(cell(4, 3), 'stone'),
      put(floorTorch, 'redstone_torch'), put(wallTorch, 'redstone_wall_torch', { facing: 'east' }),
      ...lamps.map((at) => put(at, 'redstone_lamp')),
    ],
  })
  const expectTorches = async (level: number, lamp: BlockType, when: string): Promise<void> => {
    await expectSignal(page, floorTorch, level, `floor torch, ${when}`)
    await expectSignal(page, wallTorch, level, `wall torch, ${when}`)
    await expectSaved(page, lamps.map((at, index) => [at, lamp, `lamp beside the ${index === 0 ? 'floor' : 'wall'} torch, ${when}`] as const))
  }
  await expectTorches(POWERED, 'redstone_lamp_lit', 'no input')
  await useFloorPart(page, cell(2, 3))
  await expectTorches(0, 'redstone_lamp', 'input on')
  await useFloorPart(page, cell(2, 3))
  await expectTorches(POWERED, 'redstone_lamp_lit', 'input off again')
})

test('O-03 a lever keeps its state until it is used again', { tag: ['@catalog:t1/O-03'] }, async ({ page }) => {
  await openCircuit(page, { player: { x: 2.5, z: 5.5 }, blocks: [lever(cell(2, 3)), ...wire(3, 3, 3)] })
  await expectSignal(page, cell(3, 3), 0, 'before')
  await useFloorPart(page, cell(2, 3))
  await expectSignal(page, cell(3, 3), POWERED, 'on')
  await advance(page, 5)
  expect(await signal(page, cell(3, 3)), 'still on 5 s later').toBe(POWERED)
  await useFloorPart(page, cell(2, 3))
  await expectSignal(page, cell(3, 3), 0, 'off')
  await advance(page, 5)
  expect(await signal(page, cell(3, 3)), 'still off 5 s later').toBe(0)
})

test('O-03 a stone button releases by itself after one second', { tag: ['@catalog:t1/O-03'] }, async ({ page }) => {
  await openCircuit(page, {
    player: { x: 2.5, z: 5.5 },
    blocks: [put(cell(2, 3), 'stone_button', { face: 'floor' }), ...wire(3, 3, 3)],
  })
  await expectSignal(page, cell(3, 3), 0, 'before')
  await useFloorPart(page, cell(2, 3))
  await expectSignal(page, cell(3, 3), POWERED, 'pressed', 1)
  const on = await elapsed(page)
  await expectSignal(page, cell(3, 3), 0, 'released', 5)
  // A stone button stays in for 20 game ticks.
  expect(Math.abs(await elapsed(page) - on - 1), 'distance from one second').toBeLessThanOrEqual(FRAME_SECS)
})

test('O-03 a pressure plate is on only while someone stands on it', { tag: ['@catalog:t1/O-03'] }, async ({ page }) => {
  await openCircuit(page, { player: { x: 2.5, z: 6.5 }, blocks: [put(cell(2, 3), 'pressure_plate'), ...wire(3, 3, 3)] })
  await expectSignal(page, cell(3, 3), 0, 'before')
  expect(await walkTo(page, { x: 2.5, y: Y, z: 3.5 }, { within: 0.2, timeoutMs: 120_000 }), 'reached the plate').toBe(true)
  await expectSignal(page, cell(3, 3), POWERED, 'standing on it')
  await advance(page, 5)
  expect(await signal(page, cell(3, 3)), 'still standing on it 5 s later').toBe(POWERED)
  expect(await walkTo(page, { x: 2.5, y: Y, z: 6.5 }, { within: 0.35, timeoutMs: 120_000 }), 'left the plate').toBe(true)
  await expectSignal(page, cell(3, 3), 0, 'after leaving')
})

test('O-03 a lever and a button work with an empty hand', { tag: ['@catalog:t1/O-03'] }, async ({ page }) => {
  await openCircuit(page, {
    player: { x: 3.5, z: 5.5 },
    slots: [],
    blocks: [
      lever(cell(2, 3)), put(cell(1, 3), 'redstone_wire'),
      put(cell(5, 3), 'stone_button', { face: 'floor' }), put(cell(6, 3), 'redstone_wire'),
    ],
  })
  await useFloorPart(page, cell(2, 3))
  expect.soft(await within(page, 3, () => signal(page, cell(1, 3)), (level) => level === POWERED), 'lever').toBe(POWERED)
  await useFloorPart(page, cell(5, 3))
  expect.soft(await within(page, 1, () => signal(page, cell(6, 3)), (level) => level === POWERED), 'button').toBe(POWERED)
})

type Row = { readonly lamp: BlockAt; readonly lever: BlockAt; readonly wire: BlockAt }

/** Mean of the red, green and blue values. */
const brightness = (image: Buffer): number => {
  const { data, width, height } = PNG.sync.read(image)
  let total = 0
  for (let index = 0; index < data.length; index += 4) total += data[index]! + data[index + 1]! + data[index + 2]!
  return total / (width * height * 3)
}

test('O-04 a lamp lights and goes out', { tag: ['@catalog:t1/O-04'] }, async ({ page }) => {
  const lamp = cell(3, 3)
  await openCircuit(page, { player: { x: 3.5, z: 5.2 }, blocks: [lever(cell(2, 3)), put(lamp, 'redstone_lamp')] })
  /** A square of the lamp's face, beside the crosshair. */
  const face = async (): Promise<number> => {
    // Straight at the lamp's south face from one block away: it fills this part of the view.
    await lookAtPoint(page, { x: 3.5, y: Y + 0.5, z: 4 })
    await advance(page, 1)
    return brightness(await page.screenshot({ clip: { x: 540, y: 330, width: 80, height: 80 } }))
  }
  await expectSaved(page, [[lamp, 'redstone_lamp', 'before']])
  const off = await face()
  await useFloorPart(page, cell(2, 3))
  await expectSaved(page, [[lamp, 'redstone_lamp_lit', 'lever on']])
  const on = await face()
  await useFloorPart(page, cell(2, 3))
  await expectSaved(page, [[lamp, 'redstone_lamp', 'lever off']])
  expect(on, 'a lit lamp is brighter').toBeGreaterThan(off)
})

test('O-04 a lamp at night looks like the lit one beside it only while its lever is on', { tag: ['@catalog:t1/O-04'] }, async ({ page }) => {
  // Left to right: always off, the one under test, always on. So each image shows a lit and an unlit lamp.
  const [dark, tested, lit] = [5, 9, 13].map((x) => ({ lamp: cell(x, 6), lever: cell(x, 12), wire: cell(x, 11) })) as [Row, Row, Row]
  await openCircuit(page, {
    // On two glass blocks, so that the view looks down on the lamps and holds neither the sky nor the floor's edge.
    player: { x: 9.5, y: Y + 2, z: 14.7 },
    ticks: 0,
    difficulty: 'peaceful',
    floor: 'diorite',
    blocks: [
      // One light level is drawn for a whole area of one block, so neighbours differ to show the light spread.
      ...Array.from({ length: 20 * 16 }, (_, index) => cell(index % 20, Math.floor(index / 20), Y - 1))
        .filter(({ x, z }) => (x + z) % 2 === 1).map((at) => put(at, 'calcite')),
      put(cell(9, 14), 'glass'), put(cell(9, 14, Y + 1), 'glass'),
      ...[dark, tested, lit].flatMap((row) => [
        lever(row.lever), put(row.lamp, 'redstone_lamp'),
        ...Array.from({ length: 5 }, (_, index) => put(cell(row.lamp.x, 7 + index), 'redstone_wire')),
      ]),
    ],
    on: [lit.lever],
  })
  /** The three lamps and their wires, clear of the crosshair and the held block. */
  const view = async (): Promise<Buffer> => {
    await lookAt(page, 0, -48 * Math.PI / 180)
    await advance(page, 1)
    return page.screenshot({ clip: { x: 340, y: 50, width: 600, height: 270 } })
  }
  const expectLamps = async (level: number, block: BlockType, what: string): Promise<void> => {
    await expectSignal(page, lit.wire, POWERED, `${what}: the wire that is always on`)
    await expectSignal(page, tested.wire, level, `${what}: the wire under test`)
    await expectSaved(page, [
      [dark.lamp, 'redstone_lamp', `${what}: left`], [tested.lamp, block, `${what}: middle`], [lit.lamp, 'redstone_lamp_lit', `${what}: right`],
    ])
  }
  await expectLamps(0, 'redstone_lamp', 'lever off')
  const off = await view()
  await useFloorPart(page, tested.lever)
  await expectLamps(POWERED, 'redstone_lamp_lit', 'lever on')
  const on = await view()
  expect(brightness(on), 'the view is brighter').toBeGreaterThan(brightness(off))

  await expectApprovedImage('O-04-off', off)
  await expectApprovedImage('O-04-on', on)
})

test('O-07 an observer pulses once for each change it sees', { tag: ['@catalog:t1/O-07'] }, async ({ page }) => {
  // The dropper turns each pulse into an item, so a pulse between two reads still counts.
  const dropper = cell(2, 3)
  await openCircuit(page, {
    player: { x: 4.5, z: 6.5 },
    blocks: [put(cell(3, 3), 'observer', { facing: 'east' }), put(dropper, 'dropper', { facing: 'west' })],
    stored: [{ at: dropper, kind: 'dropper', items: [['cobblestone', 9]] }],
  })
  await advance(page, 3)
  expect(await stored(page, dropper), 'no change, no pulse').toBe(9)
  await click(page, { x: 4.5, y: Y, z: 3.5 })
  expect(await within(page, 3, () => stored(page, dropper), (count) => count < 9), 'after a stone is placed').toBe(8)
  await advance(page, 3)
  expect(await stored(page, dropper), 'one pulse for one change').toBe(8)
})

const lockedHopper = { chest: cell(3, 3, Y + 2), hopper: cell(3, 3, Y + 1), below: cell(3, 3), lever: cell(3, 4, Y + 1) }

test('O-07 a hopper moves one item every 8 game ticks and stops while powered', { tag: ['@catalog:t1/O-07'] }, async ({ page }) => {
  const { chest, hopper, below } = lockedHopper
  await openCircuit(page, {
    player: { x: 3.5, z: 7.5 },
    blocks: [
      put(chest, 'chest'), put(hopper, 'hopper', { facing: 'down' }), put(below, 'chest'),
      put(cell(3, 4), 'stone'), lever(lockedHopper.lever),
    ],
    stored: [
      { at: chest, kind: 'chest', items: [['cobblestone', 10]] },
      { at: hopper, kind: 'hopper', items: [] },
      { at: below, kind: 'chest', items: [] },
    ],
    on: [lockedHopper.lever],
  })
  await advance(page, 3)
  expect([await stored(page, chest), await stored(page, below)], 'powered: nothing moves').toEqual([10, 0])

  await useFloorPart(page, lockedHopper.lever)
  await within(page, 3, () => stored(page, below), (count) => count >= 1)
  const first = await elapsed(page)
  expect(await within(page, 10, () => stored(page, below), (count) => count >= 10), 'all ten arrive').toBe(10)
  // Nine more items at 0.4 s each.
  expect(Math.abs(await elapsed(page) - first - 9 * 0.4), 'distance from 3.6 s').toBeLessThanOrEqual(2 * FRAME_SECS)
  expect(await stored(page, chest)).toBe(0)
})

test('O-07 a hopper points sideways and collects items dropped on it', { tag: ['@catalog:t1/O-07'] }, async ({ page }) => {
  // Level with the floor, two blocks ahead, where a thrown item comes to rest.
  const hopper = cell(3, 3, Y - 1)
  const chest = cell(4, 3, Y - 1)
  await openCircuit(page, {
    player: { x: 3.5, z: 5.5 },
    blocks: [put(hopper, 'hopper', { facing: 'east' }), put(chest, 'chest')],
    slots: [{ item: 'cobblestone', count: 1 }],
    stored: [{ at: hopper, kind: 'hopper', items: [['dirt', 1]] }, { at: chest, kind: 'chest', items: [] }],
  })
  expect(await within(page, 3, () => stored(page, chest), (count) => count === 1), 'the item inside goes east').toBe(1)
  await lookAtPoint(page, { x: 3.5, y: Y, z: 3.5 })
  await page.keyboard.press('KeyQ', { delay: 100 })
  const onHopper = async (): Promise<number> => (await snapshot(page)).entities.filter(({ item, feetPosition: { x, z } }) =>
    item === 'cobblestone' && Math.floor(x) === hopper.x && Math.floor(z) === hopper.z).length
  const landed = await within(page, 5, async () => await onHopper() + await stored(page, chest), (count) => count === 2)
  expect(landed, 'the dropped item lands on the hopper').toBe(2)
  expect(await within(page, 5, () => stored(page, chest), (count) => count === 2), 'the dropped item arrives too').toBe(2)
})

const REAR = 5
const COMPARATOR = cell(REAR, 5)
const OUTPUT = cell(REAR + 1, 5)

/** A comparator facing east: `rear` wires lead to its back and `side` wires to its south, both powered from the start. */
const openComparator = (page: Page, mode: 'compare' | 'subtract', rear: number, side: number): Promise<void> => {
  const rearLever = cell(REAR - 1 - rear, 5)
  const sideLever = cell(REAR, 6 + side)
  return openCircuit(page, {
    player: { x: 7.5, z: 3.5 },
    blocks: [
      put(COMPARATOR, 'comparator', { facing: 'east', mode }), put(OUTPUT, 'redstone_wire'),
      lever(rearLever), ...wire(REAR - rear, REAR - 1, 5),
      lever(sideLever), ...Array.from({ length: side }, (_, index) => put(cell(REAR, 6 + index), 'redstone_wire')),
    ],
    on: [rearLever, sideLever],
  })
}

test('O-07 a comparator compares, and subtracts after a click', { tag: ['@catalog:t1/O-07'] }, async ({ page }) => {
  // Rear 13 (three wires) against side 7 (nine wires).
  await openComparator(page, 'compare', 3, 9)
  await expectSignal(page, cell(REAR - 1, 5), 13, 'rear input')
  await expectSignal(page, cell(REAR, 6), 7, 'side input')
  await expectSignal(page, OUTPUT, 13, 'compare: the rear is stronger and passes unchanged')
  await useFloorPart(page, COMPARATOR)
  await expectSignal(page, OUTPUT, 6, 'subtract: 13 - 7')
  await useFloorPart(page, COMPARATOR)
  await expectSignal(page, OUTPUT, 13, 'compare again')
})

test('O-07 a comparator stops a rear weaker than its side', { tag: ['@catalog:t1/O-07'] }, async ({ page }) => {
  for (const mode of ['compare', 'subtract'] as const) {
    // Rear 12 (four wires) against side 14 (two wires).
    await openComparator(page, mode, 4, 2)
    await expectSignal(page, cell(REAR - 1, 5), 12, `${mode}: rear input`)
    await expectSignal(page, cell(REAR, 6), 14, `${mode}: side input`)
    await advance(page, 1)
    expect(await signal(page, OUTPUT), mode).toBe(0)
  }
})

test('O-07 a dispenser shoots an arrow', { tag: ['@catalog:t1/O-07'] }, async ({ page }) => {
  const dispenser = cell(2, 3)
  await openCircuit(page, {
    // In the line of fire, and close enough to reach the lever.
    player: { x: 5.5, z: 3.5 },
    blocks: [put(dispenser, 'dispenser', { facing: 'east' }), lever(cell(2, 4))],
    stored: [{ at: dispenser, kind: 'dispenser', items: [['arrow', 1]] }],
  })
  const { healthPoints } = (await snapshot(page)).vitals
  await useFloorPart(page, cell(2, 4))
  expect(await within(page, 3, () => stored(page, dispenser), (count) => count === 0), 'the arrow leaves the dispenser').toBe(0)
  const after = await within(page, 2, async () => (await snapshot(page)).vitals.healthPoints, (health) => health < healthPoints)
  expect(after, 'the arrow hurts the player it hits').toBeLessThan(healthPoints)
})

test('O-07 a dispenser primes TNT', { tag: ['@catalog:t1/O-07'] }, async ({ page }) => {
  const dispenser = cell(14, 3)
  const marker = cell(16, 3)
  await openCircuit(page, {
    player: { x: 1.5, z: 5.5 },
    blocks: [lever(cell(1, 3)), ...wire(2, 13, 3), put(dispenser, 'dispenser', { facing: 'east' }), put(marker, 'dirt')],
    stored: [{ at: dispenser, kind: 'dispenser', items: [['tnt', 1]] }],
  })
  await useFloorPart(page, cell(1, 3))
  expect(await within(page, 3, () => stored(page, dispenser), (count) => count === 0), 'the TNT leaves the dispenser').toBe(0)
  expect(await droppedCount(page, 'tnt'), 'no TNT item is dropped').toBe(0)
  const primed = async (): Promise<ReadonlyArray<BlockAt>> =>
    (await observe<{ readonly litTnt: ReadonlyArray<BlockAt> }>(page, 'gameplay.redstoneRowSnapshot')).litTnt
  expect(await primed(), 'the TNT in front of the dispenser').toEqual([{ x: 15.5, y: Y + 0.5, z: 3.5 }])
  // The fuse is 80 game ticks.
  expect(await within(page, 6, () => blockSeen(page, marker), (block) => block === 'air'), 'the dirt beside the TNT, as the game holds it').toBe('air')
  await expectSaved(page, [[marker, 'air', 'the dirt beside the TNT is blown away']])
})

test('O-09 a torch and repeater clock drives a dropper at a steady rate', { tag: ['@catalog:t1/O-09'] }, async ({ page }) => {
  const dropper = cell(8, 5)
  await openCircuit(page, {
    player: { x: 6.5, z: 2.5 },
    blocks: [
      put(cell(4, 5), 'stone'), put(cell(5, 5), 'redstone_wall_torch', { facing: 'east' }),
      put(cell(6, 5), 'repeater', { facing: 'east', delay: 4 }), put(cell(7, 5), 'redstone_wire'),
      put(cell(7, 6), 'redstone_wire'), put(cell(7, 7), 'redstone_wire'), put(cell(6, 7), 'redstone_wire'),
      put(cell(5, 7), 'repeater', { facing: 'west', delay: 4 }), put(cell(4, 7), 'redstone_wire'), put(cell(4, 6), 'redstone_wire'),
      put(dropper, 'dropper', { facing: 'east' }),
    ],
    stored: [{ at: dropper, kind: 'dropper', items: [['cobblestone', 64]] }],
  })
  await page.evaluate(() => {
    const canvas = document.querySelector('#game-canvas')!
    new MutationObserver((records) => {
      canvas.setAttribute('data-catalog-triggers', String(Number(canvas.getAttribute('data-catalog-triggers') ?? 0) + records.length))
    }).observe(canvas, { attributeFilter: ['data-redstone-trigger'] })
  })
  const triggers = async (): Promise<number> => Number(await page.locator('#game-canvas').getAttribute('data-catalog-triggers') ?? 0)
  expect(await within(page, 10, triggers, (count) => count >= 1), 'the clock runs').toBeGreaterThanOrEqual(1)
  const from = { at: await elapsed(page), count: await triggers(), left: await stored(page, dropper) }
  const cycles = 10
  await within(page, 60, triggers, (count) => count >= from.count + cycles)
  const to = { at: await elapsed(page), count: await triggers(), left: await stored(page, dropper) }
  // Two 4-tick repeaters and a 1-tick torch make a half cycle of 9 redstone ticks; one tick is 0.1 s.
  const period = (to.at - from.at) / (to.count - from.count)
  expect(Math.abs(period - 1.8), `period ${period.toFixed(3)} s`).toBeLessThanOrEqual(0.1 + 2 * FRAME_SECS / cycles)
  expect(Math.abs((from.left - to.left) - (to.count - from.count)), 'one item per trigger').toBeLessThanOrEqual(1)
  await expect(page.locator('#game-canvas')).toHaveAttribute('data-redstone-trigger', `dropper:overworld:${String(dropper.x)},${String(Y)},${String(dropper.z)}`)
})

test('O-09 pressure plates open a door to walk through and close it behind', { tag: ['@catalog:t1/O-09'] }, async ({ page }) => {
  const halves = [cell(5, 4), cell(5, 4, Y + 1)]
  const wall = [2, 3, 5, 6].flatMap((z) => [put(cell(5, z), 'stone'), put(cell(5, z, Y + 1), 'stone')])
  await openCircuit(page, {
    player: { x: 1.5, z: 4.5 },
    blocks: [
      ...wall, put(cell(4, 4), 'pressure_plate'), put(cell(6, 4), 'pressure_plate'),
      put(halves[0]!, 'door', { facing: 'east', half: 'lower' }), put(halves[1]!, 'door', { facing: 'east', half: 'upper' }),
    ],
  })
  const expectDoor = (block: BlockType, when: string): Promise<void> =>
    expectSaved(page, halves.map((at, index) => [at, block, `${index === 0 ? 'lower' : 'upper'} half ${when}`] as const))
  await expectDoor('door', 'before')
  expect(await walkTo(page, { x: 4.4, y: Y, z: 4.5 }, { within: 0.15, timeoutMs: 120_000 }), 'reached the plate').toBe(true)
  await expectDoor('door_open', 'while standing on the plate')
  await walkTo(page, { x: 9.5, y: Y, z: 4.5 }, { timeoutMs: 60_000 })
  expect((await snapshot(page)).pose.feetPosition.x, 'the player is past the door').toBeGreaterThan(7)
  await expectDoor('door', 'after leaving')
})
