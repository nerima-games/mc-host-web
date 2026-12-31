import { readFile } from 'node:fs/promises'
import path from 'node:path'

import { expect, test, type Page } from '@playwright/test'
import type { BlockStateValues, BlockType, ItemType } from '@nerima-games/mc-kernel'
import { containerIdAt, itemStack, type ContainerKind } from '@nerima-games/mc-sim'
import { Result } from 'effect'

import type { SessionState } from '../../../../apps/web/session-persistence'
import { savedWorld, type BlockAt, type Scene, type SceneBlock, type SlotSpec } from '../../../../test/fixtures/catalog-save'
import { ensurePointerLock, lookAtPoint } from '../../../drivers/navigate'
import { observe } from '../../../drivers/observe'
import { readFixture } from '../../../helpers/open-fixture'
import { callQa } from '../../../helpers/qa'
import { waitForSimulationProgress } from '../../../helpers/simulation-wait'
import { approvedBaseline, compareImages, MAX_DIFFERENCE } from '../../../screens/compare'
import { waitForWorld } from '../sky-scene'
import { openScene } from '../save-fixture'

const BASE = 'F01'
const NOON_TICKS = 12_000
const BASELINES = 'e2e/catalog/exec/t1/baselines/s09-redstone'

/** The layer circuits stand on, high above the terrain. Its glass conducts nothing between rows. */
export const Y = 200

export type Snapshot = {
  readonly pose: { readonly feetPosition: BlockAt }
  readonly environmentalContact: { readonly simulationElapsedSecs: number }
  readonly vitals: { readonly healthPoints: number }
  readonly containerStorage: SessionState['containerStorage']
  readonly entities: ReadonlyArray<{ readonly feetPosition: BlockAt; readonly item?: string; readonly count?: number }>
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
    { description: `${String(secs)} simulated seconds`, pollIntervalsMs: [10] },
  )
  return last.value
}

export const advance = (page: Page, secs: number): Promise<number> => within(page, secs, () => elapsed(page), () => false)

export const cell = (x: number, z: number, y: number = Y): BlockAt => ({ x, y, z })
export const put = (at: BlockAt, block: BlockType, state?: BlockStateValues): SceneBlock =>
  ({ dimension: 'overworld', at, block, ...(state === undefined ? {} : { state }) })
export const lever = (at: BlockAt): SceneBlock => put(at, 'lever', { face: 'floor' })
export const wire = (fromX: number, toX: number, z: number): SceneBlock[] =>
  Array.from({ length: toX - fromX + 1 }, (_, index) => put(cell(fromX + index, z), 'redstone_wire'))

export type Stored = { readonly at: BlockAt; readonly kind: ContainerKind; readonly items: ReadonlyArray<readonly [ItemType, number]> }
const CAPACITY = { chest: 27, shulker_box: 27, dispenser: 9, dropper: 9, hopper: 5 } as const

export type Circuit = {
  readonly blocks: ReadonlyArray<SceneBlock>
  /** Stands on the floor when `y` is absent. */
  readonly player: { readonly x: number; readonly y?: number; readonly z: number }
  /** The time of day; noon when absent. */
  readonly ticks?: number
  readonly difficulty?: Scene['difficulty']
  readonly fovDegrees?: number
  readonly floor?: BlockType
  readonly slots?: ReadonlyArray<SlotSpec>
  readonly stored?: ReadonlyArray<Stored>
  /** Levers that are already on when the world opens. */
  readonly on?: ReadonlyArray<BlockAt>
  readonly t1History?: boolean
}

export const openCircuit = async (page: Page, circuit: Circuit): Promise<void> => {
  const base = readFixture(BASE)
  const { state } = savedWorld(base.records, base.sessionId)
  const floor = Array.from({ length: 20 * 16 }, (_, index) =>
    put(cell(index % 20, Math.floor(index / 20), Y - 1), circuit.floor ?? 'glass'))
  await openScene(page, BASE, {
    // The host works a lever only while a placeable item is held; the empty hand has its own test.
    slots: circuit.slots ?? [{ item: 'stone', count: 64 }],
    ...(circuit.difficulty === undefined ? {} : { difficulty: circuit.difficulty }),
    ...(circuit.fovDegrees === undefined ? {} : { settings: { fovDegrees: circuit.fovDegrees } }),
    blocks: [...floor, ...circuit.blocks],
    state: {
      player: { feetPosition: { x: circuit.player.x, y: circuit.player.y ?? Y, z: circuit.player.z }, yawRadians: Math.PI / 4, pitchRadians: 0 } as SessionState['player'],
      time: { ...state.time, ticks: circuit.ticks ?? NOON_TICKS },
      redstone: {
        levers: (circuit.on ?? []).map((position) => ({ dimension: 'overworld', position, active: true })) as SessionState['redstone']['levers'],
        outputs: [],
      },
      containerStorage: {
        version: 3,
        containers: (circuit.stored ?? []).map(({ at, kind, items }) => ({
          id: containerIdAt('overworld', at),
          kind,
          slots: Array.from({ length: CAPACITY[kind] }, (_, index) => {
            const stored = items[index]
            return stored === undefined
              ? null
              : { ...Result.getOrThrow(itemStack(stored[0] as never, stored[1])), durability: null }
          }),
        })),
      },
    },
  }, circuit.t1History ? { t1History: true } : undefined)
  await waitForWorld(page)
  await expect(page.locator('#game-canvas')).toHaveAttribute('data-player-grounded', 'true')
  await ensurePointerLock(page)
}

export const signal = (page: Page, at: BlockAt): Promise<number | null> => callQa<number | null>(page, 'redstone.powerAt', at)

/** Waits up to `secs` simulated seconds for the level, then judges what is there. */
export const expectSignal = async (page: Page, at: BlockAt, level: number, what: string, secs = 3): Promise<void> => {
  expect(await within(page, secs, () => signal(page, at), (value) => value === level), what).toBe(level)
}

export const click = async (page: Page, target: BlockAt): Promise<void> => {
  await lookAtPoint(page, target)
  await page.mouse.down({ button: 'right' })
  await advance(page, 0.05)
  await page.mouse.up({ button: 'right' })
}

/** The middle of the low shape a lever, a button or a comparator has on the floor. */
export const useFloorPart = (page: Page, at: BlockAt): Promise<void> =>
  click(page, { x: at.x + 0.5, y: at.y + 0.1, z: at.z + 0.5 })

export const stored = async (page: Page, at: BlockAt): Promise<number> => {
  const id = containerIdAt('overworld', at)
  const container = (await snapshot(page)).containerStorage.containers.find((candidate) => candidate.id === id)
  return (container?.slots ?? []).reduce((total, slot) => total + (slot?.count ?? 0), 0)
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
