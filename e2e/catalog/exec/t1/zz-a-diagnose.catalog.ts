import { expect, type Page, type TestInfo } from '@playwright/test'
import type { BlockType, ItemType } from '@nerima-games/mc-kernel'
import { initialBehaviourOfKind, initialEnderDragonEncounter } from '@nerima-games/mx-gameplay'
import { EntityKind } from '@nerima-games/mc-sim'

import { EMPTY_END_STATE, type SessionState } from '../../../../apps/web/session-persistence'
import { savedWorld, type SlotSpec } from '../../../../test/fixtures/catalog-save'
import { lookAt } from '../../../drivers/input'
import { anglesTo, ensurePointerLock } from '../../../drivers/navigate'
import { observe } from '../../../drivers/observe'
import { readFixture } from '../../../helpers/open-fixture'
import { waitForSimulationProgress } from '../../../helpers/simulation-wait'
import { test } from '../../cases/measured'
import { readSave } from '../read-save'
import { openScene } from '../save-fixture'
import { waitForWorld } from '../sky-scene'

/** The top of the stage floor: high enough that only sky is around it. */
const GROUND = 200
const MIDNIGHT = 0
const MORNING = 8_000
const NOON = 12_000

type Vec = { readonly x: number; readonly y: number; readonly z: number }
type Placed = readonly [x: number, y: number, z: number, block: BlockType]
type Mob = {
  readonly id: string
  readonly kind: string
  readonly feetPosition: Vec
  readonly healthPoints: number
  readonly item?: string
  readonly behaviour?: {
    readonly behaviour?: {
      readonly _tag?: string
      readonly animal?: { readonly growthTicks: number; readonly loveTicks: number; readonly sheared?: boolean }
    }
    readonly shulker?: { readonly shell: { readonly _tag: string } }
  }
}
type Snapshot = {
  readonly pose: { readonly feetPosition: Vec }
  readonly environmentalContact: { readonly simulationElapsedSecs: number }
  readonly vitals: { readonly healthPoints: number }
  readonly inventory: { readonly slots: ReadonlyArray<{ readonly item: string; readonly count: number } | null> }
  readonly entities: ReadonlyArray<Mob>
}
type Sample = { readonly secs: number; readonly player: Vec; readonly health: number; readonly mobs: ReadonlyArray<Mob> }
type Dimension = 'overworld' | 'nether' | 'end'

test.use({ viewport: { width: 640, height: 360 } })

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

/** Four walls around the cells inside the given bounds. */
const walls = (
  [x0, x1]: readonly [number, number],
  [y0, y1]: readonly [number, number],
  [z0, z1]: readonly [number, number],
  block: BlockType,
): Placed[] =>
  box([x0, x1], [y0, y1], [z0, z1], block).filter(([x, , z]) => x === x0 || x === x1 || z === z0 || z === z1)

const CENTRE: Vec = { x: 8.5, y: GROUND, z: 8.5 }

/** All of it is nearer than 24 blocks to its middle, so that no other mob comes there by itself. */
const ARENA = box([-8, 24], [GROUND - 1, GROUND - 1], [-8, 24], 'stone')

type Stage = {
  readonly blocks: ReadonlyArray<Placed>
  readonly mobs?: ReadonlyArray<{ readonly id: string; readonly kind: string; readonly at: Vec; readonly health: number }>
  readonly from?: Vec
  readonly yaw?: number
  readonly pitch?: number
  readonly ticks?: number
  readonly slots?: ReadonlyArray<SlotSpec>
  readonly dimension?: Dimension
  /** In chunks. The software renderer loads one chunk around the player, and mobs come no nearer than 24 blocks. */
  readonly renderDistance?: number
}

const snapshot = (page: Page): Promise<Snapshot> => observe<Snapshot>(page, 'gameplay.snapshot')

const open = async (page: Page, stage: Stage): Promise<void> => {
  const base = readFixture('F01')
  const { state } = savedWorld(base.records, base.sessionId)
  const dimension = stage.dimension ?? 'overworld'
  const mobs = (stage.mobs ?? []).map(({ id, kind, at, health }) => ({
    id, kind, feetPosition: at, healthPoints: health, behaviour: initialBehaviourOfKind(EntityKind(kind)),
  }))
  const roster = (where: Dimension): unknown => where === dimension ? { entities: mobs, nextSerial: 1000 } : { entities: [], nextSerial: 0 }
  await openScene(page, 'F01', {
    slots: stage.slots ?? [],
    ...(stage.renderDistance === undefined ? {} : { settings: { renderDistance: stage.renderDistance } }),
    blocks: stage.blocks.map(([x, y, z, block]) => ({ dimension, at: { x, y, z }, block })),
    state: {
      dimension,
      player: { feetPosition: stage.from ?? CENTRE, yawRadians: stage.yaw ?? 0, pitchRadians: stage.pitch ?? 0 },
      time: { ...state.time, ticks: stage.ticks ?? MIDNIGHT },
      // Seventeen of twenty: too little for the health to come back by itself.
      vitals: { ...state.vitals, hungerPoints: 17, saturation: 0 } as SessionState['vitals'],
      entities: { overworld: roster('overworld'), nether: roster('nether'), end: roster('end') } as unknown as SessionState['entities'],
      ...(dimension === 'end' ? {
        end: {
          ...EMPTY_END_STATE,
          dragon: { ...initialEnderDragonEncounter(), phase: 'dead', health: 0, rewardEmitted: true } as SessionState['end']['dragon'],
          exitPortalMaterialized: true,
          dragonEggRewarded: true,
        },
      } : {}),
    },
  })
  await waitForWorld(page)
}

const until = (page: Page, done: (value: Snapshot) => boolean, description: string): Promise<Snapshot> =>
  waitForSimulationProgress(
    page,
    async () => ({ frames: Number(await page.locator('body').getAttribute('data-frames')), value: await snapshot(page) }),
    done,
    { description, frameStallTimeoutMs: 20_000 },
  )

/** Waits on the simulation's own clock, so a slow renderer never changes what a test measures. */
const advance = async (page: Page, secs: number): Promise<Snapshot> => {
  const target = (await snapshot(page)).environmentalContact.simulationElapsedSecs + secs
  return until(page, (value) => value.environmentalContact.simulationElapsedSecs >= target, `${String(secs)} simulated seconds`)
}

type Stop = 'hurt' | 'near' | 'never'

/**
 * The player and the mobs after every rendered frame, for `secs` simulated seconds or
 * until the player is hurt or a mob is within two blocks. Only reads the game.
 */
const record = (page: Page, secs: number, stop: Stop = 'never'): Promise<ReadonlyArray<Sample>> =>
  page.evaluate(async ({ span, end }) => {
    const transport = window.__NERIMA_GAMES_QA__
    if (transport === undefined) throw new Error('missing QA transport')
    const samples: Sample[] = []
    for (;;) {
      const result = await transport.dispatch('gameplay', 'snapshot', null)
      if (result._tag === 'Failure') throw new Error(JSON.stringify(result.error))
      const { pose, environmentalContact, vitals, entities } = result.value as Snapshot
      const secsNow = environmentalContact.simulationElapsedSecs
      const player = pose.feetPosition
      if (samples.at(-1)?.secs !== secsNow) {
        samples.push({
          secs: secsNow,
          player,
          health: vitals.healthPoints,
          mobs: entities.map(({ id, kind, feetPosition, healthPoints, behaviour }) => ({
            id, kind, feetPosition, healthPoints, ...(behaviour === undefined ? {} : { behaviour }),
          })),
        })
      }
      const first = samples[0]!
      if (secsNow >= first.secs + span) return samples
      if (end === 'hurt' && vitals.healthPoints < first.health) return samples
      if (end === 'near' && entities.some(({ feetPosition: at }) =>
        Math.hypot(at.x - player.x, at.y - player.y, at.z - player.z) < 2)) return samples
      await new Promise<void>((resolve) => { requestAnimationFrame(() => { resolve() }) })
    }
  }, { span: secs, end: stop })

const apart = (a: Vec, b: Vec): number => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z)
const mobIn = ({ mobs }: Sample, id: string): Mob | undefined => mobs.find((mob) => mob.id === id)
const pathOf = (samples: ReadonlyArray<Sample>, id: string): ReadonlyArray<Vec> =>
  samples.flatMap((sample) => mobIn(sample, id)?.feetPosition ?? [])
/** The farthest a mob came from where it was first seen. */
const reachOf = (path: ReadonlyArray<Vec>): number => Math.max(0, ...path.map((at) => apart(at, path[0]!)))
/** The longest way between two frames that follow each other. */
const longestStep = (path: ReadonlyArray<Vec>): number =>
  Math.max(0, ...path.slice(1).map((at, index) => apart(at, path[index]!)))
const lossesIn = (samples: ReadonlyArray<Sample>): ReadonlyArray<number> =>
  samples.slice(1).map((sample, index) => samples[index]!.health - sample.health).filter((loss) => loss > 0)
/** How far away a mob was when the player lost health for the first time. */
const awayAtFirstLoss = (samples: ReadonlyArray<Sample>, id: string): number | undefined => {
  const hit = samples.findIndex(({ health }, index) => index > 0 && health < samples[index - 1]!.health)
  const mob = hit < 0 ? undefined : mobIn(samples[hit - 1]!, id)
  return mob === undefined ? undefined : apart(mob.feetPosition, samples[hit]!.player)
}
const countOf = (value: Snapshot, item: string): number =>
  value.inventory.slots.reduce((total, slot) => total + (slot?.item === item ? slot.count : 0), 0)

/** Aims at the middle of a mob from where both are now. */
const aimAt = async (page: Page, id: string, middle: number): Promise<void> => {
  const { pose, entities } = await snapshot(page)
  const mob = entities.find((entity) => entity.id === id)
  if (mob === undefined) return
  const { yaw, pitch } = anglesTo(pose.feetPosition, { ...mob.feetPosition, y: mob.feetPosition.y + middle })
  await lookAt(page, yaw, pitch)
}

/** Three walls around one cell. A mob that backs away from the player stays in it. */
const CELL: Vec = { x: 8.5, y: GROUND, z: 6.5 }
const POCKET = [
  ...ARENA,
  ...box([7, 7], [GROUND, GROUND + 2], [5, 7], 'stone'),
  ...box([9, 9], [GROUND, GROUND + 2], [5, 7], 'stone'),
  ...box([8, 8], [GROUND, GROUND + 2], [5, 5], 'stone'),
  ...box([7, 9], [GROUND + 2, GROUND + 2], [5, 7], 'stone'),
]
const BEFORE_CELL: Vec = { x: 8.5, y: GROUND, z: 8.7 }
/** Looking away from the cell: the click that captures the pointer is an attack too. */
const AWAY = Math.PI

const HOSTILES = ['zombie', 'skeleton', 'spider', 'creeper', 'enderman', 'witch', 'zombie_villager']
const ANIMALS = ['cow', 'pig', 'sheep', 'chicken']

/** A round floor as wide as mobs can come by themselves. */
const FIELD_RADIUS = 42
const disc = (y: number, block: BlockType, radius = FIELD_RADIUS, [cx, cz]: readonly [number, number] = [8, 8]): Placed[] =>
  box([cx - radius, cx + radius], [y, y], [cz - radius, cz + radius], block)
    .filter(([x, , z]) => Math.hypot(x - cx, z - cz) <= radius)

/** The mobs of the given kinds that came on the stage floor, as first seen, with their distance from the player. */
const arrivals = (samples: ReadonlyArray<Sample>, kinds: ReadonlyArray<string>): ReadonlyArray<{ readonly mob: Mob; readonly away: number }> => {
  const seen = new Map<string, { readonly mob: Mob; readonly away: number }>()
  for (const { mobs, player } of samples) {
    for (const mob of mobs) {
      const { feetPosition: at, id, kind } = mob
      if (!kinds.includes(kind) || Math.abs(at.y - GROUND) > 1.5 || seen.has(id)) continue
      seen.set(id, { mob, away: Math.hypot(at.x - player.x, at.z - player.z) })
    }
  }
  return [...seen.values()]
}


const CASES = [
  ['overworld cow', 'overworld', 'cow', 19.5, 30], ['nether cow', 'nether', 'cow', 19.5, 30], ['overworld piglin', 'overworld', 'zombified_piglin', 14.5, 8],
  ['nether zombie', 'nether', 'zombie', -1.5, 15], ['end zombie', 'end', 'zombie', -1.5, 15], ['nether skeleton', 'nether', 'skeleton', -3.5, 20], ['nether ghast', 'nether', 'ghast', -6.5, 20],
] as const
for (const [name, dimension, kind, z, secs] of CASES) {
  test(`DIAG ${name}`, async ({ page }) => {
    await open(page, { dimension, blocks: ARENA, mobs: [{ id: 'm', kind, at: { ...CENTRE, z }, health: 10 }] })
    const samples = await record(page, secs)
    const every = samples.filter((_, index) => index % Math.ceil(samples.length / 4) === 0)
    expect(`reach ${reachOf(pathOf(samples, 'm')).toFixed(2)} losses ${JSON.stringify(lossesIn(samples))} kinds ${JSON.stringify([...new Set(samples.flatMap(({ mobs }) => mobs.map((mob) => mob.kind)))])} ${every.map((sample) => JSON.stringify(mobIn(sample, 'm') ?? null).slice(0, 700)).join('\n')}`).toBe('')
  })
}
for (const [dimension, kind] of [['overworld', 'zombified_piglin'], ['nether', 'zombified_piglin'], ['nether', 'zombie'], ['end', 'zombie']] as const) {
  test(`DIAG sword ${dimension} ${kind}`, async ({ page }) => {
    await open(page, { dimension, blocks: POCKET, from: BEFORE_CELL, yaw: AWAY, slots: [{ item: 'wooden_sword' }], mobs: [{ id: 'm', kind, at: CELL, health: 20 }] })
    await ensurePointerLock(page)
    await advance(page, 1)
    await aimAt(page, 'm', 1)
    const before = await snapshot(page)
    await page.mouse.down()
    await page.mouse.up()
    const after = await advance(page, 1)
    const data = await page.locator('#game-canvas').evaluate((node) => JSON.stringify(Object.fromEntries([...node.attributes].filter(({ name }) => /attack|melee|target|hit/u.test(name)).map(({ name, value }) => [name, value.slice(0, 200)]))))
    expect(`pose ${JSON.stringify(before.pose)} before ${JSON.stringify(before.entities.find(({ id }) => id === 'm')).slice(0, 300)} after ${JSON.stringify(after.entities.find(({ id }) => id === 'm') ?? null).slice(0, 500)} ${data}`).toBe('')
  })
}
