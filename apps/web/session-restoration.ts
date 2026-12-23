import { Data, Effect, Option, Result, Schema } from 'effect'
import { blockIdOf, ChunkAxis, chunkCoord, type ChunkCoord } from '@nerima-games/mc-kernel'
import {
  blockIndex,
  CHUNK_FORMAT,
  CHUNK_HEIGHT,
  CHUNK_SIZE_XZ,
  ChunkCapacity,
  chunkSnapshotOf,
  generatedDimensionChunkSource,
  makeChunkStore,
  type Chunk,
  type ChunkStoreError,
  type NoiseSeed,
  type ChunkWithBlockStates,
  type ChunkSource,
  type Dimension,
} from '@nerima-games/mc-worldgen'
import { containerIdAt, PlayerServiceSnapshotSchema, type PlayerPose, type PlayerStorage } from '@nerima-games/mc-sim'
import type { GameplayOwnerInitialState, MobRoster, PlayerVitals } from '@nerima-games/mx-gameplay'

import { endPortalClearance } from './end-portal-clearance'
import { poseOfPlayerOwner } from './owner-backed-services'
import type { DimensionChunk, OpenedSession, SessionOpenError, SessionState } from './session-persistence'

/** What the owners hold before anything is loaded: the generated world's own state. */
export type GeneratedOwnerState = Readonly<{
  pose: PlayerPose
  dimension: Dimension
  storage: PlayerStorage
  vitals: PlayerVitals
}>

/**
 * The initial state of the owners the host reads through its views. A loaded
 * session seeds them with its saved values; a new one with the generated
 * world's spawn, storage and vitals, since mx-gameplay's no-argument
 * registrations would start the player at the origin rather than on the
 * generated surface. The entity roster is the one `initializeSessionWorld`
 * merged from every saved dimension (empty for a new session).
 *
 * The saved pose is plain numbers, so it is decoded with the player owner's
 * schema rather than asserted to be a `PlayerPose`.
 */
export const gameplayOwnerInitialState = (
  loaded: Pick<SessionState, 'dimension' | 'player' | 'storage' | 'vitals' | 'villagers' | 'brewing' | 'statusEffects' | 'crops' | 'maps'> | undefined,
  generated: GeneratedOwnerState,
  entities: MobRoster,
): Result.Result<GameplayOwnerInitialState, Schema.SchemaError> => {
  if (loaded === undefined) {
    return Result.succeed({
      playerPose: generated.pose,
      dimension: generated.dimension,
      playerStorage: generated.storage,
      vitals: generated.vitals,
      entities,
      droppedItems: { items: [] },
    })
  }
  return Result.map(
    Schema.decodeUnknownResult(PlayerServiceSnapshotSchema)({
      pose: {
        feetPosition: { dimension: loaded.dimension, ...loaded.player.feetPosition },
        yawRadians: loaded.player.yawRadians,
        pitchRadians: loaded.player.pitchRadians,
      },
    }),
    (player) => ({
      playerPose: poseOfPlayerOwner(player),
      dimension: player.pose.feetPosition.dimension,
      playerStorage: loaded.storage,
      vitals: loaded.vitals,
      entities,
      droppedItems: { items: [] },
      villagerTrades: loaded.villagers.trades,
      brewing: loaded.brewing,
      statusEffects: loaded.statusEffects,
      crops: loaded.crops,
      maps: loaded.maps,
    }),
  )
}

export type InitialWorldRestoreActions<State> = {
  readonly restoreContainerStorage: (state: State) => Promise<unknown>
  readonly addCreativeStartingItems: () => Promise<unknown>
}

/**
 * The parts of the initial world that are not owner state. The player, its
 * storage, vitals and entities start in the owners
 * (`gameplayOwnerInitialState`), so only the local container storage is
 * restored here, and the creative starter items go through the inventory view.
 */
export const restoreInitialWorld = async <State>(
  state: State | undefined,
  isCreativeMode: boolean,
  actions: InitialWorldRestoreActions<State>,
): Promise<void> => {
  if (state !== undefined) {
    await actions.restoreContainerStorage(state)
  } else if (isCreativeMode) {
    await actions.addCreativeStartingItems()
  }
}

export type LoadedSessionServiceRestoreActions<State> = {
  readonly restoreTime: (state: State) => Promise<unknown>
  readonly restoreWeather: (state: State) => Promise<unknown>
  readonly restoreStatusEffects: (state: State) => Promise<unknown>
  readonly restoreEnderDragon: (state: State) => Promise<unknown>
}

export const restoreLoadedSessionServices = async <State>(
  state: State | undefined,
  actions: LoadedSessionServiceRestoreActions<State>,
): Promise<void> => {
  if (state === undefined) return

  await actions.restoreTime(state)
  await actions.restoreWeather(state)
  await actions.restoreStatusEffects(state)
  await actions.restoreEnderDragon(state)
}

export const makeSessionChunkSourceFor = (
  dimension: Dimension,
  persistedChunks: ReadonlyMap<string, ChunkWithBlockStates>,
  generatedSource: ChunkSource,
): ChunkSource => (coord) => {
  const persisted = persistedChunks.get(
    `${dimension}:${String(coord.cx)},${String(coord.cz)}`,
  )
  return persisted === undefined
    ? generatedSource(coord)
    : Effect.sync(() => chunkSnapshotOf(persisted))
}

export type SessionTerrainSources = Readonly<Record<Dimension, ChunkSource>>

export const makeSessionTerrainSources = (seed: NoiseSeed, multiplayer: boolean): SessionTerrainSources => {
  const overworld = generatedDimensionChunkSource(seed, 'overworld')
  return {
    overworld,
    // A multiplayer server (mc-server 0.2.0) generates its Nether with the
    // overworld generator, and the client must stand on the terrain it checks.
    nether: multiplayer ? overworld : generatedDimensionChunkSource(seed, 'nether'),
    end: generatedDimensionChunkSource(seed, 'end'),
  }
}

type TerrainPosition = SessionState['player']['feetPosition']
type TerrainError = ChunkStoreError | Schema.SchemaError | Effect.Error<ReturnType<ChunkSource>>

const coordKey = (dimension: Dimension, coord: ChunkCoord): string =>
  `${dimension}:${String(coord.cx)},${String(coord.cz)}`

// The wither snapshot types its dimension as a string.
const positionKey = (dimension: string, at: { readonly x: number; readonly z: number }): string =>
  `${dimension}:${String(Math.floor(at.x / CHUNK_SIZE_XZ))},${String(Math.floor(at.z / CHUNK_SIZE_XZ))}`

const containerLocationOf = (id: string) => {
  const match = /^(overworld|nether|end):(-?\d+),(-?\d+),(-?\d+)$/u.exec(id)
  if (match === null) return Option.none()
  const dimension = match[1] as Dimension
  const at = { x: Number(match[2]), y: Number(match[3]), z: Number(match[4]) }
  return Object.values(at).every(Number.isSafeInteger) && containerIdAt(dimension, at) === id
    ? Option.some({ dimension, at })
    : Option.none()
}

/**
 * The chunks the terrain migration must keep even when no block in them was
 * edited, because saved state is attached to a position inside them. State
 * that names no position (the brewing stand, a container id that is not a
 * location) keeps every saved chunk, since any of them may hold its block.
 */
export const protectedTerrainChunks = (
  state: SessionState,
  savedChunks: ReadonlyArray<DimensionChunk>,
): ReadonlySet<string> => {
  const keys = new Set<string>()
  const protect = (dimension: Dimension, at: { readonly x: number; readonly z: number }): void => {
    keys.add(positionKey(dimension, at))
  }
  const { brewing } = state
  let unlocated = brewing.bottles.some((bottle) => bottle !== undefined)
    || brewing.ingredient !== undefined || brewing.fuel !== undefined
    || brewing.fuelCharges !== 0 || brewing.brewProgressSecs !== 0
  for (const dimension of ['overworld', 'nether', 'end'] satisfies ReadonlyArray<Dimension>) {
    for (const entity of state.entities[dimension].entities) {
      if (entity.kind === 'dropped_item' || entity.kind === 'experience_orb') protect(dimension, entity.feetPosition)
    }
  }
  for (const vehicle of state.vehicles ?? []) {
    protect(vehicle.dimension, vehicle.position)
    if (vehicle.id === state.mountedVehicleId) protect(state.dimension, state.player.feetPosition)
  }
  for (const container of state.containerStorage.containers) {
    const location = containerLocationOf(container.id)
    if (Option.isNone(location)) unlocated = true
    else protect(location.value.dimension, location.value.at)
  }
  for (const furnace of state.furnaces) protect(furnace.dimension, furnace.position)
  for (const lever of state.redstone.levers) protect(lever.dimension, lever.position)
  for (const portal of state.portals) protect(portal.dimension, portal.position)
  for (const crop of state.crops.crops) protect(crop.dimension, crop.position)
  for (const resident of state.villagers.residents) protect(resident.dimension, resident.feetPosition)
  for (const frame of state.end.frames) protect('end', frame.position)
  if (state.end.exitPortalMaterialized) {
    for (const cell of endPortalClearance()) protect('end', cell)
  }
  if (unlocated) for (const { dimension, chunk } of savedChunks) keys.add(coordKey(dimension, chunk.coord))
  return keys
}

const materializeTerrain = (generated: Chunk): Effect.Effect<ChunkWithBlockStates, ChunkStoreError> =>
  Effect.gen(function* () {
    const store = yield* makeChunkStore(() => Effect.succeed(generated), ChunkCapacity(1))
    yield* store.load(generated.coord)
    // This private one-chunk store has just loaded this coordinate and cannot evict it.
    const snapshot = Option.getOrThrow(Option.fromUndefinedOr(yield* store.snapshot(generated.coord)))
    return { ...generated, ...snapshot }
  })

// The fields a saved chunk record holds; generator-only markers are not saved.
const encodeSavedTerrain = ({ coord, blocks, blockStates, biomes }: ChunkWithBlockStates | Chunk) =>
  Effect.fromResult(Schema.encodeUnknownResult(CHUNK_FORMAT.schema)({ coord, blocks, blockStates, biomes })).pipe(
    Effect.map((encoded) => JSON.stringify(encoded)),
  )

/**
 * Rebuild the chunks of a dimension with its own generator that are still
 * exactly what the overworld generator made, which is how the Nether and the End
 * were generated before they had their own. A chunk that differs in any way was
 * edited, or already has its dimension's terrain, and is kept.
 */
export const restoreDimensionTerrain = (
  sources: SessionTerrainSources,
  savedChunks: ReadonlyArray<DimensionChunk>,
  protectedChunks: ReadonlySet<string>,
): Effect.Effect<{ chunks: ReadonlyArray<DimensionChunk>; rebuiltKeys: ReadonlySet<string> }, TerrainError> =>
  Effect.gen(function* () {
  const chunks: Array<DimensionChunk> = []
  const rebuiltKeys = new Set<string>()
  for (const saved of savedChunks) {
    const { dimension, chunk } = saved
    const key = coordKey(dimension, chunk.coord)
    if (sources[dimension] === sources.overworld || protectedChunks.has(key)
      || (yield* encodeSavedTerrain(chunk)) !== (yield* encodeSavedTerrain(yield* sources.overworld(chunk.coord)))) {
      chunks.push(saved)
      continue
    }
    chunks.push({ dimension, chunk: yield* materializeTerrain(yield* sources[dimension](chunk.coord)) })
    rebuiltKeys.add(key)
  }
  return { chunks, rebuiltKeys }
})

type SessionTerrainMigrationUnsafePositionFields = {
  readonly dimension: Dimension
  readonly position: TerrainPosition
}
export const SessionTerrainMigrationUnsafePosition: new (
  fields: SessionTerrainMigrationUnsafePositionFields,
) => Error & { readonly _tag: 'SessionTerrainMigrationUnsafePosition' } & SessionTerrainMigrationUnsafePositionFields =
  Data.TaggedError('SessionTerrainMigrationUnsafePosition')<SessionTerrainMigrationUnsafePositionFields>

/** The spot in `chunk` closest to `original` with solid ground and a 3x3 of air two blocks high. */
const safeTerrainPosition = (chunk: ChunkWithBlockStates, original: TerrainPosition): TerrainPosition | undefined => {
  // Full, non-hazardous terrain blocks; air is the only accepted body cell.
  const air = Option.getOrThrow(blockIdOf('air'))
  const floors = new Set<number>(
    (['stone', 'netherrack', 'end_stone', 'obsidian'] as const).map((type) => Option.getOrThrow(blockIdOf(type))),
  )
  const originX = chunk.coord.cx * CHUNK_SIZE_XZ
  const originZ = chunk.coord.cz * CHUNK_SIZE_XZ
  const distance = (at: { readonly x: number; readonly z: number }): number =>
    (originX + at.x + 0.5 - original.x) ** 2 + (originZ + at.z + 0.5 - original.z) ** 2
  const inner = CHUNK_SIZE_XZ - 2
  const columns = Array.from({ length: inner ** 2 }, (_, index) => ({
    x: 1 + Math.floor(index / inner),
    z: 1 + (index % inner),
  })).sort((a, b) => distance(a) - distance(b))
  const floorHeights = Array.from({ length: CHUNK_HEIGHT - 2 }, (_, y) => y)
    .sort((a, b) => Math.abs(a + 1 - original.y) - Math.abs(b + 1 - original.y))
  const hasHeadroom = (x: number, y: number, z: number): boolean =>
    [-1, 0, 1].every((dx) => [-1, 0, 1].every((dz) =>
      chunk.blocks[blockIndex(x + dx, y + 1, z + dz)] === air
        && chunk.blocks[blockIndex(x + dx, y + 2, z + dz)] === air))
  for (const y of floorHeights) {
    for (const { x, z } of columns) {
      const floor = chunk.blocks[blockIndex(x, y, z)]
      if (floor !== undefined && floors.has(floor) && hasHeadroom(x, y, z)) {
        return { x: originX + x + 0.5, y: y + 1, z: originZ + z + 0.5 }
      }
    }
  }
  return undefined
}

const NEIGHBOR_OFFSETS = [[0, 0], [-1, 0], [0, -1], [0, 1], [1, 0], [-1, -1], [-1, 1], [1, -1], [1, 1]] as const

/**
 * A landing spot in the player's chunk or one of its neighbours. The End is
 * void away from its island, so the origin chunk is the last candidate. A
 * generated chunk the player lands in joins the save.
 */
const relocatePlayer = (
  sources: SessionTerrainSources,
  chunks: ReadonlyArray<DimensionChunk>,
  dimension: Dimension,
  original: TerrainPosition,
) => Effect.gen(function* () {
  const cx = Math.floor(original.x / CHUNK_SIZE_XZ)
  const cz = Math.floor(original.z / CHUNK_SIZE_XZ)
  const candidates = [...NEIGHBOR_OFFSETS.map(([dx, dz]) => [cx + dx, cz + dz] as const), [0, 0] as const]
  for (const [x, z] of candidates) {
    const coord = chunkCoord(ChunkAxis(x), ChunkAxis(z))
    const saved = chunks.find((entry) =>
      entry.dimension === dimension && entry.chunk.coord.cx === x && entry.chunk.coord.cz === z)
    const chunk = saved?.chunk ?? (yield* materializeTerrain(yield* sources[dimension](coord)))
    const position = safeTerrainPosition(chunk, original)
    if (position !== undefined) return { position, added: saved === undefined ? [{ dimension, chunk }] : [] }
  }
  return yield* Effect.fail(new SessionTerrainMigrationUnsafePosition({ dimension, position: original }))
})

/** Fit the saved state to rebuilt terrain: move the player, and drop mobs and withers standing in it. */
export const reconcileTerrainMigrationState = (
  state: SessionState,
  terrain: { readonly chunks: ReadonlyArray<DimensionChunk>; readonly rebuiltKeys: ReadonlySet<string> },
  sources: SessionTerrainSources,
): Effect.Effect<
  { state: SessionState; chunks: ReadonlyArray<DimensionChunk> },
  TerrainError | InstanceType<typeof SessionTerrainMigrationUnsafePosition>
> => Effect.gen(function* () {
  const affected = (dimension: string, at: { readonly x: number; readonly z: number }): boolean =>
    terrain.rebuiltKeys.has(positionKey(dimension, at))
  const relocation = affected(state.dimension, state.player.feetPosition)
    ? yield* relocatePlayer(sources, terrain.chunks, state.dimension, state.player.feetPosition)
    : undefined
  const entities = (dimension: Dimension): SessionState['entities'][Dimension] => ({
    ...state.entities[dimension],
    entities: state.entities[dimension].entities.filter((entity) => !affected(dimension, entity.feetPosition)),
  })
  const wither = state.wither === undefined ? undefined : {
    ...state.wither,
    withers: state.wither.withers.filter((boss) => !affected(boss.dimension, boss.snapshot.state.feetPosition)),
    skulls: state.wither.skulls.filter((skull) => !affected(skull.dimension, skull.position)),
  }
  const migrated: SessionState = {
    ...state,
    player: relocation === undefined ? state.player : { ...state.player, feetPosition: relocation.position },
    entities: { overworld: entities('overworld'), nether: entities('nether'), end: entities('end') },
    ...(wither === undefined ? {} : { wither }),
  }
  return { state: migrated, chunks: [...terrain.chunks, ...(relocation?.added ?? [])] }
})

export const SESSION_CHECKPOINT_OPENED_MESSAGE =
  'The latest save could not be read. The previous save was opened instead.'
export const SESSION_FUTURE_VERSION_MESSAGE = 'This world was saved by a newer version and cannot be opened.'
export const SESSION_UNSUPPORTED_VERSION_MESSAGE =
  'This world was saved by an older version that can no longer be opened.'
export const SESSION_CORRUPT_MESSAGE = 'This world could not be read, and no earlier save of it could be opened.'
export const SESSION_STORAGE_FAILURE_MESSAGE = 'Saved worlds could not be read from browser storage.'
export const SESSION_TERRAIN_MIGRATION_MESSAGE =
  'The terrain of this world could not be updated. The save was left unchanged.'

/** What the player is told after a session opened; `None` when the latest save opened. */
export const sessionOpenNotice = (opened: OpenedSession): Option.Option<string> =>
  opened._tag === 'Checkpoint' ? Option.some(SESSION_CHECKPOINT_OPENED_MESSAGE) : Option.none()

/** The `loadError` query value the game sends the title screen when a session cannot be opened. */
export type SessionLoadError =
  | 'future-version-session'
  | 'unsupported-version-session'
  | 'corrupt-session'
  | 'session-storage-failure'
  | 'terrain-migration-session'

export const sessionLoadErrorOf = (error: SessionOpenError): SessionLoadError => {
  switch (error._tag) {
    case 'SessionIncompatibleError':
      return error.reason === 'future-version' ? 'future-version-session' : 'unsupported-version-session'
    case 'SessionCorruptError':
      return 'corrupt-session'
    case 'StorageError':
      return 'session-storage-failure'
    case 'SessionTerrainMigrationError':
      return 'terrain-migration-session'
  }
}

const SESSION_LOAD_ERROR_MESSAGES: Readonly<Record<SessionLoadError, string>> = {
  'future-version-session': SESSION_FUTURE_VERSION_MESSAGE,
  'unsupported-version-session': SESSION_UNSUPPORTED_VERSION_MESSAGE,
  'corrupt-session': SESSION_CORRUPT_MESSAGE,
  'session-storage-failure': SESSION_STORAGE_FAILURE_MESSAGE,
  'terrain-migration-session': SESSION_TERRAIN_MIGRATION_MESSAGE,
}

export const sessionOpenFailureMessage = (error: SessionOpenError): string =>
  SESSION_LOAD_ERROR_MESSAGES[sessionLoadErrorOf(error)]

const isSessionLoadError = (value: string): value is SessionLoadError =>
  Object.hasOwn(SESSION_LOAD_ERROR_MESSAGES, value)

/** The message for a `loadError` query value; `None` for a value this module did not produce. */
export const sessionLoadErrorMessage = (value: string | null): Option.Option<string> =>
  value !== null && isSessionLoadError(value) ? Option.some(SESSION_LOAD_ERROR_MESSAGES[value]) : Option.none()
