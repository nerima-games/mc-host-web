import { readFile } from 'node:fs/promises'
import path from 'node:path'

import { expect, type Page, type TestInfo } from '@playwright/test'
import { blockIdOf, type BlockStateValues, type BlockType, type ItemType } from '@nerima-games/mc-kernel'
import { EntityKind, INVENTORY_SLOT_COUNT, itemStack, storageFromInventory, type PlayerStorage } from '@nerima-games/mc-sim'
import { initialBehaviourOfKind } from '@nerima-games/mx-gameplay'
import { Option, Result } from 'effect'

import type { SessionState } from '../../../../apps/web/session-persistence'
import { savedWorld, type SavedWorld, type SlotSpec } from '../../../../test/fixtures/catalog-save'
import { EYE_HEIGHT, ensurePointerLock, lookAtPoint } from '../../../drivers/navigate'
import { observe } from '../../../drivers/observe'
import { readFixture } from '../../../helpers/open-fixture'
import { waitForSimulationProgress } from '../../../helpers/simulation-wait'
import { approvedBaseline, compareImages } from '../../../screens/compare'
import { test } from '../../cases/measured'
import { readSave } from '../read-save'
import { openScene } from '../save-fixture'
import { waitForWorld } from '../sky-scene'

/** The top of the stage floor: high enough that only sky is around it. */
const GROUND = 200
const TICK_SECS = 0.05
const NOON = 12_000

type Vec = { readonly x: number; readonly y: number; readonly z: number }
type Cell = readonly [x: number, y: number, z: number]
type Placed = readonly [...Cell, block: BlockType, state?: BlockStateValues]
type Snapshot = {
  readonly pose: { readonly feetPosition: Vec }
  readonly environmentalContact: { readonly simulationElapsedSecs: number }
  readonly fall: { readonly grounded: boolean }
  readonly inventory: { readonly slots: ReadonlyArray<{ readonly item: string; readonly count: number } | null> }
  readonly entities: ReadonlyArray<{ readonly id: string; readonly kind: string; readonly feetPosition: Vec; readonly item?: string; readonly count?: number }>
  readonly itemUse: { readonly outcome?: { readonly outcome?: { readonly position?: Vec } }; readonly ignitedBlock?: number | null } | null
}

// Scenes start at the pose a test needs, and a small picture keeps the software renderer of
// CI close to one tick a frame.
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

const FLOOR = box([1, 15], [GROUND - 1, GROUND - 1], [1, 15], 'stone')
const CENTRE: Vec = { x: 8.5, y: GROUND, z: 8.5 }

/** The pitch that aims from standing eyes at a point `drop` below the feet and `ahead` in front. */
const pitchTo = (ahead: number, drop = 0): number => -Math.atan2(EYE_HEIGHT + drop, ahead)

type Stage = {
  readonly blocks: ReadonlyArray<Placed>
  readonly from?: Vec
  readonly yaw?: number
  readonly pitch?: number
  readonly slots?: ReadonlyArray<SlotSpec>
  readonly state?: Partial<SessionState>
}

const snapshot = (page: Page): Promise<Snapshot> => observe<Snapshot>(page, 'gameplay.snapshot')
const canvas = (page: Page) => page.locator('#game-canvas')

const show = async (page: Page, stage: Stage): Promise<void> => {
  const base = readFixture('F01')
  const { state } = savedWorld(base.records, base.sessionId)
  await openScene(page, 'F01', {
    ...(stage.state?.storage === undefined ? { slots: stage.slots ?? [] } : {}),
    blocks: stage.blocks.map(([x, y, z, block, values]) => ({
      dimension: 'overworld', at: { x, y, z }, block, ...(values === undefined ? {} : { state: values }),
    })),
    state: {
      player: { feetPosition: stage.from ?? CENTRE, yawRadians: stage.yaw ?? 0, pitchRadians: stage.pitch ?? 0 },
      time: { ...state.time, ticks: NOON },
      ...stage.state,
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

const open = async (page: Page, stage: Stage): Promise<void> => {
  await show(page, stage)
  await expect(canvas(page)).toHaveAttribute('data-player-grounded', 'true')
  await ensurePointerLock(page)
  // The click that locks the pointer is a press of the left button; let it pass.
  await advance(page, 0.25)
}

const rightClick = async (page: Page): Promise<Snapshot> => {
  await page.mouse.down({ button: 'right' })
  await page.mouse.up({ button: 'right' })
  return advance(page, 0.5)
}

const breaks = async (page: Page): Promise<number> => Number(await canvas(page).getAttribute('data-breaks-completed') ?? 0)

/** Holds the left button for at most `secs` simulated seconds; true once a block broke. */
const mine = async (page: Page, secs: number): Promise<boolean> => {
  const before = await breaks(page)
  const deadline = (await snapshot(page)).environmentalContact.simulationElapsedSecs + secs
  await page.mouse.down()
  let broken = false
  await waitForSimulationProgress(
    page,
    async () => {
      broken = await breaks(page) > before
      return { frames: Number(await page.locator('body').getAttribute('data-frames')), value: await snapshot(page) }
    },
    (value) => broken || value.environmentalContact.simulationElapsedSecs >= deadline,
    { description: `${String(secs)} simulated seconds of mining`, frameStallTimeoutMs: 20_000 },
  )
  await page.mouse.up()
  await advance(page, 0.25)
  return broken
}

const countOf = (value: Snapshot, item: string): number =>
  value.inventory.slots.reduce((total, slot) => total + (slot?.item === item ? slot.count : 0), 0)

/** What the inventory and the ground hold together. */
const yielded = (value: Snapshot, item: string): number =>
  countOf(value, item) + value.entities.reduce((total, entity) => total + (entity.item === item ? entity.count ?? 1 : 0), 0)

const at = ([x, y, z]: Cell): Vec => ({ x, y, z })
const blockIn = (world: SavedWorld, cell: Cell): string => {
  const saved = world.blockAt('overworld', at(cell))
  return saved === 'not-saved' ? saved : saved.block
}
const stateIn = (world: SavedWorld, cell: Cell): BlockStateValues => {
  const saved = world.blockAt('overworld', at(cell))
  if (saved === 'not-saved') throw new Error(`the save holds no chunk at ${cell.join(', ')}`)
  return saved.state
}

const BASELINES = 'e2e/catalog/exec/t1/baselines/s01-blocks'

/** Nothing but the world belongs in a picture: the texts over it change for reasons of their own. */
const WORLD_ONLY = '#hud-root, #session-onboarding { visibility: hidden !important; }'

/** Keeps the picture with the results, then holds it against the approved baseline. */
const expectPicture = async (page: Page, info: TestInfo, id: string): Promise<void> => {
  const actual = await canvas(page).screenshot({ path: info.outputPath(`${id}.png`), style: WORLD_ONLY })
  const read = (name: string): Promise<Buffer | undefined> => readFile(path.join(BASELINES, name)).catch(() => undefined)
  const baseline = await read(`${id}.png`)
  expect(baseline, `${BASELINES}/${id}.png is missing`).toBeDefined()
  const approvals = await read('approvals.json')
  const approval = approvals === undefined ? undefined : approvedBaseline(JSON.parse(approvals.toString('utf8')) as unknown, id, baseline!)
  expect.soft(compareImages(actual, baseline!).fraction, `${id}: the part of the picture that differs`).toBeLessThanOrEqual(0.001)
  expect(approval, `the baseline of ${id} is not approved`).toBeDefined()
}

/** Shows what a save holds in a region from a pose that no earlier input has touched. */
const showSaved = async (
  page: Page,
  world: SavedWorld,
  region: ReadonlyArray<Placed>,
  pose: Pick<Stage, 'from' | 'yaw' | 'pitch'>,
): Promise<void> => {
  await show(page, {
    blocks: region.map(([x, y, z]) => [x, y, z, blockIn(world, [x, y, z]) as BlockType, stateIn(world, [x, y, z])] as const),
    ...pose,
  })
  await expect(canvas(page)).toHaveAttribute('data-player-grounded', 'true')
  await advance(page, 2)
}

/** The block straight ahead of the eyes, one and a half blocks away. */
const AHEAD: Cell = [8, GROUND + 1, 6]

// Seconds to break a block of coal, hardness 5, from the game's published breaking times.
const COAL_BLOCK_SECS: ReadonlyArray<readonly [ItemType | null, number]> = [
  [null, 25], ['wooden_pickaxe', 3.75], ['stone_pickaxe', 1.9], ['iron_pickaxe', 1.25], ['diamond_pickaxe', 0.95], ['gold_pickaxe', 0.65],
]

/** The shortest and the longest time the hold can have taken, given what each frame showed. */
const timeBreak = async (page: Page): Promise<{ readonly least: number; readonly most: number }> => {
  // The press must not reach the page before the recording has taken its first sample.
  const recorder = await page.evaluateHandle(async () => {
    const transport = window.__NERIMA_GAMES_QA__
    if (transport === undefined) throw new Error('missing QA transport')
    let pressed = false
    window.addEventListener('mousedown', () => { pressed = true }, { capture: true, once: true })
    const samples: { secs: number; pressed: boolean; breaks: number }[] = []
    const breaksNow = (): number => Number(document.querySelector('#game-canvas')?.getAttribute('data-breaks-completed') ?? 0)
    const before = breaksNow()
    const sample = async (): Promise<boolean> => {
      const seen = { pressed, breaks: breaksNow() }
      const result = await transport.dispatch('gameplay', 'snapshot', null)
      if (result._tag === 'Failure') throw new Error(JSON.stringify(result.error))
      const secs = (result.value as Snapshot).environmentalContact.simulationElapsedSecs
      if (samples.at(-1)?.secs !== secs) samples.push({ secs, ...seen })
      if (secs > samples[0]!.secs + 60) throw new Error('nothing broke within a simulated minute')
      return seen.breaks > before
    }
    const record = async (): Promise<typeof samples> => {
      while (!await sample()) await new Promise<void>((resolve) => { requestAnimationFrame(() => { resolve() }) })
      return samples
    }
    await sample()
    return { done: record() }
  })
  await page.mouse.down()
  const samples = await recorder.evaluate(({ done }) => done)
  await page.mouse.up()
  const press = samples.findIndex((sample) => sample.pressed)
  expect(press, 'the recording began before the press').toBeGreaterThan(0)
  // The host confirms a break one frame after the frame that made it.
  return {
    least: Math.max(0, (samples.at(-3)?.secs ?? 0) - samples[press]!.secs),
    most: samples.at(-1)!.secs - samples[press - 1]!.secs,
  }
}

test('E-02 each tier of pickaxe has its own mining time', { tag: ['@catalog:t1/E-02'] }, async ({ page }) => {
  for (const [tool, secs] of COAL_BLOCK_SECS) {
    await open(page, { blocks: [...FLOOR, [...AHEAD, 'coal_block']], slots: tool === null ? [] : [{ item: tool }] })
    const { least, most } = await timeBreak(page)
    const seen = `${tool ?? 'bare hand'}: between ${least.toFixed(2)} and ${most.toFixed(2)} s, expected ${String(secs)}`
    expect.soft(least, seen).toBeLessThanOrEqual(secs + TICK_SECS / 2)
    expect.soft(most, seen).toBeGreaterThanOrEqual(secs - TICK_SECS / 2)
    const others = COAL_BLOCK_SECS.filter(([other, time]) => other !== tool && least <= time + TICK_SECS / 2 && most >= time - TICK_SECS / 2)
    expect.soft(others, `${seen}: other tiers whose time fits as well`).toEqual([])
  }
})

test('E-03 an ore drops only for a pickaxe that is good enough', { tag: ['@catalog:t1/E-03'] }, async ({ page }) => {
  for (const [tool, drops] of [['stone_pickaxe', 1], ['wooden_pickaxe', 0]] as const) {
    await open(page, { blocks: [...FLOOR, [...AHEAD, 'iron_ore']], slots: [{ item: tool }] })
    expect(await mine(page, 30), `${tool} breaks iron ore`).toBe(true)
    const after = await advance(page, 1)
    expect(yielded(after, 'raw_iron'), `raw iron from a ${tool}`).toBe(drops)
    expect(yielded(after, 'iron_ore'), 'the ore itself never drops').toBe(0)
  }
})

/** An inventory holding one tool with `uses` left. */
const wornTool = (item: ItemType, uses: number): PlayerStorage => {
  const stack = Result.getOrThrow(itemStack(item as never, 1))
  const storage = storageFromInventory({ slots: Array.from({ length: INVENTORY_SLOT_COUNT }, (_, index) => index === 0 ? stack : undefined) })
  return {
    ...storage,
    inventoryDurability: storage.inventoryDurability.map((durability, index) =>
      index === 0 && durability !== null && durability !== undefined ? { ...durability, current: uses } : durability),
  }
}

for (const [tool, block] of [
  ['wooden_pickaxe', 'stone'], ['stone_pickaxe', 'stone'], ['iron_pickaxe', 'stone'], ['gold_pickaxe', 'stone'], ['diamond_pickaxe', 'stone'],
  ['iron_axe', 'oak_planks'], ['iron_shovel', 'dirt'],
] as const) {
  test(`E-04 a ${tool} wears with each block and breaks at zero`, { tag: ['@catalog:t1/E-04'] }, async ({ page }) => {
    await open(page, {
      blocks: [...FLOOR, [...AHEAD, block], [AHEAD[0], AHEAD[1], AHEAD[2] - 1, block]],
      state: { storage: wornTool(tool, 2) },
    })
    expect(await mine(page, 30), 'the first block breaks').toBe(true)
    expect(countOf(await snapshot(page), tool), 'one use is left').toBe(1)
    const { storage } = (await readSave(page)).state
    expect(storage.inventoryDurability[0]?.current, 'the first block took one use').toBe(1)
    expect(await mine(page, 30), 'the second block breaks').toBe(true)
    expect(countOf(await advance(page, 0.5), tool), 'the tool is gone').toBe(0)
  })
}

test('E-05 a block goes against the face that was clicked', { tag: ['@catalog:t1/E-05'] }, async ({ page }) => {
  const y = GROUND + 1
  const faces: ReadonlyArray<readonly [face: string, aim: Vec, target: Cell, filled: Cell]> = [
    ['south', { x: 8.5, y: y + 0.5, z: 6 }, [8, y, 5], [8, y, 6]],
    ['west', { x: 11, y: y + 0.5, z: 8.5 }, [11, y, 8], [10, y, 8]],
    ['north', { x: 8.5, y: y + 0.5, z: 11 }, [8, y, 11], [8, y, 10]],
    ['east', { x: 6, y: y + 0.5, z: 8.5 }, [5, y, 8], [6, y, 8]],
    ['top', { x: 10.5, y: GROUND, z: 10.5 }, [10, GROUND - 1, 10], [10, GROUND, 10]],
    ['bottom', { x: 8.5, y: GROUND + 4, z: 8.1 }, [8, GROUND + 4, 8], [8, GROUND + 3, 8]],
  ]
  await open(page, {
    blocks: [...FLOOR, ...faces.filter(([face]) => face !== 'top').map(([, , target]) => [...target, 'stone'] as const)],
    slots: [{ item: 'cobblestone', count: faces.length }],
  })
  for (const [index, [face, aim]] of faces.entries()) {
    await lookAtPoint(page, aim)
    expect.soft(countOf(await rightClick(page), 'cobblestone'), `the ${face} face takes a block`).toBe(faces.length - index - 1)
  }
  const world = await readSave(page)
  for (const [face, , target, filled] of faces) {
    expect.soft(blockIn(world, filled), `the cell against the ${face} face`).toBe('cobblestone')
    expect.soft(blockIn(world, target), `the block whose ${face} face was clicked`).toBe('stone')
  }
})

test('E-05 a block does not go where the player stands', { tag: ['@catalog:t1/E-05'] }, async ({ page }) => {
  const slots = [{ item: 'cobblestone', count: 1 }] as const
  // The floor under the feet, then the same click one block farther on.
  await open(page, { blocks: FLOOR, slots, pitch: pitchTo(0.1) })
  expect(countOf(await rightClick(page), 'cobblestone'), 'the block stays in the hand').toBe(1)
  expect(blockIn(await readSave(page), [8, GROUND, 8])).toBe('air')
  await open(page, { blocks: FLOOR, slots, pitch: pitchTo(2) })
  expect(countOf(await rightClick(page), 'cobblestone'), 'the free cell takes it').toBe(0)
})

test('E-05 a block does not go where a mob stands', { tag: ['@catalog:t1/E-05'] }, async ({ page }) => {
  // A pit two deep, which a chicken cannot leave. The aim passes over it to the far wall.
  const cell: Cell = [8, GROUND - 2, 6]
  const stage: Stage = {
    blocks: [...box([1, 15], [GROUND - 3, GROUND - 1], [1, 15], 'stone'), [8, GROUND - 1, 6, 'air'], [...cell, 'air']],
    from: { x: 8.5, y: GROUND, z: 7.9 },
    pitch: pitchTo(1.9, 1.13),
    slots: [{ item: 'cobblestone', count: 1 }],
  }
  await open(page, stage)
  expect(countOf(await rightClick(page), 'cobblestone'), 'the empty pit takes a block').toBe(0)
  expect(blockIn(await readSave(page), cell)).toBe('cobblestone')

  await open(page, { ...stage, state: { entities: {
    overworld: {
      entities: [{ id: 'chicken-1', kind: 'chicken', feetPosition: { x: 8.5, y: cell[1], z: 6.5 }, healthPoints: 4, behaviour: initialBehaviourOfKind(EntityKind('chicken')) }],
      nextSerial: 2,
    },
    nether: { entities: [], nextSerial: 1 },
    end: { entities: [], nextSerial: 1 },
  } as unknown as SessionState['entities'] } })
  const chicken = (await snapshot(page)).entities.find(({ kind }) => kind === 'chicken')
  expect(chicken === undefined ? undefined : [chicken.feetPosition.x, chicken.feetPosition.y, chicken.feetPosition.z].map(Math.floor), 'the chicken is in the pit')
    .toEqual([...cell])
  expect(countOf(await rightClick(page), 'cobblestone'), 'the block stays in the hand').toBe(1)
  expect(blockIn(await readSave(page), cell)).toBe('air')
})

for (const block of ['piston', 'furnace'] as const) {
  test(`E-06 a ${block} faces the player who places it`, { tag: ['@catalog:t1/E-06'] }, async ({ page }, info) => {
    // The look is 36 degrees down, so the horizontal direction decides.
    const sides: ReadonlyArray<readonly [facing: string, aim: Vec, cell: Cell]> = [
      ['south', { x: 8.5, y: GROUND, z: 6.3 }, [8, GROUND, 6]],
      ['west', { x: 10.7, y: GROUND, z: 8.5 }, [10, GROUND, 8]],
      ['north', { x: 8.5, y: GROUND, z: 10.7 }, [8, GROUND, 10]],
      ['east', { x: 6.3, y: GROUND, z: 8.5 }, [6, GROUND, 8]],
    ]
    // The picture is taken from a pillar: the head of a piston shows from above.
    const stage = [...FLOOR, ...box([8, 8], [GROUND, GROUND + 3], [13, 13], 'stone')]
    await open(page, { blocks: stage, slots: [{ item: block, count: 4 }] })
    for (const [index, [facing, aim]] of sides.entries()) {
      await lookAtPoint(page, aim)
      expect.soft(countOf(await rightClick(page), block), `placed to face ${facing}`).toBe(3 - index)
    }
    const world = await readSave(page)
    for (const [facing, , cell] of sides) {
      expect.soft(world.blockAt('overworld', at(cell)), `the ${block} at ${cell.join(', ')}`).toMatchObject({ block, state: { facing } })
    }
    await showSaved(page, world, [...stage, ...sides.map(([, , cell]) => [...cell, block] as const)], {
      from: { x: 8.5, y: GROUND + 4, z: 13.2 }, pitch: -0.8,
    })
    await expectPicture(page, info, `e-06-${block}`)
  })
}

const TWO_CELLS = [
  { item: 'door', property: 'half', near: 'lower', far: 'upper', other: [8, GROUND + 1, 6], aimFar: { x: 8.5, y: GROUND + 1.6, z: 6.5 } },
  { item: 'bed', property: 'part', near: 'foot', far: 'head', other: [8, GROUND, 5], aimFar: { x: 8.5, y: GROUND + 0.4, z: 5.5 } },
] as const

for (const { item, property, near, far, other, aimFar } of TWO_CELLS) {
  test(`E-07 a ${item} is placed and broken as two cells`, { tag: ['@catalog:t1/E-07'] }, async ({ page }) => {
    const cell: Cell = [8, GROUND, 6]
    for (const [half, aim] of [[near, { x: 8.5, y: GROUND + 0.4, z: 6.5 }], [far, aimFar]] as const) {
      await open(page, { blocks: FLOOR, slots: [{ item }], pitch: pitchTo(2) })
      expect(countOf(await rightClick(page), item), `the ${item} is placed`).toBe(0)
      const placed = await readSave(page)
      expect(placed.blockAt('overworld', at(cell)), `the ${near} cell`).toMatchObject({ block: item, state: { [property]: near } })
      expect(placed.blockAt('overworld', at(other)), `the ${far} cell`).toMatchObject({ block: item, state: { [property]: far } })
      await lookAtPoint(page, aim)
      expect(await mine(page, 30), `the ${half} cell breaks`).toBe(true)
      const world = await readSave(page)
      expect(blockIn(world, cell), `the ${near} cell after the ${half} one broke`).toBe('air')
      expect(blockIn(world, other), `the ${far} cell after the ${half} one broke`).toBe('air')
    }
  })
}

test('E-08 sugar cane needs water, a cactus free sides, a mushroom the dark', { tag: ['@catalog:t1/E-08'] }, async ({ page }) => {
  const cell: Cell = [8, GROUND, 6]
  const under: Cell = [8, GROUND - 1, 6]
  const bed = box([7, 9], [GROUND - 2, GROUND - 2], [5, 7], 'stone')
  const walls = [
    ...box([4, 4], [GROUND, GROUND + 3], [4, 12], 'stone'), ...box([12, 12], [GROUND, GROUND + 3], [4, 12], 'stone'),
    ...box([4, 12], [GROUND, GROUND + 3], [4, 4], 'stone'), ...box([4, 12], [GROUND, GROUND + 3], [12, 12], 'stone'),
  ]
  const cases: ReadonlyArray<readonly [item: 'sugar_cane' | 'cactus' | 'brown_mushroom', where: string, blocks: ReadonlyArray<Placed>, takes: boolean]> = [
    ['sugar_cane', 'beside water', [[...under, 'dirt'], [7, GROUND - 1, 6, 'water']], true],
    ['sugar_cane', 'away from water', [[...under, 'dirt']], false],
    ['cactus', 'with free sides', [[...under, 'sand']], true],
    ['cactus', 'beside a block', [[...under, 'sand'], [7, GROUND, 6, 'stone']], false],
    ['brown_mushroom', 'in a closed room', [[...under, 'dirt'], ...walls, ...box([4, 12], [GROUND + 4, GROUND + 4], [4, 12], 'stone')], true],
    ['brown_mushroom', 'in the same room without a roof', [[...under, 'dirt'], ...walls], false],
  ]
  for (const [item, where, blocks, takes] of cases) {
    await open(page, { blocks: [...FLOOR, ...bed, ...blocks], slots: [{ item, count: 1 }], pitch: pitchTo(2) })
    expect.soft(countOf(await rightClick(page), item), `${item} ${where}`).toBe(takes ? 0 : 1)
    expect.soft(blockIn(await readSave(page), cell), `the cell of the ${item} ${where}`).toBe(takes ? item : 'air')
  }
})

test('E-09 sand and gravel fall when their support goes, and pile up', { tag: ['@catalog:t1/E-09'] }, async ({ page }) => {
  for (const block of ['sand', 'gravel'] as const) {
    const column = (y: number): Cell => [8, y, 6]
    await open(page, { blocks: [...FLOOR, [...AHEAD, 'dirt'], [...column(GROUND + 2), block], [...column(GROUND + 3), block]] })
    expect(await mine(page, 10), 'the support breaks').toBe(true)
    await advance(page, 4)
    const world = await readSave(page)
    expect([0, 1, 2, 3].map((up) => blockIn(world, column(GROUND + up))), `${block} from the floor up`).toEqual([block, block, 'air', 'air'])
  }
})

test('E-10 a bucket takes water and lava, puts them down, and they flow', { tag: ['@catalog:t1/E-10'] }, async ({ page }) => {
  // The player stands one block above a walled basin, with the source in the platform behind.
  const source: Cell = [8, GROUND, 11]
  const poured: Cell = [8, GROUND, 5]
  const stage = [
    ...box([2, 14], [GROUND - 1, GROUND - 1], [1, 15], 'stone'),
    ...box([2, 14], [GROUND, GROUND], [8, 15], 'stone'),
    ...box([2, 2], [GROUND, GROUND], [1, 7], 'stone'), ...box([14, 14], [GROUND, GROUND], [1, 7], 'stone'), ...box([2, 14], [GROUND, GROUND], [1, 1], 'stone'),
  ]
  for (const fluid of ['water', 'lava'] as const) {
    await open(page, { blocks: [...stage, [...source, fluid]], slots: [{ item: 'bucket' }], from: { x: 8.5, y: GROUND + 1, z: 8.5 }, yaw: Math.PI })
    await lookAtPoint(page, { x: 8.5, y: GROUND + 0.8, z: 11.5 })
    const taken = await rightClick(page)
    await expect(page.locator('body')).toHaveAttribute('data-bucket-result', 'Collected')
    expect([countOf(taken, `${fluid}_bucket`), countOf(taken, 'bucket')], `the bucket holds ${fluid}`).toEqual([1, 0])

    await lookAtPoint(page, { x: 8.5, y: GROUND, z: 5.5 })
    const emptied = await rightClick(page)
    await expect(page.locator('body')).toHaveAttribute('data-bucket-result', 'Placed')
    expect([countOf(emptied, `${fluid}_bucket`), countOf(emptied, 'bucket')], 'the bucket is empty again').toEqual([0, 1])

    await advance(page, 6)
    const world = await readSave(page)
    expect(blockIn(world, source), 'the source was taken').toBe('air')
    expect(blockIn(world, poured), 'the source was put down').toBe(fluid)
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
      expect.soft(blockIn(world, [poured[0] + dx, GROUND, poured[2] + dz]), `${fluid} flows by ${String(dx)}, ${String(dz)}`).toBe(fluid)
    }
  }
})

/** A slab three thick, so that a crater has a bottom, and long enough to walk away from the blast. */
const range = (block: BlockType): Placed[] => box([0, 15], [GROUND - 3, GROUND - 1], [-31, 15], block)
const FUSE_SECS = 4

/** Lights the TNT two blocks in front, walks back while the fuse burns, and returns the world after it. */
const lightAndLeave = async (page: Page, floor: ReadonlyArray<Placed>, tnt: ReadonlyArray<Cell>): Promise<SavedWorld> => {
  await open(page, {
    blocks: [...floor, ...tnt.map((cell) => [...cell, 'tnt'] as const)],
    slots: [{ item: 'flint_and_steel' }],
    from: { x: 8.5, y: GROUND, z: -13.5 },
    pitch: pitchTo(2, -0.9),
  })
  await rightClick(page)
  await page.keyboard.down('KeyS')
  await advance(page, FUSE_SECS + 1)
  await page.keyboard.up('KeyS')
  // Long enough for any second fuse.
  await advance(page, FUSE_SECS + 2)
  return readSave(page)
}

test('E-11 a lit TNT explodes and leaves a crater', { tag: ['@catalog:t1/E-11'] }, async ({ page }, info) => {
  const tnt: Cell = [8, GROUND, -16]
  const floor = range('stone')
  const world = await lightAndLeave(page, floor, [tnt])
  expect(blockIn(world, tnt), 'the TNT is gone').toBe('air')
  // Blast power 4 digs one layer of stone under the TNT and beside it, and leaves what is eight away.
  for (const cell of [[8, GROUND - 1, -16], [9, GROUND - 1, -16], [8, GROUND - 1, -15]] as const) {
    expect(blockIn(world, cell), `the crater at ${cell.join(', ')}`).toBe('air')
  }
  for (const cell of [[8, GROUND - 1, -24], [8, GROUND - 1, -8], [0, GROUND - 1, -16]] as const) {
    expect(blockIn(world, cell), `the floor at ${cell.join(', ')}`).toBe('stone')
  }
  await showSaved(page, world, floor, { from: { x: 8.5, y: GROUND, z: -8.5 }, pitch: -0.5 })
  await expectPicture(page, info, 'e-11-crater')
})

test('E-11 one TNT sets off the next', { tag: ['@catalog:t1/E-11'] }, async ({ page }) => {
  const world = await lightAndLeave(page, range('dirt'), [[8, GROUND, -16], [8, GROUND, -19]])
  expect(blockIn(world, [8, GROUND, -19]), 'the second TNT is gone').toBe('air')
  // Four blocks from the first and one from the second: only the second blast digs here.
  expect(blockIn(world, [8, GROUND - 1, -20]), 'the crater of the second TNT').toBe('air')
})

test('E-12 fire is lit, spreads to what burns, and goes out', { tag: ['@catalog:t1/E-12'] }, async ({ page }) => {
  // Planks on three sides of the lit cell, and more behind them that the first flame does not touch.
  const planks = box([7, 9], [GROUND, GROUND + 1], [4, 6], 'oak_planks').filter(([x, , z]) => x !== 8 || z !== 6)
  await open(page, { blocks: [...FLOOR, ...planks], slots: [{ item: 'flint_and_steel' }], pitch: pitchTo(2) })
  await rightClick(page)
  await advance(page, 20)
  const burnt = await readSave(page)
  const touched = planks.filter(([x, y, z]) => y === GROUND && Math.abs(x - 8) + Math.abs(z - 6) === 1)
  const gone = planks.filter(([x, y, z]) => blockIn(burnt, [x, y, z]) !== 'oak_planks')
  expect(gone.length, `${String(gone.length)} of ${String(planks.length)} planks burnt`).toBeGreaterThan(touched.length)

  await advance(page, 60)
  const after = await readSave(page)
  const flames = box([5, 11], [GROUND, GROUND + 3], [2, 8], 'fire').filter(([x, y, z]) => blockIn(after, [x, y, z]) === 'fire')
  expect(flames, 'the flames left a minute later').toEqual([])

  // Alone on stone a flame can be gone before the next save, so the game's own record of the lit cell shows it.
  const alone: Cell = [8, GROUND, 6]
  await open(page, { blocks: FLOOR, slots: [{ item: 'flint_and_steel' }], pitch: pitchTo(2) })
  const { itemUse } = await rightClick(page)
  expect(itemUse?.ignitedBlock, 'the fire on bare stone is lit').toBe(Option.getOrThrow(blockIdOf('fire')))
  expect(itemUse?.outcome?.outcome?.position, 'the lit cell').toMatchObject(at(alone))
  await advance(page, 60)
  expect(blockIn(await readSave(page), alone), 'the fire on bare stone a minute later').toBe('air')
})

test('E-13 a door opens and closes by right click', { tag: ['@catalog:t1/E-13'] }, async ({ page }) => {
  const door = (half: 'lower' | 'upper'): BlockStateValues => ({ facing: 'north', half, hinge: 'left', open: false, powered: false })
  await open(page, { blocks: [...FLOOR, [8, GROUND, 6, 'door', door('lower')], [8, GROUND + 1, 6, 'door', door('upper')]] })
  for (const isOpen of [true, false]) {
    await rightClick(page)
    const world = await readSave(page)
    for (const y of [GROUND, GROUND + 1]) {
      expect(world.blockAt('overworld', at([8, y, 6])), `the door at ${String(y)}`).toMatchObject({ block: 'door', state: { open: isOpen } })
    }
    await ensurePointerLock(page)
  }
})

test('E-13 a chest and a crafting table open by right click', { tag: ['@catalog:t1/E-13'] }, async ({ page }) => {
  for (const [block, screen] of [['chest', 'chest-storage'], ['crafting_table', 'crafting-table']] as const) {
    await open(page, { blocks: [...FLOOR, [...AHEAD, block]] })
    await expect(page.locator('body')).toHaveAttribute('data-inventory-open', 'false')
    await rightClick(page)
    await expect(page.locator('body'), `${block} opens a screen`).toHaveAttribute('data-inventory-open', 'true')
    await expect(page.locator(`[data-mx-ui="${screen}"]`), `${block} shows its own screen`).toBeVisible()
  }
})

test('E-14 bedrock does not break', { tag: ['@catalog:t1/E-14'] }, async ({ page }) => {
  await open(page, { blocks: [...FLOOR, [...AHEAD, 'stone'], [AHEAD[0], AHEAD[1], AHEAD[2] - 1, 'bedrock']], slots: [{ item: 'diamond_pickaxe' }] })
  expect(await mine(page, 10), 'the stone in front of it breaks').toBe(true)
  expect(await mine(page, 30), 'the bedrock does not').toBe(false)
  expect(blockIn(await readSave(page), [AHEAD[0], AHEAD[1], AHEAD[2] - 1])).toBe('bedrock')
})

test('E-15 a block is in reach at 4.4 blocks and out of reach at 4.6', { tag: ['@catalog:t1/E-15'] }, async ({ page }) => {
  // A survival player reaches 4.5 blocks.
  const target: Cell = [8, GROUND + 1, 3]
  for (const [distance, reached] of [[4.4, true], [4.6, false]] as const) {
    await open(page, { blocks: [...FLOOR, [...target, 'stone']], slots: [{ item: 'diamond_pickaxe' }], from: { x: 8.5, y: GROUND, z: 4 + distance } })
    expect(await mine(page, 5), `a stone ${String(distance)} blocks away breaks`).toBe(reached)
    expect(blockIn(await readSave(page), target)).toBe(reached ? 'air' : 'stone')
  }
})
