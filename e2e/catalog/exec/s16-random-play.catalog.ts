import { expect, type Page } from '@playwright/test'

import { test } from '../cases/measured'
import { observe } from '../../drivers/observe'
import { callQa } from '../../helpers/qa'
import { startGameSession } from '../../helpers/session'

/**
 * Catalog case t4/R-02: random real input for `S16_DURATION_MS`, with
 * invariants checked on every animation frame (no exception, finite pose) and
 * after every operation (no item appears outside mining), plus a save and
 * reload comparison at a fixed interval. The seed of the operation sequence is
 * `S16_SEED`, so a failing run can be repeated.
 */

const DURATION_MS = Number(process.env['S16_DURATION_MS'] ?? String(3 * 60_000))
const SEED = Number(process.env['S16_SEED'] ?? '1')
const RELOAD_EVERY_MS = Math.min(DURATION_MS / 2, 10 * 60_000)

if (!Number.isInteger(DURATION_MS) || DURATION_MS <= 0 || !Number.isInteger(SEED)) {
  throw new Error('S16_DURATION_MS must be a positive integer and S16_SEED an integer')
}

type Snapshot = {
  readonly pose: { readonly feetPosition: { readonly x: number; readonly y: number; readonly z: number } }
  readonly dimension: string
  readonly dead: boolean
  readonly inventory: { readonly slots: ReadonlyArray<unknown>; readonly equipment: unknown }
  readonly containerStorage: unknown
  readonly entities: ReadonlyArray<{ readonly item?: string; readonly count?: number }>
}

type Monitor = { frames: number; samples: number; violations: string[] }
type MonitorWindow = Window & { __s16?: Monitor }

/** mulberry32. */
const random = (seed: number): (() => number) => {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let value = Math.imul(state ^ (state >>> 15), state | 1)
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61)
    return ((value ^ (value >>> 14)) >>> 0) / 4_294_967_296
  }
}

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

/** An increase is allowed only where a craft can happen, and a craft always consumes something. */
const appeared = (before: Map<string, number>, after: Map<string, number>, canCraft: boolean): string | undefined => {
  const gained = [...after].filter(([item, count]) => count > (before.get(item) ?? 0))
  const spent = [...before].some(([item, count]) => (after.get(item) ?? 0) < count)
  return gained.length > 0 && !(canCraft && spent)
    ? gained.map(([item, count]) => `${item} ${String(before.get(item) ?? 0)} -> ${String(count)}`).join(', ')
    : undefined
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
      transport.dispatch('gameplay', 'snapshot', null).then((result) => {
        if (result._tag === 'Failure') {
          monitor.violations.push(`snapshot failed: ${JSON.stringify(result.error)}`)
          return
        }
        monitor.samples += 1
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

/** Returns the page to a state that accepts game input: alive, no screen, pointer locked. */
const resume = async (page: Page): Promise<void> => {
  const respawn = page.getByRole('button', { name: 'リスポーン' })
  if (await respawn.isVisible()) await respawn.click()
  for (let attempt = 0; attempt < 5; attempt += 1) {
    if (await page.evaluate(() => document.pointerLockElement !== null)) return
    try {
      await page.locator('#game-canvas').click({ timeout: 2_000 })
      await page.waitForFunction(() => document.pointerLockElement !== null, undefined, { timeout: 2_000 })
      return
    } catch {
      await page.keyboard.press('Escape')
    }
  }
  throw new Error('the game no longer accepts input: pointer lock could not be taken back')
}

type Operation = { readonly name: string; readonly mines: boolean; readonly run: (page: Page, next: () => number) => Promise<void> }

const holdKey = (name: string, ...keys: string[]): Operation => ({
  name,
  mines: false,
  run: async (page, next) => {
    for (const key of keys) await page.keyboard.down(key)
    await page.waitForTimeout(200 + Math.floor(next() * 1_300))
    for (const key of [...keys].reverse()) await page.keyboard.up(key)
  },
})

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
    run: async (page, next) => {
      await page.mouse.move(640 + (next() - 0.5) * 900, 360 + (next() - 0.5) * 500, { steps: 8 })
    },
  },
  {
    name: 'mine or attack',
    mines: true,
    run: async (page, next) => {
      await page.mouse.down()
      await page.waitForTimeout(200 + Math.floor(next() * 3_000))
      await page.mouse.up()
    },
  },
  {
    name: 'use or place',
    mines: false,
    run: async (page) => {
      await page.mouse.down({ button: 'right' })
      await page.waitForTimeout(100)
      await page.mouse.up({ button: 'right' })
    },
  },
  {
    name: 'select hotbar slot',
    mines: false,
    run: async (page, next) => {
      await page.keyboard.press(`Digit${String(1 + Math.floor(next() * 9))}`)
    },
  },
  {
    name: 'drop',
    mines: false,
    run: async (page) => {
      await page.keyboard.press('KeyQ')
    },
  },
  {
    name: 'inventory clicks',
    mines: false,
    run: async (page, next) => {
      await page.keyboard.press('KeyE')
      const slots = page.locator('[data-slot-index]:visible')
      const total = await slots.count()
      for (let click = 0; click < 4 && total > 0; click += 1) {
        await slots.nth(Math.floor(next() * total)).click({ button: next() < 0.3 ? 'right' : 'left', timeout: 2_000 })
      }
      await page.keyboard.press('KeyE')
    },
  },
]

test('R-02 random play keeps the per-frame and item invariants', { tag: '@catalog:t4/R-02' }, async ({ page }, testInfo) => {
  test.setTimeout(DURATION_MS + 5 * 60_000)
  const violations: string[] = []
  const operationsRun: Record<string, number> = {}
  page.on('pageerror', (error) => violations.push(`page error: ${String(error)}`))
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

  const saveAndReload = async (): Promise<void> => {
    await resume(page)
    await page.waitForTimeout(2_000)
    await callQa(page, 'persistence.flush')
    await expect(page.locator('body')).toHaveAttribute('data-session-persistence', 'saved')
    const saved = await observe<Snapshot>(page, 'gameplay.snapshot')
    await collect()
    totalFrames += frames
    totalSamples += samples
    await page.reload()
    await expect.poll(async () => Number(await page.locator('body').getAttribute('data-frames')), { timeout: 30_000 }).toBeGreaterThan(0)
    const restored = await observe<Snapshot>(page, 'gameplay.snapshot')
    const drift = Math.hypot(
      restored.pose.feetPosition.x - saved.pose.feetPosition.x,
      restored.pose.feetPosition.z - saved.pose.feetPosition.z,
    )
    if (drift > 0.5) violations.push(`reload moved the player ${drift.toFixed(2)} blocks`)
    if (restored.dimension !== saved.dimension) violations.push(`reload changed dimension ${saved.dimension} -> ${restored.dimension}`)
    const fall = Math.abs(restored.pose.feetPosition.y - saved.pose.feetPosition.y)
    if (fall > 0.5) violations.push(`reload moved the player ${fall.toFixed(2)} blocks vertically`)
    const state = ({ inventory, containerStorage }: Snapshot) => JSON.stringify([inventory.slots, inventory.equipment, containerStorage])
    if (state(restored) !== state(saved)) violations.push(`reload changed the inventory or containers: ${state(saved)} -> ${state(restored)}`)
    await resume(page)
  }

  const next = random(SEED)
  await resume(page)
  const endsAt = Date.now() + DURATION_MS
  let reloadAt = Date.now() + RELOAD_EVERY_MS
  let step = 0
  let previous = held(await observe<Snapshot>(page, 'gameplay.snapshot'))
  let minedSinceCheck = false
  while (Date.now() < endsAt && violations.length < 20) {
    const operation = OPERATIONS[Math.floor(next() * OPERATIONS.length)]!
    step += 1
    operationsRun[operation.name] = (operationsRun[operation.name] ?? 0) + 1
    await resume(page)
    await operation.run(page, next)
    const snapshot = await observe<Snapshot>(page, 'gameplay.snapshot')
    const current = held(snapshot)
    // Drops from a broken block or a killed mob can land one operation later.
    const gained = operation.mines || minedSinceCheck ? undefined : appeared(previous, current, operation.name === 'inventory clicks')
    if (gained !== undefined) violations.push(`step ${String(step)} (${operation.name}): items appeared: ${gained}`)
    minedSinceCheck = operation.mines
    previous = current
    await collect()
    if (Date.now() >= reloadAt) {
      await saveAndReload()
      previous = held(await observe<Snapshot>(page, 'gameplay.snapshot'))
      reloadAt = Date.now() + RELOAD_EVERY_MS
    }
  }
  await saveAndReload()

  await testInfo.attach('s16-run', {
    contentType: 'application/json',
    body: JSON.stringify({ seed: SEED, durationMs: DURATION_MS, steps: step, operationsRun, frames: totalFrames, samples: totalSamples, violations }),
  })
  expect(totalSamples, 'the frame monitor took no sample').toBeGreaterThan(0)
  expect(violations.length, violations.slice(0, 20).join('\n')).toBe(0)
  test.skip(totalSamples < totalFrames * 0.9, `the invariants were checked on ${String(totalSamples)} of ${String(totalFrames)} frames`)
})
