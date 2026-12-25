import {
  Result,
} from 'effect'
import {
  INVENTORY_SLOT_COUNT,
  DamageCause,
  EntityHealthPoints,
  ExhaustionAmount,
  FoodSaturation,
  HungerPoints,
  TotalExperience,
  emptyBrewingState,
  itemStack,
  storageFromInventory,
  validateCropSnapshot,
  WitherChargeRemainingSecs,
  WitherHealthPoints,
  type CropSnapshot,
} from '@nerima-games/mc-sim'
import {
  CHUNK_SIZE_XZ,
  ChunkAxis,
  PositionAxis,
  chunkCoord,
  position,
  type ChunkCoord,
  type ItemStack,
} from '@nerima-games/mc-kernel'
import {
  CHUNK_VOLUME,
  type ChunkWithBlockStates,
  type Dimension,
} from '@nerima-games/mc-worldgen'
import {
  SPAWN_PLAYER_VITALS,
  emptyStatusEffectState,
} from '@nerima-games/mx-gameplay'
import {
  EMPTY_END_STATE,
  EMPTY_ENTITY_ROSTERS,
  EMPTY_VILLAGER_STATE,
  type DimensionChunk,
  type SessionState,
} from '../../apps/web/session-persistence'
import { emptySessionFields } from './u9-session'

export const coordOf = (cx: number, cz: number): ChunkCoord => chunkCoord(ChunkAxis(cx), ChunkAxis(cz))

export const validCrops = (value: unknown): CropSnapshot => {
  const result = validateCropSnapshot(value)
  if (result._tag !== 'Valid') throw new Error(`crop fixture is invalid: ${result.error.reason}`)
  return result.snapshot
}

export const stoneStack: ItemStack = Result.getOrThrow(itemStack('stone', 12))

export const sessionState = (seed: number): SessionState => ({
  ...emptySessionFields,
  seed,
  dimension: 'overworld',
  player: {
    feetPosition: { x: 1.5, y: 64, z: -2.5 },
    yawRadians: 0.25,
    pitchRadians: -0.1,
  },
  storage: storageFromInventory({
    slots: Array.from({ length: INVENTORY_SLOT_COUNT }, (_, index) => index === 0 ? stoneStack : undefined),
  }),
  containerStorage: {
    version: 3,
    containers: [{
      id: 'overworld:4,65,-2',
      kind: 'chest',
      slots: Array.from({ length: 27 }, (_, index) => index === 0 ? { ...stoneStack, durability: null } : null),
    }],
  },
  vitals: {
    ...SPAWN_PLAYER_VITALS,
    healthPoints: EntityHealthPoints(13),
    hungerPoints: HungerPoints(17),
    saturation: FoodSaturation(3),
    exhaustion: ExhaustionAmount(0.5),
    totalExperience: TotalExperience(37),
    lastDamageCause: DamageCause('fall'),
  },
  time: { ticks: 12_345, dayLengthTicks: 24_000 },
  weather: { weather: 'rain', remainingSecs: 123.5 },
  redstone: {
    levers: [{
      dimension: 'nether',
      position: { x: -3, y: 71, z: 12 },
      active: true,
    }],
    outputs: [],
  },
  furnaces: [],
  portals: [{
    dimension: 'overworld',
    position: { x: 10, y: 64, z: -7 },
  }],
  crops: validCrops({
    crops: [{
      dimension: 'overworld',
      position: { x: 4, y: 65, z: -2 },
      crop: 'potato_crop',
      growthSecs: 123,
    }],
  }),
  entities: EMPTY_ENTITY_ROSTERS,
  villagers: EMPTY_VILLAGER_STATE,
  brewing: Result.getOrThrow(emptyBrewingState()),
  statusEffects: emptyStatusEffectState(),
  end: EMPTY_END_STATE,
  wither: {
    nextWitherId: 1,
    nextSkullId: 0,
    withers: [{
      id: 'wither-1',
      dimension: 'overworld',
      snapshot: {
        kind: 'wither',
        version: 1,
        state: {
          phase: 'charging',
          healthPoints: WitherHealthPoints(300),
          chargeRemainingSecs: WitherChargeRemainingSecs(4),
          feetPosition: position(PositionAxis(2.5), PositionAxis(66), PositionAxis(-3.5)),
          velocity: position(PositionAxis(0), PositionAxis(0), PositionAxis(0)),
        },
      },
      rangedCooldownSecs: 2,
      meleeCooldownSecs: 1,
      shotsFired: 0,
    }],
    skulls: [],
  },
})

// The fields a saved chunk carries beyond `ChunkWithBlockStates`; loading returns them.
type StoredChunk = ChunkWithBlockStates & {
  readonly endFeatureIds: ReadonlyArray<string>
  readonly endFeatureMarkers: ReadonlyArray<never>
  readonly naturalStructureIds: ReadonlyArray<string>
  readonly naturalStructureMarkers: ReadonlyArray<never>
}

export const chunk = (cx: number, cz: number, marker: number): StoredChunk => ({
  coord: coordOf(cx, cz),
  blocks: new Uint16Array(CHUNK_VOLUME).fill(marker),
  // Code 0 is each block's default state; mc-worldgen's chunk format accepts it for every marker used here.
  blockStates: new Uint32Array(CHUNK_VOLUME),
  biomes: Array.from({ length: CHUNK_SIZE_XZ * CHUNK_SIZE_XZ }, () => 'PLAINS'),
  endFeatureIds: [],
  endFeatureMarkers: [],
  naturalStructureIds: [],
  naturalStructureMarkers: [],
})

export const dimensionChunk = (
  dimension: Dimension,
  cx: number,
  cz: number,
  marker: number,
): DimensionChunk => ({ dimension, chunk: chunk(cx, cz, marker) })
