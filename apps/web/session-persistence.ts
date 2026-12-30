import { Array as Arr, Data, Effect, Option, Result, Schema, SchemaIssue, SchemaTransformation } from 'effect'
import type { YieldableError } from 'effect/Cause'
import { isValidWitherRuntimeSnapshot, type WitherRuntimeSnapshot } from '@nerima-games/mc-server/shared'

import { ChunkAxis, isItemStack, isItemType, type ChunkCoord } from '@nerima-games/mc-kernel'
import {
  decodeSave,
  encodeSave,
  isFromFuture,
  loadFrom,
  saveBatchEntry,
  type StorageMutation,
  loadRetainedRevision,
  SaveDecodeError,
  SaveEnvelopeSchema,
  SaveKey,
  sealSaveEnvelope,
  StorageError,
  StoragePort,
  defineFormat,
  SaveFormatVersion,
  validateSaveEnvelope,
  type RevisionStorage,
  type SaveEnvelope,
  type SaveFormat,
  type SaveFormatMigration,
  type StorageService,
} from '@nerima-games/mc-save'
import {
  isValidTimeState,
  MapSnapshotSchema,
  WorldSpawnSnapshotSchema,
  unknownWorldSpawnSnapshot,
  type MapSnapshot,
  type WorldSpawnSnapshot,
  isValidVitals,
  isValidWeatherState,
  durabilityForItem,
  maxStackCountForItem,
  validateContainerStorageSnapshot,
  validateFurnaceSnapshot,
  validatePlayerStorageSnapshot,
  validateCropSnapshot,
  type ContainerStorageSnapshot,
  type CropSnapshot,
  BREWING_FUEL_CHARGES,
  BREWING_FUEL_ITEM,
  BREWING_MAX_FUEL_CHARGES,
  LegacyItemStackSchema,
  itemStack,
  validateBrewingSnapshot,
  type BrewingState,
  type ItemStackFailure,
  type Durability,
  type EquipmentItem,
  type FurnaceState,
  type PlayerStorage,
  type TimeState,
  type WeatherState,
  type Vehicle,
  validateVehicleSnapshot,
  StatisticsSchema,
  type Statistics,
} from '@nerima-games/mc-sim'
import {
  CHUNK_FORMAT,
  NoiseSeed,
  chunkSnapshotOf,
  type ChunkSource,
  type ChunkStoreApi,
  type ChunkWithBlockStates,
  type ReadonlyChunkWithBlockStates,
  type Dimension,
} from '@nerima-games/mc-worldgen'
import {
  emptyVillagerTradeState,
  collectBrewingBottle,
  isValidBrewingStandState,
  isValidStatusEffectState,
  isValidVillagerTradeState,
  decodeEnchantedItem,
  EnderDragonEncounterSnapshotSchema,
  initialEnderDragonEncounter,
  type EnderDragonEncounterSnapshot,
  type Enchantment,
  type PlayerVitals,
  type BrewingStandState,
  type StatusEffectState,
  type VillagerProfession,
  type VillagerTradeState,
  type SurvivalDifficulty,
} from '@nerima-games/mx-gameplay'

import { browserClock } from './clock'
import {
  makeSessionTerrainSources,
  protectedTerrainChunks,
  reconcileTerrainMigrationState,
  restoreDimensionTerrain,
} from './session-restoration'
import { migrateStackedShields } from './stacked-shield-migration'
import { brewingStateIsEmpty, type PersistedBrewingStands } from './brewing-stands'

export const SESSION_FORMAT_NAME = '@nerima-games/mc-compose/session'
export const SESSION_FORMAT_VERSION = 25
// The first version whose Nether and End terrain comes from their own generators.
const DIMENSION_TERRAIN_FORMAT_VERSION = 20

// Effect 4 runs a schema's checks on encode as well as decode, so a plain
// `check` keeps the old "validate before encoding too" guarantee.
const invariant = <T>(issueFor: (value: T) => string | undefined) =>
  Schema.makeFilter<T>((value) => issueFor(value))

// Swaps happen on the whole field value before the target schema sees it, so
// the target still validates the restored domain value in both directions.
const makeBoundaryCodec = <Target extends Schema.Top>(
  target: Target,
  decodeValue: (input: unknown) => unknown,
  encodeValue: (input: unknown) => unknown,
) =>
  Schema.Unknown.pipe(
    Schema.decodeTo(Schema.Unknown, SchemaTransformation.transform({ decode: decodeValue, encode: encodeValue })),
    Schema.decodeTo(target, SchemaTransformation.passthrough({ strict: false })),
  )

const WitherRuntimeSnapshotSchema = Schema.declare(isValidWitherRuntimeSnapshot, {
  expected: 'Wither runtime snapshot that satisfies persistence invariants',
})

// v17 stored mx-gameplay's `BrewingStandState`, whose `{bottle,ingredient,brewing}` are `X |
// undefined` (never `null` — see `node_modules/@nerima-games/mx-gameplay/dist/
// domain/brewing.d.ts`), and mc-save's integrity checksum rejects a bare
// `undefined` anywhere in the encoded payload (`integrity-canonical.ts`'s
// `canonicalize`; see the longer `optionalKey` comment further down in this
// file for the same gap on optional fields). Swapping `undefined` for `null`
// on encode and back on decode is unambiguous here because these three fields
// never use `null` for anything else.
const restoreBrewingUndefined = (value: unknown): unknown => {
  if (!isRecord(value)) return value
  const record = value
  return {
    ...record,
    bottle: record['bottle'] === null ? undefined : record['bottle'],
    ingredient: record['ingredient'] === null ? undefined : record['ingredient'],
    brewing: record['brewing'] === null ? undefined : record['brewing'],
  }
}

// Untyped because `makeBoundaryCodec` swaps on the raw field value before the
// target schema has validated it.
const encodeBrewingUndefined = (value: unknown): unknown => {
  if (!isRecord(value)) return value
  const record = value
  return {
    ...record,
    bottle: record['bottle'] ?? null,
    ingredient: record['ingredient'] ?? null,
    brewing: record['brewing'] ?? null,
  }
}

const V17BrewingStandStateSchema = makeBoundaryCodec(
  Schema.declare(isValidBrewingStandState, { expected: 'Brewing stand state that satisfies gameplay invariants' }),
  restoreBrewingUndefined,
  encodeBrewingUndefined,
)

const StatusEffectStateSchema = Schema.declare(isValidStatusEffectState, {
  expected: 'Status effects that satisfy gameplay invariants',
})

const VillagerTradeStateSchema = Schema.declare(isValidVillagerTradeState, {
  expected: 'Villager trades that satisfy gameplay invariants',
})

export type SessionPosition = {
  readonly x: number
  readonly y: number
  readonly z: number
}

export type PersistedEntity = {
  readonly id: string
  readonly kind: string
  readonly feetPosition: SessionPosition
  readonly healthPoints: number
  readonly behaviour: unknown
}

export type PersistedItemDropLifetime = {
  readonly elapsedSecs: number
}

export type PersistedItemDropMetadata = {
  readonly customName?: string
  readonly enchantments?: ReadonlyArray<Enchantment>
}

export const persistedItemDropMetadata = (behaviour: unknown): PersistedItemDropMetadata => {
  const drop = asRecord(behaviour)
  if (drop === undefined) return {}

  const customName = drop['customName']
  const enchantedItem = decodeEnchantedItem({
    item: drop['item'],
    durability: drop['durability'] ?? null,
    enchantments: drop['enchantments'],
  })
  return {
    ...(typeof customName === 'string' && customName.trim().length > 0 ? { customName } : {}),
    ...(enchantedItem.ok
      ? { enchantments: enchantedItem.value.enchantments.map((enchantment) => ({ ...enchantment })) }
      : {}),
  }
}

export const persistedItemDropLifetime = (behaviour: unknown): PersistedItemDropLifetime => {
  const elapsedSecs = asRecord(behaviour)?.['elapsedSecs']
  return {
    elapsedSecs: typeof elapsedSecs === 'number' && Number.isFinite(elapsedSecs)
      ? Math.max(0, elapsedSecs)
      : 0,
  }
}

// Same undefined-vs-null gap as `normalizePersistedEntityRoster`'s own
// entity-level swap below, one object deeper: mx-gameplay's
// `HostileMobSnapshot.behaviour: CreeperFuse | EndermanFlinch |
// EcosystemMobState | undefined` (`mob-frame.d.ts`) names a mob this
// repository has no fuse/flinch/ecosystem state for yet, and a zombie is
// exactly that mob — only `OVERWORLD_ECOSYSTEM_HOSTILE_KINDS` and
// `NETHER_HOSTILE_KINDS` are ecosystem-governed, so a zombie's nested
// `behaviour` stays `undefined` for its whole lifetime. mc-save's integrity
// checksum rejects that `undefined` exactly as it rejects the entity-level
// one, but it sits a `MobBehaviour` union member two objects deep, so the
// shallow entity-level swap never reaches it. Restrict the swap to
// `HostileMobSnapshot`'s own nested field — other `MobBehaviour` members
// (`CreeperFuse`, `DroppedItemBehaviour`, ...) use `null`/absence for
// unrelated reasons and must not be touched here.
const restoreHostileMobBehaviour = (behaviour: unknown): unknown => {
  const record = asRecord(behaviour)
  if (record === undefined || record['_tag'] !== 'HostileMob') return behaviour
  return { ...record, behaviour: record['behaviour'] === null ? undefined : record['behaviour'] }
}

// A dropped item's `itemComponents` is saved the way a carried stack's
// `components` is, through `LegacyItemStackSchema`. `customName` and
// `enchantments` are fields of the behaviour itself, and the dropped item guard
// rejects them inside `itemComponents`.
const withoutSpawnFields = <Components extends object>(
  components: Components & { readonly customName?: unknown; readonly enchantments?: unknown },
) => {
  const { customName: _customName, enchantments: _enchantments, ...itemComponents } = components
  return itemComponents
}

// A session's rosters are decoded again when its world is built, so this must
// also accept what it returned.
const decodeDroppedItemComponents = (item: string, count: number, itemComponents: unknown) =>
  Result.map(
    Schema.decodeUnknownResult(LegacyItemStackSchema)({
      item,
      count,
      components: { ...asRecord(itemComponents), customName: null, enchantments: null },
    }),
    (stack) => withoutSpawnFields(stack.components),
  )

const normalizePersistedEntityBehaviour = (kind: string, behaviour: unknown): unknown => {
  if (kind !== 'dropped_item') return behaviour
  const drop = asRecord(behaviour)
  if (drop === undefined) return behaviour

  const item = drop['item']
  const count = drop['count']
  if (
    typeof item !== 'string'
    || !isItemType(item)
    || typeof count !== 'number'
    || !Number.isInteger(count)
    || count <= 0
    || count > maxStackCountForItem(item)
  ) return behaviour

  const enchantedItem = decodeEnchantedItem({
    item,
    durability: Object.hasOwn(drop, 'durability') ? drop['durability'] : durabilityForItem(item),
    enchantments: Object.hasOwn(drop, 'enchantments') ? drop['enchantments'] : [],
  })
  if (!enchantedItem.ok || (enchantedItem.value.durability !== null && count !== 1)) return behaviour

  const itemComponents = drop['itemComponents'] === undefined
    ? undefined
    : decodeDroppedItemComponents(item, count, drop['itemComponents'])
  if (itemComponents !== undefined && Result.isFailure(itemComponents)) return behaviour

  const customName = drop['customName']
  return {
    _tag: 'DroppedItem',
    item: enchantedItem.value.item,
    count,
    durability: enchantedItem.value.durability,
    // A saved `eligibleFromFrame` is not restored: it counts ticks of the session
    // that dropped the item, and the new session counts from 0 again. It only
    // ever held a one-tick grace, so a restored drop is pickable at once.
    ...(typeof customName === 'string' && customName.trim().length > 0 ? { customName } : {}),
    ...(itemComponents === undefined ? {} : { itemComponents: itemComponents.success }),
    enchantments: enchantedItem.value.enchantments.map((enchantment) => ({ ...enchantment })),
    elapsedSecs: persistedItemDropLifetime(drop).elapsedSecs,
  }
}

export type PersistedEntityRoster = {
  readonly entities: ReadonlyArray<PersistedEntity>
  readonly nextSerial: number
}

export type PersistedEntityRosters = Readonly<Record<Dimension, PersistedEntityRoster>>

export const EMPTY_ENTITY_ROSTER: PersistedEntityRoster = { entities: [], nextSerial: 0 }

export const EMPTY_ENTITY_ROSTERS: PersistedEntityRosters = {
  overworld: EMPTY_ENTITY_ROSTER,
  nether: EMPTY_ENTITY_ROSTER,
  end: EMPTY_ENTITY_ROSTER,
}

export type PersistedVillager = {
  readonly id: string
  readonly profession: VillagerProfession
  readonly dimension: Dimension
  readonly feetPosition: SessionPosition
}

export type PersistedVillagerState = {
  readonly residents: ReadonlyArray<PersistedVillager>
  readonly trades: VillagerTradeState
}

export const EMPTY_VILLAGER_STATE: PersistedVillagerState = {
  residents: [],
  trades: emptyVillagerTradeState(),
}

export const normalizePersistedEntityRoster = (value: unknown): PersistedEntityRoster => {
  const roster = asRecord(value)
  if (roster === undefined || !Array.isArray(roster['entities'])) return EMPTY_ENTITY_ROSTER

  const entities: Array<PersistedEntity> = []
  for (const value of roster['entities']) {
    const entity = asRecord(value)
    const feetPosition = asRecord(entity?.['feetPosition'])
    const kind = entity?.['kind']
    const id = entity?.['id']
    const x = feetPosition?.['x']
    const y = feetPosition?.['y']
    const z = feetPosition?.['z']
    const healthPoints = entity?.['healthPoints']
    if (
      entity === undefined
      || typeof kind !== 'string'
      || kind.trim().length === 0
      || typeof id !== 'string'
      || typeof x !== 'number'
      || !Number.isFinite(x)
      || typeof y !== 'number'
      || !Number.isFinite(y)
      || typeof z !== 'number'
      || !Number.isFinite(z)
      || typeof healthPoints !== 'number'
      || !Number.isFinite(healthPoints)
    ) continue
    entities.push({
      id,
      kind,
      feetPosition: { x, y, z },
      healthPoints,
      // mx-gameplay's `MobBehaviour` union includes `undefined` itself — "a
      // pig keeps its `undefined`" is how an ordinary passive mob with no
      // active behaviour is represented, not an edge case — and JSON has no
      // way to write a literal `undefined`, so the wire form of "no
      // behaviour" is `null`. Swap it back before `normalizePersistedEntityBehaviour`
      // sees it; see `PersistedEntityRostersSchema`'s `encode` below for the
      // opposite direction.
      behaviour: normalizePersistedEntityBehaviour(
        kind,
        restoreHostileMobBehaviour(entity['behaviour'] === null ? undefined : entity['behaviour']),
      ),
    })
  }

  const nextSerial = roster['nextSerial']
  return {
    entities,
    nextSerial: typeof nextSerial === 'number' && Number.isFinite(nextSerial)
      ? Math.max(0, Math.floor(nextSerial))
      : 0,
  }
}

export const normalizePersistedEntityRosters = (value: unknown): PersistedEntityRosters => {
  const rosters = asRecord(value)
  return {
    overworld: normalizePersistedEntityRoster(rosters?.['overworld']),
    nether: normalizePersistedEntityRoster(rosters?.['nether']),
    end: normalizePersistedEntityRoster(rosters?.['end']),
  }
}

export type PersistedLeverState = {
  readonly dimension: Dimension
  readonly position: SessionPosition
  readonly active: boolean
}

/** The signal strength (0-15) a repeater, comparator or torch had when the world was saved. */
export type PersistedRedstoneOutput = {
  readonly dimension: Dimension
  readonly position: SessionPosition
  readonly level: number
}

export type PersistedFurnaceState = {
  readonly dimension: Dimension
  readonly position: SessionPosition
  readonly state: FurnaceState
}

export type PersistedPortalState = {
  readonly dimension: Dimension
  readonly position: SessionPosition
}

export type PersistedEndPortalFrameState = {
  readonly position: SessionPosition
  readonly facing: 'north' | 'south' | 'east' | 'west'
  readonly eye: boolean
}

export type PersistedEndState = {
  readonly frames: ReadonlyArray<PersistedEndPortalFrameState>
  readonly portalComplete: boolean
  readonly dragon: EnderDragonEncounterSnapshot
  readonly exitPortalMaterialized: boolean
  readonly dragonEggRewarded: boolean
  readonly destroyedCrystals?: ReadonlyArray<string>
}

export const EMPTY_END_STATE: PersistedEndState = {
  frames: [],
  portalComplete: false,
  dragon: initialEnderDragonEncounter(),
  exitPortalMaterialized: false,
  dragonEggRewarded: false,
}

const PositionSchema = Schema.Struct({
  x: Schema.Number,
  y: Schema.Number,
  z: Schema.Number,
})

const BlockCoordinateSchema = Schema.Finite.check(
  invariant<number>((value) => Number.isInteger(value) ? undefined : 'Block coordinate must be an integer'),
)

const BlockPositionSchema = Schema.Struct({
  x: BlockCoordinateSchema,
  y: BlockCoordinateSchema,
  z: BlockCoordinateSchema,
})

const RedstoneLevelSchema = Schema.Finite.check(
  invariant<number>((value) => Number.isInteger(value) && value >= 0 && value <= 15
    ? undefined
    : 'Redstone level must be an integer from 0 to 15'),
)

export type SessionState = {
  readonly maps: MapSnapshot
  readonly worldSpawn: WorldSpawnSnapshot
  readonly seed: number
  readonly dimension: Dimension
  readonly player: {
    readonly feetPosition: SessionPosition
    readonly yawRadians: number
    readonly pitchRadians: number
  }
  readonly storage: PlayerStorage
  readonly workstationItems?: ReadonlyArray<{ readonly stack: EquipmentItem; readonly name: string | null }> | undefined
  readonly containerStorage: ContainerStorageSnapshot
  readonly vitals: PlayerVitals
  readonly time: TimeState
  readonly weather: WeatherState
  readonly redstone: {
    readonly levers: ReadonlyArray<PersistedLeverState>
    readonly outputs: ReadonlyArray<PersistedRedstoneOutput>
  }
  readonly furnaces: ReadonlyArray<PersistedFurnaceState>
  readonly portals: ReadonlyArray<PersistedPortalState>
  readonly crops: CropSnapshot
  readonly entities: PersistedEntityRosters
  readonly villagers: PersistedVillagerState
  readonly brewing: PersistedBrewingStands
  readonly statusEffects: StatusEffectState
  readonly end: PersistedEndState
  readonly workstations?: {
    readonly enchantmentSeed: number
    readonly customNames: Readonly<Record<string, string>>
    readonly enchantedItems: Readonly<Record<string, string>>
    readonly deathDropDimension?: Dimension | undefined
    readonly respawn: {
      readonly dimension: 'overworld'
      readonly position: SessionPosition
    } | null
  } | undefined
  readonly wither?: WitherRuntimeSnapshot | undefined
  readonly vehicles?: ReadonlyArray<Vehicle> | undefined
  readonly mountedVehicleId?: string | null | undefined
  readonly statistics?: Statistics | undefined
  readonly endingSeen?: boolean | undefined
}

const FiniteNumberSchema = Schema.Finite

// Same undefined-vs-null gap as `UndefinedSlotSchema`/`V17BrewingStandStateSchema`/
// `PersistedEntityRostersSchema` in this file, but on a REQUIRED field rather than an
// absent one: `PlayerVitals.lastDamageCause: DamageCause | undefined` is
// always present (there is no death cause yet, not an omitted property), so
// `Schema.optionalKey` — which is about KEY absence —
// does not apply here. `Schema.UndefinedOr` lets a present `undefined` VALUE
// through validation (that is the whole point of the field's type), which is
// exactly what mc-save's integrity checksum then rejects. The struct/filter
// stays untouched; only the `lastDamageCause` value is swapped at the
// boundary, same as the other three fixes above.
const restoreVitalsLastDamageCause = (value: unknown): unknown => {
  if (!isRecord(value)) return value
  const record = value
  return {
    ...record,
    lastDamageCause: record['lastDamageCause'] === null ? undefined : record['lastDamageCause'],
  }
}

const encodeVitalsLastDamageCause = (value: unknown): unknown => {
  if (!isRecord(value)) return value
  const record = value
  return { ...record, lastDamageCause: record['lastDamageCause'] ?? null }
}

// mx-gameplay's `PlayerVitals` is mc-sim's `Vitals`, whose branded fields have
// exactly `isValidVitals` as their runtime contract (mx-gameplay's
// `isValidPlayerVitals` delegates to it), so the guard narrows the
// structurally checked record to that branded type.
const isPersistablePlayerVitals = (value: unknown): value is PlayerVitals => isValidVitals(value)

const PlayerVitalsSchema = makeBoundaryCodec(
  Schema.Struct({
    healthPoints: FiniteNumberSchema,
    maxHealthPoints: FiniteNumberSchema,
    hungerPoints: FiniteNumberSchema,
    maxHungerPoints: FiniteNumberSchema,
    saturation: FiniteNumberSchema,
    exhaustion: FiniteNumberSchema,
    foodTimerSecs: FiniteNumberSchema,
    totalExperience: FiniteNumberSchema,
    lastDamageCause: Schema.UndefinedOr(Schema.String),
  }).pipe(Schema.refine(isPersistablePlayerVitals, { expected: 'Player vitals that satisfy gameplay invariants' })),
  restoreVitalsLastDamageCause,
  encodeVitalsLastDamageCause,
)

const TimeStateSchema = Schema.Struct({
  ticks: FiniteNumberSchema,
  dayLengthTicks: FiniteNumberSchema,
}).check(invariant<TimeState>((value) => isValidTimeState(value)
  ? undefined
  : 'Time state violates simulation invariants'))

const WeatherStateSchema = Schema.Struct({
  weather: Schema.Literals(['clear', 'rain', 'thunder']),
  remainingSecs: FiniteNumberSchema,
}).pipe(Schema.refine(
  (value): value is WeatherState => isValidWeatherState(value),
  { expected: 'Weather state that satisfies simulation invariants' },
))

const DimensionSchema = Schema.Literals(['overworld', 'nether', 'end'])

const PersistedEntitySchema = Schema.Struct({
  id: Schema.String,
  kind: Schema.String.check(invariant<string>((value) => value.trim().length > 0 ? undefined : 'Entity kind is empty')),
  feetPosition: PositionSchema,
  healthPoints: FiniteNumberSchema,
  behaviour: Schema.Unknown,
})

const PersistedEntityRosterSchema = Schema.Struct({
  entities: Schema.Array(PersistedEntitySchema),
  nextSerial: Schema.Number.check(invariant<number>((value) => Number.isInteger(value) && value >= 0 ? undefined : 'Entity serial is invalid')),
})

// Same undefined-vs-null gap as `UndefinedSlotSchema`/`V17BrewingStandStateSchema`
// in this file, one level further down: an entity's `behaviour` is `unknown` here
// (there is no shared schema for the whole `MobBehaviour` union across every
// mx-gameplay mob kind), so nothing upstream catches a passive mob's
// `behaviour: undefined` — "a pig keeps its `undefined`" — before mc-save's
// integrity checksum does. `normalizePersistedEntityRoster` already restores
// `null` back to `undefined` on decode (see its comment); this is the
// opposite direction.
//
// `encodeHostileMobBehaviour` is the same swap again, one object further in:
// see `restoreHostileMobBehaviour`'s comment above for why a zombie's own
// nested `behaviour` field is `undefined` for its whole lifetime and why the
// swap is restricted to `HostileMobSnapshot`.
const encodeHostileMobBehaviour = (behaviour: unknown): unknown => {
  const record = asRecord(behaviour)
  if (record === undefined || record['_tag'] !== 'HostileMob') return behaviour
  return { ...record, behaviour: record['behaviour'] ?? null }
}

// The opposite of `decodeDroppedItemComponents`. An item's default components
// are not written; a save without the field reads as the defaults.
const encodeDroppedItemComponents = (behaviour: unknown): unknown => {
  const record = asRecord(behaviour)
  if (record === undefined || record['_tag'] !== 'DroppedItem') return behaviour
  const { itemComponents, ...saved } = record
  if (itemComponents === undefined) return saved
  const encoded = Schema.encodeUnknownResult(LegacyItemStackSchema)({
    item: saved['item'],
    count: saved['count'],
    components: { ...asRecord(itemComponents), customName: undefined, enchantments: undefined },
  })
  if (Result.isFailure(encoded)) return behaviour
  const components = asRecord(asRecord(encoded.success)?.['components'])
  return components === undefined ? saved : { ...saved, itemComponents: withoutSpawnFields(components) }
}

const encodePersistedEntityRosters = (rosters: unknown): unknown => {
  if (!isRecord(rosters)) return rosters
  const encodeRoster = (roster: unknown): unknown => {
    if (!isRecord(roster)) return roster
    const record = roster
    const entities = record['entities']
    if (!Array.isArray(entities)) return roster
    return {
      ...record,
      entities: entities.map((entity: unknown) => {
        if (!isRecord(entity)) return entity
        const entityRecord = entity
        return { ...entityRecord, behaviour: encodeHostileMobBehaviour(encodeDroppedItemComponents(entityRecord['behaviour'])) ?? null }
      }),
    }
  }
  const record = rosters
  return {
    overworld: encodeRoster(record['overworld']),
    nether: encodeRoster(record['nether']),
    end: encodeRoster(record['end']),
  }
}

const EntityRostersShape = Schema.Struct({
  overworld: PersistedEntityRosterSchema,
  nether: PersistedEntityRosterSchema,
  end: PersistedEntityRosterSchema,
})

const PersistedEntityRostersSchema = makeBoundaryCodec(
  EntityRostersShape,
  (value) => Result.isSuccess(Schema.decodeUnknownResult(EntityRostersShape)(value))
    ? normalizePersistedEntityRosters(value)
    : value,
  encodePersistedEntityRosters,
)

// Every item stack is persisted in mc-sim's `LegacyItemStackSchema` form
// (`components: null` for the item's default components, otherwise the
// components with `undefined` written as `null`); the host adds no stack codec
// of its own.
//
// mc-sim models an empty player inventory or furnace slot as `undefined`
// (`Slot = ItemStack | undefined`), which mc-save's checksum cannot store, so
// this is the one place such a slot is written as `null` and read back.
// Container and equipment slots already use `null` and need no swap.
const UndefinedSlotSchema = Schema.NullOr(LegacyItemStackSchema).pipe(Schema.decodeTo(
  Schema.UndefinedOr(Schema.toType(LegacyItemStackSchema)),
  SchemaTransformation.transform({
    decode: (slot) => slot ?? undefined,
    encode: (slot) => slot ?? null,
  }),
))

const isDurability = (value: unknown): value is Durability => {
  const record = asRecord(value)
  return typeof record?.['current'] === 'number' && typeof record['max'] === 'number'
}

const isStoredStack = (value: unknown): value is EquipmentItem => {
  const record = asRecord(value)
  return record !== undefined
    && isItemStack({ item: record['item'], count: record['count'], components: record['components'] })
    && (record['durability'] === null || isDurability(record['durability']))
}

// Equipment and container stacks carry a `durability` next to the stack
// fields; the stack part goes through `LegacyItemStackSchema` and the
// durability is copied as recorded. The full storage validators below check
// the durability values.
const StoredStackSchema = Schema.Unknown.pipe(Schema.decodeTo(
  Schema.declare(isStoredStack, { expected: 'Item stack with its durability' }),
  SchemaTransformation.transformEffect({
    decode: (wire: unknown) => {
      const durability = asRecord(wire)?.['durability']
      return Schema.decodeUnknownEffect(LegacyItemStackSchema)(wire).pipe(
        Effect.mapError((error) => error.issue),
        Effect.flatMap((stack) =>
          durability === null || isDurability(durability)
            ? Effect.succeed({ ...stack, durability })
            : Effect.fail(new SchemaIssue.InvalidValue(
              { message: 'Stored stack durability must be null or { current, max }' },
              durability,
            ))),
      )
    },
    encode: ({ durability, ...stack }: EquipmentItem) =>
      Schema.encodeEffect(LegacyItemStackSchema)(stack).pipe(
        Effect.mapError((error) => error.issue),
        Effect.map((encoded): unknown => ({ ...asRecord(encoded), durability })),
      ),
  }),
))

const StoredSlotSchema = Schema.NullOr(StoredStackSchema)

const isPersistablePlayerStorage = (value: unknown): value is PlayerStorage =>
  validatePlayerStorageSnapshot(value)._tag === 'Valid'

export const PlayerStorageSchema: Schema.Codec<PlayerStorage, unknown> = Schema.Struct({
  inventory: Schema.Struct({ slots: Schema.Array(UndefinedSlotSchema) }),
  equipment: Schema.Struct({
    slots: Schema.Struct({
      head: StoredSlotSchema,
      chest: StoredSlotSchema,
      legs: StoredSlotSchema,
      feet: StoredSlotSchema,
      offhand: StoredSlotSchema,
    }),
  }),
  inventoryDurability: Schema.Array(Schema.Unknown),
}).pipe(Schema.refine(isPersistablePlayerStorage, { expected: 'Player storage that satisfies persistence invariants' }))

const isPersistableContainerStorage = (value: unknown): value is ContainerStorageSnapshot =>
  validateContainerStorageSnapshot(value)._tag === 'Valid'

const ContainerStorageSchema = Schema.Struct({
  version: Schema.Literal(3),
  containers: Schema.Array(Schema.Struct({
    id: Schema.String,
    kind: Schema.String,
    slots: Schema.Array(StoredSlotSchema),
  })),
}).pipe(Schema.refine(isPersistableContainerStorage, {
  expected: 'Container storage that satisfies persistence invariants',
}))

const isPersistableCropSnapshot = (value: unknown): value is CropSnapshot =>
  validateCropSnapshot(value)._tag === 'Valid'

const PersistedStatisticsSchema = Schema.declare(Schema.is(StatisticsSchema), {
  expected: 'Statistics with positive counters and unique achievements',
})
const CropSnapshotSchema = Schema.declare(isPersistableCropSnapshot, {
  expected: 'Crop snapshot that satisfies persistence invariants',
})

const isPersistableFurnaceState = (value: unknown): value is FurnaceState =>
  validateFurnaceSnapshot(value)._tag === 'Valid'

const FurnaceStateSchema = Schema.Struct({
  station: Schema.String,
  input: UndefinedSlotSchema,
  fuel: UndefinedSlotSchema,
  output: UndefinedSlotSchema,
  fuelTimeRemainingSecs: Schema.Finite,
  fuelTimeTotalSecs: Schema.Finite,
  cookProgressSecs: Schema.Finite,
}).pipe(Schema.refine(isPersistableFurnaceState, {
  expected: 'Furnace state that satisfies simulation invariants',
}))

const isPersistableBrewingState = (value: unknown): value is BrewingState =>
  validateBrewingSnapshot(value)._tag === 'Valid'

const BrewingStateSchema = Schema.Struct({
  bottles: Schema.Tuple([UndefinedSlotSchema, UndefinedSlotSchema, UndefinedSlotSchema]),
  ingredient: UndefinedSlotSchema,
  fuel: UndefinedSlotSchema,
  fuelCharges: Schema.Finite,
  brewProgressSecs: Schema.Finite,
}).pipe(Schema.refine(isPersistableBrewingState, {
  expected: 'Brewing state that satisfies simulation invariants',
}))

const PersistedBrewingStandSchema = Schema.Struct({
  dimension: DimensionSchema,
  position: BlockPositionSchema,
  state: BrewingStateSchema,
})

const PersistedBrewingStandsSchema = Schema.Struct({
  stands: Schema.Array(PersistedBrewingStandSchema).check(invariant<ReadonlyArray<typeof PersistedBrewingStandSchema.Type>>((stands) => {
    const keys = new Set<string>()
    for (const stand of stands) {
      const key = JSON.stringify([stand.dimension, stand.position.x, stand.position.y, stand.position.z])
      if (keys.has(key)) return 'Brewing stand positions must be unique within each dimension'
      keys.add(key)
    }
    return undefined
  })),
  unplaced: Schema.optionalKey(BrewingStateSchema),
})

const PersistedFurnaceSchema = Schema.Struct({
  dimension: DimensionSchema,
  position: BlockPositionSchema,
  state: FurnaceStateSchema,
})

const PersistedFurnacesSchema = Schema.Array(PersistedFurnaceSchema).check(
  invariant<ReadonlyArray<typeof PersistedFurnaceSchema.Type>>((furnaces) => {
    const keys = new Set<string>()
    for (const furnace of furnaces) {
      const key = JSON.stringify([
        furnace.dimension,
        furnace.position.x,
        furnace.position.y,
        furnace.position.z,
      ])
      if (keys.has(key)) return 'Furnace positions must be unique within each dimension'
      keys.add(key)
    }
    return undefined
  }),
)

const PersistedPortalsSchema = Schema.Array(
  Schema.Struct({
    dimension: DimensionSchema,
    position: BlockPositionSchema,
  }),
)

const PersistedVillagerStateSchema = Schema.Struct({
  residents: Schema.Array(Schema.Struct({
    id: Schema.String.check(Schema.isMinLength(1)),
    profession: Schema.Literals(['farmer', 'toolsmith']),
    dimension: DimensionSchema,
    feetPosition: PositionSchema,
  })),
  trades: VillagerTradeStateSchema,
})

// mx-gameplay publishes this schema as a decoder only (its encoding services
// are unknown); its encoded and decoded forms are the same plain record, so
// the type guard it provides is the whole persistence contract.
const EnderDragonSnapshotSchema = Schema.declare(Schema.is(EnderDragonEncounterSnapshotSchema), {
  expected: 'Ender dragon encounter snapshot',
})

const PersistedEndStateSchema = Schema.Struct({
  frames: Schema.Array(Schema.Struct({
    position: BlockPositionSchema,
    facing: Schema.Literals(['north', 'south', 'east', 'west']),
    eye: Schema.Boolean,
  })),
  portalComplete: Schema.Boolean,
  dragon: EnderDragonSnapshotSchema,
  exitPortalMaterialized: Schema.Boolean,
  dragonEggRewarded: Schema.Boolean,
  destroyedCrystals: Schema.optionalKey(Schema.Array(Schema.String)),
})

// Every optional field below uses `Schema.optionalKey`: mc-save's integrity
// checksum canonicalizes the encoded payload and rejects a bare `undefined`
// anywhere in it — it is not one of the supported value kinds (see
// `integrity-canonical.ts`'s `canonicalize`, which fails for anything that is
// not a string/boolean/finite-or-non-finite number/null/plain object/array/
// Uint8Array). `optionalKey` omits an absent property instead of encoding an
// explicit `undefined` key, which is also what `exactOptionalPropertyTypes`
// already expects of every `?:` field in `SessionState`.
const isPersistableVehicles = (value: unknown): value is ReadonlyArray<Vehicle> => {
  if (!Array.isArray(value)) return false
  const highestSerial = value.reduce((highest: number, vehicle: unknown) => {
    const candidate = asRecord(vehicle)
    const id = candidate?.['id']
    if (typeof id !== 'string') return highest
    const match = /^v:(\d+)$/.exec(id)
    return match === null ? highest : Math.max(highest, Number(match[1]))
  }, -1)
  return validateVehicleSnapshot({ vehicles: value, nextSerial: highestSerial + 1 })._tag === 'Valid'
}

const PersistedVehiclesSchema = Schema.declare(isPersistableVehicles, {
  expected: 'Vehicles that satisfy simulation invariants',
})

const SessionStateSchema = Schema.Struct({
  maps: MapSnapshotSchema,
  worldSpawn: WorldSpawnSnapshotSchema,
  seed: Schema.Number,
  dimension: DimensionSchema,
  player: Schema.Struct({
    feetPosition: PositionSchema,
    yawRadians: Schema.Number,
    pitchRadians: Schema.Number,
  }),
  storage: PlayerStorageSchema,
  workstationItems: Schema.optionalKey(Schema.Array(Schema.Struct({ stack: StoredStackSchema, name: Schema.NullOr(Schema.String) }))),
  containerStorage: ContainerStorageSchema,
  vitals: PlayerVitalsSchema,
  time: TimeStateSchema,
  weather: WeatherStateSchema,
  redstone: Schema.Struct({
    levers: Schema.Array(Schema.Struct({
      dimension: DimensionSchema,
      position: PositionSchema,
      active: Schema.Boolean,
    })),
    outputs: Schema.Array(Schema.Struct({
      dimension: DimensionSchema,
      position: BlockPositionSchema,
      level: RedstoneLevelSchema,
    })),
  }),
  furnaces: PersistedFurnacesSchema,
  portals: PersistedPortalsSchema,
  crops: CropSnapshotSchema,
  entities: PersistedEntityRostersSchema,
  villagers: PersistedVillagerStateSchema,
  brewing: PersistedBrewingStandsSchema,
  statusEffects: StatusEffectStateSchema,
  end: PersistedEndStateSchema,
  workstations: Schema.optionalKey(Schema.Struct({
    enchantmentSeed: Schema.Number,
    customNames: Schema.Record(Schema.String, Schema.String),
    enchantedItems: Schema.Record(Schema.String, Schema.String),
    deathDropDimension: Schema.optionalKey(DimensionSchema),
    respawn: Schema.NullOr(Schema.Struct({
      dimension: Schema.Literal('overworld'),
      position: PositionSchema,
    })),
  })),
  wither: Schema.optionalKey(WitherRuntimeSnapshotSchema),
  vehicles: Schema.optionalKey(PersistedVehiclesSchema),
  mountedVehicleId: Schema.optionalKey(Schema.NullOr(Schema.String)),
  statistics: Schema.optionalKey(PersistedStatisticsSchema),
  endingSeen: Schema.optionalKey(Schema.Boolean),
})

/**
 * The on-disk shape of a `SessionState`, produced by `SessionStateSchema`'s
 * own encode step. Tests that seed a `StoragePort` directly with a hand-built
 * envelope (bypassing `saveSession`, to exercise `loadSession`'s rejection
 * paths in isolation) start from this and override single fields with
 * malformed encoded values.
 */
export const toStoredSessionState = (state: SessionState): Result.Result<unknown, Schema.SchemaError> =>
  Schema.encodeUnknownResult(SessionStateSchema)(state)

export type SessionChunkManifestEntry = {
  readonly dimension: Dimension
  readonly coord: ChunkCoord
  readonly key: string
}

export type DimensionChunk = {
  readonly dimension: Dimension
  readonly chunk: ChunkWithBlockStates
}

export type SessionMode = 'survival' | 'creative'

export const MAX_WORLD_NAME_LENGTH = 128

export const normalizeWorldName = (name: string): string | undefined => {
  const normalized = name.trim()
  return normalized.length > 0 && normalized.length <= MAX_WORLD_NAME_LENGTH
    ? normalized
    : undefined
}

export type SessionDifficulty = SurvivalDifficulty

export const SESSION_DIFFICULTIES: readonly ['peaceful', 'easy', 'normal', 'hard'] = ['peaceful', 'easy', 'normal', 'hard']

export type SessionMetadata = {
  readonly name: string
  readonly mode: SessionMode
  readonly difficulty: SessionDifficulty
}

export type SessionHead = {
  readonly sessionId: string
  readonly revision: string
  readonly metadata: SessionMetadata
  readonly state: SessionState
  readonly chunks: ReadonlyArray<SessionChunkManifestEntry>
}

const ChunkManifestEntrySchema = Schema.Struct({
  dimension: DimensionSchema,
  coord: Schema.Struct({
    cx: Schema.Number.pipe(Schema.fromBrand('ChunkAxis', ChunkAxis)),
    cz: Schema.Number.pipe(Schema.fromBrand('ChunkAxis', ChunkAxis)),
  }),
  key: Schema.String.check(Schema.isMinLength(1)),
})

const SessionHeadSchema = Schema.Struct({
  sessionId: Schema.String.check(Schema.isMinLength(1)),
  revision: Schema.String.check(Schema.isMinLength(1)),
  metadata: Schema.Struct({
    name: Schema.String.check(invariant<string>((name) =>
      normalizeWorldName(name) === name
        ? undefined
        : `World name must be normalized and at most ${String(MAX_WORLD_NAME_LENGTH)} characters`)),
    mode: Schema.Literals(['survival', 'creative']),
    difficulty: Schema.Literals(SESSION_DIFFICULTIES),
  }),
  state: SessionStateSchema,
  chunks: Schema.Array(ChunkManifestEntrySchema),
})

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const asRecord = (value: unknown): Record<string, unknown> | undefined =>
  isRecord(value) ? value : undefined

// v17 is the last format written against mc-sim 0.4 (Effect 3). Only the
// fields whose shape changed are described here; every other key is carried
// to the v19 schema untouched, which then validates the whole payload. Older
// versions (v1-v16) have no migration and stay unreadable.
const V17_SESSION_FORMAT_VERSION = 17

// mc-sim 0.4's `FurnaceState`. Slots are `ItemStack | null`.
const V17FurnaceStateSchema = Schema.Struct({
  input: Schema.Unknown,
  fuel: Schema.Unknown,
  output: Schema.Unknown,
  cookElapsedSecs: Schema.Finite,
  burnRemainingSecs: Schema.Finite,
})

const V17Rest = [Schema.Record(Schema.String, Schema.Unknown)] as const

// v17 stack slots (`null` or `{ item, count }`, plus `durability` for
// equipment and container stacks) are carried as recorded and only gain
// `components` below.
const V17SessionHeadSchema = Schema.StructWithRest(
  Schema.Struct({
    state: Schema.StructWithRest(
      Schema.Struct({
        storage: Schema.StructWithRest(
          Schema.Struct({
            inventory: Schema.StructWithRest(Schema.Struct({ slots: Schema.Array(Schema.Unknown) }), V17Rest),
            equipment: Schema.StructWithRest(
              Schema.Struct({ slots: Schema.Record(Schema.String, Schema.Unknown) }),
              V17Rest,
            ),
          }),
          V17Rest,
        ),
        containerStorage: Schema.StructWithRest(
          Schema.Struct({
            version: Schema.Literal(2),
            containers: Schema.Array(Schema.StructWithRest(
              Schema.Struct({ slots: Schema.Array(Schema.Unknown) }),
              V17Rest,
            )),
          }),
          V17Rest,
        ),
        furnaces: Schema.Array(Schema.Struct({
          dimension: Schema.Unknown,
          position: Schema.Unknown,
          state: V17FurnaceStateSchema,
        })),
        brewing: V17BrewingStandStateSchema,
      }),
      [Schema.Record(Schema.String, Schema.Unknown)],
    ),
  }),
  [Schema.Record(Schema.String, Schema.Unknown)],
)

// v17 had no item component concept, so every recorded stack has the item's
// default components. `components: null` is how mc-sim's
// `LegacyItemStackSchema` records exactly that; empty slots stay as recorded.
const migrateV17Slot = (slot: unknown): unknown => {
  const stack = asRecord(slot)
  return stack === undefined ? slot : { ...stack, components: null }
}

// The container snapshot version that v18 records. mc-sim 0.11's v3 differs
// from v2 only in each stored stack's `components`.
const V18_CONTAINER_STORAGE_VERSION = 3

// Unrecorded v18 furnace fields, built only from the v17 record:
// - station: 'furnace'. mc-sim 0.4 furnaces had no station; only normal
//   furnaces existed.
// - cookProgressSecs: cookElapsedSecs.
// - fuelTimeRemainingSecs: burnRemainingSecs.
// - fuelTimeTotalSecs: burnRemainingSecs. v17 never recorded the burning
//   fuel's total, so the remainder stands in for it. Only the flame-fraction
//   display changes; the time until the fuel runs out does not.
const migrateV17FurnaceState = (state: typeof V17FurnaceStateSchema.Type) => ({
  station: 'furnace',
  input: migrateV17Slot(state.input),
  fuel: migrateV17Slot(state.fuel),
  output: migrateV17Slot(state.output),
  fuelTimeRemainingSecs: state.burnRemainingSecs,
  fuelTimeTotalSecs: state.burnRemainingSecs,
  cookProgressSecs: state.cookElapsedSecs,
})

type SessionV17MigrationFailure =
  | {
    readonly _tag: 'V17BrewingFuelOverflow'
    readonly fuelUnits: number
    readonly fuelItemCount: number
    readonly maxStackCount: number
  }
  | { readonly _tag: 'V17BrewingStackRejected'; readonly item: string; readonly error: ItemStackFailure }
  | { readonly _tag: 'V17BrewingStackUnencodable'; readonly item: string; readonly error: Schema.SchemaError }

const v17BrewingStack = (
  item: Parameters<typeof itemStack>[0],
  count: number,
): Result.Result<unknown, SessionV17MigrationFailure> =>
  Result.flatMap(
    Result.mapError(itemStack(item, count), (error) => ({ _tag: 'V17BrewingStackRejected' as const, item, error })),
    (stack) => Result.mapError(
      Schema.encodeResult(LegacyItemStackSchema)(stack),
      (error) => ({ _tag: 'V17BrewingStackUnencodable' as const, item, error }),
    ),
  )

// mx-gameplay 0.6's single-slot brewing stand -> mc-sim 0.11's `BrewingState`,
// in its v18 encoded form:
// - A brew in progress is completed now: its `output` becomes the bottle,
//   exactly as the old stand's completion replaced its input bottle. The old
//   build had already consumed the ingredient and one fuel unit when the brew
//   started, so both stay consumed and progress restarts at 0. Under
//   BREWING_DURATION_SECS (20 s) of brewing time is skipped.
// - The bottle goes to slot 0; slots 1 and 2 stay empty. Its item comes from
//   mx-gameplay's own `collectBrewingBottle`, so no potion table lives here.
// - Fuel: one old fuel unit paid for one brew, and one new fuel charge pays
//   for one brew, so `fuelCharges = min(fuelUnits, BREWING_MAX_FUEL_CHARGES)`.
//   The excess goes into the fuel slot as ceil(excess / BREWING_FUEL_CHARGES)
//   blaze powder: truncating would lose brews the player paid for, and
//   converting every unit to a blaze powder (or every powder to charges)
//   would multiply them by BREWING_FUEL_CHARGES; rounding up adds at most
//   BREWING_FUEL_CHARGES - 1 brews. A count over one stack is a typed failure.
const migrateV17Brewing = (
  stand: BrewingStandState,
): Result.Result<unknown, SessionV17MigrationFailure> => Result.gen(function* () {
  const completed: BrewingStandState = stand.brewing === undefined
    ? stand
    : { ...stand, bottle: { potion: stand.brewing.output }, brewing: undefined }

  let bottle: unknown = null
  if (completed.bottle !== undefined) {
    const [, collected] = collectBrewingBottle(completed)
    // A stand with a bottle and no brew in progress is always collectable
    // (mx-gameplay `collectBrewingBottle` rejects only 'Brewing' and 'Empty').
    if (collected._tag !== 'Collected') throw new Error(`v17 brewing bottle was not collectable: ${collected.reason}`)
    bottle = yield* v17BrewingStack(collected.returned.item, collected.returned.count)
  }

  const ingredient = completed.ingredient === undefined ? null : yield* v17BrewingStack(completed.ingredient, 1)

  const fuelCharges = Math.min(completed.fuelUnits, BREWING_MAX_FUEL_CHARGES)
  const fuelItemCount = Math.ceil((completed.fuelUnits - fuelCharges) / BREWING_FUEL_CHARGES)
  const maxStackCount = maxStackCountForItem(BREWING_FUEL_ITEM)
  if (fuelItemCount > maxStackCount) {
    return yield* Result.fail({
      _tag: 'V17BrewingFuelOverflow' as const,
      fuelUnits: completed.fuelUnits,
      fuelItemCount,
      maxStackCount,
    })
  }
  const fuel = fuelItemCount === 0 ? null : yield* v17BrewingStack(BREWING_FUEL_ITEM, fuelItemCount)

  return { bottles: [bottle, null, null], ingredient, fuel, fuelCharges, brewProgressSecs: 0 }
})

const migrateV17SessionHead = (
  payload: unknown,
): Result.Result<unknown, Schema.SchemaError | SessionV17MigrationFailure> =>
  Result.flatMap(Schema.decodeUnknownResult(V17SessionHeadSchema)(payload), (head) =>
    Result.map(migrateV17Brewing(head.state.brewing), (brewing) => ({
      ...head,
      state: {
        ...head.state,
        storage: {
          ...head.state.storage,
          inventory: { ...head.state.storage.inventory, slots: head.state.storage.inventory.slots.map(migrateV17Slot) },
          equipment: {
            ...head.state.storage.equipment,
            slots: Object.fromEntries(
              Object.entries(head.state.storage.equipment.slots).map(([slot, stack]) => [slot, migrateV17Slot(stack)]),
            ),
          },
        },
        containerStorage: {
          ...head.state.containerStorage,
          version: V18_CONTAINER_STORAGE_VERSION,
          containers: head.state.containerStorage.containers.map((container) => ({
            ...container,
            slots: container.slots.map(migrateV17Slot),
          })),
        },
        furnaces: head.state.furnaces.map((furnace) => ({
          ...furnace,
          state: migrateV17FurnaceState(furnace.state),
        })),
        brewing,
      },
    })))

// Built directly rather than through `defineFormatMigration` so a migration
// failure stays a typed `Result` failure instead of a thrown value.
const SESSION_V17_MIGRATION: SaveFormatMigration = {
  fromVersion: SaveFormatVersion(V17_SESSION_FORMAT_VERSION),
  migrate: migrateV17SessionHead,
}

const SESSION_V18_MIGRATION: SaveFormatMigration = {
  fromVersion: SaveFormatVersion(18),
  migrate: (payload) => Result.flatMap(
    Schema.decodeUnknownResult(Schema.StructWithRest(Schema.Struct({ state: Schema.Record(Schema.String, Schema.Unknown) }), V17Rest))(payload),
    (head) => Result.succeed({ ...head, state: { ...head.state, maps: { version: 1, nextId: 1, maps: [] }, worldSpawn: unknownWorldSpawnSnapshot() } }),
  ),
}

const SESSION_V19_MIGRATION: SaveFormatMigration = {
  fromVersion: SaveFormatVersion(19),
  // The head's shape is unchanged; `openSession` rebuilds the terrain.
  migrate: Result.succeed,
}

// Worlds saved before v21 were all played on normal.
const SESSION_V20_MIGRATION: SaveFormatMigration = {
  fromVersion: SaveFormatVersion(20),
  migrate: (payload) => Result.flatMap(
    Schema.decodeUnknownResult(Schema.StructWithRest(Schema.Struct({ metadata: Schema.Record(Schema.String, Schema.Unknown) }), V17Rest))(payload),
    (head) => Result.succeed({ ...head, metadata: { ...head.metadata, difficulty: 'normal' } }),
  ),
}

const SESSION_V21_MIGRATION: SaveFormatMigration = {
  fromVersion: SaveFormatVersion(21),
  // Every key of a v21 manifest names the head's own revision, which v22 still
  // accepts. The version keeps a v21 build from reading mixed revisions as damage.
  migrate: Result.succeed,
}

const V22RedstoneHeadSchema = Schema.StructWithRest(Schema.Struct({
  state: Schema.StructWithRest(Schema.Struct({ redstone: Schema.Record(Schema.String, Schema.Unknown) }), V17Rest),
}), V17Rest)

// A v22 build did not record the outputs, so its circuits start with them off once more.
const SESSION_V22_MIGRATION: SaveFormatMigration = {
  fromVersion: SaveFormatVersion(22),
  migrate: (payload) => Result.map(
    Schema.decodeUnknownResult(V22RedstoneHeadSchema)(payload),
    (head) => ({ ...head, state: { ...head.state, redstone: { ...head.state.redstone, outputs: [] } } }),
  ),
}

const SESSION_V23_MIGRATION: SaveFormatMigration = {
  fromVersion: SaveFormatVersion(23),
  migrate: migrateStackedShields,
}

const V24BrewingHeadSchema = Schema.StructWithRest(Schema.Struct({
  state: Schema.StructWithRest(Schema.Struct({ brewing: Schema.Unknown }), V17Rest),
}), V17Rest)

const SESSION_V24_MIGRATION: SaveFormatMigration = {
  fromVersion: SaveFormatVersion(24),
  migrate: (payload) => Result.flatMap(Schema.decodeUnknownResult(V24BrewingHeadSchema)(payload), (head) =>
    Result.map(Schema.decodeUnknownResult(BrewingStateSchema)(head.state.brewing), (brewing) => ({
      ...head,
      state: { ...head.state, brewing: brewingStateIsEmpty(brewing)
        ? { stands: [] }
        : { stands: [], unplaced: head.state.brewing } },
    }))),
}

// `defineFormat` only rejects a malformed name, version, or migration chain;
// all three are the constants above, so a failure here is a programming error.
export const SESSION_FORMAT: SaveFormat<SessionHead, unknown> = Result.getOrThrow(defineFormat({
  name: SESSION_FORMAT_NAME,
  version: SESSION_FORMAT_VERSION,
  schema: SessionHeadSchema,
  migrations: [SESSION_V17_MIGRATION, SESSION_V18_MIGRATION, SESSION_V19_MIGRATION, SESSION_V20_MIGRATION, SESSION_V21_MIGRATION, SESSION_V22_MIGRATION, SESSION_V23_MIGRATION, SESSION_V24_MIGRATION],
}))

type SessionManifestErrorFields = {
  readonly reason: 'duplicate-coordinate' | 'missing-chunk'
  readonly dimension: Dimension
  readonly coord: ChunkCoord
  readonly key: string
}

export type SessionManifestError = YieldableError &
  SessionManifestErrorFields & { readonly _tag: 'SessionManifestError' }

const SessionManifestErrorBase = Data.TaggedError('SessionManifestError')

// Instantiated explicitly: inferring from the annotation would take the
// error type itself, not the field union, as the constructor's argument.
export const SessionManifestError: new (fields: SessionManifestErrorFields) => SessionManifestError =
  SessionManifestErrorBase<SessionManifestErrorFields>

type SessionIncompatibleErrorFields = {
  readonly reason: 'future-version' | 'unsupported-version'
  readonly key: SaveKey
  readonly storedVersion: number
  readonly currentVersion: number
}

/** A stored session this build must neither read nor overwrite. It is not corrupt. */
export type SessionIncompatibleError = YieldableError &
  SessionIncompatibleErrorFields & { readonly _tag: 'SessionIncompatibleError' }

export const SessionIncompatibleError: new (fields: SessionIncompatibleErrorFields) => SessionIncompatibleError =
  Data.TaggedError('SessionIncompatibleError')

/** Why the checkpoint could not stand in for an unreadable live revision. */
export type SessionCheckpointFailure = 'absent' | SaveDecodeError | SessionIncompatibleError

type SessionCorruptErrorFields = {
  readonly sessionId: string
  readonly liveFailure: SaveDecodeError
  readonly checkpoint: SessionCheckpointFailure
}

export type SessionCorruptError = YieldableError &
  SessionCorruptErrorFields & { readonly _tag: 'SessionCorruptError' }

export const SessionCorruptError: new (fields: SessionCorruptErrorFields) => SessionCorruptError =
  Data.TaggedError('SessionCorruptError')

type SessionTerrainMigrationErrorFields = { readonly cause: unknown }

/** The terrain migration could not complete; nothing was written. */
export type SessionTerrainMigrationError = YieldableError &
  SessionTerrainMigrationErrorFields & { readonly _tag: 'SessionTerrainMigrationError' }

export const SessionTerrainMigrationError: new (fields: SessionTerrainMigrationErrorFields) => SessionTerrainMigrationError =
  Data.TaggedError('SessionTerrainMigrationError')

export type SessionPersistenceError =
  | SessionTerrainMigrationError
  | StorageError
  | SaveDecodeError
  | InstanceType<typeof SessionManifestError>
  | SessionIncompatibleError
  | SessionCorruptError

export type SessionOpenError =
  | StorageError
  | SessionIncompatibleError
  | SessionCorruptError
  | SessionTerrainMigrationError

const SESSION_KEY_PREFIX = 'mc-compose/session/'
const SESSION_HEAD_KEY_PATTERN = /^mc-compose\/session\/([^/]+)\/head$/u

const sessionKeyPrefix = (sessionId: string): string =>
  `${SESSION_KEY_PREFIX}${encodeURIComponent(sessionId)}/`

export const sessionHeadKey = (sessionId: string): SaveKey =>
  SaveKey(`${sessionKeyPrefix(sessionId)}head`)

// Neither checkpoint key matches SESSION_HEAD_KEY_PATTERN, so listing ignores
// them, and both share the session prefix that deleteSession removes.
const sessionCheckpointHeadKey = (sessionId: string): SaveKey =>
  SaveKey(`${sessionKeyPrefix(sessionId)}checkpoint/head`)

export const sessionChunkKey = (
  sessionId: string,
  revision: string,
  dimension: Dimension,
  coord: ChunkCoord,
): SaveKey =>
  SaveKey(
    `mc-compose/session/${encodeURIComponent(sessionId)}/revision/${encodeURIComponent(revision)}/dimension/${encodeURIComponent(dimension)}/chunk/${String(coord.cx)}/${String(coord.cz)}`,
  )

// `sessionChunkKey` with `checkpoint/` inserted. It names the revision, so it is
// revision-specific, as mc-save's checkpoint contract requires.
const sessionCheckpointChunkKey = (
  sessionId: string,
  revision: string,
  dimension: Dimension,
  coord: ChunkCoord,
): SaveKey =>
  SaveKey(
    `${sessionKeyPrefix(sessionId)}checkpoint/revision/${encodeURIComponent(revision)}/dimension/${encodeURIComponent(dimension)}/chunk/${String(coord.cx)}/${String(coord.cz)}`,
  )

const sessionIdFromHeadKey = (key: SaveKey): string | undefined => {
  const match = SESSION_HEAD_KEY_PATTERN.exec(key)
  if (match === null || match[1] === undefined) return undefined

  try {
    const sessionId = decodeURIComponent(match[1])
    return sessionHeadKey(sessionId) === key ? sessionId : undefined
  } catch {
    return undefined
  }
}

const decodeStoredRecord = <A, I>(
  format: SaveFormat<A, I>,
  stored: unknown,
): Effect.Effect<A, SaveDecodeError> =>
  Schema.decodeUnknownEffect(SaveEnvelopeSchema)(stored).pipe(
    Effect.mapError((cause) => new SaveDecodeError({
      format: format.name,
      version: 0,
      reason: 'the stored value is not a well-formed save envelope',
      cause,
    })),
    Effect.flatMap((envelope) => validateSaveEnvelope(envelope)),
    Effect.flatMap((envelope) => decodeSave(format, envelope)),
  )

const sealedRecord = <A, I>(format: SaveFormat<A, I>, value: A): Effect.Effect<SaveEnvelope, SaveDecodeError> =>
  encodeSave(format, value).pipe(
    Effect.flatMap((draft) => Effect.fromResult(sealSaveEnvelope(draft))),
    Effect.flatMap((envelope) => validateSaveEnvelope(envelope)),
  )

const sessionHeadDecodeError = (reason: string): SaveDecodeError =>
  new SaveDecodeError({ format: SESSION_FORMAT_NAME, version: SESSION_FORMAT_VERSION, reason })

type SessionChunkKeys = {
  readonly live: SaveKey
  readonly checkpoint: SaveKey
}

/** The revision a live chunk key of this session names; `undefined` for any other key. */
const revisionOfChunkKey = (sessionId: string, key: string): string | undefined => {
  const prefix = `${sessionKeyPrefix(sessionId)}revision/`
  if (!key.startsWith(prefix)) return undefined
  const [encoded = ''] = key.slice(prefix.length).split('/', 1)
  try {
    return decodeURIComponent(encoded)
  } catch {
    return undefined
  }
}

// Each manifest key must be the canonical live key of its own coordinate, so no
// manifest reaches outside its session and every live key has a checkpoint key.
// The revision it names is the one that last wrote the chunk, which is older
// than the head's own when later saves left the chunk alone.
const sessionManifestKeys = (
  sessionId: string,
  head: SessionHead,
): Result.Result<ReadonlyArray<SessionChunkKeys>, SaveDecodeError> => {
  if (head.sessionId !== sessionId) {
    return Result.fail(sessionHeadDecodeError(`the head belongs to session "${head.sessionId}"`))
  }
  const duplicate = duplicateManifestEntry(head.chunks)
  if (duplicate !== undefined) {
    return Result.fail(sessionHeadDecodeError(
      `the manifest lists ${coordId(duplicate.dimension, duplicate.coord)} more than once`,
    ))
  }
  const keys: Array<SessionChunkKeys> = []
  for (const entry of head.chunks) {
    const revision = revisionOfChunkKey(sessionId, entry.key) ?? head.revision
    const live = sessionChunkKey(sessionId, revision, entry.dimension, entry.coord)
    if (entry.key !== live) {
      return Result.fail(sessionHeadDecodeError(`the manifest key "${entry.key}" is not the chunk key "${live}"`))
    }
    keys.push({ live, checkpoint: sessionCheckpointChunkKey(sessionId, revision, entry.dimension, entry.coord) })
  }
  return Result.succeed(keys)
}

type DecodedSessionHead = { readonly head: SessionHead; readonly keys: ReadonlyArray<SessionChunkKeys> }

const decodeSessionHead = (
  sessionId: string,
  stored: unknown,
): Effect.Effect<DecodedSessionHead, SaveDecodeError> =>
  decodeStoredRecord(SESSION_FORMAT, stored).pipe(
    Effect.flatMap((head) =>
      Effect.fromResult(sessionManifestKeys(sessionId, head)).pipe(Effect.map((keys) => ({ head, keys })))),
  )

/**
 * mc-save hands its `chunkKey` callbacks a raw head and a live key. Every key
 * it maps was first returned by one of the `chunkKeysFromHead` callbacks, which
 * record each live key's checkpoint key here.
 */
const makeCheckpointKeyLookup = () => {
  const checkpointKeys = new Map<SaveKey, SaveKey>()
  return {
    remember: (keys: ReadonlyArray<SessionChunkKeys>): ReadonlyArray<SaveKey> => {
      for (const { live, checkpoint } of keys) checkpointKeys.set(live, checkpoint)
      return keys.map(({ live }) => live)
    },
    // A miss means mc-save mapped a key no callback returned: a broken contract, not stored data.
    checkpointKeyOf: (liveKey: SaveKey): SaveKey =>
      Option.getOrThrowWith(
        Option.fromNullishOr(checkpointKeys.get(liveKey)),
        () => new Error(`no checkpoint key was derived for "${liveKey}"`),
      ),
  }
}

const checkpointHeadOf = (head: SessionHead, keys: ReadonlyArray<SessionChunkKeys>): SessionHead => ({
  ...head,
  chunks: Arr.zipWith(head.chunks, keys, (entry, { checkpoint }) => ({ ...entry, key: checkpoint })),
})

const hasMigrationPath = <A, I>(format: SaveFormat<A, I>, version: number): boolean => {
  const migrations = format.migrations
  for (let from = version; from < format.version; from += 1) {
    if (migrations === undefined || !migrations.some((migration) => migration.fromVersion === from)) return false
  }
  return true
}

/**
 * Classify a stored record this build cannot read for version reasons.
 * Anything that is not a well-formed envelope of `format` is not classified
 * here: the regular decode reports it as a `SaveDecodeError`.
 */
const recordIncompatibility = <A, I>(
  format: SaveFormat<A, I>,
  key: SaveKey,
  stored: unknown,
): Option.Option<SessionIncompatibleError> => {
  const envelope = Schema.decodeUnknownResult(SaveEnvelopeSchema)(stored)
  if (Result.isFailure(envelope) || envelope.success.format !== format.name) return Option.none()
  const storedVersion = envelope.success.version
  const reason: Option.Option<SessionIncompatibleError['reason']> = isFromFuture(envelope.success, format.version)
    ? Option.some('future-version')
    : hasMigrationPath(format, storedVersion) ? Option.none() : Option.some('unsupported-version')
  return Option.map(reason, (incompatibility) => new SessionIncompatibleError({
    reason: incompatibility,
    key,
    storedVersion,
    currentVersion: format.version,
  }))
}

const chunkIncompatibility = (
  storage: StorageService,
  keys: ReadonlyArray<SaveKey>,
): Effect.Effect<Option.Option<SessionIncompatibleError>, StorageError> =>
  Effect.gen(function* () {
    for (const key of keys) {
      const stored = yield* storage.get(key)
      if (Option.isNone(stored)) continue
      const incompatible = recordIncompatibility(CHUNK_FORMAT, key, stored.value)
      if (Option.isSome(incompatible)) return incompatible
    }
    return Option.none()
  })

// Hands each record already read to mc-save once instead of reading it again;
// a write to the key drops the copy.
const prefetchedStorage = <Error>(
  storage: StorageService,
  records: ReadonlyArray<readonly [SaveKey, Option.Option<SaveEnvelope>]>,
): RevisionStorage<SaveKey, SaveEnvelope, StorageError | Error, never> => {
  const prefetched = new Map(records)
  return {
    get: (key) =>
      Effect.suspend(() => {
        const value = prefetched.get(key)
        if (value === undefined) return storage.get(key)
        prefetched.delete(key)
        return Effect.succeed(value)
      }),
    put: (key, value) =>
      Effect.suspend(() => {
        prefetched.delete(key)
        return storage.put(key, value)
      }),
    remove: (key) =>
      Effect.suspend(() => {
        prefetched.delete(key)
        return storage.remove(key)
      }),
  }
}

const chunkRecordError = (reason: string, version: number): SaveDecodeError =>
  new SaveDecodeError({ format: CHUNK_FORMAT.name, version, reason })

/**
 * A chunk record's envelope, format, version and checksum, without the chunk
 * schema decode. The checksum is sealed over what this format's encoder wrote,
 * so it catches damaged or altered bytes; the schema decode, which dominates a
 * chunk's load cost, then runs once, where `makeSessionChunkSource` loads it.
 */
const validateChunkRecord = (stored: unknown): Effect.Effect<SaveEnvelope, SaveDecodeError> => {
  const envelope = Schema.decodeUnknownResult(SaveEnvelopeSchema)(stored)
  if (Result.isFailure(envelope)) {
    return Effect.fail(chunkRecordError('the stored value is not a well-formed save envelope', 0))
  }
  const { format, version } = envelope.success
  if (format !== CHUNK_FORMAT.name) return Effect.fail(chunkRecordError(`the record belongs to format "${format}"`, version))
  if (isFromFuture(envelope.success, CHUNK_FORMAT.version) || !hasMigrationPath(CHUNK_FORMAT, version)) {
    return Effect.fail(chunkRecordError(`chunk format v${String(version)} cannot be read by this build`, version))
  }
  return validateSaveEnvelope(envelope.success)
}

const chunkRecordIntact = (stored: unknown): Effect.Effect<boolean> =>
  validateChunkRecord(stored).pipe(Effect.match({ onFailure: () => false, onSuccess: () => true }))

// The integrity metadata covers the payload, so two intact records with equal
// metadata hold the same payload.
const sameRecord = (left: SaveEnvelope, right: SaveEnvelope): boolean =>
  left.format === right.format &&
  left.version === right.version &&
  left.integrity.checksum === right.integrity.checksum &&
  left.integrity.byteLength === right.integrity.byteLength

export type OpenedSession =
  | { readonly _tag: 'Live'; readonly head: SessionHead }
  | { readonly _tag: 'Checkpoint'; readonly head: SessionHead; readonly liveFailure: SaveDecodeError }

type SessionRevision = 'live' | 'checkpoint'

// Located like mc-save's annotated head failures. No older revision is claimed:
// openSession sets that once the checkpoint opened.
const headFailureAt = (key: SaveKey, error: SaveDecodeError): SaveDecodeError =>
  new SaveDecodeError({
    format: error.format,
    version: error.version,
    reason: error.reason,
    record: { _tag: 'Head', key },
    repair: { lastHealthyRevisionAvailable: false, discardableChunkKeys: [] },
    ...(error.cause === undefined ? {} : { cause: error.cause }),
  })

/**
 * `None` when the revision's head is absent. For the checkpoint, the returned
 * head's manifest keys name the checkpoint chunk records.
 */
const readSessionRevision = (
  storage: StorageService,
  sessionId: string,
  revision: SessionRevision,
): Effect.Effect<
  Option.Option<Result.Result<SessionHead, SaveDecodeError | SessionIncompatibleError>>,
  StorageError
> => {
  const headKey = revision === 'live' ? sessionHeadKey(sessionId) : sessionCheckpointHeadKey(sessionId)
  const lookup = makeCheckpointKeyLookup()
  const chunkKeyOf = (liveKey: SaveKey): SaveKey => revision === 'live' ? liveKey : lookup.checkpointKeyOf(liveKey)
  return Effect.gen(function* () {
    const stored = yield* storage.get(headKey)
    if (Option.isNone(stored)) return Option.none()
    const incompatible = recordIncompatibility(SESSION_FORMAT, headKey, stored.value)
    if (Option.isSome(incompatible)) return Option.some(Result.fail(incompatible.value))
    // Decoded here because mc-save rebuilds a head failure without its cause,
    // which for a failed migration is the only account of what went wrong.
    const decodedHead = yield* Effect.result(decodeStoredRecord(SESSION_FORMAT, stored.value))
    if (Result.isFailure(decodedHead)) return Option.some(Result.fail(headFailureAt(headKey, decodedHead.failure)))

    const read = yield* loadRetainedRevision({
      storage: prefetchedStorage<never>(storage, [[headKey, stored]]),
      headKey,
      chunkKey: (_rawHead, key) => chunkKeyOf(key),
      // openSession re-annotates the live failure once the checkpoint opened.
      lastHealthyRevisionAvailable: false,
      // mc-save reads the prefetched record, which is the one decoded above.
      decodeHead: () => Effect.succeed(decodedHead.success),
      chunkKeysFromHead: (head) =>
        Effect.fromResult(sessionManifestKeys(sessionId, head)).pipe(Effect.map(lookup.remember)),
      // Only the verdict: a returned envelope would be held for every chunk.
      decodeChunk: (stored) => Effect.asVoid(validateChunkRecord(stored)),
      missingChunkError: (_head, key) => new SaveDecodeError({
        format: CHUNK_FORMAT.name,
        version: CHUNK_FORMAT.version,
        reason: `the manifest chunk "${key}" is missing`,
      }),
      keyToString: (key) => key,
    }).pipe(Effect.result)
    if (Result.isFailure(read)) {
      if (read.failure._tag === 'StorageError') return yield* Effect.fail(read.failure)
      return Option.some(Result.fail(read.failure))
    }
    // The head vanished between the two reads.
    if (Option.isNone(read.success)) return Option.none()
    const { head, failures } = read.success.value
    if (Arr.isReadonlyArrayNonEmpty(failures)) {
      // A newer build's chunk fails decoding like a corrupt one; re-reading the
      // failed chunks tells them apart.
      const incompatibleChunk = yield* chunkIncompatibility(
        storage,
        failures.flatMap(({ record }) => record?._tag === 'Chunk' ? [record.key] : []),
      )
      return Option.some(Result.fail(Option.isSome(incompatibleChunk)
        ? incompatibleChunk.value
        : Arr.headNonEmpty(failures)))
    }
    return Option.some(Result.succeed(revision === 'live' ? head : {
      ...head,
      chunks: head.chunks.map((entry) => ({ ...entry, key: lookup.checkpointKeyOf(SaveKey(entry.key)) })),
    }))
  })
}

// The live read cannot know whether the checkpoint will open, so the repair
// guidance is set once it has. Discardable keys follow mc-save's own rule.
const withHealthyCheckpoint = (error: SaveDecodeError): SaveDecodeError =>
  new SaveDecodeError({
    format: error.format,
    version: error.version,
    reason: error.reason,
    ...(error.record === undefined ? {} : { record: error.record }),
    ...(error.cause === undefined ? {} : { cause: error.cause }),
    repair: {
      lastHealthyRevisionAvailable: true,
      discardableChunkKeys: error.record?._tag === 'Chunk' ? [error.record.key] : [],
    },
  })

/**
 * Open the live revision, or its checkpoint when the live head or any live
 * chunk cannot be read. A session without a live head is absent even if a
 * checkpoint remains: saveSession only writes a checkpoint while replacing a
 * live head, so a lone checkpoint is the remainder of an interrupted delete.
 * An incompatible live head or chunk fails without consulting the checkpoint,
 * because opening an older copy would hide that a newer build owns this session.
 */
const readOpenedSession = (
  sessionId: string,
): Effect.Effect<Option.Option<OpenedSession>, SessionOpenError, StoragePort> =>
  Effect.gen(function* () {
    const storage = yield* StoragePort
    const live = yield* readSessionRevision(storage, sessionId, 'live')
    if (Option.isNone(live)) return Option.none()
    if (Result.isSuccess(live.value)) return Option.some<OpenedSession>({ _tag: 'Live', head: live.value.success })
    const liveFailure = live.value.failure
    if (liveFailure._tag === 'SessionIncompatibleError') return yield* Effect.fail(liveFailure)

    const checkpoint = yield* readSessionRevision(storage, sessionId, 'checkpoint')
    if (Option.isNone(checkpoint)) {
      return yield* new SessionCorruptError({ sessionId, liveFailure, checkpoint: 'absent' })
    }
    if (Result.isFailure(checkpoint.value)) {
      return yield* new SessionCorruptError({ sessionId, liveFailure, checkpoint: checkpoint.value.failure })
    }
    return Option.some<OpenedSession>({
      _tag: 'Checkpoint',
      head: checkpoint.value.success,
      liveFailure: withHealthyCheckpoint(liveFailure),
    })
  })

/**
 * `readOpenedSession`, then the one-time terrain migration for a session saved
 * before each dimension had its own generator. A multiplayer open does not
 * migrate: it may never reach the server, and the server owns the world if it
 * does, so the migration stays due for the next single-player open.
 */
export const openSession = (
  sessionId: string,
  { multiplayer = false }: { readonly multiplayer?: boolean } = {},
): Effect.Effect<Option.Option<OpenedSession>, SessionOpenError, StoragePort> =>
  Effect.gen(function* () {
    const storage = yield* StoragePort
    // Every record the migration reads, as first read: what its batch expects to
    // replace. Heads are always kept; chunks only once a head that needs the
    // migration has been read, which happens before that head's chunks are.
    const originals = new Map<SaveKey, Option.Option<SaveEnvelope>>()
    const headKeys: ReadonlySet<SaveKey> = new Set([sessionHeadKey(sessionId), sessionCheckpointHeadKey(sessionId)])
    let keepChunks = false
    const recordingStorage: StorageService = {
      ...storage,
      get: (key) =>
        Effect.suspend(() => {
          const known = originals.get(key)
          if (known !== undefined) return Effect.succeed(known)
          return storage.get(key).pipe(Effect.tap((stored) => Effect.sync(() => {
            const isHead = headKeys.has(key)
            if (isHead && Option.isSome(stored) && stored.value.version < DIMENSION_TERRAIN_FORMAT_VERSION) keepChunks = true
            if (isHead || keepChunks) originals.set(key, stored)
          })))
        }),
    }
    const opened = yield* readOpenedSession(sessionId).pipe(Effect.provideService(StoragePort, recordingStorage))
    if (Option.isNone(opened)) return opened
    const sourceKey = opened.value._tag === 'Live' ? sessionHeadKey(sessionId) : sessionCheckpointHeadKey(sessionId)
    // The opened revision was decoded from this head, so it was read and is present.
    const sourceHead = Option.getOrThrow(Option.getOrThrow(Option.fromUndefinedOr(originals.get(sourceKey))))
    if (multiplayer || sourceHead.version >= DIMENSION_TERRAIN_FORMAT_VERSION) return opened
    const head = yield* migrateTerrain(opened.value, sourceHead).pipe(
      Effect.provideService(StoragePort, recordingStorage),
      Effect.mapError((cause) => new SessionTerrainMigrationError({ cause })),
    )
    return Option.some<OpenedSession>({ ...opened.value, head })
  })

/**
 * The head `openSession` opened, so a caller that only needs the head still
 * recovers from the checkpoint. `openSession` also says which revision opened.
 */
export const loadSession = (
  sessionId: string,
): Effect.Effect<Option.Option<SessionHead>, SessionPersistenceError, StoragePort> =>
  openSession(sessionId).pipe(Effect.map(Option.map(({ head }) => head)))

export type UnavailableSession = {
  readonly sessionId: string
  readonly failure: SessionIncompatibleError | SessionCorruptError
}

export type SessionEntries = {
  readonly sessions: ReadonlyArray<SessionHead>
  readonly unavailable: ReadonlyArray<UnavailableSession>
}

/** `None` when no head is stored at `key`; the head's manifest keys are returned alongside it. */
const readSessionHead = (
  storage: StorageService,
  sessionId: string,
  key: SaveKey,
): Effect.Effect<
  Option.Option<Result.Result<
    { readonly head: SessionHead; readonly keys: ReadonlyArray<SessionChunkKeys> },
    SaveDecodeError | SessionIncompatibleError
  >>,
  StorageError
> =>
  Effect.gen(function* () {
    const stored = yield* storage.get(key)
    if (Option.isNone(stored)) return Option.none()
    const incompatible = recordIncompatibility(SESSION_FORMAT, key, stored.value)
    if (Option.isSome(incompatible)) return Option.some(Result.fail(incompatible.value))
    const decoded = yield* Effect.result(decodeSessionHead(sessionId, stored.value))
    return Option.some(Result.mapError(decoded, (error) => headFailureAt(key, error)))
  })

type ListedSession = Result.Result<SessionHead, UnavailableSession>

const listSessionEntry = (
  storage: StorageService,
  sessionId: string,
): Effect.Effect<Option.Option<ListedSession>, StorageError> =>
  Effect.gen(function* () {
    const live = yield* readSessionHead(storage, sessionId, sessionHeadKey(sessionId))
    if (Option.isNone(live)) return Option.none()
    if (Result.isSuccess(live.value)) {
      return Option.some<ListedSession>(Result.succeed(live.value.success.head))
    }
    const liveFailure = live.value.failure
    if (liveFailure._tag === 'SessionIncompatibleError') {
      return Option.some<ListedSession>(Result.fail({ sessionId, failure: liveFailure }))
    }

    const checkpoint = yield* readSessionHead(storage, sessionId, sessionCheckpointHeadKey(sessionId))
    const corrupt = (failure: SessionCheckpointFailure): Option.Option<ListedSession> =>
      Option.some(Result.fail({
        sessionId,
        failure: new SessionCorruptError({ sessionId, liveFailure, checkpoint: failure }),
      }))
    if (Option.isNone(checkpoint)) return corrupt('absent')
    if (Result.isFailure(checkpoint.value)) return corrupt(checkpoint.value.failure)
    const { head, keys } = checkpoint.value.success
    return Option.some<ListedSession>(Result.succeed(checkpointHeadOf(head, keys)))
  })

const listSessionHeads = (): Effect.Effect<ReadonlyArray<ListedSession>, StorageError, StoragePort> =>
  Effect.gen(function* () {
    const storage = yield* StoragePort
    const keys = yield* storage.keys
    const sessionIds = keys
      .map(sessionIdFromHeadKey)
      .filter((sessionId): sessionId is string => sessionId !== undefined)
      .sort()

    const entries = yield* Effect.forEach(sessionIds, (sessionId) => listSessionEntry(storage, sessionId))
    return entries.flatMap(Option.toArray)
  })

/**
 * Enumerate sessions by their heads in lexical session id order, ignoring
 * malformed keys. A session whose live head is unreadable is listed by its
 * checkpoint head when that one decodes. Chunks are not read here, so a chunk
 * that turns out unreadable is reported by `openSession`.
 */
export const listSessionEntries = (): Effect.Effect<SessionEntries, StorageError, StoragePort> =>
  listSessionHeads().pipe(Effect.map((entries) => {
    const [sessions, unavailable] = Arr.partition(entries, (entry) => entry)
    return { sessions, unavailable }
  }))

/** Remove every record belonging to one encoded session key prefix, checkpoint included. */
export const deleteSession = (
  sessionId: string,
): Effect.Effect<void, StorageError, StoragePort> =>
  Effect.gen(function* () {
    const storage = yield* StoragePort
    const prefix = sessionKeyPrefix(sessionId)
    const keys = yield* storage.keys
    yield* Effect.forEach(
      keys.filter((key) => key.startsWith(prefix)),
      (key) => storage.remove(key),
      { discard: true },
    )
  })

const SIZED_RECORDS_PER_READ = 64

/** The sealed size of every stored session record, checkpoints included. */
export const storedSessionBytes = (): Effect.Effect<number, StorageError, StoragePort> =>
  Effect.gen(function* () {
    const storage = yield* StoragePort
    const keys = (yield* storage.keys).filter((key) => key.startsWith(SESSION_KEY_PREFIX))
    let bytes = 0
    for (const batch of Arr.chunksOf(keys, SIZED_RECORDS_PER_READ)) {
      for (const envelope of Arr.getSomes(yield* storage.readBatch(batch))) bytes += envelope.integrity.byteLength
    }
    return bytes
  })

type SessionRevisionInput = {
  readonly sessionId: string
  readonly revision: string
  readonly metadata: SessionMetadata
  readonly state: SessionState
  readonly onProgress?: (chunk: number, total: number) => void
  /** How long the save may work before a frame runs; 2 ms when omitted. */
  readonly yieldBudgetMillis?: () => number
}

export type SaveSessionInput = SessionRevisionInput & {
  readonly chunks: ReadonlyArray<DimensionChunk>
}

/** A chunk whose content is produced only when a save writes it. */
export type DeferredDimensionChunk = {
  readonly dimension: Dimension
  readonly coord: ChunkCoord
  /** Must return the same content on every call. */
  readonly restore: () => ChunkWithBlockStates
}

/** `revision` must be an id no earlier save of the session used. */
export type SaveSessionChangesInput = SessionRevisionInput & {
  /**
   * The live revision the page last opened or saved, `undefined` when there is
   * none it can build on: a new world, or one opened from its checkpoint.
   */
  readonly baseRevision: string | undefined
  readonly changed: ReadonlyArray<DeferredDimensionChunk>
  /** Every other chunk of the world, each as `baseRevision` holds it. */
  readonly unchanged: ReadonlyArray<DeferredDimensionChunk>
}

type StoredSessionHead = {
  readonly record: Option.Option<SaveEnvelope>
  /** `None` when the record is absent or does not decode. */
  readonly decoded: Option.Option<DecodedSessionHead>
}

const readStoredHead = (
  storage: StorageService,
  sessionId: string,
  key: SaveKey,
): Effect.Effect<StoredSessionHead, StorageError> =>
  Effect.gen(function* () {
    const record = yield* storage.get(key)
    if (Option.isNone(record)) return { record, decoded: Option.none() }
    const decoded = yield* Effect.result(decodeSessionHead(sessionId, record.value))
    return { record, decoded: Result.getSuccess(decoded) }
  })

/** The live head a save is about to replace; one an incompatible build wrote refuses the save. */
const readReplaceableHead = (
  storage: StorageService,
  sessionId: string,
): Effect.Effect<StoredSessionHead, StorageError | SessionIncompatibleError> =>
  Effect.gen(function* () {
    const key = sessionHeadKey(sessionId)
    const live = yield* readStoredHead(storage, sessionId, key)
    const incompatible = Option.flatMap(live.record, (record) => recordIncompatibility(SESSION_FORMAT, key, record))
    if (Option.isSome(incompatible)) return yield* Effect.fail(incompatible.value)
    return live
  })

type KeyedRecord = { readonly key: SaveKey; readonly envelope: SaveEnvelope }

/** The longest a save works before it lets a frame run, unless the caller allows more. */
const DEFAULT_YIELD_BUDGET_MILLIS = 2

/**
 * Yields to a macrotask once the work since the last yield has used up the
 * budget, which is read anew each time so a running save can be hurried.
 * Effect's own yield every 2048 operations cannot split a single encode.
 */
const makeSliceYield = (budgetMillis: () => number = () => DEFAULT_YIELD_BUDGET_MILLIS): Effect.Effect<void> => {
  let sliceStart: number | undefined
  return Effect.gen(function* () {
    sliceStart ??= yield* browserClock.monotonicSecs
    if (((yield* browserClock.monotonicSecs) - sliceStart) * 1000 < budgetMillis()) return
    yield* Effect.yieldNow
    sliceStart = yield* browserClock.monotonicSecs
  })
}

/**
 * The named live records under their checkpoint keys, or `None` when one is
 * absent or damaged: an incomplete revision never replaces the checkpoint.
 */
const copyLiveRecords = (
  storage: StorageService,
  keys: ReadonlyArray<SessionChunkKeys>,
  pause: Effect.Effect<void>,
): Effect.Effect<Option.Option<ReadonlyArray<KeyedRecord>>, StorageError | SessionIncompatibleError> =>
  Effect.gen(function* () {
    const records = Arr.zip(keys, yield* storage.readBatch(keys.map(({ live }) => live)))
    // Before any damage is judged: a newer build's chunk refuses the save even beside a damaged one.
    for (const [{ live }, record] of records) {
      const incompatible = Option.flatMap(record, (stored) => recordIncompatibility(CHUNK_FORMAT, live, stored))
      if (Option.isSome(incompatible)) return yield* Effect.fail(incompatible.value)
    }
    const copies: Array<KeyedRecord> = []
    for (const [{ checkpoint }, record] of records) {
      yield* pause
      if (Option.isNone(record) || !(yield* chunkRecordIntact(record.value))) return Option.none()
      copies.push({ key: checkpoint, envelope: record.value })
    }
    return Option.some(copies)
  })

const chunkManifestEntry = (
  { sessionId, revision }: SessionRevisionInput,
  { dimension, coord }: DeferredDimensionChunk,
): SessionChunkManifestEntry => ({ dimension, coord, key: sessionChunkKey(sessionId, revision, dimension, coord) })

const sessionHeadOf = (
  { sessionId, revision, metadata, state }: SessionRevisionInput,
  chunks: ReadonlyArray<SessionChunkManifestEntry>,
): SessionHead => ({ sessionId, revision, metadata, state, chunks })

/** Encoding a chunk is synchronous CPU work, so `pause` lets the frame loop render in between. */
const sealChunks = (
  input: SessionRevisionInput,
  chunks: ReadonlyArray<DeferredDimensionChunk>,
  pause: Effect.Effect<void>,
): Effect.Effect<ReadonlyArray<KeyedRecord>, SaveDecodeError> =>
  Effect.suspend(() => {
    let completed = 0
    input.onProgress?.(0, chunks.length)
    return Effect.forEach(chunks, (chunk) =>
      pause.pipe(
        Effect.flatMap(() => sealedRecord(CHUNK_FORMAT, chunk.restore())),
        Effect.map((envelope) => {
          input.onProgress?.(++completed, chunks.length)
          return { key: SaveKey(chunkManifestEntry(input, chunk).key), envelope }
        }),
      ))
  })

/**
 * Publish `next` in one batch, so a failure at any point leaves the stored
 * session as it was. Both heads must still be the ones read: another page that
 * saved in between, or a database that was deleted and recreated, fails the
 * whole batch. Records that neither head names afterwards are removed.
 */
const commitRevision = (
  storage: StorageService,
  { next, live, checkpoint, copies, chunks }: {
    readonly next: { readonly head: SessionHead; readonly envelope: SaveEnvelope }
    readonly live: StoredSessionHead
    readonly checkpoint: StoredSessionHead
    /** The records `live` adds to the checkpoint; `None` leaves the checkpoint as it is. */
    readonly copies: Option.Option<ReadonlyArray<KeyedRecord>>
    readonly chunks: ReadonlyArray<KeyedRecord>
  },
): Effect.Effect<void, StorageError | SaveDecodeError> =>
  Effect.gen(function* () {
    const { sessionId } = next.head
    const nextKeys = yield* Effect.fromResult(sessionManifestKeys(sessionId, next.head))
    const keysOf = ({ decoded }: StoredSessionHead): ReadonlyArray<SessionChunkKeys> =>
      Option.match(decoded, { onNone: () => [], onSome: ({ keys }) => keys })
    const nextCheckpointKeys = keysOf(Option.isSome(copies) ? live : checkpoint)
    const named = new Set([
      ...nextKeys.map((keys) => keys.live),
      ...nextCheckpointKeys.map((keys) => keys.checkpoint),
    ])
    const obsolete = [
      ...keysOf(live).map((keys) => keys.live),
      ...keysOf(checkpoint).map((keys) => keys.checkpoint),
    ].filter((key) => !named.has(key))

    const put = ({ key, envelope }: KeyedRecord): StorageMutation => ({ _tag: 'Put', key, envelope })
    const checkpointMutations: ReadonlyArray<StorageMutation> = Option.isSome(copies) && Option.isSome(live.record)
      ? [...copies.value.map(put), {
        _tag: 'Put',
        key: sessionCheckpointHeadKey(sessionId),
        envelope: live.record.value,
        expected: checkpoint.record,
      }]
      : []
    yield* storage.commitBatch([
      ...checkpointMutations,
      ...chunks.map(put),
      { _tag: 'Put', key: sessionHeadKey(sessionId), envelope: next.envelope, expected: live.record },
      ...obsolete.map((key): StorageMutation => ({ _tag: 'Remove', key })),
    ])
  })

/**
 * Write every chunk under the new revision. The replaced live revision becomes
 * the checkpoint when all of it is readable; otherwise the checkpoint stays,
 * since it may then be the better copy.
 */
const replaceRevision = (
  storage: StorageService,
  input: SessionRevisionInput,
  contents: ReadonlyArray<DeferredDimensionChunk>,
): Effect.Effect<SessionHead, StorageError | SaveDecodeError | SessionIncompatibleError> =>
  Effect.gen(function* () {
    const pause = makeSliceYield(input.yieldBudgetMillis)
    const live = yield* readReplaceableHead(storage, input.sessionId)
    const copies = Option.isNone(live.decoded)
      ? Option.none<ReadonlyArray<KeyedRecord>>()
      : yield* copyLiveRecords(storage, live.decoded.value.keys, pause)
    const checkpoint = yield* readStoredHead(storage, input.sessionId, sessionCheckpointHeadKey(input.sessionId))
    const head = sessionHeadOf(input, contents.map((chunk) => chunkManifestEntry(input, chunk)))
    const envelope = yield* sealedRecord(SESSION_FORMAT, head)
    const chunks = yield* sealChunks(input, contents, pause)
    yield* commitRevision(storage, { next: { head, envelope }, live, checkpoint, copies, chunks })
    return head
  })

/**
 * Write only the changed chunks, and point the manifest at the stored records
 * of the others. `None`, with nothing written, when the live revision is not
 * the base (another page saved, or the database was recreated) or a record the
 * checkpoint still needs cannot be read; every chunk must then be written.
 */
const extendRevision = (
  storage: StorageService,
  input: Omit<SaveSessionChangesInput, 'unchanged'> & { readonly unchanged: ReadonlyArray<Pick<DeferredDimensionChunk, 'dimension' | 'coord'>> },
  forceRevision = false,
): Effect.Effect<Option.Option<SessionHead>, StorageError | SaveDecodeError | SessionIncompatibleError> =>
  Effect.gen(function* () {
    const live = yield* readReplaceableHead(storage, input.sessionId)
    if (Option.isNone(live.record) || Option.isNone(live.decoded)) return Option.none()
    const base = live.decoded.value
    if (base.head.revision !== input.baseRevision) return Option.none()

    const stored = new Map(base.head.chunks.map((entry) => [coordId(entry.dimension, entry.coord), entry]))
    const kept: Array<SessionChunkManifestEntry> = []
    for (const { dimension, coord } of input.unchanged) {
      const entry = stored.get(coordId(dimension, coord))
      if (entry === undefined) return Option.none()
      kept.push(entry)
    }
    // Coordinates are unique, so equal counts mean the same chunks.
    if (!forceRevision && input.changed.length === 0 && kept.length === base.head.chunks.length) {
      const repeated = yield* sealedRecord(SESSION_FORMAT, {
        ...sessionHeadOf(input, base.head.chunks),
        revision: base.head.revision,
      })
      if (sameRecord(repeated, live.record.value)) return Option.some(base.head)
    }

    const checkpoint = yield* readStoredHead(storage, input.sessionId, sessionCheckpointHeadKey(input.sessionId))
    const copied = new Set(Option.match(checkpoint.decoded, {
      onNone: (): ReadonlyArray<SaveKey> => [],
      onSome: ({ keys }) => keys.map((key) => key.live),
    }))
    const pause = makeSliceYield(input.yieldBudgetMillis)
    const copies = yield* copyLiveRecords(storage, base.keys.filter((key) => !copied.has(key.live)), pause)
    if (Option.isNone(copies)) return Option.none()

    const head = sessionHeadOf(input, [...kept, ...input.changed.map((chunk) => chunkManifestEntry(input, chunk))])
    const envelope = yield* sealedRecord(SESSION_FORMAT, head)
    const chunks = yield* sealChunks(input, input.changed, pause)
    const committed = yield* Effect.result(
      commitRevision(storage, { next: { head, envelope }, live, checkpoint, copies, chunks }),
    )
    if (Result.isSuccess(committed)) return Option.some(head)
    // A batch that lost the race for the head is told from one that storage
    // refused by reading the head again.
    const current = yield* storage.get(sessionHeadKey(input.sessionId)).pipe(Effect.mapError(() => committed.failure))
    if (Option.isSome(current) && sameRecord(current.value, live.record.value)) {
      return yield* Effect.fail(committed.failure)
    }
    return Option.none()
  })

export type SealedSessionJournal = {
  readonly head: SaveEnvelope
  readonly chunks: ReadonlyArray<{ readonly dimension: Dimension; readonly envelope: SaveEnvelope }>
}

export const sealSessionJournal = (input: SaveSessionInput): Effect.Effect<SealedSessionJournal, SaveDecodeError> =>
  Effect.gen(function* () {
    const head = yield* sealedRecord(SESSION_FORMAT, sessionHeadOf(input, []))
    const chunks = yield* Effect.forEach(input.chunks, ({ dimension, chunk }) =>
      Effect.map(sealedRecord(CHUNK_FORMAT, chunk), (envelope) => ({ dimension, envelope })))
    return { head, chunks }
  })

export const decodeSessionJournal = (
  sessionId: string,
  revision: string,
  journal: SealedSessionJournal,
): Effect.Effect<SaveSessionInput, SaveDecodeError | SessionIncompatibleError | SessionManifestError> =>
  Effect.gen(function* () {
    const key = sessionHeadKey(sessionId)
    const headVersion = recordIncompatibility(SESSION_FORMAT, key, journal.head)
    if (Option.isSome(headVersion)) return yield* Effect.fail(headVersion.value)
    const { head } = yield* decodeSessionHead(sessionId, journal.head)
    if (head.revision !== revision || head.chunks.length !== 0) {
      return yield* Effect.fail(sessionHeadDecodeError('the journal head does not match its revision'))
    }
    const chunks = yield* Effect.forEach(journal.chunks, ({ dimension, envelope }) => Effect.gen(function* () {
      const incompatible = recordIncompatibility(CHUNK_FORMAT, key, envelope)
      if (Option.isSome(incompatible)) return yield* Effect.fail(incompatible.value)
      const chunk = chunkSnapshotOf(yield* decodeStoredRecord(CHUNK_FORMAT, envelope))
      return { dimension, chunk }
    }))
    const input = { sessionId, revision, metadata: head.metadata, state: head.state, chunks }
    yield* rejectDuplicateCoordinates(sessionHeadOf(input, chunks.map(({ dimension, chunk }) =>
      chunkManifestEntry(input, { dimension, coord: chunk.coord, restore: () => chunk }))))
    return input
  })

export type JournalAdoption = 'adopted' | 'already-adopted' | 'discarded' | 'damaged'

export const adoptSessionChanges = (
  input: SaveSessionInput,
  follows: ReadonlyArray<string | null>,
): Effect.Effect<JournalAdoption, SessionPersistenceError, StoragePort> => Effect.gen(function* () {
  const storage = yield* StoragePort
  const changed = input.chunks.map(({ dimension, chunk }): DeferredDimensionChunk =>
    ({ dimension, coord: chunk.coord, restore: () => chunk }))
  const changedKeys = new Set(changed.map(({ dimension, coord }) => coordId(dimension, coord)))
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const live = yield* readReplaceableHead(storage, input.sessionId)
    const checkpoint = yield* readStoredHead(storage, input.sessionId, sessionCheckpointHeadKey(input.sessionId))
    if (Option.isSome(live.record) && Option.isNone(live.decoded)) return 'damaged'
    if (Option.isNone(live.record)) {
      if (Option.isSome(checkpoint.record) || !follows.includes(null)) return 'discarded'
      const replaced = yield* Effect.result(replaceRevision(storage, input, changed))
      if (Result.isSuccess(replaced)) return 'adopted'
      if (!(replaced.failure instanceof StorageError)) return yield* Effect.fail(replaced.failure)
      const after = yield* readReplaceableHead(storage, input.sessionId)
      if (Option.isNone(after.record)) return yield* Effect.fail(replaced.failure)
      continue
    }
    if (Option.isNone(live.decoded)) return 'damaged'
    const base = live.decoded.value
    if (base.head.revision === input.revision) return 'already-adopted'
    if (!follows.includes(base.head.revision)) return 'discarded'
    const intact = yield* copyLiveRecords(storage, base.keys, Effect.void)
    if (Option.isNone(intact)) return 'damaged'
    const unchanged = base.head.chunks.filter(({ dimension, coord }) => !changedKeys.has(coordId(dimension, coord)))
    const extended = yield* extendRevision(storage, { ...input, baseRevision: base.head.revision, changed, unchanged }, true)
    if (Option.isSome(extended)) return 'adopted'
    const after = yield* readReplaceableHead(storage, input.sessionId)
    if (Option.isNone(after.record)) continue
    if (Option.isNone(after.decoded) || after.decoded.value.head.revision === base.head.revision) return 'damaged'
  }
  return yield* Effect.fail(new StorageError({ operation: 'commitBatch', cause: 'journal adoption exceeded the retry limit' }))
})

/**
 * Replace the stored session with `chunks` in one batch, keeping the previous
 * healthy live revision as its checkpoint. A live head or chunk written by an
 * incompatible build fails the save before anything is written.
 *
 * The fiber yields to the event loop between chunks, so `input.chunks` must not
 * change while the save runs; world export passes views of the archived chunks,
 * which are never written into.
 */
export const saveSession = (
  input: SaveSessionInput,
): Effect.Effect<SessionHead, SessionPersistenceError, StoragePort> =>
  Effect.gen(function* () {
    const chunks = input.chunks.map(({ dimension, chunk }): DeferredDimensionChunk =>
      ({ dimension, coord: chunk.coord, restore: () => chunk }))
    yield* rejectDuplicateCoordinates(sessionHeadOf(input, chunks.map((chunk) => chunkManifestEntry(input, chunk))))
    return yield* replaceRevision(yield* StoragePort, input, chunks)
  })

/**
 * `saveSession` that writes only what changed since `baseRevision`, and nothing
 * when neither the state nor a chunk did. When the stored session is no longer
 * that revision, the same call writes every chunk once instead. Returns the
 * head that is live afterwards, whose revision is the next save's base.
 */
export const saveSessionChanges = (
  input: SaveSessionChangesInput,
): Effect.Effect<SessionHead, SessionPersistenceError, StoragePort> =>
  Effect.gen(function* () {
    const chunks = [...input.unchanged, ...input.changed]
    yield* rejectDuplicateCoordinates(sessionHeadOf(input, chunks.map((chunk) => chunkManifestEntry(input, chunk))))
    const storage = yield* StoragePort
    const extended = input.baseRevision === undefined ? Option.none() : yield* extendRevision(storage, input)
    return Option.isSome(extended) ? extended.value : yield* replaceRevision(storage, input, chunks)
  })

/** How many records one sweep transaction removes, so none holds the database for long. */
const SWEEP_BATCH_SIZE = 256

/**
 * Remove the session's chunk records that neither head names, left by a save
 * that stopped part way or a head that stopped decoding. Nothing is removed
 * unless the live head decodes and the checkpoint head is absent or decodes.
 *
 * Every save that adds a chunk record moves the live head in the same batch, so
 * each removal expects both heads as they were read before the keys were
 * listed, and fails once another page has saved. Must not overlap a save of
 * this page.
 */
export const sweepSessionRecords = (
  sessionId: string,
): Effect.Effect<void, StorageError, StoragePort> =>
  Effect.gen(function* () {
    const storage = yield* StoragePort
    const headKey = sessionHeadKey(sessionId)
    const checkpointHeadKey = sessionCheckpointHeadKey(sessionId)
    const live = yield* readStoredHead(storage, sessionId, headKey)
    const checkpoint = yield* readStoredHead(storage, sessionId, checkpointHeadKey)
    if (Option.isNone(live.record) || Option.isNone(live.decoded)) return
    if (Option.isSome(checkpoint.record) && Option.isNone(checkpoint.decoded)) return

    // A checkpoint head lists live keys; its records are under the derived ones.
    const named = new Set<SaveKey>([
      ...live.decoded.value.keys.map((keys) => keys.live),
      ...Option.match(checkpoint.decoded, {
        onNone: () => [],
        onSome: ({ keys }) => keys.map((key) => key.checkpoint),
      }),
    ])
    const prefix = sessionKeyPrefix(sessionId)
    const unnamed = (yield* storage.keys).filter((key) =>
      (key.startsWith(`${prefix}revision/`) || key.startsWith(`${prefix}checkpoint/revision/`)) && !named.has(key))

    const keepHeads: ReadonlyArray<StorageMutation> = [
      { _tag: 'Put', key: headKey, envelope: live.record.value, expected: live.record },
      Option.match(checkpoint.record, {
        onNone: (): StorageMutation => ({ _tag: 'Remove', key: checkpointHeadKey, expected: checkpoint.record }),
        onSome: (envelope): StorageMutation =>
          ({ _tag: 'Put', key: checkpointHeadKey, envelope, expected: checkpoint.record }),
      }),
    ]
    for (let start = 0; start < unnamed.length; start += SWEEP_BATCH_SIZE) {
      yield* storage.commitBatch([
        ...keepHeads,
        ...unnamed.slice(start, start + SWEEP_BATCH_SIZE).map((key): StorageMutation => ({ _tag: 'Remove', key })),
      ])
    }
  })

const coordId = (dimension: Dimension, coord: ChunkCoord): string =>
  `${dimension}:${String(coord.cx)},${String(coord.cz)}`

const duplicateManifestEntry = (
  entries: ReadonlyArray<SessionChunkManifestEntry>,
): SessionChunkManifestEntry | undefined => {
  const coords = new Set<string>()
  for (const entry of entries) {
    const id = coordId(entry.dimension, entry.coord)
    if (coords.has(id)) return entry
    coords.add(id)
  }
  return undefined
}

export type LoadedSessionChunks = {
  readonly source: ChunkSource
  readonly chunks: ReadonlyArray<DimensionChunk>
}

const loadManifestChunk = (
  entry: SessionChunkManifestEntry,
): Effect.Effect<DimensionChunk, SessionPersistenceError, StoragePort> =>
  Effect.gen(function* () {
    const loaded = yield* loadFrom(CHUNK_FORMAT, SaveKey(entry.key))
    if (Option.isNone(loaded)) {
      return yield* new SessionManifestError({
        reason: 'missing-chunk',
        dimension: entry.dimension,
        coord: entry.coord,
        key: entry.key,
      })
    }
    return { dimension: entry.dimension, chunk: chunkSnapshotOf(loaded.value) }
  })

/** Read and decode every chunk the manifest names, in manifest order. */
export const loadSessionChunks = (
  head: SessionHead,
): Effect.Effect<ReadonlyArray<DimensionChunk>, SessionPersistenceError, StoragePort> =>
  Effect.forEach(head.chunks, loadManifestChunk)

const rejectDuplicateCoordinates = (head: SessionHead): Effect.Effect<void, SessionManifestError> => {
  const duplicate = duplicateManifestEntry(head.chunks)
  return duplicate === undefined
    ? Effect.void
    : Effect.fail(new SessionManifestError({
      reason: 'duplicate-coordinate',
      dimension: duplicate.dimension,
      coord: duplicate.coord,
      key: duplicate.key,
    }))
}

/**
 * `loadSessionChunks` for a caller that keeps its own form of each chunk:
 * nothing here holds a chunk after `accept` returns.
 */
export const forEachSessionChunk = (
  head: SessionHead,
  accept: (saved: DimensionChunk) => void,
): Effect.Effect<void, SessionPersistenceError, StoragePort> =>
  rejectDuplicateCoordinates(head).pipe(Effect.andThen(Effect.forEach(
    head.chunks,
    (entry) => loadManifestChunk(entry).pipe(Effect.map(accept)),
    { discard: true },
  )))

/** Validate and preload the manifest so streaming never reaches asynchronous storage. */
export const makeSessionChunkSource = (
  head: SessionHead,
  dimension: Dimension,
  fallback: ChunkSource,
): Effect.Effect<LoadedSessionChunks, SessionPersistenceError, StoragePort> =>
  Effect.gen(function* () {
    yield* rejectDuplicateCoordinates(head)

    const savedChunks = new Map(
      (yield* loadSessionChunks(head)).map((saved) => [coordId(saved.dimension, saved.chunk.coord), saved]),
    )

    return {
      source: (coord) => {
        const saved = savedChunks.get(coordId(dimension, coord))
        return saved === undefined
          ? fallback(coord)
          : Effect.sync(() => chunkSnapshotOf(saved.chunk))
      },
      chunks: [...savedChunks.values()].map(({ dimension: savedDimension, chunk }) => ({
        dimension: savedDimension,
        chunk: chunkSnapshotOf(chunk),
      })),
    }
  })

/**
 * Publish the opened revision with rebuilt terrain in one batch: the new
 * chunks and head, and a checkpoint holding the revision as it was. `storage`
 * must answer a second read of a key with what the first one returned.
 */
const migrateTerrain = (opened: OpenedSession, sourceHead: SaveEnvelope) =>
  Effect.gen(function* () {
    const storage = yield* StoragePort
    const head = opened.head
    const { sessionId } = head
    const sources = makeSessionTerrainSources(NoiseSeed(head.state.seed))
    const saved = yield* makeSessionChunkSource(head, head.state.dimension, sources[head.state.dimension])
    const terrain = yield* restoreDimensionTerrain(sources, saved.chunks, protectedTerrainChunks(head.state, saved.chunks))
    const reconciled = yield* reconcileTerrainMigrationState(head.state, terrain, sources)
    // Unique, because a checkpoint can be recovered again after a later live revision is damaged.
    const revision = `${head.revision}-terrain-${crypto.randomUUID()}`
    const entries = reconciled.chunks.map(({ dimension, chunk }) => ({
      entry: { dimension, coord: chunk.coord, key: sessionChunkKey(sessionId, revision, dimension, chunk.coord) },
      chunk,
    }))
    const migrated: SessionHead = { ...head, revision, state: reconciled.state, chunks: entries.map(({ entry }) => entry) }
    const mutations = new Map<SaveKey, StorageMutation>()
    const put = (key: SaveKey, envelope: SaveEnvelope) =>
      storage.get(key).pipe(Effect.map((expected) => {
        mutations.set(key, { _tag: 'Put', key, envelope, expected })
      }))
    const remove = (key: SaveKey) =>
      storage.get(key).pipe(Effect.map((expected) => {
        mutations.set(key, { _tag: 'Remove', key, expected })
      }))
    const checkpointHeadKey = sessionCheckpointHeadKey(sessionId)
    // A checkpoint that opened is already the copy to keep; only a live revision replaces it.
    if (opened._tag === 'Live') {
      const previous = yield* readSessionHead(storage, sessionId, checkpointHeadKey)
      if (Option.isSome(previous) && Result.isSuccess(previous.value)) {
        for (const { checkpoint } of previous.value.success.keys) yield* remove(checkpoint)
      }
      for (const { dimension, coord, key } of head.chunks) {
        // `makeSessionChunkSource` loaded every manifest record.
        const envelope = Option.getOrThrow(yield* storage.get(SaveKey(key)))
        yield* put(sessionCheckpointChunkKey(sessionId, head.revision, dimension, coord), envelope)
        yield* remove(SaveKey(key))
      }
    }
    yield* put(checkpointHeadKey, sourceHead)
    for (const { entry, chunk } of entries) {
      yield* put(SaveKey(entry.key), yield* saveBatchEntry(CHUNK_FORMAT, SaveKey(entry.key), chunk).prepare)
    }
    const headKey = sessionHeadKey(sessionId)
    yield* put(headKey, yield* saveBatchEntry(SESSION_FORMAT, headKey, migrated).prepare)
    yield* storage.commitBatch([...mutations.values()])
    return migrated
  })

/** `snapshotResidentChunks` without the copies: references to what the store published. */
export const peekResidentChunks = (
  store: Pick<ChunkStoreApi, 'loadedCoords' | 'peek'>,
): Effect.Effect<ReadonlyArray<ReadonlyChunkWithBlockStates>> =>
  Effect.gen(function* () {
    const coords = yield* store.loadedCoords
    const chunks = yield* Effect.forEach(coords, store.peek)
    return chunks.filter((chunk): chunk is ReadonlyChunkWithBlockStates => chunk !== undefined)
  })

export const snapshotResidentChunks = (
  store: Pick<ChunkStoreApi, 'loadedCoords' | 'snapshot'>,
): Effect.Effect<ReadonlyArray<ChunkWithBlockStates>> =>
  Effect.gen(function* () {
    const coords = yield* store.loadedCoords
    const snapshots = yield* Effect.forEach(coords, store.snapshot)
    return snapshots.filter((chunk): chunk is ChunkWithBlockStates => chunk !== undefined)
  })
