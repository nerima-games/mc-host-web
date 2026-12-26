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
import { annotateQaStateChanges, test } from '../../cases/measured'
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
  readonly projectiles: ReadonlyArray<{ readonly id: string; readonly state: string; readonly position: Vec; readonly velocity: Vec }>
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
/** The nether is solid rock at this height: a stage there needs its own room, laid before the rest. */
const CAVE = box([-8, 24], [GROUND, GROUND + 10], [-12, 24], 'air')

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

test('J-01 hostile mobs come in the dark, at a distance, and not in the light', { tag: ['@catalog:t1/J-01'] }, async ({ page }) => {
  const floor = disc(GROUND - 1, 'stone')
  const roofed = [
    ...floor,
    ...disc(GROUND + 3, 'stone', FIELD_RADIUS + 1),
    ...box([8 - 43, 8 + 43], [GROUND, GROUND + 2], [8 - 43, 8 + 43], 'stone').filter(([x, , z]) => {
      const radius = Math.hypot(x - 8, z - 8)
      return radius > FIELD_RADIUS - 1 && radius <= FIELD_RADIUS + 1
    }),
  ]
  // A light every six blocks: no cell of the floor is dark.
  const lit = floor.map((cell): Placed => cell[0] % 6 === 0 && cell[2] % 6 === 0 ? [cell[0], cell[1], cell[2], 'glowstone'] : cell)
  const came = async (blocks: ReadonlyArray<Placed>, ticks: number, secs: number): Promise<ReturnType<typeof arrivals>> => {
    await open(page, { blocks, ticks, renderDistance: 3 })
    return arrivals(await record(page, secs), HOSTILES)
  }
  for (const [name, found] of [
    ['an open floor at night', await came(floor, MIDNIGHT, 15)],
    ['a closed dark room at noon', await came(roofed, NOON, 15)],
  ] as const) {
    expect.soft(found.length, `mobs on ${name}`).toBeGreaterThan(0)
    // Never nearer than 24 blocks. Two blocks are left for the steps before the first frame that shows the mob.
    for (const { mob, away } of found) {
      expect.soft(away, `${name}: ${mob.kind}`).toBeGreaterThan(22)
      expect.soft(away, `${name}: ${mob.kind}`).toBeLessThan(128)
    }
  }
  expect.soft((await came(lit, MIDNIGHT, 30)).map(({ mob }) => mob.kind), 'a lit floor at night').toEqual([])
  expect.soft((await came(floor, NOON, 30)).map(({ mob }) => mob.kind), 'an open floor at noon').toEqual([])
})

test('J-02 far hostile mobs go away, near ones and animals stay', { tag: ['@catalog:t1/J-02'] }, async ({ page }) => {
  const row = Array.from({ length: 8 }, (_, index) => index)
  const pen = (x: number, z: number): Placed[] => [
    ...box([x - 1, x + 1], [GROUND - 1, GROUND - 1], [z - 1, z + 1], 'stone'),
    ...walls([x - 1, x + 1], [GROUND, GROUND + 1], [z - 1, z + 1], 'stone'),
  ]
  const at = (x: number, z: number): Vec => ({ x: x + 0.5, y: GROUND, z: z + 0.5 })
  const place = (name: string, kind: string, health: number, x: number): Stage['mobs'] =>
    row.map((index) => ({ id: `${name}-${String(index)}`, kind, at: at(x, index * 3 - 4), health }))
  await open(page, {
    renderDistance: 4,
    blocks: [
      ...ARENA,
      ...pen(18, 8), ...pen(18, 14),
      ...row.flatMap((index) => [...pen(56, index * 3 - 4), ...pen(62, index * 3 - 4)]),
      ...pen(148, 8), ...pen(148, 14),
    ],
    mobs: [
      { id: 'near-zombie', kind: 'zombie', at: at(18, 8), health: 20 },
      { id: 'near-cow', kind: 'cow', at: at(18, 14), health: 10 },
      ...place('zombie', 'zombie', 20, 56)!,
      ...place('cow', 'cow', 10, 62)!,
      { id: 'gone-zombie', kind: 'zombie', at: at(148, 8), health: 20 },
      { id: 'gone-cow', kind: 'cow', at: at(148, 14), health: 10 },
    ],
  })
  const left = ({ entities }: Snapshot, name: string): number => entities.filter(({ id }) => id.startsWith(name)).length
  const early = await advance(page, 5)
  expect.soft(left(early, 'zombie-'), 'zombies 48 blocks away at first').toBe(8)
  expect.soft(left(early, 'gone-zombie'), 'a zombie 140 blocks away').toBe(0)
  expect.soft(left(early, 'gone-cow'), 'a cow 140 blocks away').toBe(1)
  // Past 32 blocks and 30 seconds a mob goes with a chance of 1 in 800 a tick: six of eight take about 85 seconds.
  const deadline = early.environmentalContact.simulationElapsedSecs + 240
  const late = await until(page, (value) =>
    left(value, 'zombie-') <= 2 || value.environmentalContact.simulationElapsedSecs >= deadline, 'the zombies 48 blocks away leave')
  expect.soft(left(late, 'zombie-'), 'zombies 48 blocks away').toBeLessThanOrEqual(2)
  expect.soft(left(late, 'cow-'), 'cows 54 blocks away').toBe(8)
  expect.soft(left(late, 'near-zombie'), 'a zombie ten blocks away').toBe(1)
  expect.soft(left(late, 'near-cow'), 'a cow eleven blocks away').toBe(1)
})

test('J-04 a skeleton shoots from a distance', { tag: ['@catalog:t1/J-04'] }, async ({ page }) => {
  await open(page, { blocks: ARENA, mobs: [{ id: 'skeleton', kind: 'skeleton', at: { ...CENTRE, z: -3.5 }, health: 20 }] })
  const samples = await record(page, 30, 'hurt')
  expect(awayAtFirstLoss(samples, 'skeleton'), 'the skeleton hurt the player').toBeDefined()
  expect(awayAtFirstLoss(samples, 'skeleton'), 'the distance it did so from').toBeGreaterThan(4)
})

test('J-04 a spider climbs a wall and leaves the player alone by day', { tag: ['@catalog:t1/J-04'] }, async ({ page }) => {
  const spider = { id: 'spider', kind: 'spider', at: { ...CENTRE, z: 1.5 }, health: 16 }
  await open(page, { blocks: ARENA, mobs: [spider], ticks: NOON })
  const day = await record(page, 15)
  await open(page, { blocks: ARENA, mobs: [spider] })
  const night = await record(page, 15, 'hurt')
  await open(page, {
    blocks: [...ARENA, ...box([6, 10], [GROUND, GROUND + 3], [6, 10], 'stone')],
    from: { ...CENTRE, y: GROUND + 4 },
    mobs: [spider],
  })
  const climb = await record(page, 20, 'hurt')
  expect.soft(lossesIn(day), 'by day').toEqual([])
  expect.soft(lossesIn(night).length, 'at night').toBeGreaterThan(0)
  expect.soft(Math.max(...pathOf(climb, 'spider').map(({ y }) => y - GROUND)), 'how high it came up a wall of four blocks').toBeGreaterThan(3.5)
})

const fuseOf = (sample: Sample): string | undefined => mobIn(sample, 'creeper')?.behaviour?.behaviour?._tag

test('J-05 a creeper near the player lights and explodes', { tag: ['@catalog:t1/J-05'] }, async ({ page }) => {
  await open(page, { blocks: ARENA, mobs: [{ id: 'creeper', kind: 'creeper', at: { ...CENTRE, z: 0.5 }, health: 20 }] })
  const samples = await record(page, 30, 'hurt')
  const lit = samples.find((sample) => fuseOf(sample) === 'Lit')
  expect(lit, 'the creeper lights').toBeDefined()
  expect(apart(mobIn(lit!, 'creeper')!.feetPosition, lit!.player), 'the distance it lights at').toBeLessThan(3.5)
  expect(lossesIn(samples).length, 'the explosion hurts the player').toBeGreaterThan(0)
  expect(samples.at(-1)!.secs - lit!.secs, 'the fuse burns for a second and a half').toBeGreaterThan(1)
  await until(page, ({ entities }) => !entities.some(({ id }) => id === 'creeper'), 'the creeper is gone')
  const { blockAt } = await readSave(page)
  const holes = ARENA.filter(([x, y, z]) => {
    const found = blockAt('overworld', { x, y, z })
    return found !== 'not-saved' && found.block !== 'stone'
  })
  expect(holes.length, 'blocks the explosion took from the floor').toBeGreaterThan(0)
})

test('J-05 a lit creeper stops when the player leaves', { tag: ['@catalog:t1/J-05'] }, async ({ page }) => {
  // The creeper is two blocks deep in the floor, so it cannot follow. The way of the player goes past it.
  const pit = box([7, 9], [GROUND - 3, GROUND - 1], [7, 9], 'stone')
    .map((cell): Placed => cell[0] === 8 && cell[2] === 8 && cell[1] > GROUND - 3 ? [cell[0], cell[1], cell[2], 'air'] : cell)
  await open(page, {
    blocks: [...ARENA, ...pit],
    from: { x: 9.8, y: GROUND, z: 17.5 },
    mobs: [{ id: 'creeper', kind: 'creeper', at: { x: 8.5, y: GROUND - 2, z: 8.5 }, health: 20 }],
  })
  await ensurePointerLock(page)
  await lookAt(page, 0, 0)
  const recording = record(page, 10)
  await page.keyboard.down('ControlLeft')
  await page.keyboard.down('KeyW')
  await until(page, ({ pose }) => pose.feetPosition.z < -4, 'the player is past the creeper')
  await page.keyboard.up('KeyW')
  await page.keyboard.up('ControlLeft')
  const samples = await recording
  const lit = samples.findIndex((sample) => fuseOf(sample) === 'Lit')
  expect(lit, 'the creeper lights as the player passes').toBeGreaterThan(-1)
  expect(fuseOf(samples.at(-1)!), 'the creeper afterwards').toBe('Dormant')
  expect(lossesIn(samples), 'the health the player lost').toEqual([])
})

test('J-06 an enderman teleports when it is looked at and when it is in water', { tag: ['@catalog:t1/J-06'] }, async ({ page }) => {
  const enderman = { id: 'enderman', kind: 'enderman', at: { ...CENTRE, z: -1.5 }, health: 40 }
  // Looked at from farther than four blocks it stands still; from nearer it teleports.
  const near = { ...enderman, at: { ...CENTRE, z: 5.5 } }
  const eyes = anglesTo(CENTRE, { ...near.at, y: GROUND + 2.55 })
  const steps = async (stage: Stage, secs: number): Promise<number> => {
    await open(page, stage)
    const samples = await record(page, secs)
    expect.soft(mobIn(samples.at(-1)!, 'enderman'), 'the enderman is still there').toBeDefined()
    return longestStep(pathOf(samples, 'enderman'))
  }
  const ignored = await steps({ blocks: ARENA, mobs: [enderman], yaw: Math.PI }, 10)
  const beside = await steps({ blocks: ARENA, mobs: [near], yaw: Math.PI }, 10)
  const watched = await steps({ blocks: ARENA, mobs: [near], ...eyes }, 20)
  const pool = [
    ...ARENA.filter(([x, , z]) => x < 7 || x > 9 || z < -3 || z > -1),
    ...box([7, 9], [GROUND - 2, GROUND - 2], [-3, -1], 'stone'),
    ...box([7, 9], [GROUND - 1, GROUND - 1], [-3, -1], 'water'),
  ]
  const wet = await steps({ blocks: pool, mobs: [{ ...enderman, at: { ...enderman.at, y: GROUND - 1 } }], yaw: Math.PI }, 10)
  expect.soft(ignored, 'left alone: its longest step').toBeLessThan(2)
  expect.soft(beside, 'three blocks away and not looked at: its longest step').toBeLessThan(2)
  expect.soft(watched, 'looked in the eyes: its longest step').toBeGreaterThan(4)
  expect.soft(wet, 'in water: its longest step').toBeGreaterThan(4)
})

test('J-07 a blaze and a ghast shoot, a zombified piglin only strikes back', { tag: ['@catalog:t1/J-07'] }, async ({ page }) => {
  for (const [kind, at, health] of [
    ['blaze', { ...CENTRE, z: -2.5 }, 20],
    ['ghast', { ...CENTRE, y: GROUND + 4, z: -6.5 }, 10],
  ] as const) {
    await open(page, { dimension: 'nether', blocks: [...CAVE, ...ARENA], mobs: [{ id: kind, kind, at, health }] })
    const samples = await record(page, 30, 'hurt')
    expect.soft(awayAtFirstLoss(samples, kind) ?? 0, `${kind}: how far away it was when it hurt the player`).toBeGreaterThan(4)
  }
  await open(page, {
    dimension: 'nether', blocks: [...CAVE, ...POCKET], from: BEFORE_CELL, yaw: AWAY, slots: [{ item: 'wooden_sword' }],
    mobs: [{ id: 'piglin', kind: 'zombified_piglin', at: CELL, health: 20 }],
  })
  await ensurePointerLock(page)
  await advance(page, 1)
  await aimAt(page, 'piglin', 1)
  const peace = await record(page, 8)
  await page.mouse.down()
  await page.mouse.up()
  const war = await record(page, 10, 'hurt')
  expect.soft(lossesIn(peace), 'beside a piglin that nobody hit').toEqual([])
  expect.soft(mobIn(war.at(-1)!, 'piglin')?.healthPoints ?? 0, 'the health of the piglin after the hit').toBeLessThan(20)
  expect.soft(lossesIn(war).length, 'after the hit').toBeGreaterThan(0)
})

test('J-07 the other mobs keep moving after a fireball hits', { tag: ['@catalog:t1/J-07'] }, async ({ page }) => {
  // A cow stands for "the other mobs": it wanders whatever the player does.
  const cow: Vec = { x: 19.5, y: GROUND, z: 19.5 }
  await open(page, {
    dimension: 'nether', blocks: [...CAVE, ...ARENA],
    mobs: [
      { id: 'ghast', kind: 'ghast', at: { ...CENTRE, y: GROUND + 4, z: -6.5 }, health: 10 },
      { id: 'cow', kind: 'cow', at: cow, health: 10 },
    ],
  })
  const before = await record(page, 30, 'hurt')
  expect(lossesIn(before).length, 'the fireball hits the player').toBeGreaterThan(0)
  const after = await record(page, 8)
  expect(reachOf(pathOf(after, 'cow')), 'how far the cow went after the hit').toBeGreaterThan(0.5)
})

test('J-08 a shulker shoots at the player', { tag: ['@catalog:t1/J-08'] }, async ({ page }) => {
  await open(page, { dimension: 'end', blocks: ARENA, mobs: [{ id: 'shulker', kind: 'shulker', at: { ...CENTRE, z: -1.5 }, health: 30 }] })
  const samples = await record(page, 30, 'hurt')
  expect(awayAtFirstLoss(samples, 'shulker'), 'the shulker hurt the player').toBeDefined()
  expect(awayAtFirstLoss(samples, 'shulker'), 'the distance it did so from').toBeGreaterThan(4)
})

/**
 * Whether an arrow in flight met a shulker during `secs` simulated seconds: it was gone or turned back where its
 * way led into the shulker. A shell may throw an arrow back without a scratch, so the health alone does not tell.
 */
const arrowMeets = (page: Page, shulker: Vec, secs: number): Promise<boolean> =>
  page.evaluate(async ({ at, span }) => {
    const leadsInto = (from: Vec, velocity: Vec): boolean => Array.from({ length: 21 }, (_, index) => index * 0.005).some((later) =>
      Math.abs(from.x + velocity.x * later - at.x) < 0.8
      && Math.abs(from.z + velocity.z * later - at.z) < 0.8
      && Math.abs(from.y + velocity.y * later - at.y - 0.5) < 0.8)
    let first: number | undefined
    let last: Snapshot['projectiles'][number] | undefined
    for (;;) {
      const result = await window.__NERIMA_GAMES_QA__!.dispatch('gameplay', 'snapshot', null)
      if (result._tag === 'Failure') throw new Error(JSON.stringify(result.error))
      const { environmentalContact, projectiles } = result.value as Snapshot
      const seen = last
      const now = seen === undefined ? projectiles.find(({ state }) => state === 'flying') : projectiles.find(({ id }) => id === seen.id)
      if (seen !== undefined && leadsInto(seen.position, seen.velocity)
        && (now === undefined || now.velocity.x * seen.velocity.x + now.velocity.z * seen.velocity.z < 0)) return true
      if (seen !== undefined && now?.state !== 'flying') return false
      last = now
      first ??= environmentalContact.simulationElapsedSecs
      if (environmentalContact.simulationElapsedSecs >= first + span) return false
      await new Promise<void>((resolve) => { requestAnimationFrame(() => { resolve() }) })
    }
  }, { at: shulker, span: secs })

test('J-08 a closed shell takes less from the same arrow than an open one', { tag: ['@catalog:t1/J-08'] }, async ({ page }) => {
  const shot = async (away: number, shell: string): Promise<number> => {
    await open(page, {
      dimension: 'end', blocks: ARENA, from: { ...CENTRE, z: away - 5.5 },
      slots: [{ item: 'bow' }, { item: 'arrow', count: 16 }],
      mobs: [{ id: 'shulker', kind: 'shulker', at: { ...CENTRE, z: -5.5 }, health: 30 }],
    })
    await ensurePointerLock(page)
    // Higher and higher, until the arrow comes down on the shulker.
    for (let above = 0.5; above <= 3; above += 0.35) {
      await page.mouse.down({ button: 'right' })
      await advance(page, 1.3)
      await aimAt(page, 'shulker', above)
      const before = await snapshot(page)
      const shulker = before.entities.find(({ id }) => id === 'shulker')
      expect(shulker?.behaviour?.shulker?.shell._tag, `the shell from ${String(away)} blocks`).toBe(shell)
      const meets = arrowMeets(page, shulker!.feetPosition, 1.5)
      await page.mouse.up({ button: 'right' })
      const met = await meets
      const after = await advance(page, 0.5)
      const lost = shulker!.healthPoints - (after.entities.find(({ id }) => id === 'shulker')?.healthPoints ?? 0)
      if (met || lost > 0) return lost
    }
    throw new Error(`no arrow met the shulker from ${String(away)} blocks`)
  }
  // It opens for a player nearer than sixteen blocks.
  const opened = await shot(12, 'Open')
  const closed = await shot(19, 'Closed')
  expect(opened, 'the damage to an open shulker').toBeGreaterThan(0)
  expect(closed, `${String(closed)} closed, ${String(opened)} open`).toBeLessThan(opened * 0.7)
})

test('J-09 cows, pigs, sheep and chickens come by day and move', { tag: ['@catalog:t1/J-09'] }, async ({ page }) => {
  // Over plains: these four do not come over the sea, which is what the other stages stand on.
  const plains: Vec = { x: 328.5, y: GROUND, z: -119.5 }
  const meadow = disc(GROUND - 1, 'grass_block', FIELD_RADIUS, [328, -120])
  const moved = new Map<string, number>()
  // One world has room for sixteen animals of all kinds; four worlds hold every kind but for bad luck.
  for (let world = 0; world < 4 && ANIMALS.some((kind) => (moved.get(kind) ?? 0) <= 1); world += 1) {
    await open(page, { blocks: meadow, ticks: MORNING, renderDistance: 3, from: { ...plains, x: plains.x + world } })
    const samples = await record(page, 80)
    for (const { mob, away } of arrivals(samples, ANIMALS)) {
      expect.soft(away, `${mob.kind}: how far from the player it came`).toBeGreaterThan(22)
      moved.set(mob.kind, Math.max(moved.get(mob.kind) ?? 0, reachOf(pathOf(samples, mob.id))))
    }
  }
  expect.soft(ANIMALS.filter((kind) => !moved.has(kind)), 'the kinds that did not come').toEqual([])
  for (const [kind, reach] of moved) expect.soft(reach, `${kind}: how far one of them went`).toBeGreaterThan(1)
})

const ANIMAL_DROPS = [
  ['cow', 0.7, ['beef']], ['pig', 0.45, ['porkchop']], ['sheep', 0.65, ['mutton', 'wool']], ['chicken', 0.35, ['chicken']],
] as const satisfies ReadonlyArray<readonly [string, number, ReadonlyArray<ItemType>]>

test('J-09 each animal drops its own things', { tag: ['@catalog:t1/J-09'] }, async ({ page }) => {
  for (const [kind, middle, items] of ANIMAL_DROPS) {
    await open(page, {
      blocks: POCKET, ticks: NOON, from: BEFORE_CELL, yaw: AWAY, slots: [{ item: 'diamond_sword' }],
      mobs: [{ id: 'animal', kind, at: CELL, health: 4 }],
    })
    await ensurePointerLock(page)
    await advance(page, 1)
    await aimAt(page, 'animal', middle)
    await page.mouse.down()
    await page.mouse.up()
    const after = await advance(page, 2)
    expect.soft(after.entities.some(({ id }) => id === 'animal'), `the ${kind} lives`).toBe(false)
    for (const item of items) {
      const lying = after.entities.some((entity) => entity.kind === 'dropped_item' && entity.item === item)
      expect.soft(lying || countOf(after, item) > 0, `${item} from a ${kind}`).toBe(true)
    }
  }
})

test('J-10 two fed cows have a calf', { tag: ['@catalog:t1/J-10'] }, async ({ page }) => {
  await open(page, {
    // A stall of one cell for each cow, two blocks apart, with the player on the wall above: a cow runs from a player beside it.
    blocks: [
      ...ARENA,
      ...box([6, 10], [GROUND, GROUND + 1], [5, 7], 'stone').filter(([x, , z]) => z !== 6 || (x !== 7 && x !== 9)),
    ],
    ticks: NOON,
    from: { x: 8.5, y: GROUND + 2, z: 6.5 },
    yaw: AWAY,
    slots: [{ item: 'wheat', count: 8 }],
    mobs: [
      { id: 'cow-a', kind: 'cow', at: { x: 7.5, y: GROUND, z: 6.5 }, health: 10 },
      { id: 'cow-b', kind: 'cow', at: { x: 9.5, y: GROUND, z: 6.5 }, health: 10 },
    ],
  })
  await ensurePointerLock(page)
  const inLove = (value: Snapshot, id: string): boolean =>
    (value.entities.find((entity) => entity.id === id)?.behaviour?.behaviour?.animal?.loveTicks ?? 0) > 0
  for (const id of ['cow-a', 'cow-b']) {
    for (let attempt = 0; attempt < 10 && !inLove(await snapshot(page), id); attempt += 1) {
      await aimAt(page, id, 0.9)
      await page.mouse.down({ button: 'right' })
      await page.mouse.up({ button: 'right' })
      await advance(page, 0.5)
    }
  }
  const fed = await snapshot(page)
  expect(countOf(fed, 'wheat'), 'one wheat for each cow').toBe(6)
  const later = await advance(page, 25)
  const cows = later.entities.filter(({ kind }) => kind === 'cow')
  expect(cows.length, 'cows afterwards').toBe(3)
  const calf = cows.find(({ id }) => id !== 'cow-a' && id !== 'cow-b')
  expect(calf?.behaviour?.behaviour?.animal?.growthTicks ?? 0, 'the third is not grown').toBeGreaterThan(0)
})

/** One right click with an item on an animal in the cell, and the world a second later. */
const useOn = async (page: Page, item: ItemType, kind: string, middle: number, health: number): Promise<Snapshot> => {
  await open(page, {
    blocks: POCKET, ticks: NOON, from: BEFORE_CELL, yaw: AWAY, slots: [{ item }],
    mobs: [{ id: 'animal', kind, at: CELL, health }],
  })
  await ensurePointerLock(page)
  await advance(page, 1)
  await aimAt(page, 'animal', middle)
  await page.mouse.down({ button: 'right' })
  await page.mouse.up({ button: 'right' })
  return advance(page, 1.5)
}

test('J-10 shears take the wool of a sheep', { tag: ['@catalog:t1/J-10'] }, async ({ page }) => {
  const after = await useOn(page, 'shears', 'sheep', 0.65, 8)
  const lying = after.entities.some((entity) => entity.kind === 'dropped_item' && entity.item === 'wool')
  expect(lying || countOf(after, 'wool') > 0, 'wool').toBe(true)
  expect(after.entities.find(({ id }) => id === 'animal')?.healthPoints, 'the sheep is not hurt').toBe(8)
  expect(after.entities.find(({ id }) => id === 'animal')?.behaviour?.behaviour?.animal?.sheared, 'the sheep has no wool left').toBe(true)
})

test('J-10 a bucket takes the milk of a cow', { tag: ['@catalog:t1/J-10'] }, async ({ page }) => {
  const after = await useOn(page, 'bucket', 'cow', 0.7, 10)
  expect(after.inventory.slots.flatMap((slot) => slot?.item ?? []), 'what the player carries').toEqual(['milk_bucket'])
})

/** Draws the ways the mobs took, from above and from the side, and keeps the picture with the results. */
const keepWays = async (page: Page, info: TestInfo, ways: ReadonlyArray<{ readonly name: string; readonly blocks: ReadonlyArray<Placed>; readonly path: ReadonlyArray<Vec>; readonly player: Vec }>): Promise<void> => {
  const colour = (block: BlockType): string => block === 'water' ? '#7fb2ff' : '#c8c8c8'
  const panels = ways.map(({ name, blocks, path, player }, index) => {
    const line = (across: (at: Vec) => number): string => path.map((at) => `${String(at.z)},${String(across(at))}`).join(' ')
    const view = (top: number, cells: ReadonlyArray<string>, across: (at: Vec) => number): string => `
      <g transform="translate(0 ${String(top)})">${cells.join('')}
        <polyline points="${line(across)}" fill="none" stroke="#c00" stroke-width="0.2"/>
        <circle cx="${String(player.z)}" cy="${String(across(player))}" r="0.4" fill="#060"/></g>`
    const above = blocks.map(([x, , z, block]) => `<rect x="${String(z)}" y="${String(x)}" width="1" height="1" fill="${colour(block)}"/>`)
    const side = blocks.filter(([x]) => x === 8).map(([, y, z, block]) => `<rect x="${String(z)}" y="${String(GROUND - y)}" width="1" height="1" fill="${colour(block)}"/>`)
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="-9 0 34 32" width="600" height="560" style="position:absolute;left:${String(index * 610)}px;top:0">
      <text x="-8" y="2" font-size="1.4" font-family="sans-serif">${name}: from above, then from the side</text>
      ${view(0, above, ({ x }) => x)}${view(24, side, ({ y }) => GROUND - y + 1)}</svg>`
  })
  await page.setViewportSize({ width: 610 * ways.length, height: 560 })
  // A blank page has no storage to read the count of QA commands from, and a passing test needs that count.
  await annotateQaStateChanges([page], info.annotations)
  await page.goto('about:blank')
  await page.setContent(`<body style="margin:0;background:#fff">${panels.join('')}</body>`)
  await info.attach('J-11-ways', { body: await page.screenshot(), contentType: 'image/png' })
}

test('J-11 a zombie finds its way over steps, through water and past a cliff', { tag: ['@catalog:t1/J-11'] }, async ({ page }, info) => {
  // A way five blocks wide between walls, from the zombie at one end to the player at the other.
  const sides = [
    ...box([5, 5], [GROUND - 1, GROUND + 5], [-6, 18], 'stone'), ...box([11, 11], [GROUND - 1, GROUND + 5], [-6, 18], 'stone'),
    ...box([5, 11], [GROUND - 1, GROUND + 5], [-6, -6], 'stone'), ...box([5, 11], [GROUND - 1, GROUND + 5], [18, 18], 'stone'),
  ]
  const way = box([6, 10], [GROUND - 1, GROUND - 1], [-5, 17], 'stone')
  const gap = way.filter(([, , z]) => z < 4 || z > 7)
  const boards: ReadonlyArray<{ readonly name: string; readonly floor: ReadonlyArray<Placed>; readonly height?: number; readonly arrives: boolean }> = [
    {
      name: 'steps',
      floor: [...way, ...box([6, 10], [GROUND, GROUND], [3, 17], 'stone'), ...box([6, 10], [GROUND + 1, GROUND + 1], [6, 17], 'stone'), ...box([6, 10], [GROUND + 2, GROUND + 2], [9, 17], 'stone')],
      height: 3,
      arrives: true,
    },
    {
      name: 'water',
      // One block deep, so that the way out is a step the zombie can take.
      floor: [...gap, ...box([6, 10], [GROUND - 2, GROUND - 2], [4, 7], 'stone'), ...box([6, 10], [GROUND - 1, GROUND - 1], [4, 7], 'water')],
      arrives: true,
    },
    { name: 'a bridge', floor: [...gap, ...box([10, 10], [GROUND - 1, GROUND - 1], [4, 7], 'stone')], arrives: true },
    { name: 'a cliff', floor: gap, arrives: false },
  ]
  const ways = []
  for (const { name, floor, height = 0, arrives } of boards) {
    const player: Vec = { x: 8.5, y: GROUND + height, z: 15.5 }
    await open(page, { blocks: [...sides, ...floor], from: player, mobs: [{ id: 'zombie', kind: 'zombie', at: { x: 8.5, y: GROUND, z: -3.5 }, health: 20 }] })
    const samples = await record(page, arrives ? 45 : 15, 'near')
    const path = pathOf(samples, 'zombie')
    ways.push({ name, blocks: floor, path, player })
    const last = path.at(-1)
    expect.soft(last === undefined ? 'gone' : apart(last, player) < 2, `${name}: the zombie comes to the player`).toBe(arrives)
    expect.soft(Math.min(...path.map(({ y }) => y)), `${name}: the lowest the zombie came`).toBeGreaterThan(GROUND - (name === 'water' ? 2 : 1))
  }
  await keepWays(page, info, ways)
})

test('J-12 the morning sun burns a zombie, but not under a roof or in water', { tag: ['@catalog:t1/J-12'] }, async ({ page }) => {
  const cell = (x: number): Placed[] => walls([x - 1, x + 1], [GROUND, GROUND + 2], [2, 4], 'stone')
  const at = (x: number): Vec => ({ x: x + 0.5, y: GROUND, z: 3.5 })
  const stage = (ticks: number): Stage => ({
    blocks: [
      ...ARENA, ...cell(2), ...cell(8), ...cell(14),
      [8, GROUND + 2, 3, 'stone'],
      ...box([14, 14], [GROUND, GROUND + 1], [3, 3], 'water'),
    ],
    from: { ...CENTRE, z: 14.5 },
    ticks,
    mobs: [['open', 2], ['roof', 8], ['water', 14]].map(([id, x]) => ({ id: String(id), kind: 'zombie', at: at(Number(x)), health: 20 })),
  })
  const healthAfter = async (ticks: number): Promise<(id: string) => number> => {
    await open(page, stage(ticks))
    const { entities } = await advance(page, 10)
    return (id) => entities.find((mob) => mob.id === id)?.healthPoints ?? 0
  }
  const health = await healthAfter(MORNING)
  expect.soft(health('open'), 'under the sky').toBeLessThan(20)
  expect.soft(health('roof'), 'under a roof').toBe(20)
  expect.soft(health('water'), 'in water').toBe(20)
  expect.soft((await healthAfter(MIDNIGHT))('open'), 'at night').toBe(20)
})

test('J-13 a squid swims, a bat flies and a bee flies and stings back', { tag: ['@catalog:t1/J-13'] }, async ({ page }) => {
  const pool = [
    ...ARENA,
    ...walls([3, 13], [GROUND, GROUND + 4], [-6, 4], 'stone'),
    ...box([4, 12], [GROUND, GROUND + 3], [-5, 3], 'water'),
  ]
  // Mobs move only in loaded chunks, and one chunk around the player is loaded.
  await open(page, { blocks: pool, ticks: NOON, from: { ...CENTRE, z: 14.5 }, mobs: [{ id: 'squid', kind: 'squid', at: { x: 8.5, y: GROUND + 1.5, z: -0.5 }, health: 10 }] })
  const squid = pathOf(await record(page, 12), 'squid')
  expect.soft(reachOf(squid), 'how far the squid swam').toBeGreaterThan(1)
  expect.soft(squid.every(({ x, y, z }) => x > 4 && x < 13 && z > -5 && z < 4 && y < GROUND + 4), 'the squid stays in the water').toBe(true)

  await open(page, { blocks: ARENA, from: { ...CENTRE, z: 20.5 }, mobs: [{ id: 'bat', kind: 'bat', at: { x: 8.5, y: GROUND + 5, z: 2.5 }, health: 6 }] })
  const bat = pathOf(await record(page, 12), 'bat')
  expect.soft(reachOf(bat), 'how far the bat flew').toBeGreaterThan(1)
  expect.soft(bat.at(-1)?.y ?? 0, 'the bat is in the air').toBeGreaterThan(GROUND + 0.5)

  await open(page, { blocks: ARENA, ticks: NOON, from: { ...CENTRE, z: 14.5 }, mobs: [{ id: 'bee', kind: 'bee', at: { x: 8.5, y: GROUND + 3, z: 4.5 }, health: 10 }] })
  const free = pathOf(await record(page, 12), 'bee')
  expect.soft(reachOf(free), 'how far the bee flew').toBeGreaterThan(1)
  expect.soft(free.at(-1)?.y ?? 0, 'the bee is in the air').toBeGreaterThan(GROUND + 0.5)

  await open(page, { blocks: POCKET, ticks: NOON, from: BEFORE_CELL, yaw: AWAY, mobs: [{ id: 'bee', kind: 'bee', at: { ...CELL, y: GROUND + 0.6 }, health: 10 }] })
  await ensurePointerLock(page)
  const calm = await record(page, 5)
  expect.soft(lossesIn(calm), 'beside a bee that nobody hit').toEqual([])
  const hurt = (value: Snapshot): boolean => (value.entities.find(({ id }) => id === 'bee')?.healthPoints ?? 0) < 10
  for (let attempt = 0; attempt < 10 && !hurt(await snapshot(page)); attempt += 1) {
    await aimAt(page, 'bee', 0.3)
    await page.mouse.down()
    await page.mouse.up()
    await advance(page, 0.6)
  }
  expect(hurt(await snapshot(page)), 'the player hits the bee').toBe(true)
  const { vitals } = await until(page, ({ vitals: { healthPoints }, entities }) =>
    healthPoints < 20 || !entities.some(({ id }) => id === 'bee'), 'the bee stings or is gone')
  expect(vitals.healthPoints, 'the bee stings').toBeLessThan(20)
})

test('J-13 a witch throws from a distance and a drowned strikes in water', { tag: ['@catalog:t1/J-13'] }, async ({ page }) => {
  await open(page, { blocks: ARENA, mobs: [{ id: 'witch', kind: 'witch', at: { ...CENTRE, z: -1.5 }, health: 26 }] })
  const thrown = await record(page, 30, 'hurt')
  expect.soft(awayAtFirstLoss(thrown, 'witch') ?? 0, 'how far away the witch was when it hurt the player').toBeGreaterThan(4)

  const pool = [
    ...ARENA,
    ...walls([3, 13], [GROUND, GROUND + 1], [-1, 13], 'stone'),
    ...box([4, 12], [GROUND, GROUND], [0, 12], 'water'),
  ]
  await open(page, { blocks: pool, from: { ...CENTRE, z: 10.5 }, mobs: [{ id: 'drowned', kind: 'drowned', at: { x: 8.5, y: GROUND, z: 2.5 }, health: 20 }] })
  const struck = await record(page, 30, 'hurt')
  expect.soft(reachOf(pathOf(struck, 'drowned')), 'how far the drowned went').toBeGreaterThan(1)
  expect.soft(awayAtFirstLoss(struck, 'drowned') ?? Number.POSITIVE_INFINITY, 'how far away the drowned was when it hurt the player').toBeLessThan(2.5)
})
