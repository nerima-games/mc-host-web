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
  readonly entities: ReadonlyArray<{ readonly kind?: string; readonly item?: string; readonly count?: number; readonly feetPosition: Position }>
}

type Terrain = {
  readonly columns: ReadonlyArray<{ readonly x: number; readonly z: number; readonly top: number; readonly block: number }>
}

const columnsOf = async (page: Page): Promise<string[]> =>
  (await observe<Terrain>(page, 'world.terrain')).columns.map(({ x, z, top, block }) => `${String(x)},${String(z)}:${String(top)}:${String(block)}`)

/** A column in an unloaded chunk reads as empty and says nothing about what was saved. */
const unloaded = (column: string): boolean => column.endsWith(':-1:0')

type Runs = ReadonlyArray<readonly [block: string, height: number]>

type Nearby = {
  readonly columns: ReadonlyArray<{ readonly x: number; readonly z: number; readonly runs: Runs }>
}

/** Every block of each loaded column around the player, from the ground up, by position. */
const nearbyRuns = async (page: Page): Promise<Map<string, Runs>> =>
  new Map((await observe<Nearby>(page, 'world.chunks')).columns.map(({ x, z, runs }) => [`${String(x)},${String(z)}`, runs]))

const written = (runs: Runs): string => runs.map(([block, height]) => `${block}*${String(height)}`).join(' ')

const nearbyColumns = async (page: Page): Promise<Map<string, string>> =>
  new Map([...await nearbyRuns(page)].map(([name, runs]) => [name, written(runs)]))

type Monitor = {
  frames: number
  samples: number
  /** Frames not sampled because the page had no game yet, and because the last reading was still under way. */
  missed: { booting: number; reading: number }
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
  const monitor: Monitor = { frames: 0, samples: 0, missed: { booting: 0, reading: 0 }, violations: [] }
  ;(window as MonitorWindow).__s16 = monitor
  let reading = false
  const tick = (): void => {
    monitor.frames += 1
    const transport = window.__NERIMA_GAMES_QA__
    if (transport === undefined) monitor.missed.booting += 1
    else if (reading) monitor.missed.reading += 1
    else {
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

type Cell = { readonly x: number; readonly y: number; readonly z: number }
type Target = { readonly column: string; readonly block: string; readonly centre: Position }

const cellOf = ({ x, y, z }: Position): Cell => ({ x: Math.floor(x), y: Math.floor(y), z: Math.floor(z) })

const blockAt = (columns: ReadonlyMap<string, Runs>, { x, y, z }: Cell): string => {
  const runs = columns.get(`${String(x)},${String(z)}`)
  if (runs === undefined) return 'unloaded'
  let top = 0
  for (const [block, height] of runs) {
    top += height
    if (y < top) return block
  }
  return 'air'
}

const SIGHT_STEP = 0.02

/** Whether only air lies between the eyes and the block: the crosshair stops at water too. */
const inSight = (columns: ReadonlyMap<string, Runs>, eyes: Position, target: Cell, centre: Position): boolean => {
  const steps = Math.ceil(Math.hypot(centre.x - eyes.x, centre.y - eyes.y, centre.z - eyes.z) / SIGHT_STEP)
  for (let step = 0; step <= steps; step += 1) {
    const along = (from: number, to: number): number => from + ((to - from) * step) / steps
    const cell = cellOf({ x: along(eyes.x, centre.x), y: along(eyes.y, centre.y), z: along(eyes.z, centre.z) })
    if (cell.x === target.x && cell.y === target.y && cell.z === target.z) return true
    if (blockAt(columns, cell) !== 'air') return false
  }
  return true
}

const ARM_LENGTH = 4
const NEVER_DUG: ReadonlySet<string> = new Set(['air', 'water', 'lava', 'bedrock', 'unloaded'])
/** Blocks a bare hand breaks within a second and that drop an item. */
const SOFT: ReadonlySet<string> = new Set(['grass_block', 'dirt', 'sand', 'gravel'])

/** The nearest block, no higher than the eyes, that the player can dig from here; a soft one if there is any. */
const blockInReach = (columns: ReadonlyMap<string, Runs>, feet: Position): Target | undefined => {
  const eyes = { x: feet.x, y: feet.y + EYE_HEIGHT, z: feet.z }
  const at = cellOf(eyes)
  const found: Array<{ readonly target: Target; readonly rank: number }> = []
  for (let x = at.x - ARM_LENGTH; x <= at.x + ARM_LENGTH; x += 1) {
    for (let z = at.z - ARM_LENGTH; z <= at.z + ARM_LENGTH; z += 1) {
      for (let y = at.y - ARM_LENGTH; y <= at.y; y += 1) {
        const block = blockAt(columns, { x, y, z })
        const centre = { x: x + 0.5, y: y + 0.5, z: z + 0.5 }
        const distance = Math.hypot(centre.x - eyes.x, centre.y - eyes.y, centre.z - eyes.z)
        if (NEVER_DUG.has(block) || distance > ARM_LENGTH || !inSight(columns, eyes, { x, y, z }, centre)) continue
        found.push({ target: { column: `${String(x)},${String(z)}`, block, centre }, rank: distance + (SOFT.has(block) ? 0 : ARM_LENGTH) })
      }
    }
  }
  return found.sort((left, right) => left.rank - right.rank)[0]?.target
}

/** The height of a column, and that of its water surface or zero without water. */
const heights = (runs: Runs): { readonly top: number; readonly surface: number } => {
  let top = 0
  let surface = 0
  for (const [block, height] of runs) {
    top += height
    if (block === 'water') surface = top
  }
  return { top, surface }
}

const SWIM_STROKES = 80
const BANK_DISTANCE = 1.5
const BANK_HEIGHT = 2
const DIVE = 1.2

/**
 * Finds a block to dig from where the player stands, or swims to the nearest bank for one. The
 * swimmer may be unable to climb the bank, and hardly advances with the feet at the surface, so the
 * way there is just below it. Out at sea, with no bank in the chunks around, the way is to `land`.
 */
const reachBlock = async (page: Page, land: Position | undefined): Promise<Target | undefined> => {
  try {
    for (let stroke = 0; stroke < SWIM_STROKES; stroke += 1) {
      const { pose, fall, dead } = await observe<Snapshot>(page, 'gameplay.snapshot')
      if (dead) return undefined
      const here = pose.feetPosition
      const columns = await nearbyRuns(page)
      const afloat = blockAt(columns, cellOf(here)) === 'water'
      const target = fall.grounded || afloat ? blockInReach(columns, here) : undefined
      if (target !== undefined) return target
      if (afloat) {
        const surface = heights(columns.get(`${String(Math.floor(here.x))},${String(Math.floor(here.z))}`) ?? []).surface
        const bank = [...columns]
          .map(([name, runs]) => {
            const [x, z] = name.split(',').map(Number) as [number, number]
            return { ...heights(runs), at: { x: x + 0.5, y: here.y, z: z + 0.5 } }
          })
          .filter((column) => column.surface === 0 && column.top >= surface && column.top <= surface + BANK_HEIGHT)
          .sort((left, right) => horizontalDistance(here, left.at) - horizontalDistance(here, right.at))[0]?.at ?? land
        if (bank === undefined) return undefined
        await lookAt(page, anglesTo(here, bank).yaw, 0)
        await page.keyboard.down('KeyW')
        const under = horizontalDistance(here, bank) > BANK_DISTANCE && here.y > surface - DIVE
        await page.keyboard[under ? 'down' : 'up']('ShiftLeft')
      }
      await page.waitForTimeout(500)
    }
    return undefined
  } finally {
    await page.keyboard.up('KeyW')
    await page.keyboard.up('ShiftLeft')
  }
}

type Dug = { readonly column: string; readonly block: string; readonly before: string | undefined; readonly from: Position; readonly seconds: number; readonly changed: boolean }

/** A press that starts on a mob digs nothing, so short ones come first; the long ones are for stone. */
const DIG_PRESS_SECONDS = [2, 2, 2, 8, 8, 8]

/** Digs one block with real input and tells how its column was before. */
const digNearby = async (page: Page, land: Position | undefined): Promise<Dug | undefined> => {
  let dug: Dug | undefined
  let seconds = 0
  for (const press of DIG_PRESS_SECONDS) {
    const target = await reachBlock(page, land)
    if (target === undefined) return dug
    const { column, block, centre } = target
    const from = (await observe<Snapshot>(page, 'gameplay.snapshot')).pose.feetPosition
    const before = (await nearbyColumns(page)).get(column)
    if (column === `${String(Math.floor(from.x))},${String(Math.floor(from.z))}`) await lookStraightDown(page)
    else await lookAtPoint(page, centre)
    let changed = false
    await page.mouse.down()
    try {
      for (let held = 0; held < press && !changed; held += 1) {
        await page.waitForTimeout(1_000)
        seconds += 1
        // Sand or water that moves changes the column too: only the chosen block counts.
        changed = blockAt(await nearbyRuns(page), cellOf(centre)) !== block
      }
    } finally {
      await page.mouse.up()
    }
    dug = { column, block, before, from, seconds, changed }
    if (changed) return dug
  }
  return dug
}

const HOSTILE: ReadonlySet<string> = new Set(['creeper', 'drowned', 'skeleton', 'spider', 'witch', 'zombie', 'zombie_villager'])
const SAFE_DISTANCE = 12
const STRIDE_MS = 800

/**
 * Walks away from the monsters nearby, which is faster than any that chase on foot, for at most
 * `strides`. At night they gather where the player respawns and kill within seconds.
 */
const leaveMonsters = async (page: Page, strides: number): Promise<void> => {
  let turn = 0
  let last: Position | undefined
  try {
    for (let stride = 0; stride < strides; stride += 1) {
      const { pose: { feetPosition: here }, entities, dead } = await observe<Snapshot>(page, 'gameplay.snapshot')
      const near = entities.filter(({ kind, feetPosition }) => kind !== undefined && HOSTILE.has(kind) && horizontalDistance(here, feetPosition) < SAFE_DISTANCE)
      if (dead || near.length === 0) return
      // A bank or a wall stops the way straight ahead: go on along it.
      if (last !== undefined && horizontalDistance(last, here) < 0.5) turn += Math.PI / 2
      last = here
      const away = near.reduce((sum, { feetPosition: { x, z } }) => {
        const weight = 1 / Math.max(0.01, (here.x - x) ** 2 + (here.z - z) ** 2)
        return { x: sum.x + (here.x - x) * weight, z: sum.z + (here.z - z) * weight }
      }, { x: 0, z: 0 })
      await lookAt(page, anglesTo(here, { x: here.x + away.x, y: here.y, z: here.z + away.z }).yaw + turn, 0)
      await page.keyboard.down('KeyW')
      await page.keyboard.down('Space')
      await page.waitForTimeout(STRIDE_MS)
    }
  } finally {
    await page.keyboard.up('Space')
    await page.keyboard.up('KeyW')
  }
}

const isDead = async (page: Page): Promise<boolean> => (await observe<Snapshot>(page, 'gameplay.snapshot')).dead

const carries = async (page: Page): Promise<boolean> => carried(await observe<Snapshot>(page, 'gameplay.snapshot')).size > 0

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
        if (!(await isDead(page))) throw error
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
  let missed: Monitor['missed'] = { booting: 0, reading: 0 }
  const collect = async (): Promise<void> => {
    const monitor = await page.evaluate(() => {
      const current = (window as MonitorWindow).__s16
      if (current === undefined) throw new Error('the frame monitor is not installed')
      return { frames: current.frames, samples: current.samples, missed: current.missed, violations: current.violations.splice(0) }
    })
    violations.push(...monitor.violations)
    frames = monitor.frames
    samples = monitor.samples
    missed = monitor.missed
  }
  let totalFrames = 0
  let totalSamples = 0
  const totalMissed = { booting: 0, reading: 0 }
  let heldReloads = 0
  let emptyReloads = 0
  let uneditedReloads = 0
  let canGather = false
  /** Every column the test dug outside the random operations, and how many of them each reload compared. */
  const dugColumns = new Set<string>()
  const dugCompared: number[] = []
  const digs: Dug[] = []

  /** Digs once, or until something is carried; `dug` is missing where no block was in reach. */
  const dig = async (untilCarrying: boolean): Promise<{ readonly alive: boolean; readonly dug?: Dug }> => {
    let dug: Dug | undefined
    for (let attempt = 0; attempt < 4; attempt += 1) {
      try {
        await leaveMonsters(page, 12)
        const latest = await digNearby(page, digs[0]?.from)
        if (latest === undefined) break
        dugColumns.add(latest.column)
        digs.push(latest)
        if (latest.changed || dug === undefined) dug = latest
      } catch (error) {
        // The view does not turn once the player is dead.
        if (!(await isDead(page))) throw error
        return { alive: false }
      }
      // A drop can be picked up only some ticks after it appeared.
      await page.waitForTimeout(1_000)
      if (await isDead(page)) return { alive: false }
      if (!untilCarrying || await carries(page)) break
    }
    const alive = !(await isDead(page))
    return dug === undefined ? { alive } : { alive, dug }
  }

  /** Escape does not pause a dead player, so a death on the way here starts again from the respawn. */
  const pauseAlive = async (): Promise<Dug | undefined> => {
    const paused = async (): Promise<boolean> => await page.locator('body').getAttribute('data-session-paused') === 'true'
    for (let attempt = 0; attempt < 3; attempt += 1) {
      await resume(page)
      // Comparing two empty inventories would show nothing about saving.
      const { alive, dug } = await dig(canGather)
      if (!alive) continue
      await page.waitForTimeout(2_000)
      try {
        // Few enough strides to keep the dug column among those read around the player.
        await leaveMonsters(page, 3)
      } catch (error) {
        if (!(await isDead(page))) throw error
        continue
      }
      await page.keyboard.press('Escape')
      await expect.poll(async () => await paused() || await isDead(page), 'Escape pauses a living player').toBe(true)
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
    const edited = dug?.changed === true && dug.before !== undefined && savedNearby.has(dug.column) && savedNearby.get(dug.column) !== dug.before
    if (!edited) uneditedReloads += 1
    if (carried(saved).size > 0) heldReloads += 1
    else emptyReloads += 1
    await collect()
    totalFrames += frames
    totalSamples += samples
    totalMissed.booting += missed.booting
    totalMissed.reading += missed.reading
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
  let step = 0
  // A stuck run must not discard what it had already found.
  const play = async (): Promise<void> => {
    await waitForWorld(page)
    await resume(page)
    // Where nothing can be gathered, the play still runs and can fail; it cannot pass.
    doing = 'gathering'
    for (let attempt = 0; attempt < 3 && !(await dig(true)).alive; attempt += 1) await resume(page)
    canGather = await carries(page)
    const endsAt = Date.now() + DURATION_MS
    let reloadAt = Date.now() + RELOAD_EVERY_MS
    let previous = await observe<Snapshot>(page, 'gameplay.snapshot')
    // The gathering above can still deliver drops during the first operation.
    let minedSinceCheck = true
    let consumedSinceCheck = 1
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
  try {
    await play()
  } catch (cause) {
    throw new Error(`${doing} stopped the run after these violations:\n${violations.join('\n')}`, { cause })
  } finally {
    await testInfo.attach('s16-run', {
      contentType: 'application/json',
      body: JSON.stringify({ seed: SEED, durationMs: DURATION_MS, steps: step, operationsRun, frames: totalFrames, samples: totalSamples, missed: totalMissed, dugCompared, digs, violations }),
    })
  }
  expect(totalSamples, 'the frame monitor took no sample').toBeGreaterThan(0)
  expect(violations.length, violations.slice(0, 20).join('\n')).toBe(0)
  test.skip(!canGather, 'nothing could be gathered where the new world puts the player, so item invariants and edits were not exercised')
  test.skip(heldReloads === 0 || emptyReloads > 0, `the inventory was empty at ${String(emptyReloads)} of ${String(heldReloads + emptyReloads)} reload comparisons`)
  test.skip(uneditedReloads > 0, `no dug column had changed at ${String(uneditedReloads)} reload comparisons`)
  test.skip(totalSamples < totalFrames * 0.9, `the invariants were checked on ${String(totalSamples)} of ${String(totalFrames)} frames`)
})
