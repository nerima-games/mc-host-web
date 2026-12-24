import { expect, type Page } from '@playwright/test'
import { test } from './catalog/cases/measured'

import { callQa, callQaWithFrames } from './helpers/qa'
import { autoStartSessions } from './helpers/session'
import { waitForSimulationProgress } from './helpers/simulation-wait'

type GameplaySnapshot = {
  readonly mode: 'survival' | 'creative'
  readonly vitals: { readonly healthPoints: number; readonly hungerPoints: number }
  readonly inventory: {
    readonly slots: ReadonlyArray<{ readonly item: string; readonly count: number } | null>
  }
  readonly target: { readonly block: number | null }
  readonly ignitionTarget: { readonly block: number | null }
}

const snapshot = (page: Page): Promise<GameplaySnapshot> =>
  callQa(page, 'gameplay.snapshot')

const inventoryCount = (current: GameplaySnapshot, item: string): number =>
  current.inventory.slots.reduce(
    (total, slot) => total + (slot?.item === item ? slot.count : 0),
    0,
  )

type BreakProgress = { readonly requests: number; readonly block: number | null }
type PlacementProgress = { readonly requests: number; readonly placed: boolean; readonly stone: number }

const readBreakProgress = (
  page: Page,
): Promise<{ frames: number; value: BreakProgress }> =>
  page.evaluate(async () => {
    const transport = window.__NERIMA_GAMES_QA__
    if (transport === undefined) throw new Error('missing QA transport')
    const result = await transport.dispatch('gameplay', 'snapshot', null)
    if (result._tag === 'Failure') {
      throw new Error(`QA command failed: gameplay.snapshot: ${JSON.stringify(result.error)}`)
    }
    const snap = result.value as GameplaySnapshot
    const canvas = document.querySelector<HTMLCanvasElement>('#game-canvas')
    return {
      frames: Number(document.body.getAttribute('data-frames')),
      value: {
        requests: Number(canvas?.getAttribute('data-breaks-requested')),
        block: snap.target.block,
      },
    }
  })

const readPlacementProgress = (
  page: Page,
): Promise<{ frames: number; value: PlacementProgress }> =>
  page.evaluate(async () => {
    const transport = window.__NERIMA_GAMES_QA__
    if (transport === undefined) throw new Error('missing QA transport')
    const result = await transport.dispatch('gameplay', 'snapshot', null)
    if (result._tag === 'Failure') {
      throw new Error(`QA command failed: gameplay.snapshot: ${JSON.stringify(result.error)}`)
    }
    const snap = result.value as GameplaySnapshot
    const canvas = document.querySelector<HTMLCanvasElement>('#game-canvas')
    const stone = snap.inventory.slots.reduce(
      (total, slot) => total + (slot?.item === 'stone' ? slot.count : 0),
      0,
    )
    return {
      frames: Number(document.body.getAttribute('data-frames')),
      value: {
        requests: Number(canvas?.getAttribute('data-placements-requested')),
        placed: snap.ignitionTarget.block !== null
          && snap.ignitionTarget.block !== 0,
        stone,
      },
    }
  })

const grantPointerLock = async (page: Page): Promise<void> => {
  await page.evaluate(() => {
    const canvas = document.querySelector<HTMLCanvasElement>('#game-canvas')
    if (canvas === null) throw new Error('missing game canvas')
    Object.defineProperty(document, 'pointerLockElement', {
      configurable: true,
      get: () => canvas,
    })
    document.dispatchEvent(new Event('pointerlockchange'))
  })
}

test('creates, plays, saves, and resumes a Creative world', async ({ page }) => {
  await autoStartSessions(page)
  await page.goto('/')
  await page.locator('[data-menu-entry="single-player"]').click()
  await page.locator('[data-menu-action="new-world"]').click()
  await page.locator('[data-mx-ui="menu-world-name"]').fill('Creative E2E')
  await page.locator('[data-mx-ui="menu-game-mode"]').click()
  await expect(page.locator('[data-mx-ui="menu-game-mode"]')).toHaveAttribute(
    'aria-label',
    'ゲームモード: クリエイティブ',
  )
  await page.locator('[data-menu-action="confirm"]').click()

  // The title screen also reports `running`, so wait for the navigation first.
  await page.waitForURL(/\?session=creative-e2e-/u)
  await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')
  // The URL stops being a creation URL once the first save exists.
  await callQa(page, 'persistence.flush')
  await expect(page).toHaveURL(/\?session=creative-e2e-[^&]+$/u)
  const sessionId = new URL(page.url()).searchParams.get('session')
  expect(sessionId).not.toBeNull()
  expect((await snapshot(page)).mode).toBe('creative')

  const breakSeed = await callQa<GameplaySnapshot>(page, 'gameplay.seedCreativeBreakEncounter')
  expect(breakSeed.target.block).not.toBeNull()
  const canvas = page.locator('#game-canvas')
  await canvas.hover()
  await grantPointerLock(page)
  const breaksBefore = Number(await canvas.getAttribute('data-breaks-requested'))
  await page.mouse.down({ button: 'left' })
  try {
    // Breaking accumulates mining progress over simulated frames, which fall
    // behind wall-clock time under host contention — see
    // waitForSimulationProgress.
    await waitForSimulationProgress(
      page,
      () => readBreakProgress(page),
      (progress) => progress.requests === breaksBefore + 1 && progress.block === 0,
      { description: 'creative-mode block break' },
    )
  } finally {
    await page.mouse.up({ button: 'left' })
  }

  const placementSeed = await callQa<GameplaySnapshot>(page, 'gameplay.seedCreativePlacementEncounter')
  const stoneBefore = inventoryCount(placementSeed, 'stone')
  const placementsBefore = Number(await canvas.getAttribute('data-placements-requested'))
  await canvas.hover()
  await page.mouse.down({ button: 'right' })
  try {
    await waitForSimulationProgress(
      page,
      () => readPlacementProgress(page),
      (progress) => (
        progress.requests === placementsBefore + 1
        && progress.placed
        && progress.stone === stoneBefore
      ),
      { description: 'creative-mode block placement' },
    )
  } finally {
    await page.mouse.up({ button: 'right' })
  }

  const beforeDamage = await snapshot(page)
  const afterDamage = await callQa<GameplaySnapshot>(page, 'gameplay.damage')
  expect(afterDamage.vitals).toEqual(beforeDamage.vitals)

  await page.keyboard.press('Escape')
  await page.getByTestId('save-quit-button').click()
  await page.locator('[data-menu-entry="single-player"]').click()
  const savedSession = page.locator(
    `[data-mx-ui="menu-world-row"][data-session-id="${sessionId}"]`,
  )
  await savedSession.click()
  await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')
  expect((await snapshot(page)).mode).toBe('creative')
})

type FlightSnapshot = {
  readonly pose: { readonly feetPosition: { readonly y: number } }
  readonly fall: { readonly grounded: boolean }
  readonly environmentalContact: { readonly simulationElapsedSecs: number }
}

test('takes off with a double jump, climbs, hovers, descends, and lands', { tag: ['@ledger:survival/creative-flight'] }, async ({ page }) => {
  await page.clock.install()
  await autoStartSessions(page)
  await page.goto('/?session=creative-flight&create=1&name=creative-flight&mode=creative')
  await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')
  await callQa(page, 'gameplay.seedSmokeGroundingEncounter')
  const read = () => callQaWithFrames<FlightSnapshot>(page, 'gameplay.snapshot')
  const waitFor = (description: string, predicate: (current: FlightSnapshot) => boolean) =>
    waitForSimulationProgress(page, read, predicate, { description })
  const afterSimulatedSecond = async (description: string): Promise<FlightSnapshot> => {
    const start = (await read()).value.environmentalContact.simulationElapsedSecs
    return waitFor(description, (current) => current.environmentalContact.simulationElapsedSecs - start >= 1)
  }
  await waitFor('player touches the terrain', (current) => current.fall.grounded)
  // The click that locks the pointer also breaks a Creative player's targeted block,
  // so the floor is measured after it.
  await page.locator('#game-canvas').click()
  await afterSimulatedSecond('let the player settle after the click')
  const ground = (await waitFor('player settles onto flat terrain', (current) => current.fall.grounded)).pose.feetPosition.y

  // The second press must land within seven simulation ticks of the first, and one
  // slow frame runs up to ten, so the gesture is driven on a paused clock. Each step
  // is two ticks long, so that every key state is seen by at least one tick.
  await expect(async () => {
    await page.keyboard.up('Space')
    await waitFor('player is back on the ground', (current) => current.fall.grounded)
    await page.clock.pauseAt(await page.evaluate(() => Date.now()) + 1_000)
    await page.clock.runFor(100)
    await page.keyboard.down('Space')
    await page.clock.runFor(100)
    await page.keyboard.up('Space')
    await page.clock.runFor(100)
    await page.keyboard.down('Space')
    await page.clock.runFor(100)
    await page.clock.resume()
    const climbed = await afterSimulatedSecond('climb after the double jump')
    expect(climbed.pose.feetPosition.y).toBeGreaterThan(ground + 2)
  }).toPass({ intervals: [500], timeout: 30_000 })
  await page.keyboard.up('Space')

  const released = await afterSimulatedSecond('hover after releasing jump')
  const hovering = await afterSimulatedSecond('keep hovering')
  expect(hovering.fall.grounded).toBe(false)
  expect(hovering.pose.feetPosition.y).toBeCloseTo(released.pose.feetPosition.y, 1)

  await page.keyboard.down('ShiftLeft')
  const landed = await waitFor('descend onto the ground', (current) => current.fall.grounded)
  await page.keyboard.up('ShiftLeft')
  expect(landed.pose.feetPosition.y).toBeCloseTo(ground, 1)
})
