import { expect, type Page } from '@playwright/test'

import { escapePointerLock, lockPointer, lookAt } from '../../../drivers/input'
import { observe } from '../../../drivers/observe'
import { openFixture, readFixture } from '../../../helpers/open-fixture'
import { waitForSimulationProgress } from '../../../helpers/simulation-wait'
import { compareImages } from '../../../screens/compare'
import { test } from '../../cases/measured'
import { savedWorld } from '../../../../test/fixtures/catalog-save'
import { STAGE_SESSION_ID } from '../../../../test/fixtures/s13-input-save'
import { readSave } from '../read-save'
import { openScene } from '../save-fixture'
import { openStage } from './s13-input-scene'
import { titleSettingsButton } from '../../../helpers/title'

// docs/ux and the verification catalog give the speeds; 0.01 b/s is the tolerance cat-t1-design fixes.
const SPRINT = 5.612
const SNEAK = 1.295
const SPEED_TOLERANCE = 0.01

type Vec = { readonly x: number; readonly y: number; readonly z: number }
type Snapshot = {
  readonly pose: { readonly feetPosition: Vec; readonly yawRadians: number; readonly pitchRadians: number }
  readonly environmentalContact: { readonly simulationElapsedSecs: number }
  readonly inventory: { readonly slots: ReadonlyArray<{ readonly item: string; readonly count: number } | null> }
  readonly entities: ReadonlyArray<{ readonly id: string; readonly kind: string; readonly feetPosition: Vec; readonly healthPoints: number; readonly item?: string; readonly count?: number }>
}

const snapshot = (page: Page): Promise<Snapshot> => observe<Snapshot>(page, 'gameplay.snapshot')
const canvas = (page: Page) => page.locator('#game-canvas')
const body = (page: Page) => page.locator('body')

/** Waits on the simulation's own clock, so a slow renderer never changes what a test measures. */
const advance = async (page: Page, secs: number): Promise<Snapshot> => {
  const target = (await snapshot(page)).environmentalContact.simulationElapsedSecs + secs
  return waitForSimulationProgress(
    page,
    async () => {
      const value = await snapshot(page)
      return { frames: Number(await body(page).getAttribute('data-frames')), value }
    },
    (value) => value.environmentalContact.simulationElapsedSecs >= target,
    { description: `${String(secs)} simulated seconds` },
  )
}

const settle = async (page: Page): Promise<void> => {
  await expect(canvas(page)).toHaveAttribute('data-player-grounded', 'true')
}

const enter = async (page: Page, open: () => Promise<unknown>): Promise<void> => {
  await open()
  await settle(page)
  await lockPointer(page)
}

const fixture = (page: Page, id: 'F01' | 'F02' | 'F03'): Promise<void> => enter(page, () => openFixture(page, id))

const distance = (from: Vec, to: Vec): number => Math.hypot(to.x - from.x, to.z - from.z)

const down = async (page: Page, keys: readonly string[]): Promise<void> => {
  for (const key of keys) await page.keyboard.down(key)
}
const up = async (page: Page, keys: readonly string[]): Promise<void> => {
  for (const key of keys) await page.keyboard.up(key)
}

/** The host ramps up to speed; a window that starts earlier measures the ramp too. */
const RAMP_SECS = 0.5

/** Horizontal speed over half a simulated second after the ramp, under whatever input is already held. */
const steadySpeed = async (page: Page): Promise<number> => {
  const from = await advance(page, RAMP_SECS)
  const to = await advance(page, 0.5)
  return distance(from.pose.feetPosition, to.pose.feetPosition)
    / (to.environmentalContact.simulationElapsedSecs - from.environmentalContact.simulationElapsedSecs)
}

const speedWhile = async (page: Page, keys: readonly string[]): Promise<number> => {
  await down(page, keys)
  const speed = await steadySpeed(page)
  await up(page, keys)
  return speed
}

const expectSpeed = (actual: number, expected: number, what: string): void => {
  expect.soft(Math.abs(actual - expected), `${what}: ${actual.toFixed(3)} b/s, expected ${expected.toFixed(3)}`)
    .toBeLessThanOrEqual(SPEED_TOLERANCE)
}

const selectedSlot = (page: Page): Promise<number> =>
  page.locator('#hud-root [data-mx-ui="hotbar"] [data-mx-ui="slot"]')
    .evaluateAll((slots) => slots.findIndex((slot) => slot.hasAttribute('data-selected')))

const countOf = async (page: Page, item: string): Promise<number> =>
  (await snapshot(page)).inventory.slots.reduce((total, slot) => total + (slot?.item === item ? slot.count : 0), 0)

/** The stack in the selected hotbar slot: the one a click, Q or a held button acts on. */
const heldStack = async (page: Page): Promise<{ readonly item: string; readonly count: number } | null | undefined> =>
  (await snapshot(page)).inventory.slots[await selectedSlot(page)]

/** The cell a right click fills after `lookAt(page, 0, -0.9)`: where that ray meets the floor. */
const cellPlacedAhead = async (page: Page): Promise<Vec> => {
  const { x, y, z } = (await snapshot(page)).pose.feetPosition
  return { x: Math.floor(x), y: Math.round(y), z: Math.floor(z - 1.62 / Math.tan(0.9)) }
}

const expectSavedBlock = async (page: Page, cell: Vec, block: string): Promise<void> => {
  const world = await readSave(page, STAGE_SESSION_ID)
  expect(world.blockAt('overworld', cell), `the save at ${JSON.stringify(cell)}`).toMatchObject({ block })
}

const droppedStacks = async (page: Page): Promise<ReadonlyArray<{ readonly item: string; readonly count: number | undefined }>> =>
  (await snapshot(page)).entities.flatMap(({ item, count }) => item === undefined ? [] : [{ item, count }])

const breaks = async (page: Page): Promise<number> => Number(await canvas(page).getAttribute('data-breaks-completed') ?? 0)

/** Holds the left button until the host has confirmed `count` broken blocks. */
const mineUntil = async (page: Page, count: number): Promise<void> => {
  await page.mouse.down()
  await expect.poll(() => breaks(page), { timeout: 120_000 }).toBeGreaterThanOrEqual(count)
  await page.mouse.up()
}

test('B-01 WASD moves at one speed, diagonals included', { tag: ['@catalog:t1/B-01'] }, async ({ page }) => {
  // Each direction is turned so that it travels toward -z, the long side of the pad.
  const directions = [
    [['KeyW'], 0], [['KeyS'], Math.PI], [['KeyA'], -Math.PI / 2], [['KeyD'], Math.PI / 2],
    [['KeyW', 'KeyD'], Math.PI / 4], [['KeyW', 'KeyA'], -Math.PI / 4],
    [['KeyS', 'KeyD'], 3 * Math.PI / 4], [['KeyS', 'KeyA'], -3 * Math.PI / 4],
  ] as const
  const speeds: number[] = []
  for (const [keys, yaw] of directions) {
    await fixture(page, 'F03')
    await lookAt(page, yaw, 0)
    speeds.push(await speedWhile(page, keys))
  }
  expect(speeds[0]!).toBeGreaterThan(1)
  directions.forEach(([keys], index) => expectSpeed(speeds[index]!, speeds[0]!, keys.join('+')))
})

test('B-02 pointer lock is taken and released, sensitivity applies, and the view never flips', { tag: ['@catalog:t1/B-02'] }, async ({ page }) => {
  const radiansFor100Pixels = async (percent: number): Promise<number> => {
    await fixture(page, 'F03')
    const session = new URL(page.url()).search
    await page.goto('/')
    await titleSettingsButton(page).click()
    await page.locator('[data-sensitivity]').fill(String(percent))
    await expect(body(page)).toHaveAttribute('data-player-settings-persistence', 'saved')
    // Not `fixture`: it clears the database, and the setting with it.
    await enter(page, () => page.goto(`/${session}`))
    await page.mouse.move(640, 360)
    const from = (await advance(page, 0.1)).pose.yawRadians
    await page.mouse.move(740, 360, { steps: 5 })
    return Math.abs((await advance(page, 0.1)).pose.yawRadians - from)
  }
  const normal = await radiansFor100Pixels(100)
  const doubled = await radiansFor100Pixels(200)
  expect(normal).toBeGreaterThan(0)
  expect(doubled / normal).toBeCloseTo(2, 2)

  expect(await observe<string>(page, 'pointer.state')).toBe('Locked')
  const yaw = (await snapshot(page)).pose.yawRadians
  for (const [y, sign] of [[-3000, 1], [3000, -1]] as const) {
    await page.mouse.move(740, y, { steps: 20 })
    const pose = (await advance(page, 0.1)).pose
    expect(pose.pitchRadians * sign).toBeGreaterThan(1.4)
    expect(pose.pitchRadians * sign).toBeLessThanOrEqual(Math.PI / 2)
    expect(pose.yawRadians).toBeCloseTo(yaw, 2)
  }

  await escapePointerLock(page)
  await expect.poll(() => observe<string>(page, 'pointer.state')).toBe('Unlocked')
})

test('B-03 Space jumps, and keeps jumping while held', { tag: ['@catalog:t1/B-03'] }, async ({ page }) => {
  await fixture(page, 'F03')
  await canvas(page).evaluate((element) => {
    let takeoffs = 0
    new MutationObserver((changes) => {
      for (const change of changes) {
        if (change.oldValue === 'true' && element.getAttribute('data-player-grounded') === 'false') takeoffs += 1
      }
      element.setAttribute('data-catalog-takeoffs', String(takeoffs))
    }).observe(element, { attributeFilter: ['data-player-grounded'], attributeOldValue: true })
  })
  await page.keyboard.down('Space')
  await advance(page, 4)
  await page.keyboard.up('Space')
  expect(Number(await canvas(page).getAttribute('data-catalog-takeoffs'))).toBeGreaterThanOrEqual(3)
})

test('B-04 Shift sneaks: slower, and it does not walk off an edge', { tag: ['@catalog:t1/B-04'] }, async ({ page }) => {
  await fixture(page, 'F03')
  await lookAt(page, 0, 0)
  expectSpeed(await speedWhile(page, ['ShiftLeft', 'KeyW']), SNEAK, 'sneaking')

  await fixture(page, 'F03')
  // The floor block one ahead: the cell from z - 1.5 to z - 0.5 of the player.
  await lookAt(page, 0, -Math.atan2(1.62, 1))
  await mineUntil(page, 1)
  const from = (await advance(page, 0.2)).pose.feetPosition
  const edge = Math.floor(from.z)
  await down(page, ['ShiftLeft', 'KeyW'])
  const to = (await advance(page, 2)).pose.feetPosition
  await up(page, ['ShiftLeft', 'KeyW'])
  // A 0.6 wide body held by the edge cannot have its centre more than 0.3 past it.
  expect.soft(to.z, 'stopped at the edge of the hole').toBeGreaterThanOrEqual(edge - 0.31)
  expect.soft(to.y, 'did not fall').toBeCloseTo(from.y, 2)
})

test('B-05 Ctrl sprints', { tag: ['@catalog:t1/B-05'] }, async ({ page }) => {
  await fixture(page, 'F03')
  await lookAt(page, 0, 0)
  expectSpeed(await speedWhile(page, ['ControlLeft', 'KeyW']), SPRINT, 'Ctrl sprint')
})

test('B-05 pressing W twice sprints', { tag: ['@catalog:t1/B-05'] }, async ({ page }) => {
  await fixture(page, 'F03')
  await lookAt(page, 0, 0)
  await page.keyboard.press('KeyW', { delay: 60 })
  expectSpeed(await speedWhile(page, ['KeyW']), SPRINT, 'W W sprint')
})

test('B-06 holding the left button keeps mining', { tag: ['@catalog:t1/B-06'] }, async ({ page }) => {
  await fixture(page, 'F03')
  await lookAt(page, 0, -1)
  await mineUntil(page, 2)
})

test('B-06 one press of the left button hits a mob once', { tag: ['@catalog:t1/B-06'] }, async ({ page }) => {
  await fixture(page, 'F02')
  // F02 starts holding wheat, which draws the animals in while the test aims; slot 4 is empty.
  await page.keyboard.press('Digit4')
  const before = await advance(page, 1)
  const feet = before.pose.feetPosition
  const target = [...before.entities].filter((entity) => entity.kind === 'sheep')
    .sort((left, right) => distance(feet, left.feetPosition) - distance(feet, right.feetPosition))[0]!.feetPosition
  await lookAt(
    page,
    Math.atan2(-(target.x - feet.x), -(target.z - feet.z)),
    Math.atan2(target.y + 0.6 - (feet.y + 1.62), distance(feet, target)),
  )
  const whole = (await snapshot(page)).entities
  await page.mouse.down()
  await advance(page, 1.5)
  await page.mouse.up()
  // A bare fist does one point; a second hit inside the same press would take another.
  // Mobs that appear meanwhile are not counted: only damage to those already there is.
  const after = new Map((await snapshot(page)).entities.map((entity) => [entity.id, entity.healthPoints]))
  const damage = whole.reduce((total, entity) => total + entity.healthPoints - (after.get(entity.id) ?? entity.healthPoints), 0)
  expect(damage, 'one press hit one mob once').toBe(1)
})

test('B-07 right click places, and holding it draws a bow and eats', { tag: ['@catalog:t1/B-07'] }, async ({ page }) => {
  await enter(page, () => openStage(page, { items: [['cobblestone', 4], ['bow', 1], ['arrow', 4], ['bread', 4]], hungerPoints: 10 }))
  await lookAt(page, 0, -0.9)
  // Each right click acts on the selected stack, so each step first observes which item that is.
  await expect.poll(() => heldStack(page)).toMatchObject({ item: 'cobblestone', count: 4 })
  const cell = await cellPlacedAhead(page)
  await page.mouse.down({ button: 'right' })
  await page.mouse.up({ button: 'right' })
  await expect.poll(() => countOf(page, 'cobblestone')).toBe(3)
  await expectSavedBlock(page, cell, 'cobblestone')

  await lookAt(page, 0, 0)
  await page.keyboard.press('Digit2')
  await expect.poll(() => heldStack(page)).toMatchObject({ item: 'bow', count: 1 })
  await page.mouse.down({ button: 'right' })
  await advance(page, 1.2)
  expect(await countOf(page, 'arrow'), 'the arrow stays while the bow is drawn').toBe(4)
  await page.mouse.up({ button: 'right' })
  await expect.poll(() => countOf(page, 'arrow')).toBe(3)

  await page.keyboard.press('Digit4')
  await expect.poll(() => heldStack(page)).toMatchObject({ item: 'bread', count: 4 })
  await page.mouse.down({ button: 'right' })
  await advance(page, 2.5)
  await page.mouse.up({ button: 'right' })
  expect(await countOf(page, 'bread'), 'holding right click ate one bread').toBe(3)
})

test('B-08 middle click picks the block under the crosshair', { tag: ['@catalog:t1/B-08'] }, async ({ page }) => {
  await enter(page, () => openStage(page, { mode: 'creative' }))
  await lookAt(page, 0, -0.9)
  await page.mouse.down({ button: 'middle' })
  await page.mouse.up({ button: 'middle' })
  const after = await advance(page, 0.5)
  expect(after.inventory.slots[await selectedSlot(page)]?.item).toBe('grass_block')
})

test('B-09 the number keys and the wheel select the hotbar slot', { tag: ['@catalog:t1/B-09'] }, async ({ page }) => {
  await fixture(page, 'F03')
  for (const index of [1, 2, 3, 4, 5, 6, 7, 8, 0]) {
    await page.keyboard.press(`Digit${String(index + 1)}`)
    await expect.poll(() => selectedSlot(page)).toBe(index)
  }
  const scroll = async (deltaY: number, times: number, expected: number): Promise<void> => {
    for (let step = 0; step < times; step += 1) await page.mouse.wheel(0, deltaY)
    await advance(page, 0.2)
    expect(await selectedSlot(page), `${String(times)} wheel events of ${String(deltaY)}`).toBe(expected)
  }
  await scroll(100, 1, 1)
  await scroll(-100, 1, 0)
  await scroll(-100, 1, 8)
  await scroll(100, 1, 0)
  // A trackpad sends many small deltas; four quarters of a notch are one slot, not four.
  await scroll(25, 4, 1)
})

test('B-09 ten tenths of a wheel notch select the next slot', { tag: ['@catalog:t1/B-09'] }, async ({ page }) => {
  await fixture(page, 'F03')
  for (let step = 0; step < 10; step += 1) await page.mouse.wheel(0, 10)
  await advance(page, 0.2)
  expect(await selectedSlot(page), 'one notch of travel moves one slot').toBe(1)
})

test('B-10 E opens and closes the inventory, which stops movement and look', { tag: ['@catalog:t1/B-10'] }, async ({ page }) => {
  await fixture(page, 'F03')
  await lookAt(page, 0, 0)
  await page.keyboard.press('KeyE')
  await expect(body(page)).toHaveAttribute('data-inventory-open', 'true')
  const before = await advance(page, 0.1)
  await page.keyboard.down('KeyW')
  await page.mouse.move(900, 200, { steps: 10 })
  const after = await advance(page, 0.6)
  await page.keyboard.up('KeyW')
  expect(after.pose).toEqual(before.pose)
  await page.keyboard.press('KeyE')
  await expect(body(page)).toHaveAttribute('data-inventory-open', 'false')
  await lockPointer(page)
  expect(await speedWhile(page, ['KeyW'])).toBeGreaterThan(1)
})

test('B-14 Q drops an item', { tag: ['@catalog:t1/B-14'] }, async ({ page }) => {
  await enter(page, () => openStage(page, { items: [['cobblestone', 3]] }))
  // Q drops from the selected stack, so the check first observes that stack is the cobblestone.
  await expect.poll(() => heldStack(page)).toMatchObject({ item: 'cobblestone', count: 3 })
  expect(await droppedStacks(page)).toEqual([])
  await page.keyboard.press('KeyQ')
  await expect.poll(() => droppedStacks(page)).toEqual([{ item: 'cobblestone', count: 1 }])
  await expect.poll(() => heldStack(page)).toMatchObject({ item: 'cobblestone', count: 2 })
  expect(await countOf(page, 'cobblestone')).toBe(2)
})

test('B-14 F5 changes the view', { tag: ['@catalog:t1/B-14'] }, async ({ page }) => {
  await fixture(page, 'F03')
  await lookAt(page, 0, -0.6)
  await advance(page, 1)
  const before = await canvas(page).screenshot()
  await advance(page, 0.3)
  const unchanged = compareImages(before, await canvas(page).screenshot()).fraction
  await page.keyboard.press('F5')
  await advance(page, 0.5)
  const changed = compareImages(before, await canvas(page).screenshot()).fraction
  expect(changed, 'F5 redraws the scene from another view').toBeGreaterThan(Math.max(0.05, unchanged * 5))
})

test('B-14 F3 opens the debug overlay', { tag: ['@catalog:t1/B-14'] }, async ({ page }) => {
  await fixture(page, 'F03')
  const overlay = page.locator('[data-mx-ui="debug-overlay"]')
  await expect(overlay).toBeHidden()
  await page.keyboard.press('F3')
  await expect(overlay).toBeVisible()
})

test('B-14 F2 saves a screenshot', { tag: ['@catalog:t1/B-14'] }, async ({ page }) => {
  await fixture(page, 'F03')
  const download = page.waitForEvent('download', { timeout: 15_000 })
  await page.keyboard.press('F2')
  expect((await download).suggestedFilename()).toMatch(/\.png$/u)
})

type Pad = { readonly pressed?: readonly number[]; readonly axes?: readonly number[] }

const installGamepad = async (page: Page): Promise<(next: Pad) => Promise<void>> => {
  await page.addInitScript(() => {
    const state = { pressed: [] as number[], axes: [0, 0, 0, 0], polls: 0 }
    Reflect.set(window, '__CATALOG_PAD__', state)
    Object.defineProperty(navigator, 'getGamepads', {
      configurable: true,
      value: () => {
        state.polls += 1
        return [{
          axes: state.axes, connected: true, id: 'catalog-pad', index: 0, mapping: 'standard', timestamp: performance.now(),
          buttons: Array.from({ length: 17 }, (_, index) => ({
            pressed: state.pressed.includes(index), touched: state.pressed.includes(index), value: state.pressed.includes(index) ? 1 : 0,
          })),
        }]
      },
    })
  })
  // Two polls later the host has handled a whole frame with the new state.
  return async (next) => {
    const before = await page.evaluate((pad) => {
      const state = Reflect.get(window, '__CATALOG_PAD__') as { pressed: number[]; axes: number[]; polls: number }
      state.pressed = [...(pad.pressed ?? [])]
      state.axes = [...(pad.axes ?? [0, 0, 0, 0])]
      return state.polls
    }, next)
    await expect.poll(() => page.evaluate(() => (Reflect.get(window, '__CATALOG_PAD__') as { polls: number }).polls))
      .toBeGreaterThanOrEqual(before + 2)
  }
}

test('B-15 the gamepad sticks, every bound button and the dead zone', { tag: ['@catalog:t1/B-15'] }, async ({ page }) => {
  const pad = await installGamepad(page)
  const tap = async (button: number): Promise<void> => { await pad({ pressed: [button] }); await pad({}) }
  /** What the pose does over 0.4 simulated seconds under `state`. */
  const during = async (state: Pad): Promise<{ from: Snapshot; to: Snapshot }> => {
    await pad(state)
    const from = await snapshot(page)
    const to = await advance(page, 0.4)
    await pad({})
    return { from, to }
  }
  const stage = (): Promise<void> => enter(page, () => openStage(page, { items: [['cobblestone', 4]] }))

  await stage()
  // Inside the 0.15 dead zone nothing happens; outside it the stick looks and walks.
  const idle = await during({ axes: [0.1, -0.1, 0.1, 0.1] })
  expect(idle.to.pose).toEqual(idle.from.pose)
  // Outside it the right stick turns the view the way it points.
  for (const [name, axes, yawSign, pitchSign] of [
    ['right stick right', [0, 0, 0.5, 0], -1, 0], ['right stick left', [0, 0, -0.5, 0], 1, 0],
    ['right stick up', [0, 0, 0, -0.5], 0, 1], ['right stick down', [0, 0, 0, 0.5], 0, -1],
  ] as const) {
    await lookAt(page, 0, 0)
    const { from, to } = await during({ axes })
    const turned = to.pose.yawRadians - from.pose.yawRadians
    const yaw = Math.atan2(Math.sin(turned), Math.cos(turned))
    const pitch = to.pose.pitchRadians - from.pose.pitchRadians
    if (yawSign === 0) expect.soft(Math.abs(yaw), `${name}: yaw`).toBeLessThan(0.01)
    else expect.soft(yaw * yawSign, `${name}: yaw`).toBeGreaterThan(0.1)
    if (pitchSign === 0) expect.soft(Math.abs(pitch), `${name}: pitch`).toBeLessThan(0.01)
    else expect.soft(pitch * pitchSign, `${name}: pitch`).toBeGreaterThan(0.1)
  }
  // Each direction starts turned so that it must travel toward -z, the long side of the pad.
  for (const [name, state, facing] of [
    ['left stick up', { axes: [0, -1, 0, 0] }, 0], ['left stick down', { axes: [0, 1, 0, 0] }, Math.PI],
    ['left stick left', { axes: [-1, 0, 0, 0] }, -Math.PI / 2], ['left stick right', { axes: [1, 0, 0, 0] }, Math.PI / 2],
    ['dpad up', { pressed: [12] }, 0], ['dpad down', { pressed: [13] }, Math.PI],
    ['dpad left', { pressed: [14] }, -Math.PI / 2], ['dpad right', { pressed: [15] }, Math.PI / 2],
  ] as const) {
    await stage()
    await lookAt(page, facing, 0)
    const { from, to } = await during(state)
    expect.soft(to.pose.feetPosition.z - from.pose.feetPosition.z, `${name}: z`).toBeLessThan(-0.5)
    expect.soft(Math.abs(to.pose.feetPosition.x - from.pose.feetPosition.x), `${name}: x`).toBeLessThan(0.1)
  }

  await stage()
  await lookAt(page, 0, 0)
  await pad({ pressed: [10], axes: [0, -1, 0, 0] })
  expectSpeed(await steadySpeed(page), SPRINT, 'left stick press')
  await pad({})
  await pad({ pressed: [0] })
  await expect(canvas(page)).toHaveAttribute('data-player-grounded', 'false')
  await pad({})
  await settle(page)

  await tap(4)
  await expect.poll(() => selectedSlot(page)).toBe(8)
  await tap(5)
  await expect.poll(() => selectedSlot(page)).toBe(0)
  for (const index of [2, 3, 11, 16]) {
    await tap(index)
    // The attribute is absent until the game pauses for the first time.
    await expect(body(page)).not.toHaveAttribute('data-session-paused', 'true')
    await expect(body(page)).toHaveAttribute('data-inventory-open', 'false')
  }
  // A fresh stage, so the floor ahead is known wherever the checks above walked to.
  await stage()
  await lookAt(page, 0, -0.9)
  await expect.poll(() => heldStack(page)).toMatchObject({ item: 'cobblestone', count: 4 })
  const cell = await cellPlacedAhead(page)
  await tap(6)
  await expect.poll(() => countOf(page, 'cobblestone')).toBe(3)
  await expectSavedBlock(page, cell, 'cobblestone')
  const broken = await breaks(page)
  await pad({ pressed: [7] })
  await expect.poll(() => breaks(page), { timeout: 120_000 }).toBeGreaterThan(broken)
  await pad({})
  await tap(8)
  await expect(body(page)).toHaveAttribute('data-inventory-open', 'true')
  await tap(8)
  await expect(body(page)).toHaveAttribute('data-inventory-open', 'false')
  // Start opens the pause menu. It does not close it, so nothing follows on this world.
  await tap(9)
  await expect(body(page)).toHaveAttribute('data-session-paused', 'true')

  // b is sneak, which the host applies while swimming: F01 starts under the sea.
  const depthAfter = async (state: Pad): Promise<number> => {
    await openFixture(page, 'F01')
    await expect(body(page)).toHaveAttribute('data-swimming', 'true')
    const { from, to } = await during(state)
    return from.pose.feetPosition.y - to.pose.feetPosition.y
  }
  expect(await depthAfter({ pressed: [1] }), 'b sinks faster than floating').toBeGreaterThan(await depthAfter({}) + 0.2)
})

test('B-17 a held key is released when the tab loses focus', { tag: ['@catalog:t1/B-17'] }, async ({ page, context }) => {
  await fixture(page, 'F03')
  await lookAt(page, 0, 0)
  // Playwright keeps every page focused; this returns the page to the browser's own focus handling.
  const session = await context.newCDPSession(page)
  await session.send('Emulation.setFocusEmulationEnabled', { enabled: false })
  await page.evaluate(() => {
    Reflect.set(window, '__CATALOG_BLURS__', 0)
    window.addEventListener('blur', () => Reflect.set(window, '__CATALOG_BLURS__', Number(Reflect.get(window, '__CATALOG_BLURS__')) + 1))
  })
  await page.keyboard.down('KeyW')
  await advance(page, 0.2)
  const other = await context.newPage()
  await other.bringToFront()
  await page.bringToFront()
  expect(await page.evaluate(() => Number(Reflect.get(window, '__CATALOG_BLURS__'))), 'the browser delivered blur').toBeGreaterThan(0)
  // Losing focus pauses the game. Resume it, with no new keydown, and see whether W is still held.
  await page.getByTestId('resume-button').click()
  await expect(body(page)).toHaveAttribute('data-session-paused', 'false')
  // The walk that was under way runs out first; a key still held would keep moving.
  const from = await advance(page, RAMP_SECS)
  const to = await advance(page, 0.4)
  // The slowdown leaves a fraction of a millimetre; a held key would cover more than a block.
  expect(distance(from.pose.feetPosition, to.pose.feetPosition)).toBeLessThan(0.01)
  await other.close()
})

test('B-18 W, Ctrl and Space together run and jump', { tag: ['@catalog:t1/B-18'] }, async ({ page }) => {
  // Air control is slow to reach full speed, so sprint jumping is compared with plain jumping.
  const jumpingSpeed = async (keys: readonly string[]): Promise<number> => {
    await fixture(page, 'F03')
    await lookAt(page, 0, 0)
    await down(page, keys)
    await expect(canvas(page)).toHaveAttribute('data-player-grounded', 'false')
    const speed = await steadySpeed(page)
    await up(page, keys)
    return speed
  }
  const walking = await jumpingSpeed(['KeyW', 'Space'])
  expect(await jumpingSpeed(['KeyW', 'ControlLeft', 'Space']), `sprint jump against walk jump at ${walking.toFixed(3)} b/s`)
    .toBeGreaterThan(walking + 0.1)
})

test('B-18 mining finishes while walking', { tag: ['@catalog:t1/B-18'] }, async ({ page }) => {
  // Leaves at eye height just behind F03's start. Walking backward away from them keeps the crosshair
  // on them, and nothing stops the walker while they break.
  const { records, sessionId } = readFixture('F03')
  const start = savedWorld(records, sessionId).state.player.feetPosition
  const at = { x: Math.floor(start.x), y: Math.floor(start.y) + 1, z: Math.floor(start.z) + 1 }
  await enter(page, () => openScene(page, 'F03', { blocks: [{ dimension: 'overworld', at, block: 'oak_leaves' }] }))
  // F03 starts facing +z, toward the leaves.
  await lookAt(page, Math.PI, 0)
  await down(page, ['KeyS'])
  const from = (await advance(page, 0.2)).pose.feetPosition
  await mineUntil(page, 1)
  const broken = (await snapshot(page)).pose.feetPosition
  const after = (await advance(page, 0.2)).pose.feetPosition
  await up(page, ['KeyS'])
  expect(from.z - broken.z, 'walked while the block broke').toBeGreaterThan(0.3)
  expect(broken.z - after.z, 'still walking once it broke').toBeGreaterThan(0.3)
})

test('B-19 movement follows the physical key under an IME and a JIS layout', { tag: ['@catalog:t1/B-19'] }, async ({ page, context }) => {
  const session = await context.newCDPSession(page)
  const walked = async (code: string, key: string, composing: boolean): Promise<number> => {
    await fixture(page, 'F03')
    await lookAt(page, code === 'KeyW' ? 0 : Math.PI / 2, 0)
    if (composing) await session.send('Input.imeSetComposition', { text: 'あ', selectionStart: 1, selectionEnd: 1 })
    const from = (await snapshot(page)).pose.feetPosition
    await session.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', code, key })
    const to = (await advance(page, 0.5)).pose.feetPosition
    await session.send('Input.dispatchKeyEvent', { type: 'keyUp', code, key })
    return from.z - to.z
  }
  expect(await walked('KeyW', 'Process', true), 'W while composing').toBeGreaterThan(1)
  expect(await walked('KeyW', 'て', false), 'W on a kana layout').toBeGreaterThan(1)
  expect(await walked('KeyD', 'し', false), 'D on a kana layout').toBeGreaterThan(1)
})
