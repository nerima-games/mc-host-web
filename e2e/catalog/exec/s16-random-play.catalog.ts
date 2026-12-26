import { expect, type Page } from '@playwright/test'

import { test } from '../cases/measured'
import { random } from './random'
import { lookAt } from '../../drivers/input'
import { EYE_HEIGHT, anglesTo, horizontalDistance, lookAtPoint } from '../../drivers/navigate'
import { observe } from '../../drivers/observe'
import { callQa } from '../../helpers/qa'
import { startGameSession } from '../../helpers/session'
import { waitForWorld } from './sky-scene'

/**
 * Catalog case t4/R-02: random real input for `S16_DURATION_MS`, with
 * invariants checked on every animation frame (no exception, finite pose) and
 * after every operation (no item appears that was not mined, crafted or dropped
 * by a mob, and no carried item vanishes without an operation that can consume
 * it), plus a save and reload comparison of a non-empty inventory at a fixed
 * interval. The vitals are read before the loaded game moves on, since a mob can
 * hit the player at once; everything else once the world is on screen, so a
 * change shortly after loading is seen too. The comparison covers pose, vitals,
 * carried and stored items, the top block of the few columns `world.terrain`
 * reads, and every block of the columns the test itself has dug while they are
 * near the player; a lost edit elsewhere is not detected. The seed of the
 * operation sequence is `S16_SEED`, so a failing run can be repeated.
 */

const DURATION_MS = Number(process.env['S16_DURATION_MS'] ?? String(3 * 60_000))
const SEED = Number(process.env['S16_SEED'] ?? '1')
const RELOAD_EVERY_MS = Math.min(DURATION_MS / 2, 10 * 60_000)

if (!Number.isInteger(DURATION_MS) || DURATION_MS <= 0 || !Number.isInteger(SEED)) {
  throw new Error('S16_DURATION_MS must be a positive integer and S16_SEED an integer')
}

type Position = { readonly x: number; readonly y: number; readonly z: number }

type Snapshot = {
  readonly pose: { readonly feetPosition: Position }
  readonly fall: { readonly grounded: boolean }
  readonly dimension: string
  readonly dead: boolean
  readonly vitals: { readonly healthPoints: number; readonly hungerPoints: number; readonly totalExperience: number }
  readonly inventory: { readonly slots: ReadonlyArray<unknown>; readonly equipment: unknown }
  readonly containerStorage: unknown
  /** Every item a mob has dropped since the page was opened or the player last respawned. */
  readonly mobDrops: ReadonlyArray<{ readonly item: string; readonly count: number }>
  readonly entities: ReadonlyArray<{ readonly item?: string; readonly count?: number; readonly feetPosition: Position }>
}

type Terrain = {
  readonly columns: ReadonlyArray<{ readonly x: number; readonly z: number; readonly top: number; readonly block: number }>
}

const columnsOf = async (page: Page): Promise<string[]> =>
  (await observe<Terrain>(page, 'world.terrain')).columns.map(({ x, z, top, block }) => `${String(x)},${String(z)}:${String(top)}:${String(block)}`)

/** A column in an unloaded chunk reads as empty and says nothing about what was saved. */
const unloaded = (column: string): boolean => column.endsWith(':-1:0')

type Nearby = {
  readonly columns: ReadonlyArray<{ readonly x: number; readonly z: number; readonly runs: ReadonlyArray<readonly [block: string, height: number]> }>
}

/** Every block of each loaded column around the player, from the ground up, by position. */
const nearbyColumns = async (page: Page): Promise<Map<string, string>> =>
  new Map((await observe<Nearby>(page, 'world.chunks')).columns.map(({ x, z, runs }) =>
    [`${String(x)},${String(z)}`, runs.map(([block, height]) => `${block}*${String(height)}`).join(' ')]))

type Monitor = {
  frames: number
  samples: number
  violations: string[]
  /** The first reading of the loaded game, and how many frames the game had run before it. */
  first?: { readonly gameFrames: number; readonly snapshot: unknown }
}
type MonitorWindow = Window & { __s16?: Monitor }

/** Item totals over every `{ item, count }` record reachable from `value`. */
const countItems = (value: unknown, totals: Map<string, number>): Map<string, number> => {
  if (typeof value !== 'object' || value === null) return totals
  const record = value as { item?: unknown; count?: unknown }
  if (typeof record.item === 'string' && typeof record.count === 'number') {
    totals.set(record.item, (totals.get(record.item) ?? 0) + record.count)
    return totals
  }
  for (const child of Object.values(value)) countItems(child, totals)
  return totals
}

const held = (snapshot: Snapshot): Map<string, number> =>
  countItems([snapshot.inventory.slots, snapshot.inventory.equipment, snapshot.containerStorage, snapshot.entities.map(
    ({ item, count }) => ({ item, count }),
  )], new Map())

const carried = (snapshot: Snapshot): Map<string, number> =>
  countItems([snapshot.inventory.slots, snapshot.inventory.equipment], new Map())

/**
 * Carried items may only drop by what the last two operations can consume, since
 * an effect can land one operation late. A craft trades items, so any loss that
 * comes with a gain is one there.
 */
const vanished = (before: Map<string, number>, after: Map<string, number>, allowance: number, canCraft: boolean): string | undefined => {
  const lost = [...before].filter(([item, count]) => (after.get(item) ?? 0) < count)
  const total = lost.reduce((sum, [item, count]) => sum + count - (after.get(item) ?? 0), 0)
  const gained = [...after].some(([item, count]) => count > (before.get(item) ?? 0))
  return total > allowance && !(canCraft && gained)
    ? lost.map(([item, count]) => `${item} ${String(count)} -> ${String(after.get(item) ?? 0)}`).join(', ')
    : undefined
}

/**
 * An increase is allowed only for what mobs dropped in between, for example when daylight
 * burns them, and where a craft can happen; a craft always consumes something.
 */
const appeared = (before: Map<string, number>, after: Map<string, number>, dropped: Map<string, number>, canCraft: boolean): string | undefined => {
  const gained = [...after].filter(([item, count]) => count > (before.get(item) ?? 0) + (dropped.get(item) ?? 0))
  const spent = [...before].some(([item, count]) => (after.get(item) ?? 0) < count)
  return gained.length > 0 && !(canCraft && spent)
    ? gained.map(([item, count]) => `${item} ${String(before.get(item) ?? 0)} -> ${String(count)}, ${String(dropped.get(item) ?? 0)} of them from mobs`).join(', ')
    : undefined
}

/** Where the player and every dropped item are, to tell where an item came from. */
const whereabouts = ({ pose, entities }: Snapshot): string => {
  const at = ({ x, y, z }: Position): string => [x, y, z].map((value) => value.toFixed(1)).join(',')
  const lying = entities.flatMap(({ item, feetPosition }) => item === undefined ? [] : [`${item} at ${at(feetPosition)}`])
  return `player at ${at(pose.feetPosition)}; on the ground: ${lying.join('; ') || 'nothing'}`
}

/** Samples the read-only snapshot once per animation frame, one read in flight at a time. */
const installMonitor = (): void => {
  const monitor: Monitor = { frames: 0, samples: 0, violations: [] }
  ;(window as MonitorWindow).__s16 = monitor
  let reading = false
  const tick = (): void => {
    monitor.frames += 1
    const transport = window.__NERIMA_GAMES_QA__
    if (transport !== undefined && !reading) {
      reading = true
      const gameFrames = Number(document.body.dataset['frames'] ?? 0)
      transport.dispatch('gameplay', 'snapshot', null).then((result) => {
        if (result._tag === 'Failure') {
          monitor.violations.push(`snapshot failed: ${JSON.stringify(result.error)}`)
          return
        }
        monitor.samples += 1
        monitor.first ??= { gameFrames, snapshot: result.value }
        const { pose } = result.value as { pose: { feetPosition: Record<string, number>; yawRadians: number; pitchRadians: number } }
        const values = [pose.feetPosition['x'], pose.feetPosition['y'], pose.feetPosition['z'], pose.yawRadians, pose.pitchRadians]
        if (!values.every((value) => Number.isFinite(value)) && monitor.violations.length < 20) {
          monitor.violations.push(`non-finite pose: ${String(values)}`)
        }
      }).catch((error: unknown) => {
        monitor.violations.push(`snapshot threw: ${String(error)}`)
      }).finally(() => {
        reading = false
      })
    }
    requestAnimationFrame(tick)
  }
  requestAnimationFrame(tick)
}

/**
 * Returns the page to a state that accepts game input: alive, no screen, pointer
 * locked. Reports whether the player had to respawn.
 */
const resume = async (page: Page): Promise<boolean> => {
  const respawn = page.getByRole('button', { name: 'リスポーン' })
  const died = await respawn.isVisible()
  if (died) await respawn.click()
  for (let attempt = 0; attempt < 5; attempt += 1) {
    if (await page.evaluate(() => document.pointerLockElement !== null)) return died
    try {
      // While paused the canvas is inert and only the menu's own button resumes.
      const unpause = page.locator('[data-pause-action="resume"]')
      await ((await unpause.isVisible()) ? unpause : page.locator('#game-canvas')).click({ timeout: 2_000 })
      await page.waitForFunction(() => document.pointerLockElement !== null, undefined, { timeout: 2_000 })
      return died
    } catch {
      await page.keyboard.press('Escape')
      // The browser refuses a new pointer lock shortly after one was released.
      await page.waitForTimeout(1_000)
    }
  }
  throw new Error('the game no longer accepts input: pointer lock could not be taken back')
}

/** Down by more than two right angles, so the view ends straight down from any pitch. */
const lookStraightDown = async (page: Page): Promise<void> => {
  await page.mouse.move(640, -1_000, { steps: 8 })
  await page.mouse.move(640, 720, { steps: 8 })
}

const columnUnderfoot = async (page: Page): Promise<string> => {
  const { x, z } = (await observe<Snapshot>(page, 'gameplay.snapshot')).pose.feetPosition
  return `${String(Math.floor(x))},${String(Math.floor(z))}`
}

type Column = { readonly name: string; readonly x: number; readonly z: number; readonly top: number; readonly dry: boolean }

const columnsAround = async (page: Page): Promise<Column[]> =>
  (await observe<Nearby>(page, 'world.chunks')).columns.map(({ x, z, runs }) => ({
    name: `${String(x)},${String(z)}`,
    x: x + 0.5,
    z: z + 0.5,
    top: runs.reduce((height, [, run]) => height + run, 0),
    dry: runs.length > 0 && runs.at(-1)![0] !== 'water',
  }))

const SWIM_STROKES = 40
const ARM_LENGTH = 2
const BANK_HEIGHT = 2
const DIVE = 1.2

/**
 * Brings the player to the nearest column without water on top: the one stood on, or a bank within
 * reach of a swimmer, who may be unable to climb it. A player afloat cannot reach a deep bottom.
 * A swimmer hardly advances with the feet at the surface, so the way there is just below it.
 */
const reachDryColumn = async (page: Page): Promise<Column | undefined> => {
  try {
    for (let stroke = 0; stroke < SWIM_STROKES; stroke += 1) {
      const { pose, fall, dead } = await observe<Snapshot>(page, 'gameplay.snapshot')
      if (dead) return undefined
      const here = pose.feetPosition
      const columns = await columnsAround(page)
      const underfoot = columns.find(({ x, z }) => Math.floor(x) === Math.floor(here.x) && Math.floor(z) === Math.floor(here.z))
      if (underfoot === undefined || (underfoot.dry && fall.grounded)) return underfoot
      const away = ({ x, z }: Column): number => horizontalDistance(here, { x, y: here.y, z })
      const bank = columns
        .filter(({ dry, top }) => dry && top <= underfoot.top + BANK_HEIGHT)
        .sort((left, right) => away(left) - away(right))[0]
      if (bank === undefined) return undefined
      const surfaced = here.y + EYE_HEIGHT > underfoot.top
      if (away(bank) <= ARM_LENGTH) {
        if (surfaced) return bank
        await page.keyboard.up('KeyW')
        await page.keyboard.up('ShiftLeft')
      } else {
        await lookAt(page, anglesTo(here, { x: bank.x, y: here.y, z: bank.z }).yaw, 0)
        await page.keyboard.down('KeyW')
        if (here.y > underfoot.top - DIVE) await page.keyboard.down('ShiftLeft')
        else await page.keyboard.up('ShiftLeft')
      }
      await page.waitForTimeout(500)
    }
    return undefined
  } finally {
    await page.keyboard.up('KeyW')
    await page.keyboard.up('ShiftLeft')
  }
}

type Dug = { readonly column: string; readonly before: string | undefined; readonly from: Position; readonly seconds: number; readonly changed: boolean }

const DIG_PRESSES = 3
const DIG_PRESS_SECONDS = 10

/**
 * Digs into the nearest dry column with real input, or into the one underfoot when there is none,
 * and tells how that column was before. A press that starts on a mob digs nothing, so it is renewed.
 */
const digNearby = async (page: Page): Promise<Dug> => {
  const dry = await reachDryColumn(page)
  const from = (await observe<Snapshot>(page, 'gameplay.snapshot')).pose.feetPosition
  const underfoot = await columnUnderfoot(page)
  const column = dry?.name ?? underfoot
  const read = async (): Promise<string | undefined> => (await nearbyColumns(page)).get(column)
  const before = await read()
  let seconds = 0
  for (let press = 0; press < DIG_PRESSES && (await read()) === before; press += 1) {
    if (dry === undefined || column === underfoot) await lookStraightDown(page)
    else await lookAtPoint(page, { x: dry.x, y: dry.top - 0.5, z: dry.z })
    await page.mouse.down()
    for (let held = 0; held < DIG_PRESS_SECONDS && (await read()) === before; held += 1) {
      await page.waitForTimeout(1_000)
      seconds += 1
    }
    await page.mouse.up()
  }
  return { column, before, from, seconds, changed: (await read()) !== before }
}

/**
 * Digs straight down with real input until something is carried. The button is
 * held for as long as that takes: digging by hand under water is several times
 * slower than on land.
 */
const gather = async (page: Page): Promise<boolean> => {
  const holding = async (): Promise<boolean> => carried(await observe<Snapshot>(page, 'gameplay.snapshot')).size > 0
  for (let attempt = 0; attempt < 4; attempt += 1) {
    if (await holding()) return true
    await resume(page)
    await lookStraightDown(page)
    await page.mouse.down()
    for (let held = 0; held < 30 && !(await holding()); held += 1) await page.waitForTimeout(1_000)
    await page.mouse.up()
  }
  return holding()
}

type Operation = { readonly name: string; readonly mines: boolean; readonly consumes: number; readonly run: (page: Page, next: () => number) => Promise<void> }

const holdKey = (name: string, ...keys: string[]): Operation => ({
  name,
  mines: false,
  consumes: 0,
  run: async (page, next) => {
    for (const key of keys) await page.keyboard.down(key)
    await page.waitForTimeout(200 + Math.floor(next() * 1_300))
    for (const key of [...keys].reverse()) await page.keyboard.up(key)
  },
})

const clickInventory = async (page: Page, next: () => number): Promise<void> => {
  await page.keyboard.press('KeyE')
  // The HUD hotbar has slots too, under the canvas: click only the open screen.
  const inventory = page.locator('#inventory-root')
  await expect(inventory).toBeVisible()
  // An empty crafting output is disabled, and a click can disable a slot: choose again each time.
  const slots = inventory.locator('[data-slot-index]:visible:enabled')
  for (let click = 0; click < 4; click += 1) {
    const total = await slots.count()
    if (total === 0) break
    await slots.nth(Math.floor(next() * total)).click({ button: next() < 0.3 ? 'right' : 'left', timeout: 2_000 })
  }
  await page.keyboard.press('KeyE')
  await expect(inventory).toBeHidden()
}

const OPERATIONS: ReadonlyArray<Operation> = [
  holdKey('forward', 'KeyW'),
  holdKey('back', 'KeyS'),
  holdKey('left', 'KeyA'),
  holdKey('right', 'KeyD'),
  holdKey('jump forward', 'KeyW', 'Space'),
  holdKey('sneak forward', 'ShiftLeft', 'KeyW'),
  {
    name: 'look',
    mines: false,
    consumes: 0,
    run: async (page, next) => {
      await page.mouse.move(640 + (next() - 0.5) * 900, 360 + (next() - 0.5) * 500, { steps: 8 })
    },
  },
  {
    name: 'mine or attack',
    mines: true,
    // A tool can break.
    consumes: 1,
    run: async (page, next) => {
      await page.mouse.down()
      await page.waitForTimeout(200 + Math.floor(next() * 3_000))
      await page.mouse.up()
    },
  },
  {
    name: 'use or place',
    mines: false,
    consumes: 1,
    run: async (page) => {
      await page.mouse.down({ button: 'right' })
      await page.waitForTimeout(100)
      await page.mouse.up({ button: 'right' })
    },
  },
  {
    name: 'select hotbar slot',
    mines: false,
    consumes: 0,
    run: async (page, next) => {
      await page.keyboard.press(`Digit${String(1 + Math.floor(next() * 9))}`)
    },
  },
  {
    name: 'drop',
    mines: false,
    consumes: 1,
    run: async (page) => {
      await page.keyboard.press('KeyQ')
    },
  },
  {
    name: 'inventory clicks',
    mines: false,
    consumes: 0,
    run: async (page, next) => {
      try {
        await clickInventory(page, next)
      } catch (error) {
        // A death closes the screen under the click; the next operation starts from the respawn.
        if (!(await observe<Snapshot>(page, 'gameplay.snapshot')).dead) throw error
      }
    },
  },
]

test('R-02 random play keeps the per-frame and item invariants', { tag: '@catalog:t4/R-02' }, async ({ page }, testInfo) => {
  test.setTimeout(DURATION_MS + 5 * 60_000)
  const violations: string[] = []
  const operationsRun: Record<string, number> = {}
  // Names what was being done, so a failure can be traced to an operation.
  let doing = 'boot'
  page.on('pageerror', (error) => violations.push(`page error during ${doing}: ${error.stack ?? String(error)}`))
  page.on('console', (message) => {
    if (message.type() === 'error') violations.push(`console error: ${message.text()}`)
  })
  await page.addInitScript(installMonitor)
  await startGameSession(page, `s16-${String(SEED)}`)

  let frames = 0
  let samples = 0
  const collect = async (): Promise<void> => {
    const monitor = await page.evaluate(() => {
      const current = (window as MonitorWindow).__s16
      if (current === undefined) throw new Error('the frame monitor is not installed')
      return { frames: current.frames, samples: current.samples, violations: current.violations.splice(0) }
    })
    violations.push(...monitor.violations)
    frames = monitor.frames
    samples = monitor.samples
  }
  let totalFrames = 0
  let totalSamples = 0
  let heldReloads = 0
  let emptyReloads = 0
  let uneditedReloads = 0
  let generated: string[] = []
  let canGather = false
  /** Every column the test dug outside the random operations, and how many of them each reload compared. */
  const dugColumns = new Set<string>()
  const dugCompared: number[] = []
  const digs: Dug[] = []

  /** Escape does not pause a dead player, so a death on the way here starts again from the respawn. */
  const pauseAlive = async (): Promise<Dug> => {
    const paused = async (): Promise<boolean> => await page.locator('body').getAttribute('data-session-paused') === 'true'
    for (let attempt = 0; attempt < 3; attempt += 1) {
      await resume(page)
      let dug: Dug
      try {
        dug = await digNearby(page)
        // Comparing two empty inventories would show nothing about saving.
        if (canGather) await gather(page)
      } catch (error) {
        // The view does not turn once the player is dead; the next attempt starts from the respawn.
        if (!(await observe<Snapshot>(page, 'gameplay.snapshot')).dead) throw error
        continue
      }
      dugColumns.add(dug.column)
      digs.push(dug)
      await page.waitForTimeout(2_000)
      await page.keyboard.press('Escape')
      await expect.poll(async () => await paused() || (await observe<Snapshot>(page, 'gameplay.snapshot')).dead, 'Escape pauses a living player').toBe(true)
      if (await paused()) return dug
    }
    throw new Error('the player died before each of three saves')
  }

  /** Returns the state the next operation is compared with. */
  const saveAndReload = async (): Promise<Snapshot> => {
    doing = 'save and reload'
    // Paused, so nothing moves on between the flush and the reading it is compared with.
    const dug = await pauseAlive()
    await callQa(page, 'persistence.flush')
    await expect(page.locator('body')).toHaveAttribute('data-session-persistence', 'saved')
    const saved = await observe<Snapshot>(page, 'gameplay.snapshot')
    const savedColumns = await columnsOf(page)
    const savedNearby = await nearbyColumns(page)
    const compared = [...dugColumns].filter((column) => savedNearby.has(column))
    dugCompared.push(compared.length)
    const edited = savedColumns.some((column, index) => !unloaded(column) && !unloaded(generated[index]!) && column !== generated[index])
      || (dug.before !== undefined && savedNearby.has(dug.column) && savedNearby.get(dug.column) !== dug.before)
    if (!edited) uneditedReloads += 1
    if (carried(saved).size > 0) heldReloads += 1
    else emptyReloads += 1
    await collect()
    totalFrames += frames
    totalSamples += samples
    await page.reload()
    await waitForWorld(page)
    const first = await page.evaluate(() => (window as MonitorWindow).__s16?.first)
    if (first === undefined) throw new Error('the frame monitor took no sample of the loaded game')
    const loaded = first.snapshot as Snapshot
    const restored = await observe<Snapshot>(page, 'gameplay.snapshot')
    const restoredColumns = await columnsOf(page)
    if (savedColumns.some((column, index) => !unloaded(column) && restoredColumns[index] !== column)) {
      violations.push(`reload changed the terrain: ${savedColumns.join(' ')} -> ${restoredColumns.join(' ')}`)
    }
    let restoredNearby = new Map<string, string>()
    await expect.poll(async () => {
      restoredNearby = await nearbyColumns(page)
      return compared.filter((column) => !restoredNearby.has(column))
    }, 'the dug columns load again').toEqual([])
    for (const column of compared) {
      if (restoredNearby.get(column) !== savedNearby.get(column)) {
        violations.push(`reload changed the dug column ${column}: ${savedNearby.get(column)!} -> ${restoredNearby.get(column)!}`)
      }
    }
    const vitals = ({ vitals: { healthPoints, hungerPoints, totalExperience } }: Snapshot) => JSON.stringify({ healthPoints, hungerPoints, totalExperience })
    if (vitals(loaded) !== vitals(saved)) violations.push(`reload changed the vitals: ${vitals(saved)} -> ${vitals(loaded)} after ${String(first.gameFrames)} frames`)
    const drift = Math.hypot(
      restored.pose.feetPosition.x - saved.pose.feetPosition.x,
      restored.pose.feetPosition.z - saved.pose.feetPosition.z,
    )
    const since = `vitals once on screen: ${vitals(restored)}; ${whereabouts(restored)}`
    if (drift > 0.5) violations.push(`reload moved the player ${drift.toFixed(2)} blocks (${since})`)
    if (restored.dimension !== saved.dimension) violations.push(`reload changed dimension ${saved.dimension} -> ${restored.dimension}`)
    // A player saved afloat goes on sinking, so only the first height can be compared there.
    const height = (saved.fall.grounded ? restored : loaded).pose.feetPosition.y
    const fall = Math.abs(height - saved.pose.feetPosition.y)
    if (fall > 0.5) violations.push(`reload moved the player ${fall.toFixed(2)} blocks vertically (${since})`)
    const state = ({ inventory, containerStorage }: Snapshot) => JSON.stringify([inventory.slots, inventory.equipment, containerStorage])
    if (state(restored) !== state(saved)) violations.push(`reload changed the inventory or containers: ${state(saved)} -> ${state(restored)} (${since})`)
    return (await resume(page)) ? observe<Snapshot>(page, 'gameplay.snapshot') : restored
  }

  const next = random(SEED)
  await waitForWorld(page)
  await resume(page)
  generated = await columnsOf(page)
  // Where nothing can be gathered, the play still runs and can fail; it cannot pass.
  doing = 'gathering'
  dugColumns.add(await columnUnderfoot(page))
  canGather = await gather(page)
  const endsAt = Date.now() + DURATION_MS
  let reloadAt = Date.now() + RELOAD_EVERY_MS
  let step = 0
  let previous = await observe<Snapshot>(page, 'gameplay.snapshot')
  // The gathering above can still deliver drops during the first operation.
  let minedSinceCheck = true
  let consumedSinceCheck = 1
  // A stuck run must not discard what it had already found.
  const play = async (): Promise<void> => {
    while (Date.now() < endsAt) {
      const operation = OPERATIONS[Math.floor(next() * OPERATIONS.length)]!
      step += 1
      operationsRun[operation.name] = (operationsRun[operation.name] ?? 0) + 1
      // Death scatters the inventory: compare from the respawned state.
      if (await resume(page)) previous = await observe<Snapshot>(page, 'gameplay.snapshot')
      doing = `step ${String(step)} (${operation.name})`
      await operation.run(page, next)
      const current = await observe<Snapshot>(page, 'gameplay.snapshot')
      const crafts = operation.name === 'inventory clicks'
      const dropped = countItems(current.mobDrops.slice(previous.mobDrops.length), new Map())
      // Drops from a broken block or a killed mob can land one operation later.
      const gained = operation.mines || minedSinceCheck ? undefined : appeared(held(previous), held(current), dropped, crafts)
      if (gained !== undefined) violations.push(`step ${String(step)} (${operation.name}): items appeared: ${gained} (${whereabouts(current)})`)
      const lost = current.dead
        ? undefined
        : vanished(carried(previous), carried(current), operation.consumes + consumedSinceCheck, crafts)
      if (lost !== undefined) violations.push(`step ${String(step)} (${operation.name}): items vanished: ${lost}`)
      minedSinceCheck = operation.mines
      consumedSinceCheck = operation.consumes
      previous = current
      await collect()
      if (Date.now() >= reloadAt) {
        previous = await saveAndReload()
        minedSinceCheck = true
        reloadAt = Date.now() + RELOAD_EVERY_MS
      }
    }
    await saveAndReload()
  }
  await play().catch((cause: unknown) => {
    throw new Error(`${doing} stopped the run after these violations:\n${violations.join('\n')}`, { cause })
  })

  await testInfo.attach('s16-run', {
    contentType: 'application/json',
    body: JSON.stringify({ seed: SEED, durationMs: DURATION_MS, steps: step, operationsRun, frames: totalFrames, samples: totalSamples, dugCompared, digs, violations }),
  })
  expect(totalSamples, 'the frame monitor took no sample').toBeGreaterThan(0)
  expect(violations.length, violations.slice(0, 20).join('\n')).toBe(0)
  test.skip(!canGather, 'nothing could be gathered where the new world puts the player, so item invariants and edits were not exercised')
  test.skip(heldReloads === 0 || emptyReloads > 0, `the inventory was empty at ${String(emptyReloads)} of ${String(heldReloads + emptyReloads)} reload comparisons`)
  test.skip(uneditedReloads > 0, `the sampled terrain held no edit at ${String(uneditedReloads)} reload comparisons`)
  test.skip(totalSamples < totalFrames * 0.9, `the invariants were checked on ${String(totalSamples)} of ${String(totalFrames)} frames`)
})
