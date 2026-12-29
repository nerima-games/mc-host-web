import { emptySessionFields } from './fixtures/u9-session'
import { describe, expect, it } from '@effect/vitest'
import { Effect, Option, Result } from 'effect'
import {
  blockIdOf,
  BrewingFuelCharges,
  EntityKind,
  position,
  PositionAxis,
} from '@nerima-games/mc-kernel'
import { emptyBrewingState, INVENTORY_SLOT_COUNT, itemStack, storageFromInventory } from '@nerima-games/mc-sim'
import { blockIndex, type ChunkSource, type ChunkWithBlockStates, type Dimension } from '@nerima-games/mc-worldgen'
import { emptyStatusEffectState, SPAWN_PLAYER_VITALS } from '@nerima-games/mx-gameplay'

import {
  EMPTY_END_STATE,
  EMPTY_ENTITY_ROSTERS,
  EMPTY_VILLAGER_STATE,
  type DimensionChunk,
  type SessionPosition,
  type SessionState,
} from '../apps/web/session-persistence'
import {
  protectedTerrainChunks,
  reconcileTerrainMigrationState,
} from '../apps/web/session-restoration'
import { savedTerrain } from './helpers/dimension-terrain'

const state: SessionState = {
  ...emptySessionFields,
  seed: 81,
  dimension: 'nether',
  player: { feetPosition: { x: 1.5, y: 70, z: 1.5 }, yawRadians: 0, pitchRadians: 0 },
  storage: storageFromInventory({ slots: Array.from({ length: INVENTORY_SLOT_COUNT }, () => undefined) }),
  containerStorage: { version: 3, containers: [] },
  vitals: SPAWN_PLAYER_VITALS,
  time: { ticks: 0, dayLengthTicks: 24_000 },
  weather: { weather: 'clear', remainingSecs: 1 },
  redstone: { levers: [], outputs: [] },
  furnaces: [],
  portals: [],
  crops: { crops: [] },
  entities: EMPTY_ENTITY_ROSTERS,
  villagers: EMPTY_VILLAGER_STATE,
  brewing: { stands: [] },
  statusEffects: emptyStatusEffectState(),
  end: EMPTY_END_STATE,
}

const at: SessionPosition = { x: -1, y: 64, z: -17 }

const entity = (kind: string) => ({
  id: `${kind}-1`,
  kind: EntityKind(kind),
  feetPosition: position(PositionAxis(1.5), PositionAxis(70), PositionAxis(1.5)),
  healthPoints: 1,
  behaviour: { _tag: 'Idle' },
})

/** All air, with one stone block to stand on at local (1, 63, 1) when `floor` is set. */
const air = (cx: number, cz: number, floor: boolean, template: ChunkWithBlockStates): ChunkWithBlockStates => {
  const blocks = new Uint16Array(template.blocks.length)
  if (floor) blocks[blockIndex(1, 63, 1)] = Option.getOrThrow(blockIdOf('stone'))
  return { ...template, coord: { ...template.coord, cx, cz } as ChunkWithBlockStates['coord'], blocks }
}

const sourcesOf = (source: ChunkSource): Record<Dimension, ChunkSource> =>
  ({ overworld: source, nether: source, end: source })

describe('chunks the terrain migration keeps', () => {
  const saved = (template: ChunkWithBlockStates): ReadonlyArray<DimensionChunk> =>
    [{ dimension: 'nether', chunk: air(7, 7, false, template) }]

  const located: ReadonlyArray<readonly [string, Partial<SessionState>, string]> = [
    ['a dropped item', { entities: { ...EMPTY_ENTITY_ROSTERS, nether: { entities: [entity('dropped_item')], nextSerial: 1 } } }, 'nether:0,0'],
    ['an experience orb', { entities: { ...EMPTY_ENTITY_ROSTERS, nether: { entities: [entity('experience_orb')], nextSerial: 1 } } }, 'nether:0,0'],
    ['a container', { containerStorage: { version: 3, containers: [{ id: 'nether:-1,64,-17', kind: 'chest', slots: [] }] } }, 'nether:-1,-2'],
    ['a furnace', { furnaces: [{ dimension: 'nether', position: at, state: undefined as never }] }, 'nether:-1,-2'],
    ['a brewing stand', { brewing: { stands: [{ dimension: 'nether', position: at, state: Result.getOrThrow(emptyBrewingState()) }] } }, 'nether:-1,-2'],
    ['a lever', { redstone: { levers: [{ dimension: 'nether', position: at, active: true }], outputs: [] } }, 'nether:-1,-2'],
    ['a portal', { portals: [{ dimension: 'nether', position: at }] }, 'nether:-1,-2'],
    ['a crop', { crops: { crops: [{ dimension: 'nether', position: at, crop: 'nether_wart_crop', growthSecs: 1 }] } as unknown as SessionState['crops'] }, 'nether:-1,-2'],
    ['a villager', { villagers: { ...EMPTY_VILLAGER_STATE, residents: [{ id: 'v', profession: 'farmer', dimension: 'nether', feetPosition: at }] } }, 'nether:-1,-2'],
    ['an End portal frame', { end: { ...EMPTY_END_STATE, frames: [{ position: at, facing: 'north', eye: false }] } }, 'end:-1,-2'],
    ['the End exit portal', { end: { ...EMPTY_END_STATE, exitPortalMaterialized: true } }, 'end:-1,-1'],
  ]

  it.effect.each(located)('keeps the chunk holding %s', ([, overrides, key]) => Effect.gen(function* () {
    const template = yield* savedTerrain(81, 'overworld')
    const kept = protectedTerrainChunks({ ...state, ...overrides }, saved(template))
    expect(kept.has(key)).toBe(true)
    expect(kept.has('nether:7,7')).toBe(false)
  }))

  it.effect('keeps every saved chunk when state names no position', () => Effect.gen(function* () {
    const template = yield* savedTerrain(81, 'overworld')
    const unlocated: ReadonlyArray<Partial<SessionState>> = [
      { containerStorage: { version: 3, containers: [{ id: 'legacy-chest', kind: 'chest', slots: [] }] } },
      { brewing: { stands: [], unplaced: { ...Result.getOrThrow(emptyBrewingState()), fuelCharges: BrewingFuelCharges(1) } } },
      { brewing: { stands: [], unplaced: { ...Result.getOrThrow(emptyBrewingState()), fuel: Result.getOrThrow(itemStack('blaze_powder', 1)) } } },
    ]
    for (const overrides of unlocated) {
      expect(protectedTerrainChunks({ ...state, ...overrides }, saved(template)).has('nether:7,7')).toBe(true)
    }
    expect(protectedTerrainChunks(state, saved(template)).size).toBe(0)
  }))
})

describe('saved state on rebuilt terrain', () => {
  const rebuilt = new Set(['nether:0,0', 'end:100,0'])

  it.effect('moves the player onto solid ground and removes the mobs there', () => Effect.gen(function* () {
    const template = yield* savedTerrain(81, 'overworld')
    const chunks = [{ dimension: 'nether' as const, chunk: air(0, 0, true, template) }]
    const input: SessionState = {
      ...state,
      entities: { ...EMPTY_ENTITY_ROSTERS, nether: { entities: [entity('zombie')], nextSerial: 1 } },
    }

    const result = yield* reconcileTerrainMigrationState(
      input, { chunks, rebuiltKeys: rebuilt }, sourcesOf(() => Effect.die('nothing to generate')),
    )

    expect(result.state.player.feetPosition).toEqual({ x: 1.5, y: 64, z: 1.5 })
    expect(result.state.entities.nether).toEqual({ entities: [], nextSerial: 1 })
  }))

  it.effect('falls back to the origin chunk when the player and its neighbours are over the void', () => Effect.gen(function* () {
    const template = yield* savedTerrain(81, 'overworld')
    const input: SessionState = { ...state, dimension: 'end', player: { ...state.player, feetPosition: { x: 1601, y: 70, z: 1 } } }
    const source: ChunkSource = (coord) => Effect.succeed(air(coord.cx, coord.cz, coord.cx === 0 && coord.cz === 0, template))

    const result = yield* reconcileTerrainMigrationState(input, { chunks: [], rebuiltKeys: rebuilt }, sourcesOf(source))

    expect(result.state.player.feetPosition).toEqual({ x: 1.5, y: 64, z: 1.5 })
    expect(result.chunks.map(({ chunk }) => [chunk.coord.cx, chunk.coord.cz])).toEqual([[0, 0]])
  }))

  it.effect('fails when no candidate chunk has ground', () => Effect.gen(function* () {
    const template = yield* savedTerrain(81, 'overworld')
    const source: ChunkSource = (coord) => Effect.succeed(air(coord.cx, coord.cz, false, template))

    const failed = yield* Effect.flip(
      reconcileTerrainMigrationState(state, { chunks: [], rebuiltKeys: rebuilt }, sourcesOf(source)),
    )

    expect(failed._tag).toBe('SessionTerrainMigrationUnsafePosition')
  }))
})
