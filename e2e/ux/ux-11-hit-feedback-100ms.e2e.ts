import { expect, test } from '@playwright/test'
import { lockPointer, lookAt } from '../drivers/input'
import { observe } from '../drivers/observe'
import { openFixture } from '../helpers/open-fixture'

type Marks = { damagedAt: number | null; markerAt: number | null; soundAt: number | null }

declare global {
  interface Window { __ux11?: Marks }
}

type Snapshot = {
  pose: { feetPosition: { x: number; y: number; z: number }; yawRadians: number }
  entities: Array<{ id: string; kind: string; healthPoints: number; feetPosition: { x: number; y: number; z: number } }>
}

const EYE_HEIGHT = 1.62
// One budget covers the walk, the alignment and the aim, so the sum stays well
// under the 60 s test timeout (setup takes about 5 s) and the annotations below
// are still written when the skeleton is never hit.
const BUDGET_MS = 35_000
const WALL_Z = -10.5
// mc-audio cues that a landed attack on a mob produces (audio-event-map).
const HIT_CUE_IDS = ['entityHit', 'mobHurt']
const FEEDBACK_WINDOW_MS = 500
const ALIGN_TOLERANCE = 0.4

// docs/ux/50 section 2, UX#11: from the hit, the crosshair hit marker and a
// sound event follow within 100 ms. F12 keeps a skeleton behind a glass wall;
// the spec walks to the wall, digs the glass pane in front of it and attacks.
// The hit time is the first frame at which the skeleton's health is lower, so
// it is resolved to a frame plus one QA round trip.
test('a hit shows the crosshair marker and a sound within 100 ms', { tag: ['@ux:11', '@measured'] }, async ({ page }, testInfo) => {
  await openFixture(page, 'F12')
  await lockPointer(page)
  const first = await observe<Snapshot>(page, 'gameplay.snapshot')
  const target = first.entities.find((entity) => entity.kind === 'skeleton')
  if (target === undefined) throw new Error('F12 has no skeleton')
  await page.evaluate(async ({ hitCueIds, targetId }: { hitCueIds: string[]; targetId: string }) => {
    const marks: Marks = { damagedAt: null, markerAt: null, soundAt: null }
    window.__ux11 = marks
    const transport = window.__NERIMA_GAMES_QA__
    if (transport === undefined) throw new Error('missing QA transport')
    const crosshair = document.querySelector('[data-mx-ui="crosshair"]')
    if (crosshair === null) throw new Error('missing crosshair')
    new MutationObserver(() => {
      if (marks.markerAt === null && crosshair.hasAttribute('data-crosshair-hit')) marks.markerAt = performance.now()
    }).observe(crosshair, { attributes: true, attributeFilter: ['data-crosshair-hit'] })
    const read = async (namespace: string, operation: string): Promise<unknown> => {
      const result = await transport.dispatch(namespace, operation, null)
      if (result._tag === 'Failure') throw new Error(JSON.stringify(result.error))
      return result.value
    }
    const cueKeys = async (): Promise<string[]> =>
      ((await read('audio', 'snapshot')) as { captions: Array<{ cueId: string; atSecs: number }> }).captions.map((c) => `${c.cueId}@${String(c.atSecs)}`)
    const earlier = new Set(await cueKeys())
    const health = new Map<string, number>()
    const sample = async (): Promise<void> => {
      const entities = ((await read('gameplay', 'snapshot')) as Snapshot).entities
      const now = performance.now()
      for (const entity of entities) {
        const before = health.get(entity.id)
        if (before !== undefined && entity.healthPoints < before && entity.id === targetId && marks.damagedAt === null) marks.damagedAt = now
        health.set(entity.id, entity.healthPoints)
      }
      const keys = await cueKeys()
      if (marks.damagedAt !== null && marks.soundAt === null && keys.some((key) => hitCueIds.includes(key.split('@')[0] ?? '') && !earlier.has(key))) marks.soundAt = performance.now()
      requestAnimationFrame(() => { void sample() })
    }
    void sample()
  }, { hitCueIds: HIT_CUE_IDS, targetId: target.id })

  // The creeper sharing the pen ignites within 3 blocks. The spec lines up with
  // the skeleton while still out of that range, then walks straight to the wall.
  const deadline = Date.now() + BUDGET_MS
  while (Date.now() < deadline) {
    const now = await observe<Snapshot>(page, 'gameplay.snapshot')
    const mob = now.entities.find((entity) => entity.id === target.id)
    if (mob === undefined) break
    const offset = mob.feetPosition.x - now.pose.feetPosition.x
    if (Math.abs(offset) <= ALIGN_TOLERANCE) break
    // The player's right-hand direction has x = cos(yaw).
    const strafeKey = offset * Math.cos(now.pose.yawRadians) > 0 ? 'KeyD' : 'KeyA'
    await page.keyboard.down(strafeKey)
    await page.waitForTimeout(150)
    await page.keyboard.up(strafeKey)
    await page.waitForTimeout(100)
  }
  await page.keyboard.down('KeyW')
  while ((await observe<Snapshot>(page, 'gameplay.snapshot')).pose.feetPosition.z <= WALL_Z && Date.now() < deadline) await page.waitForTimeout(100)
  await page.keyboard.up('KeyW')
  let marks = await page.evaluate(() => window.__ux11 as Marks)
  while (marks.damagedAt === null && Date.now() < deadline) {
    const now = await observe<Snapshot>(page, 'gameplay.snapshot')
    const mob = now.entities.find((entity) => entity.id === target.id)
    if (mob === undefined) break
    const here = now.pose.feetPosition
    const dx = mob.feetPosition.x - here.x
    const dz = mob.feetPosition.z - here.z
    const dy = mob.feetPosition.y + 1 - (here.y + EYE_HEIGHT)
    await lookAt(page, Math.atan2(-dx, -dz), Math.atan2(dy, Math.hypot(dx, dz)))
    await page.mouse.down({ button: 'left' })
    await page.waitForTimeout(1500)
    await page.mouse.up({ button: 'left' })
    marks = await page.evaluate(() => window.__ux11 as Marks)
  }
  if (marks.damagedAt !== null) await page.waitForTimeout(FEEDBACK_WINDOW_MS)
  marks = await page.evaluate(() => window.__ux11 as Marks)
  const hit = marks.damagedAt !== null
  const skeletonGone = !hit && !(await observe<Snapshot>(page, 'gameplay.snapshot')).entities.some((entity) => entity.id === target.id)
  const feedbackAt = marks.markerAt === null || marks.soundAt === null ? null : Math.max(marks.markerAt, marks.soundAt)
  const delayMs = marks.damagedAt === null || feedbackAt === null ? null : Math.max(0, feedbackAt - marks.damagedAt)
  const qaCommands = await page.evaluate(() => (window.__NERIMA_GAMES_QA__ as { stateChangingQaCommands: number } | undefined)?.stateChangingQaCommands)
  const missing = [marks.markerAt === null ? '照準' : '', marks.soundAt === null ? '音' : ''].filter((name) => name !== '')
  testInfo.annotations.push({
    type: 'status-value',
    description: !hit ? (skeletonGone ? '骸骨が消えた' : '時間内に骸骨へ命中せず') : delayMs === null ? `${FEEDBACK_WINDOW_MS} ms 以内に ${missing.join('・')} の反応なし` : String(Math.round(delayMs)),
  })
  testInfo.annotations.push({ type: 'status-threshold', description: '100' })
  testInfo.annotations.push({ type: 'status-unit', description: 'ms' })
  testInfo.annotations.push({ type: 'qa-state-changes', description: String(qaCommands) })
  expect(hit, 'the skeleton took damage').toBe(true)
  expect(delayMs, `hit feedback missing: ${missing.join(', ')}`).not.toBeNull()
  expect(delayMs as number).toBeLessThanOrEqual(100)
  expect(qaCommands).toBe(0)
})
