import { expect, type Page } from '@playwright/test'
import type { BlockStateValues, BlockType } from '@nerima-games/mc-kernel'

import type { SessionState } from '../../../../apps/web/session-persistence'
import { STORAGE_NAMESPACE } from '../../../../apps/web/storage-namespace'
import { savedWorld, type BlockAt, type Scene, type SceneBlock } from '../../../../test/fixtures/catalog-save'
import { ensurePointerLock, lookAtPoint } from '../../../drivers/navigate'
import { observe } from '../../../drivers/observe'
import { readFixture } from '../../../helpers/open-fixture'
import { waitForSimulationProgress } from '../../../helpers/simulation-wait'
import { openScene } from '../save-fixture'
import { waitForWorld } from '../sky-scene'

const BASE = 'F01'
export const NOON_TICKS = 12_000

/** The layer a platform's player stands on, high above the terrain. */
export const Y = 200

export type Dimension = SceneBlock['dimension']
export type Snapshot = {
  readonly dimension: Dimension
  readonly pose: { readonly feetPosition: BlockAt; readonly yawRadians: number; readonly pitchRadians: number }
  readonly environmentalContact: { readonly simulationElapsedSecs: number }
  readonly vitals: SessionState['vitals']
  readonly dead: boolean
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

export const cell = (x: number, z: number, y: number = Y): BlockAt => ({ x, y, z })
export const put = (at: BlockAt, block: BlockType, state?: BlockStateValues, dimension: Dimension = 'overworld'): SceneBlock =>
  ({ dimension, at, block, ...(state === undefined ? {} : { state }) })
export const fill = (from: BlockAt, to: BlockAt, block: BlockType, dimension: Dimension = 'overworld'): SceneBlock[] => {
  const blocks: SceneBlock[] = []
  for (let x = from.x; x <= to.x; x += 1) {
    for (let y = from.y; y <= to.y; y += 1) {
      for (let z = from.z; z <= to.z; z += 1) blocks.push(put({ x, y, z }, block, undefined, dimension))
    }
  }
  return blocks
}

export type Platform = Omit<Scene, 'state'> & {
  readonly player: { readonly x: number; readonly z: number; readonly y?: number }
  readonly floor?: BlockType
  readonly state?: Partial<SessionState>
}

export const baseState = (): SessionState => {
  const base = readFixture(BASE)
  return savedWorld(base.records, base.sessionId).state
}

/** Opens a 16 x 16 platform in the sky holding `platform.blocks`, with the player on it and the pointer locked. */
export const openPlatform = async (page: Page, { player, floor, state, blocks, ...scene }: Platform): Promise<void> => {
  const base = baseState()
  const dimension = state?.dimension ?? 'overworld'
  await openScene(page, BASE, {
    ...scene,
    blocks: [...fill(cell(0, 0, Y - 1), cell(15, 15, Y - 1), floor ?? 'stone', dimension), ...(blocks ?? [])],
    state: {
      player: { feetPosition: { x: player.x, y: player.y ?? Y, z: player.z }, yawRadians: Math.PI / 4, pitchRadians: 0 } as SessionState['player'],
      time: { ...base.time, ticks: NOON_TICKS },
      ...state,
    },
  })
  await waitForWorld(page)
  await expect(page.locator('#game-canvas')).toHaveAttribute('data-player-grounded', 'true')
  await ensurePointerLock(page)
}

export const click = async (page: Page, target: BlockAt, button: 'left' | 'right' = 'right'): Promise<void> => {
  await lookAtPoint(page, target)
  await page.mouse.down({ button })
  await advance(page, 0.05)
  await page.mouse.up({ button })
}

/** Right-clicks the top of the block below `at`, which places the held block at `at` or uses the held item there. */
export const useOnto = (page: Page, at: BlockAt): Promise<void> => click(page, { x: at.x + 0.5, y: at.y, z: at.z + 0.5 })

export const countItem = ({ inventory }: Snapshot, item: string): number =>
  inventory.slots.reduce((total, slot) => total + (slot?.item === item ? slot.count : 0), 0)

export type StoredRecord = { readonly key: string; readonly envelope: unknown }

/** Replaces every stored record, from outside the game. Call it on a page where no game runs. */
export const writeRecords = (page: Page, records: ReadonlyArray<StoredRecord>): Promise<void> =>
  page.evaluate(({ databaseName, entries }) =>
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
        transaction.objectStore('saves').clear()
        entries.forEach(({ key, envelope }, seq) => transaction.objectStore('saves').put({ key, seq, envelope }))
        transaction.addEventListener('complete', () => { database.close(); resolve() }, { once: true })
        transaction.addEventListener('abort', () => reject(transaction.error), { once: true })
      }, { once: true })
    }), { databaseName: STORAGE_NAMESPACE, entries: records })

export const readRecord = (page: Page, key: string): Promise<unknown> =>
  page.evaluate(({ databaseName, name }) =>
    new Promise<unknown>((resolve, reject) => {
      const open = indexedDB.open(databaseName, 2)
      open.addEventListener('error', () => reject(open.error), { once: true })
      open.addEventListener('success', () => {
        const database = open.result
        const request = database.transaction('saves', 'readonly').objectStore('saves').get(name)
        request.addEventListener('success', () => { database.close(); resolve((request.result as { envelope?: unknown } | undefined)?.envelope) }, { once: true })
        request.addEventListener('error', () => { database.close(); reject(request.error) }, { once: true })
      }, { once: true })
    }), { databaseName: STORAGE_NAMESPACE, name: key })
