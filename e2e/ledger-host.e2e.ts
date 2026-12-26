import { readFile } from 'node:fs/promises'

import { expect, type Page } from '@playwright/test'
import { Option } from 'effect'

import { blockIdOf } from '@nerima-games/mc-kernel'

import { test } from './catalog/cases/measured'
import { callQa, callQaWithFrames } from './helpers/qa'
import { refusePointerLock, startGameSession } from './helpers/session'
import { waitForSimulationProgress } from './helpers/simulation-wait'
import { titleSettingsButton } from './helpers/title'

// `WALK_SPEED_M_PER_S` in `apps/web/entrypoints/host-tuning.ts`, and the most
// simulated time one render frame may run (`e2e/helpers/ticks.ts`).
const WALK_SPEED = 4.317
const MAX_SIMULATED_SECS_PER_FRAME = 0.5
const STALL_MS = 3_000

type Position = { readonly x: number; readonly y: number; readonly z: number }
type Snapshot = {
  readonly pose: { readonly feetPosition: Position }
  readonly fall: { readonly grounded: boolean }
  readonly inventory: { readonly slots: ReadonlyArray<{ readonly item: string } | null> }
  readonly target: { readonly block: number | null }
}

const boot = async (page: Page, sessionId: string, timeout?: number, difficulty?: 'peaceful'): Promise<void> => {
  await startGameSession(page, sessionId, difficulty)
  await expect(page.locator('body')).toHaveAttribute(
    'data-mc-compose-boot',
    'running',
    timeout === undefined ? undefined : { timeout },
  )
}

const grantPointerLock = async (page: Page): Promise<void> => {
  await page.evaluate(() => {
    const canvas = document.querySelector<HTMLCanvasElement>('#game-canvas')
    if (canvas === null) throw new Error('missing game canvas')
    Object.defineProperty(document, 'pointerLockElement', { configurable: true, get: () => canvas })
    document.dispatchEvent(new Event('pointerlockchange'))
  })
}

test('F2 downloads a PNG of the rendered frame', { tag: ['@ledger:ux/screenshot-key'] }, async ({ page }) => {
  await boot(page, 'ledger-screenshot')
  await page.locator('#game-canvas').focus()
  const download = page.waitForEvent('download')
  await page.keyboard.press('F2')
  const saved = await download

  expect(saved.suggestedFilename()).toMatch(/^screenshot-.*\.png$/)
  const bytes = await readFile(await saved.path())
  expect(bytes.subarray(0, 8)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
})

test.describe('render distance', () => {
  test.use({ trace: 'retain-on-failure-and-retries' })
  for (const { distance, columns } of [{ distance: 5, columns: 121 }, { distance: 8, columns: 289 }]) {
    test(`render distance ${String(distance)} meshes ${String(columns)} columns and keeps drawing`, {
      tag: [`@ledger:performance/fps-rd${String(distance)}`],
    }, async ({ page }, testInfo) => {
      test.setTimeout(180_000)
      await page.goto('/')
      await titleSettingsButton(page).click()
      await page.locator('[data-render-distance]').fill(String(distance))
      await expect(page.locator('body')).toHaveAttribute('data-player-settings-persistence', 'saved')
      // The first frame waits for every column of the radius to be meshed.
      await boot(page, `ledger-rd${String(distance)}`, 120_000)

      const canvas = page.locator('#game-canvas')
      await expect(canvas).toHaveAttribute('data-stream-radius', String(distance))
      await expect(canvas).toHaveAttribute('data-chunks-meshed', String(columns), { timeout: 120_000 })

      // Frame rate is recorded, not judged: DoD-5 owns the threshold and measures it on a GPU.
      const sample = await page.evaluate(() => new Promise<{
        frames: number
        millis: number
        before: string | null
        after: string | null
        startedAt: number
        endedAt: number
        frameObservations: Array<{ observedAt: number; previous: string | null; current: string | null }>
        stages: Array<{ name: string; startTime: number; duration: number }>
      }>((resolve) => {
        const before = document.body.getAttribute('data-frames')
        const framesBefore = Number(before)
        const frameObservations: Array<{ observedAt: number; previous: string | null; current: string | null }> = []
        const stages: Array<{ name: string; startTime: number; duration: number }> = []
        const frameObserver = new MutationObserver((records) => {
          const observedAt = performance.now()
          for (const record of records) {
            frameObservations.push({ observedAt, previous: record.oldValue, current: document.body.getAttribute('data-frames') })
          }
        })
        frameObserver.observe(document.body, { attributes: true, attributeFilter: ['data-frames'], attributeOldValue: true })
        const stageObserver = new PerformanceObserver((list) => {
          for (const entry of list.getEntries()) stages.push({ name: entry.name, startTime: entry.startTime, duration: entry.duration })
        })
        stageObserver.observe({ entryTypes: ['measure'] })
        const startedAt = performance.now()
        setTimeout(() => {
          const after = document.body.getAttribute('data-frames')
          const endedAt = performance.now()
          for (const record of frameObserver.takeRecords()) {
            frameObservations.push({ observedAt: endedAt, previous: record.oldValue, current: after })
          }
          for (const entry of stageObserver.takeRecords()) stages.push({ name: entry.name, startTime: entry.startTime, duration: entry.duration })
          frameObserver.disconnect()
          stageObserver.disconnect()
          resolve({ frames: Number(after) - framesBefore, millis: endedAt - startedAt, before, after, startedAt, endedAt, frameObservations, stages })
        }, 3_000)
      }))
      await testInfo.attach('frame-observation.json', { body: JSON.stringify(sample), contentType: 'application/json' })
      expect(sample.frames).toBeGreaterThan(0)
      testInfo.annotations.push({ type: 'status-value', description: (sample.frames * 1000 / sample.millis).toFixed(1) })
      testInfo.annotations.push({ type: 'status-unit', description: 'fps (SwiftShader)' })
    })
  }
})

test('a stalled frame does not move the player further than the capped simulation steps', {
  tag: ['@ledger:perf/fr-1.3'],
}, async ({ page }) => {
  await boot(page, 'ledger-stall')
  await callQa(page, 'gameplay.seedSmokeGroundingEncounter')
  await waitForSimulationProgress(
    page,
    () => callQaWithFrames<Snapshot>(page, 'gameplay.snapshot'),
    (snapshot) => snapshot.fall.grounded,
    { description: 'player settles onto flat terrain' },
  )

  await page.locator('#game-canvas').focus()
  await page.keyboard.down('KeyW')
  const sample = await page.evaluate(async (stallMs) => {
    const transport = window.__NERIMA_GAMES_QA__
    if (transport === undefined) throw new Error('missing QA transport')
    const read = async (): Promise<{ frames: number; x: number; z: number }> => {
      const result = await transport.dispatch('gameplay', 'snapshot', null)
      if (result._tag === 'Failure') throw new Error(JSON.stringify(result.error))
      const { x, z } = (result.value as { pose: { feetPosition: { x: number; z: number } } }).pose.feetPosition
      return { frames: Number(document.body.getAttribute('data-frames')), x, z }
    }
    const before = await read()
    const until = performance.now() + stallMs
    while (performance.now() < until) { /* hold the main thread */ }
    // The simulation only steps in a frame, so let the frames that follow the stall run.
    for (let wait = 0; wait < 600 && Number(document.body.getAttribute('data-frames')) < before.frames + 2; wait += 1) {
      await new Promise(requestAnimationFrame)
    }
    const after = await read()
    return { frames: after.frames - before.frames, moved: Math.hypot(after.x - before.x, after.z - before.z) }
  }, STALL_MS)
  await page.keyboard.up('KeyW')

  expect(sample.moved).toBeGreaterThan(0)
  // One frame of slack for a step that ran between a snapshot and its frame count.
  expect(sample.moved).toBeLessThanOrEqual(WALK_SPEED * MAX_SIMULATED_SECS_PER_FRAME * (sample.frames + 1))
  // The stall itself must be long enough that an uncapped step would break the bound above.
  expect(WALK_SPEED * STALL_MS / 1000).toBeGreaterThan(WALK_SPEED * MAX_SIMULATED_SECS_PER_FRAME * (sample.frames + 1))
})

test('walking far keeps the resident columns within the stream radius', {
  tag: ['@ledger:perf/fr-2.1'],
}, async ({ page }) => {
  // CI shards render below one frame per second, so three chunk crossings take minutes.
  test.setTimeout(300_000)
  await refusePointerLock(page)
  // The case counts columns; a mob that kills the walker would end the walk.
  await boot(page, 'ledger-resident', undefined, 'peaceful')
  await callQa(page, 'gameplay.seedSmokeGroundingEncounter')
  await callQa(page, 'gameplay.seedLongWalkStart')
  const canvas = page.locator('#game-canvas')
  const read = async () => {
    const { frames, value } = await callQaWithFrames<{ readonly swimming: { readonly active: boolean } }>(page, 'gameplay.snapshot')
    expect(value.swimming.active, 'the walk left the platform').toBe(false)
    return {
      frames,
      value: await canvas.evaluate((element) => ({
        radius: Number(element.getAttribute('data-stream-radius')),
        meshed: Number(element.getAttribute('data-chunks-meshed')),
        streamedIn: Number(element.getAttribute('data-chunks-streamed-in')),
        dropped: Number(element.getAttribute('data-chunks-dropped')),
      })),
    }
  }
  const spawn = (await read()).value
  const limit = (2 * spawn.radius + 1) ** 2
  expect(spawn.meshed).toBeLessThanOrEqual(limit)

  let worst = spawn.meshed
  await canvas.focus()
  await page.keyboard.down('KeyW')
  try {
    // A whole window of columns replaced, so a renderer that never releases one would exceed the limit.
    await waitForSimulationProgress(
      page,
      read,
      (current) => {
        worst = Math.max(worst, current.meshed)
        return current.streamedIn >= spawn.streamedIn + limit && current.dropped >= spawn.dropped + limit
      },
      { description: 'columns stream in and drop on a long walk' },
    )
  } finally {
    await page.keyboard.up('KeyW')
  }
  expect(worst).toBeLessThanOrEqual(limit)
})

test('an efficiency enchantment speeds up mining', { tag: ['@ledger:content/enchantments'] }, async ({ page }) => {
  test.setTimeout(120_000)
  const obsidian = Option.getOrThrow(blockIdOf('obsidian'))
  const progress = page.locator('[data-mx-ui="crosshair-progress"]')

  // Percent of the block broken per simulated second, read with the simulation
  // clock in one evaluate so that frame rate does not enter the comparison.
  const miningRate = async (seed: string): Promise<number> => {
    await callQa(page, seed)
    await page.keyboard.press('Digit1')
    const target = await callQa<Snapshot>(page, 'gameplay.setPose', obsidian)
    expect(target.target.block).toBe(obsidian)
    expect(target.inventory.slots[0]?.item).toBe('diamond_pickaxe')

    const read = () => page.evaluate(() => ({
      frames: Number(document.body.getAttribute('data-frames')),
      value: {
        percent: Number(document.querySelector('[data-mx-ui="crosshair-progress"]')?.getAttribute('aria-valuenow') ?? 0),
        remaining: Number(document.querySelector('#game-canvas')?.getAttribute('data-weather-remaining-secs')),
      },
    }))
    await page.mouse.down({ button: 'left' })
    try {
      const first = await waitForSimulationProgress(page, read, (value) => value.percent >= 5, { description: 'mining starts' })
      const later = await waitForSimulationProgress(page, read, (value) => value.percent >= first.percent + 30, { description: 'mining advances' })
      return (later.percent - first.percent) / (first.remaining - later.remaining)
    } finally {
      await page.mouse.up({ button: 'left' })
      await expect(progress).toBeHidden()
    }
  }

  await boot(page, 'ledger-efficiency')
  await page.locator('#game-canvas').hover()
  await grantPointerLock(page)
  const plain = await miningRate('gameplay.seedItemUpgradeEncounter')
  const enchanted = await miningRate('gameplay.seedChestTransferMetadata')

  // Efficiency V raises a diamond pickaxe's speed from 8 to 34.
  expect(enchanted).toBeGreaterThan(plain * 2)
})
