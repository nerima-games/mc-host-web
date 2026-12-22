import { expect, type Page } from '@playwright/test'

import { test } from './catalog/cases/measured'

import { callQa, callQaWithFrames } from './helpers/qa'
import { startGameSession } from './helpers/session'
import { waitForSimulationProgress } from './helpers/simulation-wait'

// Standard gamepad mapping: lower face button = 0, Start = 9.
const JUMP = 0
const START = 9
const NEUTRAL = { pressed: [], axes: [0, 0, 0, 0] }

type PadState = {
  readonly pressed: ReadonlyArray<number>
  readonly axes: ReadonlyArray<number>
}

type GameplaySnapshot = {
  readonly pose: {
    readonly feetPosition: { readonly x: number; readonly y: number; readonly z: number }
    readonly yawRadians: number
  }
  readonly fall: { readonly grounded: boolean }
}

declare global {
  interface Window {
    __E2E_GAMEPAD__?: {
      readonly set: (pad: PadState | null) => number
      readonly polls: () => number
    }
  }
}

const installGamepad = async (page: Page): Promise<void> => {
  await page.addInitScript(() => {
    let current: PadState | null = null
    let polls = 0
    Object.defineProperty(navigator, 'getGamepads', {
      configurable: true,
      value: () => {
        polls += 1
        if (current === null) return [null]
        const state = current
        return [{
          axes: state.axes,
          connected: true,
          id: 'e2e-standard-gamepad',
          index: 0,
          mapping: 'standard',
          timestamp: performance.now(),
          buttons: Array.from({ length: 17 }, (_, index) => ({
            pressed: state.pressed.includes(index),
            touched: state.pressed.includes(index),
            value: state.pressed.includes(index) ? 1 : 0,
          })),
          hapticActuators: [],
          vibrationActuator: null,
        }]
      },
    })
    window.__E2E_GAMEPAD__ = {
      set: (state) => { current = state; return polls },
      polls: () => polls,
    }
  })
}

const setPad = async (page: Page, state: PadState | null): Promise<void> => {
  const previousPolls = await page.evaluate((next) => {
    const gamepad = window.__E2E_GAMEPAD__
    if (gamepad === undefined) throw new Error('missing E2E gamepad')
    return gamepad.set(next)
  }, state)
  // The host polls before handling input, including paused frames. A second
  // poll starts only after the first frame completes, settling both input edges.
  await expect.poll(() => page.evaluate(() => {
    const gamepad = window.__E2E_GAMEPAD__
    if (gamepad === undefined) throw new Error('missing E2E gamepad')
    return gamepad.polls()
  })).toBeGreaterThanOrEqual(previousPolls + 2)
}

const snapshotWithFrames = (page: Page): Promise<{ frames: number; value: GameplaySnapshot }> =>
  callQaWithFrames(page, 'gameplay.snapshot')

const pressStart = async (page: Page, axes: ReadonlyArray<number> = NEUTRAL.axes): Promise<void> => {
  await setPad(page, { pressed: [START], axes })
  await setPad(page, { pressed: [], axes })
}

test('gamepad sticks move and turn the player, and the face button jumps and lands', { tag: ['@audit:HW2/gamepad'] }, async ({ page }, testInfo) => {
  await installGamepad(page)
  await startGameSession(page, 'gamepad-movement')
  await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')
  await callQa(page, 'gameplay.seedSmokeGroundingEncounter')
  const settled = await waitForSimulationProgress(
    page,
    () => snapshotWithFrames(page),
    (snapshot) => snapshot.fall.grounded,
    { description: 'gamepad player settles onto flat terrain' },
  )

  await setPad(page, { pressed: [], axes: [0, -1, 0, 0] })
  await waitForSimulationProgress(
    page,
    () => snapshotWithFrames(page),
    (snapshot) => Math.hypot(
      snapshot.pose.feetPosition.x - settled.pose.feetPosition.x,
      snapshot.pose.feetPosition.z - settled.pose.feetPosition.z,
    ) > 0.5,
    { description: 'left stick moves the player' },
  )
  await setPad(page, NEUTRAL)

  const beforeLook = (await snapshotWithFrames(page)).value.pose.yawRadians
  await setPad(page, { pressed: [], axes: [0, 0, 1, 0] })
  await waitForSimulationProgress(
    page,
    () => snapshotWithFrames(page),
    (snapshot) => Math.abs(snapshot.pose.yawRadians - beforeLook) > 0.5,
    { description: 'right stick turns the player' },
  )
  await setPad(page, NEUTRAL)

  const beforeJump = await waitForSimulationProgress(
    page,
    () => snapshotWithFrames(page),
    (snapshot) => snapshot.fall.grounded,
    { description: 'player is grounded before the gamepad jump' },
  )
  await setPad(page, { pressed: [JUMP], axes: [0, 0, 0, 0] })
  await waitForSimulationProgress(
    page,
    () => snapshotWithFrames(page),
    (snapshot) => !snapshot.fall.grounded
      && snapshot.pose.feetPosition.y > beforeJump.pose.feetPosition.y,
    { description: 'face button lifts the player off the ground' },
  )
  await setPad(page, NEUTRAL)
  const landed = await waitForSimulationProgress(
    page,
    () => snapshotWithFrames(page),
    (snapshot) => snapshot.fall.grounded,
    { description: 'gamepad jump lands back on the ground' },
  )
  expect(landed.pose.feetPosition.y).toBeCloseTo(beforeJump.pose.feetPosition.y, 1)
  await setPad(page, null)
  const changes = await page.evaluate(() => (window.__NERIMA_GAMES_QA__ as { stateChangingQaCommands: number } | undefined)?.stateChangingQaCommands)
  if (changes !== undefined) testInfo.annotations.push({ type: 'qa-state-changes', description: String(changes) })
})

test('standard Start pauses and closes settings before dismissing pause', async ({ page }) => {
  await installGamepad(page)
  await startGameSession(page, 'gamepad-pause-settings')
  const body = page.locator('body')
  const pause = page.getByTestId('pause-overlay')
  const settings = page.getByTestId('settings-root')
  await expect(body).toHaveAttribute('data-mc-compose-boot', 'running')

  await pressStart(page)
  await expect(body).toHaveAttribute('data-session-paused', 'true')
  await expect(pause).toBeVisible()
  await page.getByTestId('options-button').click()
  await expect(settings).toBeVisible()

  await pressStart(page)
  await expect(settings).toBeHidden()
  await expect(pause).toBeVisible()
  await expect(body).toHaveAttribute('data-session-paused', 'true')
  await expect(page.getByTestId('options-button')).toBeFocused()
  await setPad(page, null)
})

test('a forward stick held through pause moves again after Resume without another stick input', async ({ page }) => {
  await installGamepad(page)
  await startGameSession(page, 'gamepad-held-stick-resume')
  const body = page.locator('body')
  const pause = page.getByTestId('pause-overlay')
  await expect(body).toHaveAttribute('data-mc-compose-boot', 'running')
  await callQa(page, 'gameplay.seedSmokeGroundingEncounter')
  const settled = await waitForSimulationProgress(
    page,
    () => snapshotWithFrames(page),
    (snapshot) => snapshot.fall.grounded,
    { description: 'held-stick player settles onto flat terrain' },
  )

  const forwardAxes = [0, -1, 0, 0]
  await setPad(page, { pressed: [], axes: forwardAxes })
  await waitForSimulationProgress(
    page,
    () => snapshotWithFrames(page),
    (snapshot) => Math.hypot(
      snapshot.pose.feetPosition.x - settled.pose.feetPosition.x,
      snapshot.pose.feetPosition.z - settled.pose.feetPosition.z,
    ) > 0.5,
    { description: 'forward stick moves before pausing' },
  )

  await pressStart(page, forwardAxes)
  await expect(body).toHaveAttribute('data-session-paused', 'true')
  await expect(pause).toBeVisible()
  const pausedPosition = (await snapshotWithFrames(page)).value.pose.feetPosition

  // Keep the same physical stick state across Resume. Sending a fresh stick
  // edge here would conceal a host that cleared input without restoring holds.
  await page.getByTestId('resume-button').click()
  await expect(pause).toBeHidden()
  await expect(body).toHaveAttribute('data-session-paused', 'false')
  await waitForSimulationProgress(
    page,
    () => snapshotWithFrames(page),
    (snapshot) => Math.hypot(
      snapshot.pose.feetPosition.x - pausedPosition.x,
      snapshot.pose.feetPosition.z - pausedPosition.z,
    ) > 0.5,
    { description: 'unchanged forward stick moves after Resume' },
  )
  await setPad(page, NEUTRAL)
  await setPad(page, null)
})

// Standard gamepad mapping: bumpers = 4 and 5, triggers = 6 and 7.
const LEFT_BUMPER = 4
const RIGHT_BUMPER = 5
const LEFT_TRIGGER = 6
const RIGHT_TRIGGER = 7

type ActionSnapshot = {
  readonly target: { readonly block: number | null }
  readonly ignitionTarget: { readonly block: number | null }
}

test('gamepad bumpers change the hotbar slot and the triggers use and attack', { tag: ['@ledger:ux/gamepad'] }, async ({ page }) => {
  test.setTimeout(120_000)
  await installGamepad(page)
  await startGameSession(page, 'gamepad-actions')
  await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')
  const canvas = page.locator('#game-canvas')
  const slots = page.locator('#hud-root [data-mx-ui="hotbar"] [data-mx-ui="slot"]')
  const selectedSlot = (): Promise<number> =>
    slots.evaluateAll((elements) => elements.findIndex((element) => element.hasAttribute('data-selected')))
  const snapshot = (): Promise<{ frames: number; value: ActionSnapshot }> => callQaWithFrames(page, 'gameplay.snapshot')
  const press = async (button: number): Promise<void> => {
    await setPad(page, { pressed: [button], axes: NEUTRAL.axes })
    await setPad(page, NEUTRAL)
  }

  await expect.poll(selectedSlot).toBe(0)
  // mc-render's default bindings give each bumper a fixed slot: left is slot 9, right is slot 1.
  await press(LEFT_BUMPER)
  await expect.poll(selectedSlot).toBe(8)
  await press(RIGHT_BUMPER)
  await expect.poll(selectedSlot).toBe(0)

  const placement = await callQa<ActionSnapshot>(page, 'gameplay.seedCreativePlacementEncounter')
  expect(placement.ignitionTarget.block).toBe(0)
  await press(LEFT_TRIGGER)
  await waitForSimulationProgress(
    page,
    snapshot,
    (current) => current.ignitionTarget.block !== 0,
    { description: 'left trigger places the held block' },
  )

  await callQa(page, 'gameplay.seedCreativeBreakEncounter')
  const before = Number(await canvas.getAttribute('data-breaks-requested'))
  await setPad(page, { pressed: [RIGHT_TRIGGER], axes: NEUTRAL.axes })
  // The session is Survival, so breaking stone by hand takes several simulated seconds.
  await waitForSimulationProgress(
    page,
    async () => {
      const { frames } = await snapshot()
      return { frames, value: Number(await canvas.getAttribute('data-breaks-requested')) }
    },
    (requested) => requested > before,
    { description: 'right trigger breaks the target' },
  )
  await setPad(page, NEUTRAL)
})
