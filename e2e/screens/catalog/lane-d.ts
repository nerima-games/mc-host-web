import { expect, type Page } from '@playwright/test'

import { callQa, callQaWithFrames } from '../../helpers/qa'
import { freezeScreen, lockOnCanvas, startWorld } from '../../helpers/screens'
import { waitForSimulationProgress } from '../../helpers/simulation-wait'
import type { ScreenEntry } from '../catalog'

const HUD_ROOT = '#hud-root [data-mx-ui="hud"]'
const STONE_BLOCK_ID = 2
const CROSSHAIR = '[data-mx-ui="crosshair"]'
/** Inside the first 15 s of the sunset warning, which starts 45 s before tick 18000. */
const SUNSET_WARNING_TICK = 17_200

const screensDebug = async (page: Page, operation: 'setTime' | 'holdSave' | 'give' | 'setLanguage' | 'setVitals', input: unknown): Promise<unknown> => {
  const result = await page.evaluate(async (request) => {
    const qa = Reflect.get(window, '__NERIMA_GAMES_QA__') as {
      dispatch: (namespace: string, operation: string, input: unknown) => Promise<{ _tag: string; value?: unknown }>
    }
    return qa.dispatch('screens.debug', request.operation, request.input)
  }, { operation, input })
  expect(result).toMatchObject({ _tag: 'Success' })
  return result.value
}

// A frozen capture draws no frames, so text the host formats must be redrawn by the language switch itself.
const expectEnglishWhenSwitched = async (page: Page, selector: string): Promise<void> => {
  await screensDebug(page, 'setLanguage', 'en')
  // Views keep the text of their hidden panels, so only the rendered text counts.
  await expect(page.locator(selector)).toContainText(/[A-Za-z]/u, { useInnerText: true })
  await expect(page.locator(selector)).not.toContainText(/[\u3040-\u30ff\u4e00-\u9fff]/u, { useInnerText: true })
  await screensDebug(page, 'setLanguage', 'ja')
}

const saveNotice = (state: 'failed' | 'retrying' | 'recovered'): string => `[data-screen="S14"][data-screen-state="${state}"]`

// The failure is made in the browser: every IndexedDB write is refused for lack of space until restored.
const failNextSave = async (page: Page): Promise<void> => {
  await startWorld(page)
  await page.evaluate(() => {
    const { put, add } = IDBObjectStore.prototype
    Reflect.set(window, '__restoreSaveWrites', () => { IDBObjectStore.prototype.put = put; IDBObjectStore.prototype.add = add })
    const refuse = (): never => { throw new DOMException('quota exceeded', 'QuotaExceededError') }
    IDBObjectStore.prototype.put = refuse
    IDBObjectStore.prototype.add = refuse
  })
  await lockOnCanvas(page)
  await page.keyboard.down('KeyW')
  await expect(page.locator(saveNotice('failed'))).toBeVisible({ timeout: 20_000 })
  await page.keyboard.up('KeyW')
}

const retrySave = async (page: Page): Promise<void> => {
  await page.evaluate(() => { (Reflect.get(window, '__restoreSaveWrites') as () => void)() })
  await page.locator(saveNotice('failed')).getByRole('button', { name: 'もう一度保存' }).click()
}

const saveEntry = (state: 'failed' | 'retrying' | 'recovered', how: string, arrange: (page: Page) => Promise<void>): ScreenEntry => ({
  screen: 'S14',
  state,
  title: `S14 Save failure notice · ${state}`,
  board: { png: 'docs/ux/design/png/S14-SaveError.png', tweaks: { state } },
  spec: 'docs/ux/20-screens-play.md#S14',
  how,
  world: 'hidden',
  arrange: async (page) => {
    await arrange(page)
    await expectEnglishWhenSwitched(page, saveNotice(state))
  },
})

const DEBUG_OVERLAY = '[data-screen="S20"]'

const debugEntry = (state: string, blockId: number, blockName: string): ScreenEntry => ({
  screen: 'S20',
  state,
  title: `S20 Debug information · ${state}`,
  board: { png: 'docs/ux/design/png/S20-DebugF3.png', tweaks: { target: state } },
  spec: 'docs/ux/30-screens-interrupt.md#S20',
  how: `Start a survival session, aim at ${blockName} and press F3.`,
  world: 'hidden',
  root: DEBUG_OVERLAY,
  arrange: async (page) => {
    await startWorld(page)
    await callQa(page, 'gameplay.setPose', blockId)
    await lockOnCanvas(page)
    // F3 is bound to the canvas, so it needs keyboard focus.
    await page.locator('#game-canvas').focus()
    await page.keyboard.press('F3')
    await expect(page.locator(DEBUG_OVERLAY)).toContainText(`（${blockName}）`)
    await expect(page.locator(DEBUG_OVERLAY).getByText(`（${blockName}）`)).toBeInViewport()
    await freezeScreen(page)
    await expectEnglishWhenSwitched(page, DEBUG_OVERLAY)
  },
})

// The hit mark lasts 150 ms, so the page freezes itself as soon as the mark is drawn.
const freezeOnCrosshairHit = (page: Page): Promise<void> => page.evaluate((selector) => {
  const crosshair = document.querySelector(selector)
  if (crosshair === null) throw new Error('missing crosshair')
  new MutationObserver((_, observer) => {
    if (!crosshair.hasAttribute('data-crosshair-hit')) return
    observer.disconnect()
    const qa = Reflect.get(window, '__NERIMA_GAMES_QA__') as { dispatch: (namespace: string, operation: string, input: null) => Promise<unknown> }
    void qa.dispatch('screens.debug', 'freeze', null)
  }).observe(crosshair, { attributeFilter: ['data-crosshair-hit'] })
}, CROSSHAIR)

const HELD_TOOL = '[data-screen="S32"]'

const freezeOnFeedback = (page: Page, state: 'damageDirection' | 'fishing' | 'riding' | 'hungerNoSprint' | 'wrongTool' | 'longMining' | 'bow' | 'absorption'): Promise<void> => page.evaluate((wanted) => {
  const root = document.querySelector('[data-mx-ui="crosshair-feedback"]')
  if (root === null) throw new Error('missing crosshair feedback')
  new MutationObserver((_, observer) => {
    if (root.getAttribute('data-screen-state') !== wanted) return
    observer.disconnect()
    const qa = Reflect.get(window, '__NERIMA_GAMES_QA__') as { dispatch: (namespace: string, operation: string, input: null) => Promise<unknown> }
    void qa.dispatch('screens.debug', 'freeze', null)
  }).observe(root, { attributes: true, attributeFilter: ['data-screen-state'] })
}, state)

const miningEntry = (state: 'wrongTool' | 'longMining'): ScreenEntry => ({
  screen: 'S33',
  state,
  title: `S33 Crosshair feedback · ${state}`,
  board: { png: 'docs/ux/design/png/S33-ActionFeedback.png', tweaks: { state } },
  spec: 'docs/ux/20-screens-play.md#S33',
  how: state === 'wrongTool' ? 'Mine stone by hand.' : 'Mine obsidian with a wooden pickaxe.',
  world: 'hidden',
  arrange: async (page) => {
    await startWorld(page)
    await callQa(page, 'gameplay.setPose', state === 'wrongTool' ? STONE_BLOCK_ID : 40)
    if (state === 'longMining') {
      await screensDebug(page, 'give', { item: 'wooden_pickaxe', count: 1 })
      await page.keyboard.press('Digit1')
    }
    await freezeOnFeedback(page, state)
    await lockOnCanvas(page)
    await page.mouse.down({ button: 'left' })
    await expect(page.locator(`[data-screen="S33"][data-screen-state="${state}"]`)).toBeVisible()
    await freezeScreen(page)
    await page.mouse.up({ button: 'left' })
    await expectEnglishWhenSwitched(page, `[data-screen="S33"][data-screen-state="${state}"]`)
  },
})

// The held item is drawn by WebGL, so these captures keep the world visible.
const heldEntry = (state: 'map' | 'compass' | 'clock' | 'spyglass', how: string, use?: (page: Page) => Promise<void>): ScreenEntry => ({
  screen: 'S32',
  state,
  title: `S32 Held tool · ${state}`,
  board: { png: 'docs/ux/design/png/S32-HeldItems.png', tweaks: { item: state } },
  spec: 'docs/ux/20-screens-play.md#S32',
  how,
  world: 'shown',
  // The S32 element is a zero-size wrapper around screen reader text; the held item is on the canvas.
  root: '#game-canvas',
  arrange: async (page) => {
    await startWorld(page)
    // The QA pose builds a dry platform; the spawn point of this seed is under water.
    await callQa(page, 'gameplay.setPose', STONE_BLOCK_ID)
    await screensDebug(page, 'give', { item: state, count: 1 })
    await lockOnCanvas(page)
    await use?.(page)
    await expect(page.locator(HELD_TOOL)).toHaveAttribute('data-screen-state', state)
    await freezeScreen(page)
  },
})

export const LANE_D: readonly ScreenEntry[] = [{
  screen: 'S06',
  state: 'mining',
  title: 'S06 HUD · mining',
  board: { png: 'docs/ux/design/png/S06-HUD.png', tweaks: { scene: 'mining' } },
  spec: 'docs/ux/20-screens-play.md#S06',
  how: 'Start a survival session, aim at stone and hold the attack button.',
  world: 'hidden',
  root: HUD_ROOT,
  arrange: async (page) => {
    await startWorld(page)
    await callQa(page, 'gameplay.setPose', STONE_BLOCK_ID)
    await lockOnCanvas(page)
    await page.mouse.down()
    await expect(page.locator('[data-mx-ui="crosshair-progress"]')).toBeVisible()
    await freezeScreen(page)
  },
}, {
  screen: 'S06',
  state: 'combat',
  title: 'S06 HUD · combat',
  board: { png: 'docs/ux/design/png/S06-HUD.png', tweaks: { scene: 'combat' } },
  spec: 'docs/ux/20-screens-play.md#S06',
  how: 'Start a survival session, face a hostile mob and attack it until the hit mark shows.',
  world: 'hidden',
  root: HUD_ROOT,
  arrange: async (page) => {
    await startWorld(page)
    await callQa(page, 'gameplay.spawnFullHealthEnderman')
    await lockOnCanvas(page)
    await freezeOnCrosshairHit(page)
    const crosshair = page.locator(CROSSHAIR)
    for (let attempt = 0; attempt < 10 && await crosshair.getAttribute('data-crosshair-hit') === null; attempt += 1) {
      await callQa(page, 'gameplay.targetNearestHostile')
      await page.mouse.down()
      await page.waitForTimeout(250)
      await page.mouse.up()
    }
    await expect(crosshair).toHaveAttribute('data-crosshair-hit', '')
  },
}, {
  screen: 'S06',
  state: 'dusk',
  title: 'S06 HUD · dusk',
  board: { png: 'docs/ux/design/png/S06-HUD.png', tweaks: { scene: 'dusk' } },
  spec: 'docs/ux/20-screens-play.md#S06',
  how: 'Start a survival session and move the clock into the sunset warning.',
  world: 'hidden',
  root: HUD_ROOT,
  arrange: async (page) => {
    await startWorld(page)
    await screensDebug(page, 'setTime', SUNSET_WARNING_TICK)
    await expect(page.locator('#hud-root [data-mx-ui="sunset-warning"]')).toBeVisible()
    await freezeScreen(page)
  },
}, saveEntry('failed', 'Refuse IndexedDB writes and walk until the automatic save fails.', async (page) => {
  await failNextSave(page)
  await freezeScreen(page)
}), saveEntry('retrying', 'Fail a save, hold the next one and press Save again.', async (page) => {
  await failNextSave(page)
  await screensDebug(page, 'holdSave', 'arm')
  await retrySave(page)
  await expect(page.locator(saveNotice('retrying'))).toBeVisible()
  await freezeScreen(page)
}), saveEntry('recovered', 'Fail a save, allow writes again and press Save again.', async (page) => {
  await failNextSave(page)
  await retrySave(page)
  await expect(page.locator(saveNotice('recovered'))).toBeVisible()
  await freezeScreen(page)
}),
  debugEntry('log', 9, 'oak_log'),
  debugEntry('stone', 2, 'stone'),
  debugEntry('repeater', 78, 'repeater'),
  debugEntry('comparator', 82, 'comparator'),
  debugEntry('wheat', 71, 'wheat_crop'),
  debugEntry('endFrame', 88, 'end_portal_frame_filled'),
  miningEntry('wrongTool'),
  miningEntry('longMining'),
  {
    screen: 'S33',
    state: 'bow',
    title: 'S33 Crosshair feedback · bow',
    board: { png: 'docs/ux/design/png/S33-ActionFeedback.png', tweaks: { state: 'bow' } },
    spec: 'docs/ux/20-screens-play.md#S33',
    how: 'Draw a bow.',
    world: 'hidden',
    arrange: async (page) => {
      await startWorld(page)
      await callQa(page, 'gameplay.seedBowProjectileEncounter')
      await freezeOnFeedback(page, 'bow')
      await lockOnCanvas(page)
      await page.mouse.down({ button: 'right' })
      await expect(page.locator('[data-screen="S33"][data-screen-state="bow"]')).toBeVisible()
      await freezeScreen(page)
      await page.mouse.up({ button: 'right' })
      await expectEnglishWhenSwitched(page, '[data-screen="S33"][data-screen-state="bow"]')
    },
  },
  {
    screen: 'S33',
    state: 'absorption',
    title: 'S33 Crosshair feedback · absorption',
    board: { png: 'docs/ux/design/png/S33-ActionFeedback.png', tweaks: { state: 'absorption' } },
    spec: 'docs/ux/20-screens-play.md#S33',
    how: 'Eat a golden apple.',
    world: 'hidden',
    arrange: async (page) => {
      await startWorld(page)
      await screensDebug(page, 'give', { item: 'golden_apple', count: 1 })
      await page.keyboard.press('Digit1')
      await freezeOnFeedback(page, 'absorption')
      await lockOnCanvas(page)
      await page.mouse.down({ button: 'right' })
      await expect(page.locator('[data-screen="S33"][data-screen-state="absorption"]')).toBeVisible()
      await freezeScreen(page)
      await page.mouse.up({ button: 'right' })
      await expectEnglishWhenSwitched(page, '[data-screen="S33"][data-screen-state="absorption"]')
    },
  },
  {
    screen: 'S33',
    state: 'fishing',
    title: 'S33 Crosshair feedback · fishing',
    board: { png: 'docs/ux/design/png/S33-ActionFeedback.png', tweaks: { state: 'fishing' } },
    spec: 'docs/ux/20-screens-play.md#S33',
    how: 'Cast a fishing rod and wait for the float to bite.',
    world: 'hidden',
    arrange: async (page) => {
      await startWorld(page)
      await callQa(page, 'gameplay.seedFishingEncounter')
      await freezeOnFeedback(page, 'fishing')
      await lockOnCanvas(page)
      await page.locator('#game-canvas').click({ button: 'right' })
      await waitForSimulationProgress(page, () => page.evaluate(() => ({
        frames: Number(document.body.getAttribute('data-frames')),
        value: document.body.getAttribute('data-fishing-phase'),
      })), (phase) => phase === 'bite', { description: 'fishing bite' })
      await expect(page.locator('[data-screen="S33"][data-screen-state="fishing"]')).toBeVisible()
      await freezeScreen(page)
      await expectEnglishWhenSwitched(page, '[data-screen="S33"][data-screen-state="fishing"]')
    },
  },
  {
    screen: 'S33',
    state: 'damageDirection',
    title: 'S33 Crosshair feedback · damage direction',
    board: { png: 'docs/ux/design/png/S33-ActionFeedback.png', tweaks: { state: 'damageDirection' } },
    spec: 'docs/ux/20-screens-play.md#S33',
    how: 'Let a zombie hit the player.',
    world: 'hidden',
    arrange: async (page) => {
      await startWorld(page)
      await freezeOnFeedback(page, 'damageDirection')
      await callQa(page, 'gameplay.seedZombiePursuitEncounter')
      await expect(page.locator('[data-screen="S33"][data-screen-state="damageDirection"]')).toBeVisible()
    },
  },
  {
    screen: 'S33',
    state: 'riding',
    title: 'S33 Crosshair feedback · riding',
    board: { png: 'docs/ux/design/png/S33-ActionFeedback.png', tweaks: { state: 'riding' } },
    spec: 'docs/ux/20-screens-play.md#S33',
    how: 'Place and board a boat.',
    world: 'hidden',
    arrange: async (page) => {
      await startWorld(page)
      await callQa(page, 'gameplay.seedBoatWaterEncounter')
      await freezeOnFeedback(page, 'riding')
      await lockOnCanvas(page)
      const canvas = page.locator('#game-canvas')
      await canvas.click({ button: 'right' })
      type BoatSnapshot = { boat: { mounted: boolean } | null }
      await waitForSimulationProgress(page, () => callQaWithFrames<BoatSnapshot>(page, 'gameplay.boatWaterSnapshot'),
        (snapshot) => snapshot.boat !== null, { description: 'boat placement' })
      await canvas.click({ button: 'right' })
      await expect(page.locator('[data-screen="S33"][data-screen-state="riding"]')).toBeVisible()
      await freezeScreen(page)
      await expectEnglishWhenSwitched(page, '[data-screen="S33"][data-screen-state="riding"]')
    },
  },
  {
    screen: 'S33',
    state: 'hungerNoSprint',
    title: 'S33 Crosshair feedback · hunger',
    board: { png: 'docs/ux/design/png/S33-ActionFeedback.png', tweaks: { state: 'hungerNoSprint' } },
    spec: 'docs/ux/20-screens-play.md#S33',
    how: 'Try to sprint with six hunger points.',
    world: 'hidden',
    arrange: async (page) => {
      await startWorld(page)
      await callQa(page, 'gameplay.setPose', STONE_BLOCK_ID)
      await screensDebug(page, 'setVitals', { health: 20, hunger: 6, oxygen: 10 })
      await freezeOnFeedback(page, 'hungerNoSprint')
      await lockOnCanvas(page)
      await page.keyboard.down('ControlLeft')
      await page.keyboard.down('KeyW')
      await expect(page.locator('[data-screen="S33"][data-screen-state="hungerNoSprint"]')).toBeVisible()
      await freezeScreen(page)
      await page.keyboard.up('KeyW')
      await page.keyboard.up('ControlLeft')
      await expectEnglishWhenSwitched(page, '[data-screen="S33"][data-screen-state="hungerNoSprint"]')
    },
  },
  heldEntry('map', 'Get an empty map and use it.', async (page) => { await page.locator('#game-canvas').click({ button: 'right' }) }),
  heldEntry('compass', 'Get a compass and hold it.'),
  heldEntry('clock', 'Get a clock and hold it.'),
  heldEntry('spyglass', 'Get a spyglass and hold the use button.', async (page) => { await page.mouse.down({ button: 'right' }) }),
]
