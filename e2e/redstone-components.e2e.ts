import { expect, type Page } from '@playwright/test'
import { catalogTags, test } from './catalog/cases/measured'

import { callQa, callQaWithFrames } from './helpers/qa'
import { startGameSession } from './helpers/session'
import { waitForSimulationProgress } from './helpers/simulation-wait'
import { observedPressurePlateContact, type PressurePlateObservation } from '../apps/web/pressure-plate-observation'
import { QA_REDSTONE_PLATE_WIRE } from '../apps/web/qa-fixtures'

const CATALOG_TAGS = catalogTags('redstone-components')

type LampTransitionRecord = {
  readonly lit: boolean
  readonly writtenBlock: number | null
}

type RedstoneSnapshot = {
  button: number | null
  repeater: number | null
  lamp: number | null
  door: number | null
  poweredRail: boolean
  dispenser: number | null
  hopper: number | null
  observer: number | null
  observerLamp: number | null
  observerLampTransitions: ReadonlyArray<LampTransitionRecord>
  comparator: number | null
  trigger: string | null
  pressurePlate: boolean
  pressurePlateLamp: number | null
  pressurePlateObservation: PressurePlateObservation
}

const useTargetedBlock = async (page: Page): Promise<void> => {
  await page.mouse.down({ button: 'right' })
  await page.waitForTimeout(50)
  await page.mouse.up({ button: 'right' })
}

const readRedstoneSnapshot = (page: Page): Promise<{ frames: number; value: RedstoneSnapshot }> =>
  callQaWithFrames(page, 'gameplay.redstoneFixturesSnapshot')

test.afterEach(async ({ page }, testInfo) => {
  if (!testInfo.title.startsWith('redstone components place') ||
      testInfo.attachments.some((attachment) => attachment.name === 'pressure-plate-observation.json')) return
  const observation = await callQa<PressurePlateObservation>(page, 'gameplay.finishPressurePlateObservation')
    .catch((error: unknown) => ({ captureError: String(error) }))
  await testInfo.attach('pressure-plate-observation.json', {
    body: Buffer.from(JSON.stringify(observation)), contentType: 'application/json',
  })
})

test('redstone components place, activate, tick, and emit host transitions', { tag: CATALOG_TAGS.concat('@ledger:redstone/basic-components') }, async ({ page }, testInfo) => {
  await startGameSession(page, 'redstone-components-e2e')
  await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')
  const initial = await callQa<RedstoneSnapshot>(page, 'gameplay.seedRedstoneFixtures')
  expect(initial).toMatchObject({
    button: 77,
    repeater: 78,
    lamp: 79,
    door: 106,
    poweredRail: false,
    dispenser: 83,
    hopper: 84,
    observer: 81,
    observerLamp: 79,
    comparator: 82,
    pressurePlate: false,
    pressurePlateLamp: 79,
  })

  // The fixture blocks reach the circuit on the next frame; until then the wire reads as no component.
  await waitForSimulationProgress(
    page,
    () => callQaWithFrames<number | null>(page, 'redstone.powerAt', QA_REDSTONE_PLATE_WIRE),
    (level) => level !== null,
    { description: 'redstone wire joins the circuit' },
  )
  expect(await callQa<number | null>(page, 'redstone.powerAt', QA_REDSTONE_PLATE_WIRE)).toBe(0)
  const floorBelowWire = { ...QA_REDSTONE_PLATE_WIRE, y: QA_REDSTONE_PLATE_WIRE.y - 1 }
  expect(await callQa<number | null>(page, 'redstone.powerAt', floorBelowWire)).toBeNull()

  const canvas = page.locator('#game-canvas')
  await canvas.hover()
  await page.evaluate(() => {
    Object.defineProperty(document, 'pointerLockElement', {
      configurable: true,
      get: () => document.querySelector('#game-canvas'),
    })
    document.dispatchEvent(new Event('pointerlockchange'))
  })
  // The stone button is targeted, so F3 reads its level through the host's own wiring.
  await canvas.focus()
  await page.keyboard.press('F3')
  const overlay = page.locator('[data-mx-ui="debug-overlay"]')
  await expect(overlay).toContainText('信号 0')
  await useTargetedBlock(page)
  await waitForSimulationProgress(
    page,
    () => page.evaluate(() => ({
      frames: Number(document.body.getAttribute('data-frames')),
      value: document.querySelector('[data-mx-ui="debug-overlay"]')?.textContent ?? '',
    })),
    (text) => text.includes('信号 15'),
    { description: 'F3 signal level of the pressed button' },
  )
  await page.keyboard.press('F3')
  // Redstone tick propagation is simulated-time-gated, same as the fishing
  // bite window — see waitForSimulationProgress.
  await waitForSimulationProgress(
    page,
    () => readRedstoneSnapshot(page),
    (snapshot) => snapshot.lamp === 80,
    { description: 'redstone lamp pulse' },
  )

  await callQa(page, 'gameplay.pressRedstoneBranchButton')
  await waitForSimulationProgress(
    page,
    () => readRedstoneSnapshot(page),
    // The dispenser fires two redstone ticks after the door opens.
    (snapshot) => snapshot.door === 107 && snapshot.poweredRail && (snapshot.trigger?.includes('dispenser:') ?? false),
    { description: 'redstone branch button (door + powered rail + dispenser)' },
  )
  expect((await callQa<RedstoneSnapshot>(page, 'gameplay.redstoneFixturesSnapshot')).trigger)
    .toContain('dispenser:')

  await callQa(page, 'gameplay.mutateObserverInput')
  // Two separate problems meet at this assertion, and it needs both fixes.
  //
  // The observer's pulse is deliberately two redstone ticks — vanilla-accurate,
  // not a bug — so the lit block state is transient by design, and a poll of the
  // live value can step over it entirely while the circuit works perfectly. So
  // the subject is the durable transition record the host already keeps: a
  // recorded transition cannot be un-recorded, so a slow poll cannot miss it.
  //
  // And the wait is bounded by simulation progress rather than wall-clock,
  // because under contention the frame rate collapses and each frame's simulated
  // delta is clamped, so simulated time runs at a fraction of real time and any
  // real-time budget expires while the game is merely slow.
  await waitForSimulationProgress(
    page,
    () => readRedstoneSnapshot(page),
    (snapshot) => snapshot.observerLampTransitions.some((transition) => transition.lit),
    { description: 'redstone observer lamp pulse' },
  )

  // A distinct claim from the one above: the transition record proves the lit
  // event fired, and this proves the write landed in the block a player would
  // see. It reads the host's read-after-write confirmation rather than sampling
  // live state again, so it stays true after the pulse expires.
  const { value: afterPulse } = await readRedstoneSnapshot(page)
  expect(afterPulse.observerLampTransitions).toContainEqual(
    expect.objectContaining({ lit: true, writtenBlock: 80 }),
  )

  // The pressure plate is deliberately NOT driven through a QA teleport:
  // @nerima-games/mx-redstone's README and its domain/pressure-plate.ts both
  // document that entity/item contact — deciding who is standing on a plate —
  // is out of scope for that package on purpose; occupancy is this host's
  // job. So real WASD input is the only way to prove the host's half of the
  // contract actually works. `KeyD` walks the
  // player onto QA_REDSTONE_PLATE (see smoke.e2e.ts #9 / environmental-
  // contact-damage.e2e.ts for the same strafe-along-+x convention from this
  // spawn pose). Record occupancy and the read-after-write lamp value in the
  // same tick because a slow poll can miss the time spent on the plate.
  await callQa(page, 'gameplay.beginPressurePlateObservation')
  await page.keyboard.down('KeyD')
  let observation: PressurePlateObservation | { captureError: string }
  try {
    await waitForSimulationProgress(
      page,
      () => readRedstoneSnapshot(page),
      (snapshot) => observedPressurePlateContact(snapshot.pressurePlateObservation),
      { description: 'pressure plate powers on real player contact' },
    )
  } finally {
    await page.keyboard.up('KeyD')
    observation = await callQa<PressurePlateObservation>(page, 'gameplay.finishPressurePlateObservation')
      .catch((error: unknown) => ({ captureError: String(error) }))
    await testInfo.attach('pressure-plate-observation.json', {
      body: Buffer.from(JSON.stringify(observation)), contentType: 'application/json',
    })
  }
  expect('captureError' in observation ? false : observedPressurePlateContact(observation)).toBe(true)

  await page.keyboard.down('KeyA')
  try {
    await waitForSimulationProgress(
      page,
      () => readRedstoneSnapshot(page),
      (snapshot) => !snapshot.pressurePlate && snapshot.pressurePlateLamp === 79,
      { description: 'pressure plate unpowers once the player steps off' },
    )
  } finally {
    await page.keyboard.up('KeyA')
  }
})

// Regression for a "chained session" defect: a full-loop QA pass found real
// clicks going dead on interactions that had worked fine in isolation, and
// which of several actions failed varied between runs. The input path itself
// turned out to be intact throughout (mousedown/mouseup still reached the
// page, `document.pointerLockElement` still read the canvas) — the actual
// cause was upstream of input entirely: `gameplay.seedRedstoneFixtures`, unlike
// every sibling seed*Encounter fixture in apps/web/main.ts, never called
// `streamAround` for its own coordinates before writing blocks there. A
// fixture call that follows the player having been moved far away (by an
// earlier fixture, or by ordinary chained play) lands on a chunk that has
// streamed out, and `currentChunkStore.setBlock` on an unloaded chunk is a
// silent no-op: every fixture block simply never gets placed, and a real
// click on the (never-placed) button has nothing to act on. This is "input
// received, target resolved to nothing" rather than "input not received".
test('presses the redstone button after the player has traveled far away and back', { tag: CATALOG_TAGS }, async ({ page }) => {
  await startGameSession(page, 'redstone-far-travel-e2e')
  await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')

  await callQa(page, 'gameplay.seedRedstoneFixtures')
  // Move far away — mirrors a chained session visiting another fixture
  // (or a real player simply wandering) before coming back to the button.
  await callQa(page, 'gameplay.seedPortalEncounter')
  const reseeded = await callQa<RedstoneSnapshot>(page, 'gameplay.seedRedstoneFixtures')
  expect(reseeded).toMatchObject({ button: 77, lamp: 79 })

  const canvas = page.locator('#game-canvas')
  await canvas.hover()
  await page.evaluate(() => {
    Object.defineProperty(document, 'pointerLockElement', {
      configurable: true,
      get: () => document.querySelector('#game-canvas'),
    })
    document.dispatchEvent(new Event('pointerlockchange'))
  })
  await useTargetedBlock(page)
  await waitForSimulationProgress(
    page,
    () => readRedstoneSnapshot(page),
    (snapshot) => snapshot.lamp === 80,
    { description: 'redstone lamp pulse after a far-travel round trip' },
  )
})
