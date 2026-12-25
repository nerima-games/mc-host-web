import { expect, type Page } from '@playwright/test'
import type { BlockType, ItemType } from '@nerima-games/mc-kernel'
import {
  EntityKind, INVENTORY_SLOT_COUNT, durabilityForItem, equip, equipmentItem, itemStack, storageFromInventory, type EquipmentSlot,
} from '@nerima-games/mc-sim'
import { StatusEffectStateSchema, initialBehaviourOfKind } from '@nerima-games/mx-gameplay'
import { Result, Schema } from 'effect'

import type { SessionState } from '../../../../apps/web/session-persistence'
import { savedWorld, type SlotSpec } from '../../../../test/fixtures/catalog-save'
import { lookAt } from '../../../drivers/input'
import { ensurePointerLock, lookAtPoint, walkTo } from '../../../drivers/navigate'
import { observe } from '../../../drivers/observe'
import { readFixture } from '../../../helpers/open-fixture'
import { waitForSimulationProgress } from '../../../helpers/simulation-wait'
import { test } from '../../cases/measured'
import { openScene } from '../save-fixture'
import { waitForWorld } from '../sky-scene'

/** The top of the stage floor: high enough that only sky is around it. */
const GROUND = 200
const MIDNIGHT = 0
const NOON = 12_000

type Vec = { readonly x: number; readonly y: number; readonly z: number }
type Placed = readonly [x: number, y: number, z: number, block: BlockType]
type Vitals = {
  readonly healthPoints: number
  readonly hungerPoints: number
  readonly saturation: number
  readonly exhaustion: number
  readonly totalExperience: number
}
type Snapshot = {
  readonly pose: { readonly feetPosition: Vec }
  readonly environmentalContact: { readonly simulationElapsedSecs: number }
  readonly fall: { readonly grounded: boolean }
  readonly dead: boolean
  readonly vitals: Vitals
  readonly inventory: { readonly slots: ReadonlyArray<{ readonly item: string; readonly count: number } | null> }
  readonly statusEffects: { readonly effects: ReadonlyArray<{ readonly type: string; readonly remainingSecs: number; readonly amplifier: number }> }
  readonly entities: ReadonlyArray<{ readonly id: string; readonly kind: string; readonly feetPosition: Vec; readonly healthPoints: number }>
}

test.use({ viewport: { width: 640, height: 360 }, trace: 'retain-on-failure' })

const box = (
  [x0, x1]: readonly [number, number],
  [y0, y1]: readonly [number, number],
  [z0, z1]: readonly [number, number],
  block: BlockType,
): Placed[] => {
  const cells: Placed[] = []
  for (let x = x0; x <= x1; x += 1) {
    for (let y = y0; y <= y1; y += 1) {
      for (let z = z0; z <= z1; z += 1) cells.push([x, y, z, block])
    }
  }
  return cells
}

/** 48 blocks toward -z and 13 wide. */
const FIELD = box([2, 14], [GROUND - 1, GROUND - 1], [-32, 15], 'stone')
/** The part of it nearer than 24 blocks: at night other mobs would come to the rest. */
const NEAR_FIELD = FIELD.filter(([, , z]) => z >= -8)
const START: Vec = { x: 8.5, y: GROUND, z: 14.5 }

type Stage = {
  readonly blocks: ReadonlyArray<Placed>
  readonly from?: Vec
  readonly pitch?: number
  readonly slots?: ReadonlyArray<SlotSpec>
  readonly worn?: Partial<Record<EquipmentSlot, ItemType>>
  readonly vitals?: Partial<Vitals>
  readonly ticks?: number
  readonly mob?: { readonly kind: 'zombie'; readonly at: Vec; readonly health: number }
  readonly effects?: ReadonlyArray<{ readonly type: string; readonly amplifier: number; readonly remainingSecs: number }>
}

const carried = ({ slots = [], worn = {} }: Stage): SessionState['storage'] => {
  const stacks = slots.map(({ item, count }) => Result.getOrThrow(itemStack(item as never, count ?? 1)))
  const storage = storageFromInventory({ slots: Array.from({ length: INVENTORY_SLOT_COUNT }, (_, index) => stacks[index]) })
  let { equipment } = storage
  for (const [slot, item] of Object.entries(worn) as ReadonlyArray<[EquipmentSlot, ItemType]>) {
    const stack = Result.getOrThrow(itemStack(item as never, 1))
    equipment = equip(equipment, slot, Result.getOrThrow(equipmentItem(stack, durabilityForItem(item)))).equipment
  }
  return { ...storage, equipment }
}

const snapshot = (page: Page): Promise<Snapshot> => observe<Snapshot>(page, 'gameplay.snapshot')

const open = async (page: Page, stage: Stage): Promise<void> => {
  const base = readFixture('F01')
  const { state } = savedWorld(base.records, base.sessionId)
  const { mob } = stage
  await openScene(page, 'F01', {
    blocks: stage.blocks.map(([x, y, z, block]) => ({ dimension: 'overworld', at: { x, y, z }, block })),
    state: {
      storage: carried(stage),
      player: { feetPosition: stage.from ?? START, yawRadians: 0, pitchRadians: stage.pitch ?? 0 },
      time: { ...state.time, ticks: stage.ticks ?? NOON },
      vitals: { ...state.vitals, ...stage.vitals } as SessionState['vitals'],
      statusEffects: Schema.decodeUnknownSync(StatusEffectStateSchema)({
        effects: (stage.effects ?? []).map((effect) => ({ ...effect, pulseClockSecs: 0 })),
      }),
      entities: {
        overworld: {
          entities: mob === undefined ? [] : [{
            id: 'target', kind: mob.kind, feetPosition: mob.at, healthPoints: mob.health, behaviour: initialBehaviourOfKind(EntityKind(mob.kind)),
          }],
          nextSerial: 1,
        },
        nether: { entities: [], nextSerial: 0 },
        end: { entities: [], nextSerial: 0 },
      } as unknown as SessionState['entities'],
    },
  })
  await waitForWorld(page)
  await expect(page.locator('#game-canvas')).toHaveAttribute('data-player-grounded', 'true')
  await ensurePointerLock(page)
  // A button pressed before the page hears that the pointer is locked is never counted as held.
  if (settle) await advance(page, 0.5)
}

let settle = true

const until = (page: Page, done: (value: Snapshot) => boolean, description: string): Promise<Snapshot> =>
  waitForSimulationProgress(
    page,
    async () => ({ frames: Number(await page.locator('body').getAttribute('data-frames')), value: await snapshot(page) }),
    done,
    { description, frameStallTimeoutMs: 20_000 },
  )

/** Waits until `done` holds or `secs` simulated seconds are over, and returns what is there then. */
const within = async (page: Page, secs: number, done: (value: Snapshot) => boolean, description: string): Promise<Snapshot> => {
  const limit = (await snapshot(page)).environmentalContact.simulationElapsedSecs + secs
  return until(page, (value) => done(value) || value.environmentalContact.simulationElapsedSecs >= limit, description)
}

const advance = (page: Page, secs: number): Promise<Snapshot> => within(page, secs, () => false, `${String(secs)} simulated seconds`)

const hold = async (page: Page, keys: ReadonlyArray<string>, secs: number): Promise<void> => {
  for (const key of keys) await page.keyboard.down(key)
  await advance(page, secs)
  for (const key of keys) await page.keyboard.up(key)
  await until(page, ({ fall }) => fall.grounded, 'the player is on the ground')
  await advance(page, 0.5)
}

/** All the exhaustion since a start with no saturation: four points of it are one of hunger. */
const spent = (before: Vitals, after: Vitals): number =>
  (before.hungerPoints - after.hungerPoints) * 4 + after.exhaustion - before.exhaustion

const DRY = { hungerPoints: 20, saturation: 0, exhaustion: 0 } as const

const countOf = (value: Snapshot, item: string): number =>
  value.inventory.slots.reduce((total, slot) => total + (slot?.item === item ? slot.count : 0), 0)

/** Holds the right button toward the open sky until the item is gone, for at most four seconds. */
const consume = async (page: Page, item: ItemType): Promise<Snapshot> => {
  await page.mouse.down({ button: 'right' })
  const after = await within(page, 4, (value) => countOf(value, item) === 0, `${item} is used up`)
  await page.mouse.up({ button: 'right' })
  return after
}


for (const settled of [false, true]) {
  for (const part of [1, 2]) {
    test(`LOCK ${settled ? 'half a second after' : 'at once'} ${String(part)}`, async ({ page }) => {
      const left: number[] = []
      for (let index = 0; index < 10; index += 1) {
        settle = settled
        await open(page, { blocks: FIELD, slots: [{ item: 'bread' }], pitch: 0.5, vitals: { hungerPoints: 9, saturation: 0, exhaustion: 0 } })
        left.push(countOf(await consume(page, 'bread'), 'bread'))
      }
      expect(left, 'the bread left in each of ten tries').toEqual(Array.from({ length: 10 }, () => 0))
    })
  }
}
