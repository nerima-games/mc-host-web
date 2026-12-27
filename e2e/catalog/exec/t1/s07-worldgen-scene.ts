import { readFile } from 'node:fs/promises'
import path from 'node:path'

import { sealSaveEnvelope } from '@nerima-games/mc-save'
import { expect, test, type Page } from '@playwright/test'
import { Result } from 'effect'

import type { ChunkObservation, ObservedColumn } from '../../../../apps/web/qa-world-observation'
import { sessionHeadKey, type SessionState } from '../../../../apps/web/session-persistence'
import { STORAGE_NAMESPACE } from '../../../../apps/web/storage-namespace'
import { CATALOG_SESSION_ID, catalogRecords, savedWorld, type BlockAt, type Scene, type SceneBlock } from '../../../../test/fixtures/catalog-save'
import { lookAtPoint } from '../../../drivers/navigate'
import { observe } from '../../../drivers/observe'
import { clearDatabase } from '../../../helpers/database'
import { readFixture } from '../../../helpers/open-fixture'
import { autoStartSessions } from '../../../helpers/session'
import { waitForSimulationProgress } from '../../../helpers/simulation-wait'
import { approvedBaseline, compareImages, MAX_DIFFERENCE } from '../../../screens/compare'
import { waitForWorld } from '../sky-scene'

const BASE = 'F01'
const BASELINES = 'e2e/catalog/exec/t1/baselines/s07-worldgen'
/** The clock starts at midnight and a day has 24000 ticks. */
const NOON_TICKS = 12_000

export type Dimension = SceneBlock['dimension']
export type Snapshot = {
  readonly dimension: Dimension
  readonly pose: { readonly feetPosition: BlockAt; readonly yawRadians: number; readonly pitchRadians: number }
  readonly environmentalContact: { readonly simulationElapsedSecs: number }
  readonly vitals: SessionState['vitals']
  readonly dead: boolean
  readonly difficulty: string
  readonly weather: SessionState['weather']
  readonly inventory: {
    readonly slots: ReadonlyArray<{ readonly item: string; readonly count: number } | null>
    readonly durability: ReadonlyArray<{ readonly current: number; readonly max: number } | null>
    readonly equipment: unknown
  }
  readonly containerStorage: SessionState['containerStorage']
  readonly farming: { readonly crops: SessionState['crops']['crops'] }
  readonly entities: ReadonlyArray<{
    readonly id: string
    readonly kind: string
    readonly feetPosition: BlockAt
    readonly healthPoints: number
    readonly item?: string
    readonly count?: number
  }>
}

export const snapshot = (page: Page): Promise<Snapshot> => observe<Snapshot>(page, 'gameplay.snapshot')
export const elapsed = async (page: Page): Promise<number> => (await snapshot(page)).environmentalContact.simulationElapsedSecs

/** Reads until `accept` holds or `secs` simulated seconds pass, and returns the last value either way. */
export const within = async <T>(page: Page, secs: number, read: () => Promise<T>, accept: (value: T) => boolean): Promise<T> => {
  const deadline = await elapsed(page) + secs
  const last = await waitForSimulationProgress(
    page,
    async () => {
      // The clock is read first, so a value past the deadline is never counted as in time.
      const now = await elapsed(page)
      const value = await read()
      return { frames: Number(await page.locator('body').getAttribute('data-frames')), value: { now, value } }
    },
    ({ now, value }) => accept(value) || now >= deadline,
    { description: `${String(secs)} simulated seconds` },
  )
  return last.value
}

export const advance = (page: Page, secs: number): Promise<number> => within(page, secs, () => elapsed(page), () => false)

export const baseState = (): SessionState => {
  const base = readFixture(BASE)
  return savedWorld(base.records, base.sessionId).state
}

export type Site = {
  readonly at: BlockAt
  readonly yaw?: number
  readonly pitch?: number
  readonly dimension?: Dimension
  readonly slots?: Scene['slots']
  readonly blocks?: Scene['blocks']
}

/** Opens the fixture changed by `scene` like `openScene`, on Peaceful: a Ghast or a Creeper would kill the player or blow up the view. */
const openPeacefully = async (page: Page, scene: Scene): Promise<void> => {
  const { records } = catalogRecords(readFixture(BASE), scene)
  const headKey = sessionHeadKey(CATALOG_SESSION_ID)
  const entries = records.map((record) => {
    if (record.key !== headKey) return record
    const { format, version, payload } = record.envelope
    const head = payload as { readonly metadata: Readonly<Record<string, unknown>> }
    const peaceful = { ...head, metadata: { ...head.metadata, difficulty: 'peaceful' } }
    return { ...record, envelope: Result.getOrThrow(sealSaveEnvelope({ format, version, payload: peaceful as unknown as typeof payload })) }
  })
  await clearDatabase(page)
  await page.evaluate(({ databaseName, saved }) =>
    new Promise<void>((resolve, reject) => {
      // The layout mc-save's adapter creates; `e2e/helpers/open-fixture.ts` writes the same one.
      const open = indexedDB.open(databaseName, 2)
      open.addEventListener('upgradeneeded', () => {
        open.result.createObjectStore('saves', { keyPath: 'key' }).createIndex('by-insertion', 'seq')
      }, { once: true })
      open.addEventListener('error', () => reject(open.error), { once: true })
      open.addEventListener('success', () => {
        const database = open.result
        const transaction = database.transaction('saves', 'readwrite')
        for (const entry of saved) transaction.objectStore('saves').put(entry)
        transaction.addEventListener('complete', () => { database.close(); resolve() }, { once: true })
        transaction.addEventListener('abort', () => reject(transaction.error), { once: true })
      }, { once: true })
    }), { databaseName: STORAGE_NAMESPACE, saved: entries })
  await autoStartSessions(page)
  await page.goto(`/?${new URLSearchParams({ session: CATALOG_SESSION_ID }).toString()}`)
  await waitForWorld(page)
  expect((await snapshot(page)).difficulty, 'difficulty').toBe('peaceful')
}

/** Opens the generated world with the player at `at`; the pointer stays free, so nothing is clicked. */
export const openSite = async (page: Page, { at, yaw = 0, pitch = 0, dimension = 'overworld', slots, blocks }: Site): Promise<void> => {
  const base = baseState()
  await openPeacefully(page, {
    ...(slots === undefined ? {} : { slots }),
    ...(blocks === undefined ? {} : { blocks }),
    state: {
      dimension,
      player: { feetPosition: at, yawRadians: yaw, pitchRadians: pitch } as SessionState['player'],
      time: { ...base.time, ticks: NOON_TICKS },
    },
  })
  await expect(page.locator('#game-canvas')).toHaveAttribute('data-player-grounded', 'true')
}

/** The loaded columns around the player, once all nine chunks are there. */
export const columnsHere = async (page: Page): Promise<ReadonlyArray<ObservedColumn>> => {
  const seen = await within(page, 60, () => observe<ChunkObservation>(page, 'world.chunks'), ({ chunks }) => chunks === 9)
  expect(seen.chunks, 'chunks loaded around the player').toBe(9)
  return seen.columns
}

/** Above the crosshair and clear of the HUD and the held item. */
const VIEW = { x: 340, y: 120, width: 600, height: 200 }

const EYE_HEIGHT = 1.62

/** Whether a mob or an item may be in the view: it is within 45 degrees of where the player looks. */
const somethingAhead = async (page: Page): Promise<boolean> => {
  const { pose: { feetPosition: from, yawRadians: yaw, pitchRadians: pitch }, entities } = await snapshot(page)
  return entities.some(({ feetPosition: at }) => {
    const [x, y, z] = [at.x - from.x, at.y - from.y - EYE_HEIGHT, at.z - from.z]
    const ahead = y * Math.sin(pitch) - (x * Math.sin(yaw) + z * Math.cos(yaw)) * Math.cos(pitch)
    return ahead > Math.hypot(x, y, z) * Math.SQRT1_2
  })
}

/** The view once distant chunks have stopped arriving and no mob is in it: two views a second apart are the same. A view of water never rests. */
export const settledView = async (page: Page, { moving = false }: { readonly moving?: boolean } = {}): Promise<Buffer> => {
  let last = await page.screenshot({ clip: VIEW })
  for (let attempt = 0; attempt < 40; attempt += 1) {
    await advance(page, 1)
    const next = await page.screenshot({ clip: VIEW })
    if (compareImages(next, last).fraction === 0 && !await somethingAhead(page)) {
      expect((await snapshot(page)).dead, 'the player died').toBe(false)
      return next
    }
    last = next
  }
  if (!moving) throw new Error('the view never came to rest')
  return last
}

export const click = async (page: Page, target: BlockAt, button: 'left' | 'right' = 'right', holdSecs: number = 0.05): Promise<void> => {
  await lookAtPoint(page, target)
  await page.mouse.down({ button })
  await advance(page, holdSecs)
  await page.mouse.up({ button })
}

/** Compares against the lane's baseline; without one a person approved, the case fails. */
export const expectApprovedImage = async (name: string, image: Buffer): Promise<void> => {
  await test.info().attach(`${name}.png`, { body: image, contentType: 'image/png' })
  const [baseline, approvals] = await Promise.all([`${name}.png`, 'approvals.json'].map((file) =>
    readFile(path.join(BASELINES, file)).catch(() => undefined)))
  const approval = baseline === undefined || approvals === undefined
    ? undefined
    : approvedBaseline(JSON.parse(approvals.toString('utf8')), name, baseline)
  // Soft, so that a case with several images still takes all of them.
  expect.soft(approval, `${name}: no approved baseline in ${BASELINES}`).toBeDefined()
  if (approval !== undefined) expect.soft(compareImages(image, baseline!).fraction, `${name}: difference from the baseline`).toBeLessThanOrEqual(MAX_DIFFERENCE)
}
