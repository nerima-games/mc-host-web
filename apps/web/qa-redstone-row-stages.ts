import type { BlockType } from '@nerima-games/mc-kernel'
import type { ChunkStoreApi } from '@nerima-games/mc-worldgen'

type Cell = readonly [x: number, y: number, z: number]
type Facing = 'north' | 'south' | 'west' | 'east'
type StageBlock = readonly [cell: Cell, type: BlockType, state?: Parameters<ChunkStoreApi['setBlock']>[2]]

export type RedstoneRowStage = {
  readonly blocks: ReadonlyArray<StageBlock>
  /** Cells the snapshot reports, by the name a test reads them under. */
  readonly watch: Readonly<Record<string, Cell>>
  readonly levers?: ReadonlyArray<Cell>
  readonly containers?: Readonly<Record<string, { readonly cell: Cell; readonly kind: 'chest' | 'hopper' | 'dispenser' }>>
}

// The stages stand in open air, so no terrain can power, block or feed a part.
const Y = 122
/** The cell the player looks at from the stage pose. */
const FRONT: Cell = [8, Y, 9]
export const REDSTONE_ROW_FLOOR: Cell = [8, Y - 2, 10]
export const REDSTONE_ROW_POSE: {
  readonly feetPosition: { readonly x: number; readonly y: number; readonly z: number }
  readonly yawRadians: number
  readonly pitchRadians: number
} = { feetPosition: { x: 8.5, y: Y - 1, z: 10.5 }, yawRadians: 0, pitchRadians: 0 }

const STEP: Readonly<Record<Facing, readonly [number, number]>> = { north: [0, -1], south: [0, 1], west: [-1, 0], east: [1, 0] }
const REPEATER = { powered: false, delay: 1, locked: false } as const
const comparator = (facing: Facing) => ({ facing, powered: false, mode: 'compare' }) as const

const pistonStage = (type: 'piston' | 'sticky_piston', stones: number): RedstoneRowStage => ({
  blocks: [
    [[8, Y, 7], 'lever'],
    [[9, Y, 7], 'redstone_lamp'],
    [[8, Y, 6], type, { facing: 'north', extended: false }],
    ...Array.from({ length: stones }, (_, index): StageBlock => [[8, Y, 5 - index], 'stone']),
  ],
  levers: [[8, Y, 7]],
  watch: { lamp: [9, Y, 7], head: [8, Y, 5], first: [8, Y, 4], last: [8, Y, 6 - stones], beyond: [8, Y, 5 - stones] },
})

const OBSERVER_CENTRES: Readonly<Record<Facing, Cell>> = { north: [2, Y, 2], south: [12, Y, 2], west: [2, Y, -6], east: [12, Y, -6] }
const observerCells = (facing: Facing) => {
  const [x, y, z] = OBSERVER_CENTRES[facing]
  const [dx, dz] = STEP[facing]
  return { observer: [x, y, z], watched: [x + dx, y, z + dz], output: [x - dx, y, z - dz] } as const
}
const FACINGS = ['north', 'south', 'west', 'east'] as const

/** QA input is a number, so a stage is named by its place in this list. */
export const REDSTONE_ROW_STAGE_NAMES = [
  'repeater',
  'comparatorEqual',
  'comparatorWeakRear',
  'comparatorContainer',
  'pistonTwelve',
  'pistonThirteen',
  'stickyPiston',
  'observer',
  'hopper',
  'dispenser',
] as const
export type RedstoneRowStageName = (typeof REDSTONE_ROW_STAGE_NAMES)[number]

export const REDSTONE_ROW_STAGES: Readonly<Record<RedstoneRowStageName, RedstoneRowStage>> = {
  repeater: {
    blocks: [
      [[7, Y, 9], 'lever'],
      [[7, Y + 1, 9], 'redstone_lamp'],
      [FRONT, 'repeater', { ...REPEATER, facing: 'east' }],
      [[9, Y, 9], 'redstone_lamp'],
      [[8, Y, 8], 'repeater', { ...REPEATER, facing: 'south' }],
      [[8, Y, 7], 'lever'],
    ],
    levers: [[7, Y, 9], [8, Y, 7]],
    watch: { part: FRONT, input: [7, Y + 1, 9], output: [9, Y, 9] },
  },
  comparatorEqual: {
    blocks: [
      [[7, Y, 9], 'lever'],
      [FRONT, 'comparator', comparator('east')],
      [[9, Y, 9], 'redstone_lamp'],
      [[8, Y, 8], 'redstone_wire'],
      [[8, Y, 7], 'lever'],
    ],
    levers: [[7, Y, 9], [8, Y, 7]],
    watch: { part: FRONT, output: [9, Y, 9] },
  },
  comparatorWeakRear: {
    blocks: [
      [[5, Y, 9], 'lever'],
      [[6, Y, 9], 'redstone_wire'],
      [[7, Y, 9], 'redstone_wire'],
      [FRONT, 'comparator', comparator('east')],
      [[9, Y, 9], 'redstone_lamp'],
      [[8, Y, 8], 'redstone_wire'],
      [[8, Y, 7], 'lever'],
    ],
    levers: [[5, Y, 9], [8, Y, 7]],
    watch: { part: FRONT, output: [9, Y, 9] },
  },
  // `near` lights at any signal. `far` ends eight wires, so it needs a signal of 8.
  comparatorContainer: {
    blocks: [
      [[7, Y, 9], 'chest'],
      [[7, Y, 8], 'comparator', comparator('north')],
      [[7, Y, 7], 'redstone_lamp'],
      [FRONT, 'comparator', comparator('east')],
      ...Array.from({ length: 8 }, (_, index): StageBlock => [[9 + index, Y, 9], 'redstone_wire']),
      [[17, Y, 9], 'redstone_lamp'],
    ],
    containers: { chest: { cell: [7, Y, 9], kind: 'chest' } },
    watch: { near: [7, Y, 7], far: [17, Y, 9] },
  },
  pistonTwelve: pistonStage('piston', 12),
  pistonThirteen: pistonStage('piston', 13),
  stickyPiston: pistonStage('sticky_piston', 1),
  observer: {
    blocks: FACINGS.flatMap((facing): ReadonlyArray<StageBlock> => {
      const { observer, watched, output } = observerCells(facing)
      return [[observer, 'observer', { facing, powered: false }], [watched, 'stone'], [output, 'powered_rail']]
    }),
    watch: Object.fromEntries(FACINGS.flatMap((facing) => {
      const { watched, output } = observerCells(facing)
      return [[`${facing}Watched`, watched], [`${facing}Output`, output]]
    })),
  },
  hopper: {
    blocks: [
      [[8, Y + 1, 6], 'chest'],
      [[8, Y, 6], 'hopper', { facing: 'east', enabled: true }],
      [[9, Y, 6], 'chest'],
      [[8, Y, 7], 'lever'],
    ],
    levers: [[8, Y, 7]],
    containers: {
      source: { cell: [8, Y + 1, 6], kind: 'chest' },
      hopper: { cell: [8, Y, 6], kind: 'hopper' },
      side: { cell: [9, Y, 6], kind: 'chest' },
    },
    watch: {},
  },
  dispenser: {
    blocks: [
      [[8, Y, 7], 'lever'],
      [[8, Y, 6], 'dispenser', { facing: 'north', triggered: false }],
    ],
    levers: [[8, Y, 7]],
    containers: { dispenser: { cell: [8, Y, 6], kind: 'dispenser' } },
    watch: {},
  },
}
