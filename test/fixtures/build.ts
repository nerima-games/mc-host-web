import { emptySessionFields } from './u9-session'
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { Effect, Layer, Option, Result } from 'effect'
import {
  SaveKey,
  StoragePort,
  type SaveEnvelope,
  type StorageService,
} from '@nerima-games/mc-save'
import {
  INVENTORY_SLOT_COUNT,
  emptyBrewingState,
  emptyFurnaceState,
  itemStack,
  storageFromInventory,
  type FurnaceState,
  HungerPoints,
} from '@nerima-games/mc-sim'
import {
  BlockAxis,
  BlockId,
  ChunkAxis,
  blockIdOf,
  chunkCoord,
  defaultBlockState,
  encodeBlockState,
  type BlockType,
  type ItemStack,
} from '@nerima-games/mc-kernel'
import {
  NoiseSeed,
  blockIndex,
  END_PORTAL_FRAME_OFFSETS,
  generatedChunkSource,
  surfaceHeightAt,
  type ChunkWithBlockStates,
} from '@nerima-games/mc-worldgen'
import {
  SPAWN_PLAYER_VITALS,
  emptyStatusEffectState,
  endCrystalsForSeed,
  initialBehaviourOfKind,
  initialEnderDragonEncounter,
  maxHealthOfKind,
} from '@nerima-games/mx-gameplay'

import {
  EMPTY_END_STATE,
  EMPTY_ENTITY_ROSTERS,
  EMPTY_VILLAGER_STATE,
  SESSION_FORMAT_VERSION,
  saveSession,
  type DimensionChunk,
  type PersistedEntity,
  type SessionState,
} from '../../apps/web/session-persistence'

/** `WORLD_SEED` in `apps/web/main.ts`: the seed every new world starts from. */
const WORLD_SEED = 20260728
/**
 * Chunk (7, -1), the one chunk within 10 chunks of the origin whose surface is dry, at least
 * 66 high and within 1 block of flat. Seed 20260728 puts the origin itself in open sea.
 * Every scene except F01 is built in this chunk, in coordinates local to its corner.
 */
const STAGE_X = 7 * 16
const STAGE_Z = -1 * 16
const STAGE_MIN_FLOOR_Y = 66
const REVISION = 'fixture-r1'
const WORLD_HEIGHT = 256

export type FixtureId = 'F01' | 'F02' | 'F03' | 'F12' | 'F15' | 'F16' | 'J01' | 'J04' | 'J05' | 'J06' | 'J07' | 'J08' | 'J09' | 'J10' | 'J11' | 'J12' | 'J13' | 'J14' | 'J15' | 'J16'

/** One IndexedDB record of the `saves` store, exactly as mc-save's adapter writes it. */
export type FixtureRecord = {
  readonly key: string
  readonly seq: number
  readonly envelope: SaveEnvelope
}

export type FixtureFile = {
  readonly id: FixtureId
  readonly sessionId: string
  readonly records: ReadonlyArray<FixtureRecord>
}

export type FixtureManifestEntry = {
  readonly file: string
  readonly sessionId: string
  readonly sha256: string
  readonly bytes: number
  readonly records: number
  /** Journeys and checks that start from this world (docs/ux/40 section 4). */
  readonly usedBy: ReadonlyArray<string>
  /** Mob kinds placed in the world, when the world is about mobs. */
  readonly mobKinds?: ReadonlyArray<string>
}

export type FixtureManifest = {
  readonly schemaVersion: 1
  readonly sessionFormatVersion: number
  readonly worldSeed: number
  readonly packages: Readonly<Record<string, string>>
  readonly fixtures: Readonly<Record<FixtureId, FixtureManifestEntry>>
  /** F12 target kinds (docs/ux/40 section 3.9) the host cannot spawn yet. */
  readonly f12UnsupportedKinds: ReadonlyArray<string>
}

type Cell = readonly [x: number, y: number, z: number]

type SceneDimension = 'overworld' | 'nether' | 'end'

type World = {
  /** Writes one block, in world coordinates, into the edited chunk set. */
  readonly set: (x: number, y: number, z: number, block: number) => void
  readonly fill: (from: Cell, to: Cell, block: number) => void
  readonly chunks: () => ReadonlyArray<DimensionChunk>
}

const required = <A>(value: Option.Option<A>, what: string): A => {
  if (Option.isNone(value)) throw new Error(`fixture build: unknown ${what}`)
  return value.value
}

const blockId = (name: BlockType): number => required(blockIdOf(name), `block ${name}`)

const stack = (item: string, count: number): ItemStack =>
  Result.getOrThrow(itemStack(item as never, count))

const floorDiv = (value: number, divisor: number): number => Math.floor(value / divisor)

const defaultStateCodes = new Map<number, number>()

/** The kernel's default encoded state for a block id, which is what generated terrain carries. */
export const defaultStateCode = (block: number): number => {
  const known = defaultStateCodes.get(block)
  if (known !== undefined) return known
  const id = BlockId(block)
  const code = Result.getOrThrow(Result.flatMap(defaultBlockState(id), (values) => encodeBlockState(id, values)))
  defaultStateCodes.set(block, code)
  return code
}

const generatedChunk = (cx: number, cz: number): ChunkWithBlockStates => {
  const generated = Effect.runSync(
    generatedChunkSource(NoiseSeed(WORLD_SEED))(chunkCoord(ChunkAxis(cx), ChunkAxis(cz))),
  )
  const blocks = Uint16Array.from(generated.blocks)
  return { ...generated, blocks, blockStates: Uint32Array.from(blocks, defaultStateCode) }
}

/** An End chunk with nothing in it: the End sections build their own footing. */
const emptyChunk = (cx: number, cz: number): ChunkWithBlockStates => {
  const chunk = generatedChunk(cx, cz)
  chunk.blocks.fill(blockId('air'))
  chunk.blockStates.fill(defaultStateCode(blockId('air')))
  return chunk
}

export const makeWorld = (originX: number, originZ: number, dimension: SceneDimension = 'overworld'): World => {
  const edited = new Map<string, ChunkWithBlockStates>()
  const chunkAt = (cx: number, cz: number): ChunkWithBlockStates => {
    const key = `${String(cx)},${String(cz)}`
    const known = edited.get(key)
    if (known !== undefined) return known
    const created = dimension === 'end' ? emptyChunk(cx, cz) : generatedChunk(cx, cz)
    edited.set(key, created)
    return created
  }
  const set = (localX: number, y: number, localZ: number, block: number): void => {
    const x = localX + originX
    const z = localZ + originZ
    if (y < 0 || y >= WORLD_HEIGHT) throw new Error(`fixture build: y ${String(y)} is outside the world`)
    const chunk = chunkAt(floorDiv(x, 16), floorDiv(z, 16))
    const index = blockIndex(x - floorDiv(x, 16) * 16, y, z - floorDiv(z, 16) * 16)
    chunk.blocks[index] = block
    chunk.blockStates[index] = defaultStateCode(block)
  }
  return {
    set,
    fill: (from, to, block) => {
      for (let x = from[0]; x <= to[0]; x += 1) {
        for (let y = from[1]; y <= to[1]; y += 1) {
          for (let z = from[2]; z <= to[2]; z += 1) set(x, y, z, block)
        }
      }
    },
    // Sorted so the record order, and with it the sequence numbers, never depends on edit order.
    chunks: () => [...edited.values()]
      .sort((left, right) => left.coord.cx - right.coord.cx || left.coord.cz - right.coord.cz)
      .map((chunk) => ({ dimension, chunk })),
  }
}

const padFloorY = (): number => {
  const floorY = surfaceHeightAt(NoiseSeed(WORLD_SEED), BlockAxis(STAGE_X + 8), BlockAxis(STAGE_Z + 8))
  if (floorY < STAGE_MIN_FLOOR_Y) throw new Error(`fixture build: the stage is at y ${String(floorY)}, below ${String(STAGE_MIN_FLOOR_Y)}`)
  return floorY
}

/**
 * A flat, open 16 x 16 pad in chunk (0, 0): grass floor at the surface height of the
 * spawn area, dirt below it, air above it. Every scene stands on it.
 */
const levelPad = (world: World): number => {
  const floorY = padFloorY()
  world.fill([0, floorY - 3, 0], [15, floorY - 1, 15], blockId('dirt'))
  world.fill([0, floorY, 0], [15, floorY, 15], blockId('grass_block'))
  world.fill([0, floorY + 1, 0], [15, floorY + 12, 15], blockId('air'))
  return floorY
}

const slots = (items: ReadonlyArray<ItemStack>): ReturnType<typeof storageFromInventory> =>
  storageFromInventory({
    slots: Array.from({ length: INVENTORY_SLOT_COUNT }, (_, index) => items[index]),
  })

type Origin = { readonly x: number; readonly z: number }

type SceneEntity = {
  readonly kind: string
  readonly x: number
  readonly z: number
  readonly persistent?: boolean
}

const entityRoster = (
  floorY: number,
  origin: Origin,
  dimension: SceneDimension,
  scene: ReadonlyArray<SceneEntity>,
): SessionState['entities'] => {
  if (scene.length === 0) return EMPTY_ENTITY_ROSTERS
  const entities = scene.map((entity, serial): PersistedEntity => {
    const behaviour = initialBehaviourOfKind(entity.kind as never) as Record<string, unknown> | undefined
    if (behaviour === undefined) throw new Error(`fixture build: host cannot spawn ${entity.kind}`)
    return {
      id: `e:${String(serial)}`,
      kind: entity.kind,
      feetPosition: { x: entity.x + origin.x, y: floorY + 1, z: entity.z + origin.z },
      healthPoints: maxHealthOfKind(entity.kind as never),
      behaviour: entity.persistent === true ? { ...behaviour, persistent: true } : behaviour,
    }
  })
  return {
    ...EMPTY_ENTITY_ROSTERS,
    [dimension]: { entities, nextSerial: entities.length },
  }
}

type Scene = {
  readonly sessionName: string
  /** `height` is how far above the floor the player stands. */
  readonly player: { readonly x: number; readonly z: number; readonly yawRadians: number; readonly height?: number }
  /** A bed the player has already slept in, so it is where they respawn. */
  readonly bed?: { readonly x: number; readonly z: number }
  readonly items: ReadonlyArray<ItemStack>
  readonly entities: ReadonlyArray<SceneEntity>
  readonly furnaces: ReadonlyArray<{ readonly x: number; readonly z: number; readonly state: FurnaceState }>
  readonly ticks: number
  readonly hungerPoints?: number
  readonly villagers: boolean
  /** Whether the scene stands on the levelled pad; otherwise it is the world as generated. */
  readonly pad: boolean
  /** The dimension the player and the placed mobs start in; the overworld when omitted. */
  readonly dimension?: SceneDimension
  /** Blocks the scene's floor is raised above the ground; 0 when omitted. */
  readonly lift?: number
  /** The floor height of a scene built away from the surface. */
  readonly floorY?: number
  readonly end?: SessionState['end']
  readonly build: (world: World, floorY: number) => void
}

const originOf = (scene: Scene): Origin => scene.pad ? { x: STAGE_X, z: STAGE_Z } : { x: 0, z: 0 }

const stateOf = (scene: Scene, floorY: number): SessionState => {
  const origin = originOf(scene)
  return {
    ...emptySessionFields,
    seed: WORLD_SEED,
    dimension: scene.dimension ?? 'overworld',
    player: {
      feetPosition: { x: scene.player.x + origin.x, y: floorY + 1 + (scene.player.height ?? 0), z: scene.player.z + origin.z },
      yawRadians: scene.player.yawRadians,
      pitchRadians: 0,
    },
    storage: slots(scene.items),
    containerStorage: { version: 3, containers: [] },
    vitals: scene.hungerPoints === undefined
      ? SPAWN_PLAYER_VITALS
      : { ...SPAWN_PLAYER_VITALS, hungerPoints: HungerPoints(scene.hungerPoints) },
    time: { ticks: scene.ticks, dayLengthTicks: 24_000 },
    weather: { weather: 'clear', remainingSecs: 600 },
    redstone: { levers: [], outputs: [] },
    furnaces: scene.furnaces.map(({ x, z, state }) => ({
      dimension: 'overworld' as const,
      position: { x: x + origin.x, y: floorY + 1, z: z + origin.z },
      state,
    })),
    portals: [],
    crops: { crops: [] } as unknown as SessionState['crops'],
    entities: entityRoster(floorY, origin, scene.dimension ?? 'overworld', scene.entities),
    villagers: scene.villagers
      ? {
        ...EMPTY_VILLAGER_STATE,
        residents: [{
          id: 'v:0',
          profession: 'farmer',
          dimension: 'overworld',
          feetPosition: { x: 4.5 + origin.x, y: floorY + 1, z: 11.5 + origin.z },
        }],
      }
      : EMPTY_VILLAGER_STATE,
    brewing: Result.getOrThrow(emptyBrewingState()),
    statusEffects: emptyStatusEffectState(),
    end: scene.end ?? EMPTY_END_STATE,
    ...(scene.bed === undefined ? {} : {
      workstations: {
        enchantmentSeed: 0,
        customNames: {},
        enchantedItems: {},
        respawn: { dimension: 'overworld' as const, position: { x: scene.bed.x + origin.x, y: floorY + 2, z: scene.bed.z + origin.z } },
      },
    }),
  }
}

const wall = (world: World, floorY: number, from: readonly [number, number], to: readonly [number, number], height: number, block: number): void => {
  // A rectangular ring: the four sides of the rectangle, `height` blocks tall.
  const [x0, z0] = from
  const [x1, z1] = to
  world.fill([x0, floorY + 1, z0], [x1, floorY + height, z0], block)
  world.fill([x0, floorY + 1, z1], [x1, floorY + height, z1], block)
  world.fill([x0, floorY + 1, z0], [x0, floorY + height, z1], block)
  world.fill([x1, floorY + 1, z0], [x1, floorY + height, z1], block)
}

const MOB_EXHIBIT_KINDS = [
  'zombie', 'skeleton', 'creeper', 'spider', 'enderman', 'zombified_piglin', 'blaze', 'endermite',
  'cow', 'pig', 'sheep', 'chicken',
] as const

/** docs/ux/40 section 3.9: the 20 kinds the exhibit is meant to show. */
const MOB_EXHIBIT_TARGET_KINDS = [
  'zombie', 'skeleton', 'creeper', 'spider', 'enderman', 'witch', 'drowned', 'zombie_villager',
  'blaze', 'ghast', 'shulker', 'ender_dragon',
  'villager', 'cow', 'pig', 'sheep', 'chicken', 'bat', 'squid', 'bee',
] as const

const F12_PLACED_KINDS: ReadonlyArray<string> = [...MOB_EXHIBIT_KINDS, 'villager']

/** High enough that the fall deals more than a full health bar. */
const CLIFF_HEIGHT = 30
/** mc-sim counts tick 0 as midnight; this is well after dawn. */
const MORNING_TICKS = 7_200

/** The centre of the stronghold portal nearest the origin for `WORLD_SEED`; its frames stand at y 6. */
const STRONGHOLD = { x: 126, y: 6, z: 199 } as const

/** A lit-free hall around the portal: a stone floor under `from`..`to`, and air above it. */
const hall = (world: World, floorY: number, from: readonly [number, number], to: readonly [number, number]): void => {
  world.fill([from[0], floorY, from[1]], [to[0], floorY, to[1]], blockId('stone'))
  world.fill([from[0], floorY + 1, from[1]], [to[0], floorY + 6, to[1]], blockId('air'))
}

const emptyPortalFrames = (world: World): void => {
  for (const { dx, dz } of END_PORTAL_FRAME_OFFSETS) {
    world.set(STRONGHOLD.x + dx, STRONGHOLD.y, STRONGHOLD.z + dz, blockId('end_portal_frame'))
  }
}

const endPlatform = (world: World, floorY: number): void => {
  world.fill([-8, floorY, -8], [8, floorY, 8], blockId('obsidian'))
}

const SCENES: Readonly<Record<FixtureId, Scene>> = {
  F01: {
    sessionName: 'F01 First Steps',
    player: { x: 0.5, z: 0.5, yawRadians: 0 },
    items: [],
    entities: [],
    furnaces: [],
    ticks: MORNING_TICKS,
    villagers: false,
    pad: false,
    build: () => undefined,
  },
  F02: {
    sessionName: 'F02 Animal Farm',
    player: { x: 8.5, z: 8.5, yawRadians: 0 },
    items: [stack('wheat', 16), stack('wheat_seeds', 16), stack('shears', 1)],
    entities: [
      { kind: 'cow', x: 5.5, z: 5.5 },
      { kind: 'cow', x: 10.5, z: 5.5 },
      { kind: 'pig', x: 5.5, z: 10.5 },
      { kind: 'pig', x: 10.5, z: 10.5 },
      { kind: 'sheep', x: 6.5, z: 8.5 },
      { kind: 'sheep', x: 10.5, z: 8.5 },
      { kind: 'chicken', x: 7.5, z: 5.5 },
      { kind: 'chicken', x: 7.5, z: 11.5 },
    ],
    furnaces: [],
    ticks: MORNING_TICKS,
    villagers: false,
    pad: true,
    build: (world, floorY) => {
      // Oak planks stand in for fences: the block registry has no fence.
      wall(world, floorY, [2, 2], [13, 13], 2, blockId('oak_planks'))
    },
  },
  F03: {
    sessionName: 'F03 At The Furnace',
    // Yaw 0 looks toward -z (mc-physics movement: forward = (-sin yaw, -cos yaw)); the furnace is at +z.
    player: { x: 8.5, z: 6.5, yawRadians: Math.PI },
    items: [stack('coal', 16), stack('oak_log', 16), stack('beef', 8)],
    entities: [],
    furnaces: [{ x: 8, z: 9, state: Result.getOrThrow(emptyFurnaceState()) }],
    ticks: MORNING_TICKS,
    villagers: false,
    pad: true,
    build: (world, floorY) => {
      world.set(8, floorY + 1, 9, blockId('furnace'))
    },
  },
  F15: {
    sessionName: 'F15 Above The Bed',
    player: { x: 8.5, z: 8.5, yawRadians: 0, height: CLIFF_HEIGHT },
    bed: { x: 12.5, z: 5.5 },
    items: [stack('cobblestone', 64)],
    entities: [],
    furnaces: [],
    ticks: MORNING_TICKS,
    villagers: false,
    pad: true,
    build: (world, floorY) => {
      world.fill([0, floorY + 13, 0], [15, floorY + CLIFF_HEIGHT + 3, 15], blockId('air'))
      world.fill([8, floorY + 1, 8], [8, floorY + CLIFF_HEIGHT, 8], blockId('cobblestone'))
      world.set(12, floorY + 1, 5, blockId('bed'))
    },
  },
  F16: {
    sessionName: 'F16 Cow By The Furnace',
    player: { x: 8.5, z: 6.5, yawRadians: Math.PI },
    items: [stack('coal', 16), stack('oak_log', 16)],
    entities: [{ kind: 'cow', x: 8.5, z: 3.5, persistent: true }],
    furnaces: [{ x: 8, z: 9, state: Result.getOrThrow(emptyFurnaceState()) }],
    ticks: MORNING_TICKS,
    hungerPoints: 14,
    villagers: false,
    pad: true,
    build: (world, floorY) => {
      world.set(8, floorY + 1, 9, blockId('furnace'))
    },
  },
  F12: {
    sessionName: 'F12 Mob Exhibit',
    player: { x: 8.5, z: 2.5, yawRadians: Math.PI },
    items: [],
    entities: MOB_EXHIBIT_KINDS.map((kind, index): SceneEntity => ({
      kind,
      x: 4.5 + (index % 4) * 2.5,
      z: 8.5 + Math.floor(index / 4) * 2.5,
      persistent: true,
    })),
    furnaces: [],
    // Midnight, so daylight never burns the hostile kinds.
    ticks: 18_000,
    villagers: true,
    pad: true,
    build: (world, floorY) => {
      wall(world, floorY, [2, 6], [13, 14], 3, blockId('glass'))
      world.fill([2, floorY + 4, 6], [13, floorY + 4, 14], blockId('cobblestone'))
    },
  },
  // J01, J04 and J05 are journey section starts: the autopilot only sees five blocks, so
  // everything a section needs stands within that distance of the player.
  J01: {
    sessionName: 'J01 Beside A Tree',
    player: { x: 8.5, z: 8.5, yawRadians: 0 },
    items: [],
    entities: [],
    furnaces: [],
    ticks: MORNING_TICKS,
    villagers: false,
    pad: true,
    build: (world, floorY) => {
      world.fill([8, floorY + 1, 6], [9, floorY + 3, 6], blockId('oak_log'))
    },
  },
  J04: {
    sessionName: 'J04 Stone And Table',
    player: { x: 8.5, z: 8.5, yawRadians: 0 },
    items: [stack('wooden_pickaxe', 1), stack('oak_log', 2)],
    entities: [],
    furnaces: [],
    ticks: MORNING_TICKS,
    villagers: false,
    pad: true,
    build: (world, floorY) => {
      world.set(10, floorY + 1, 8, blockId('crafting_table'))
      world.fill([7, floorY + 1, 6], [9, floorY + 2, 6], blockId('stone'))
    },
  },
  J05: {
    sessionName: 'J05 Cow And Furnace',
    player: { x: 8.5, z: 8.5, yawRadians: 0 },
    items: [stack('coal', 4)],
    entities: [{ kind: 'cow', x: 8.5, z: 6.5, persistent: true }],
    furnaces: [{ x: 10, z: 8, state: Result.getOrThrow(emptyFurnaceState()) }],
    ticks: MORNING_TICKS,
    hungerPoints: 14,
    villagers: false,
    pad: true,
    build: (world, floorY) => {
      wall(world, floorY, [5, 4], [11, 10], 2, blockId('oak_planks'))
      world.set(10, floorY + 1, 8, blockId('furnace'))
    },
  },
  J06: {
    sessionName: 'J06 Sheep And Coal',
    player: { x: 8.5, z: 8.5, yawRadians: 0 },
    items: [stack('wooden_pickaxe', 1), stack('stone_sword', 1), stack('oak_log', 2)],
    entities: [
      { kind: 'sheep', x: 6.5, z: 6.5, persistent: true },
      { kind: 'sheep', x: 8.5, z: 6.5, persistent: true },
      { kind: 'sheep', x: 10.5, z: 6.5, persistent: true },
    ],
    furnaces: [],
    ticks: MORNING_TICKS,
    villagers: false,
    pad: true,
    build: (world, floorY) => {
      wall(world, floorY, [5, 4], [11, 11], 2, blockId('oak_planks'))
      world.set(10, floorY + 1, 8, blockId('crafting_table'))
      world.set(6, floorY + 1, 8, blockId('coal_ore'))
    },
  },
  J07: {
    sessionName: 'J07 Wool Before Night',
    player: { x: 8.5, z: 8.5, yawRadians: 0 },
    items: [stack('torch', 4), stack('wool', 3), stack('oak_planks', 3)],
    entities: [],
    furnaces: [],
    // Twenty seconds before night (0.75 of the 24000-tick day), so the section waits and then sleeps.
    ticks: 17_600,
    villagers: false,
    pad: true,
    build: (world, floorY) => {
      world.set(10, floorY + 1, 8, blockId('crafting_table'))
    },
  },
  J08: {
    sessionName: 'J08 Iron Vein',
    player: { x: 8.5, z: 8.5, yawRadians: 0 },
    items: [stack('stone_pickaxe', 1), stack('coal', 2), stack('oak_log', 2)],
    entities: [],
    furnaces: [{ x: 10, z: 8, state: Result.getOrThrow(emptyFurnaceState()) }],
    ticks: MORNING_TICKS,
    villagers: false,
    pad: true,
    build: (world, floorY) => {
      world.fill([7, floorY + 1, 6], [9, floorY + 1, 6], blockId('iron_ore'))
      world.set(10, floorY + 1, 8, blockId('furnace'))
      world.set(6, floorY + 1, 8, blockId('crafting_table'))
    },
  },
  J09: {
    sessionName: 'J09 Diamonds By The Lava',
    player: { x: 8.5, z: 8.5, yawRadians: 0 },
    items: [stack('iron_pickaxe', 1), stack('iron_ingot', 3), stack('oak_log', 2)],
    entities: [],
    furnaces: [],
    ticks: MORNING_TICKS,
    villagers: false,
    pad: true,
    build: (world, floorY) => {
      world.fill([7, floorY + 1, 5], [9, floorY + 1, 5], blockId('diamond_ore'))
      world.set(10, floorY + 1, 8, blockId('crafting_table'))
      // Compact, so what is left stays within sight from wherever the obsidian was last picked up.
      world.fill([7, floorY + 1, 11], [10, floorY + 1, 13], blockId('lava'))
      // Clear of the lava: a click at this water from the ore vein must not cross a lava cell first.
      world.set(6, floorY + 1, 9, blockId('water'))
    },
  },
  J10: {
    sessionName: 'J10 Obsidian And Flint',
    player: { x: 8.5, z: 8.5, yawRadians: 0 },
    items: [stack('obsidian', 10), stack('iron_ingot', 1), stack('flint', 1), stack('diamond_pickaxe', 1)],
    entities: [],
    furnaces: [],
    ticks: 1000,
    villagers: false,
    pad: true,
    // The top of a portal frame has nothing under it, so it is placed against this wall.
    build: (world, floorY) => {
      world.fill([7, floorY + 1, 5], [10, floorY + 4, 5], blockId('cobblestone'))
    },
  },
  J11: {
    sessionName: 'J11 Blazes In A Fortress Room',
    player: { x: 8.5, z: 8.5, yawRadians: 0 },
    items: [stack('iron_sword', 1)],
    // Closed in, because a blaze backs away to eight blocks and the autopilot only sees five.
    entities: [
      { kind: 'blaze', x: 6.5, z: 6.5, persistent: true },
      { kind: 'blaze', x: 7.5, z: 6.5, persistent: true },
      { kind: 'blaze', x: 9.5, z: 6.5, persistent: true },
      { kind: 'blaze', x: 10.5, z: 6.5, persistent: true },
      { kind: 'blaze', x: 6.5, z: 10.5, persistent: true },
      { kind: 'blaze', x: 7.5, z: 10.5, persistent: true },
      { kind: 'blaze', x: 9.5, z: 10.5, persistent: true },
      { kind: 'blaze', x: 10.5, z: 10.5, persistent: true },
    ],
    furnaces: [],
    ticks: 1000,
    villagers: false,
    pad: true,
    dimension: 'nether',
    build: (world, floorY) => {
      world.fill([0, floorY, 0], [15, floorY, 15], blockId('netherrack'))
      wall(world, floorY, [5, 5], [11, 11], 3, blockId('nether_brick'))
      world.fill([5, floorY + 4, 5], [11, floorY + 4, 11], blockId('nether_brick'))
    },
  },
  J12: {
    sessionName: 'J12 Endermen In A Room',
    player: { x: 8.5, z: 8.5, yawRadians: 0 },
    items: [stack('iron_sword', 1), stack('ender_pearl', 12)],
    entities: [
      { kind: 'enderman', x: 6.5, z: 6.5, persistent: true },
      { kind: 'enderman', x: 8.5, z: 6.5, persistent: true },
      { kind: 'enderman', x: 10.5, z: 6.5, persistent: true },
      { kind: 'enderman', x: 6.5, z: 10.5, persistent: true },
      { kind: 'enderman', x: 8.5, z: 10.5, persistent: true },
      { kind: 'enderman', x: 10.5, z: 10.5, persistent: true },
      { kind: 'enderman', x: 6.5, z: 8.5, persistent: true },
      { kind: 'enderman', x: 10.5, z: 8.5, persistent: true },
    ],
    furnaces: [],
    ticks: 1000,
    villagers: false,
    pad: true,
    // An enderman teleports 8 to 32 blocks onto a floor level with its own, so a room in the air keeps it in.
    lift: 24,
    build: (world, floorY) => {
      world.fill([5, floorY, 5], [11, floorY, 11], blockId('cobblestone'))
      wall(world, floorY, [5, 5], [11, 11], 3, blockId('cobblestone'))
      world.fill([5, floorY + 4, 5], [11, floorY + 4, 11], blockId('cobblestone'))
    },
  },
  // J13 to J16 are built at their real places: the host resolves eye throws and frame
  // insertions against the stronghold nearest the player.
  J13: {
    sessionName: 'J13 Toward The Stronghold',
    player: { x: 126.5, z: 171.5, yawRadians: Math.PI },
    items: [stack('ender_pearl', 16), stack('blaze_powder', 16)],
    entities: [],
    furnaces: [],
    ticks: 1000,
    villagers: false,
    pad: false,
    floorY: STRONGHOLD.y - 1,
    build: (world, floorY) => {
      hall(world, floorY, [122, 167], [130, 203])
      emptyPortalFrames(world)
    },
  },
  J14: {
    sessionName: 'J14 At The Portal Frames',
    player: { x: 126.5, z: 195.5, yawRadians: Math.PI },
    items: [stack('eye_of_ender', 13)],
    entities: [],
    furnaces: [],
    ticks: 1000,
    villagers: false,
    pad: false,
    floorY: STRONGHOLD.y - 1,
    build: (world, floorY) => {
      hall(world, floorY, [120, 193], [132, 205])
      emptyPortalFrames(world)
    },
  },
  J15: {
    sessionName: 'J15 Under The Dragon',
    player: { x: 0.5, z: 0.5, yawRadians: 0 },
    items: [stack('diamond_sword', 1)],
    entities: [],
    furnaces: [],
    ticks: 1000,
    villagers: false,
    pad: false,
    dimension: 'end',
    floorY: 64,
    end: { ...EMPTY_END_STATE, destroyedCrystals: endCrystalsForSeed(NoiseSeed(WORLD_SEED)).map((crystal) => crystal.id) },
    build: endPlatform,
  },
  J16: {
    sessionName: 'J16 By The Exit Portal',
    player: { x: 0.5, z: 3.5, yawRadians: 0 },
    items: [],
    entities: [],
    furnaces: [],
    ticks: 1000,
    villagers: false,
    pad: false,
    dimension: 'end',
    floorY: 64,
    end: {
      ...EMPTY_END_STATE,
      dragon: { ...initialEnderDragonEncounter(), phase: 'dead', health: 0, rewardEmitted: true } as SessionState['end']['dragon'],
      exitPortalMaterialized: true,
      dragonEggRewarded: true,
    },
    build: (world, floorY) => {
      endPlatform(world, floorY)
      world.fill([-1, floorY, -1], [1, floorY, 1], blockId('end_portal'))
    },
  },
}

const USED_BY: Readonly<Record<FixtureId, ReadonlyArray<string>>> = {
  F01: ['UX#1', 'UX#2', 'UX#3', 'UX#4', 'UX#5', 'UX#6', 'UX#7'],
  F02: ['W3'],
  F03: ['C3'],
  F12: ['3.9', 'DoD-2'],
  F15: ['UX#9'],
  F16: ['UX#10'],
  J01: ['J1', 'J2', 'J3'],
  J04: ['J4'],
  J05: ['J5'],
  J06: ['J6'],
  J07: ['J7'],
  J08: ['J8'],
  J09: ['J9'],
  J10: ['J10'],
  J11: ['J11'],
  J12: ['J12'],
  J13: ['J13'],
  J14: ['J14'],
  J15: ['J15'],
  J16: ['J16'],
}

const sessionIdOf = (id: FixtureId): string => `fixture-${id.toLowerCase()}`

/**
 * Runs the host's own `saveSession` against an in-memory store and returns the records
 * it wrote, in insertion order (the `seq` the IndexedDB adapter would assign).
 */
const recordsOf = (input: Parameters<typeof saveSession>[0]): ReadonlyArray<FixtureRecord> => {
  const entries = new Map<string, SaveEnvelope>()
  const storage: StorageService = {
    get: (key) => Effect.succeed(Option.fromNullishOr(entries.get(key))),
    put: (key, envelope) => Effect.sync(() => { entries.set(key, envelope) }),
    remove: (key) => Effect.sync(() => { entries.delete(key) }),
    commitBatch: (mutations) => Effect.sync(() => {
      for (const mutation of mutations) {
        if (mutation._tag === 'Put') entries.set(mutation.key, mutation.envelope)
        else entries.delete(mutation.key)
      }
    }),
    readBatch: (keys) => Effect.sync(() => keys.map((key) => Option.fromNullishOr(entries.get(key)))),
    keys: Effect.sync(() => [...entries.keys()].map(SaveKey)),
  }
  Effect.runSync(saveSession(input).pipe(Effect.provide(Layer.succeed(StoragePort, storage))))
  return [...entries].map(([key, envelope], seq) => ({ key, seq, envelope }))
}

const buildFixture = (id: FixtureId): FixtureFile => {
  const scene = SCENES[id]
  const origin = originOf(scene)
  const world = makeWorld(origin.x, origin.z, scene.dimension ?? 'overworld')
  const groundY = scene.pad
    ? levelPad(world)
    : scene.floorY ?? surfaceHeightAt(NoiseSeed(WORLD_SEED), BlockAxis(Math.floor(scene.player.x)), BlockAxis(Math.floor(scene.player.z)))
  const floorY = groundY + (scene.lift ?? 0)
  scene.build(world, floorY)
  const sessionId = sessionIdOf(id)
  const state = stateOf(scene, floorY)
  const records = recordsOf({
    sessionId,
    revision: REVISION,
    metadata: { name: scene.sessionName, mode: 'survival', difficulty: 'normal' },
    state,
    chunks: world.chunks(),
  })
  return { id, sessionId, records }
}

/** Two-space JSON with a trailing newline: the bytes that are hashed and committed. */
const render = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`

const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex')

export const FIXTURE_IDS: ReadonlyArray<FixtureId> = ['F01', 'F02', 'F03', 'F12', 'F15', 'F16', 'J01', 'J04', 'J05', 'J06', 'J07', 'J08', 'J09', 'J10', 'J11', 'J12', 'J13', 'J14', 'J15', 'J16']

const hostPackages = (): Readonly<Record<string, string>> => {
  const manifest = JSON.parse(readFileSync(resolve(ROOT, 'package.json'), 'utf8')) as {
    readonly version: string
    readonly dependencies: Readonly<Record<string, string>>
  }
  return {
    '@nerima-games/mc-host-web': manifest.version,
    ...Object.fromEntries(Object.entries(manifest.dependencies).filter(([name]) => name.startsWith('@nerima-games/'))),
  }
}

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')

/** Every file `e2e/fixtures/` holds, by file name. Pure: the same host version yields the same text. */
export const buildFixtureFiles = (): Readonly<Record<string, string>> => {
  const files: Record<string, string> = {}
  const fixtures: Partial<Record<FixtureId, FixtureManifestEntry>> = {}
  for (const id of FIXTURE_IDS) {
    const fixture = buildFixture(id)
    const text = render(fixture)
    const file = `${id}.json`
    files[file] = text
    fixtures[id] = {
      file,
      sessionId: fixture.sessionId,
      sha256: sha256(text),
      bytes: Buffer.byteLength(text),
      records: fixture.records.length,
      usedBy: USED_BY[id],
      ...(id === 'F12' ? { mobKinds: F12_PLACED_KINDS } : {}),
    }
  }
  const manifest: FixtureManifest = {
    schemaVersion: 1,
    sessionFormatVersion: SESSION_FORMAT_VERSION,
    worldSeed: WORLD_SEED,
    packages: hostPackages(),
    fixtures: fixtures as Record<FixtureId, FixtureManifestEntry>,
    f12UnsupportedKinds: MOB_EXHIBIT_TARGET_KINDS.filter((kind) => !F12_PLACED_KINDS.includes(kind)),
  }
  files['manifest.json'] = render(manifest)
  return files
}

const main = (): void => {
  const outDir = resolve(process.argv[2] ?? resolve(ROOT, 'e2e', 'fixtures'))
  mkdirSync(outDir, { recursive: true })
  for (const [name, text] of Object.entries(buildFixtureFiles())) {
    writeFileSync(resolve(outDir, name), text)
  }
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main()
