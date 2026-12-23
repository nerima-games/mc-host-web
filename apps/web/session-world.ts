import { Array as Arr, Effect, Option, Result } from 'effect'
import { BlockAxis } from '@nerima-games/mc-kernel'
import { bonusChestChunkSource, bonusChestPlan } from './bonus-chest'
import {
  chunkSnapshotOf,
  NoiseSeed,
  type ChunkWithBlockStates,
  type ChunkSource,
  type Dimension,
} from '@nerima-games/mc-worldgen'
import { EntitySerial, type EntitySerialExhausted } from '@nerima-games/mc-sim'
import {
  isDroppedItemBehaviour,
  isHostileMobSnapshot,
  makeGeneratedWorld,
  repairRoster,
  type GameplayEntityRoster,
  type MobBehaviour,
  type MobEntity,
  type MobRoster,
} from '@nerima-games/mx-gameplay'

import type { DroppedItemLifetimeTracker } from './dropped-item-lifetime'
import type { DroppedItemMetadata } from './dropped-item-metadata'
import {
  normalizePersistedEntityRosters,
  persistedItemDropLifetime,
  type DimensionChunk,
  type PersistedEntityRoster,
  type SessionHead,
  type SessionState,
} from './session-persistence'
import { makeSessionChunkSourceFor, makeSessionTerrainSources } from './session-restoration'

const newWorldSpawnColumn = (seed: number, chunkSource: ChunkSource): Promise<{ readonly x: BlockAxis; readonly z: BlockAxis }> =>
  Effect.runPromise(Effect.gen(function* () {
    const world = yield* makeGeneratedWorld<MobBehaviour>({ seed, chunkSource, dimension: 'overworld' })
    const { feetPosition } = yield* world.player.pose
    return { x: BlockAxis(Math.floor(feetPosition.x)), z: BlockAxis(Math.floor(feetPosition.z)) }
  }))

const SAVED_DIMENSIONS: ReadonlyArray<Dimension> = ['overworld', 'nether', 'end']

/**
 * A loaded behaviour as the entities owner stores it. The save format carries
 * two host-only details the owner schema rejects: a dropped item's lifetime
 * (`elapsedSecs`, which `droppedItemLifetime` tracks instead) and a hostile
 * mob's absent inner behaviour, which JSON writes as `null` and the loader
 * turns back into an own `undefined` key. Neither changes the behaviour.
 */
const ownerBehaviourOf = (behaviour: MobBehaviour): MobBehaviour => {
  if (isDroppedItemBehaviour(behaviour)) {
    return {
      _tag: 'DroppedItem',
      item: behaviour.item,
      count: behaviour.count,
      durability: behaviour.durability,
      ...(behaviour.eligibleFromFrame === undefined ? {} : { eligibleFromFrame: behaviour.eligibleFromFrame }),
      ...(behaviour.customName === undefined ? {} : { customName: behaviour.customName }),
      ...(behaviour.enchantments === undefined ? {} : { enchantments: behaviour.enchantments }),
    }
  }
  if (isHostileMobSnapshot(behaviour) && behaviour.behaviour === undefined) {
    const { behaviour: _absent, ...withoutInner } = behaviour
    return withoutInner
  }
  return behaviour
}

export type SessionEntityRosterEntitiesDiscarded = Readonly<{
  _tag: 'SessionEntityRosterEntitiesDiscarded'
  discarded: number
}>

export type SessionEntityRosterMergeFailure = EntitySerialExhausted | SessionEntityRosterEntitiesDiscarded

export type SessionWorldInitialization<World> = {
  readonly bonusChest: Option.Option<import('@nerima-games/mc-worldgen').SpawnAnchoredPlan>
  readonly activeSeed: number
  /**
   * True when the server's seed differs from the loaded session's. The saved
   * chunks were generated from another seed, so they are not read, and the
   * host must not write this world over the saved one.
   */
  readonly savingSuspended: boolean
  readonly initialKnownChunks: ReadonlyArray<DimensionChunk>
  readonly restored: { readonly chunks: ReadonlyArray<DimensionChunk> } | undefined
  readonly world: World
  readonly chunkSourceFor: (dimension: Dimension) => ChunkSource
  readonly rememberRetainedChunk: (chunk: DimensionChunk) => void
  /**
   * Every dimension's saved roster as one roster, each entity carrying its
   * dimension: the entities owner's initial state.
   */
  readonly entities: MobRoster
  /**
   * The entities owner split back into the saved per-dimension rosters, with
   * the dropped-item lifetimes and metadata the host tracks.
   */
  readonly snapshotEntityRosters: (owner: GameplayEntityRoster) => SessionState['entities']
}

export const initializeSessionWorld = async <
  World,
  Head extends { readonly state: Pick<SessionHead['state'], 'seed' | 'entities'> } = SessionHead,
>(context: {
  readonly loadedSession: Option.Option<Head>
  readonly initialDimension: Dimension
  readonly worldSeed: number
  readonly bonusChestEnabled?: boolean
  /** The seed a multiplayer server announced; it owns the world and wins over a saved seed. */
  readonly serverSeed?: number | undefined
  readonly loadSavedChunks: (
    session: Head,
    dimension: Dimension,
    fallback: ChunkSource,
  ) => Promise<{ readonly chunks: ReadonlyArray<DimensionChunk> }>
  readonly makeWorld: (input: {
    readonly seed: number
    readonly chunkSource: ChunkSource
    readonly dimension: Dimension
  }) => Promise<World>
  readonly restoreEntities: (world: World, roster: PersistedEntityRoster) => void
  readonly snapshotEntities: (world: World) => MobRoster
  readonly droppedItemLifetime: DroppedItemLifetimeTracker
  readonly droppedItemMetadata: Map<string, DroppedItemMetadata>
  readonly droppedItemMetadataKey: (dimension: Dimension, entityId: string) => string
  readonly droppedItemMetadataFromBehaviour: (behaviour: unknown) => DroppedItemMetadata
}): Promise<Result.Result<SessionWorldInitialization<World>, SessionEntityRosterMergeFailure>> => {
  const savedSeed = Option.isSome(context.loadedSession) ? context.loadedSession.value.state.seed : undefined
  const savingSuspended = context.serverSeed !== undefined && savedSeed !== undefined && savedSeed !== context.serverSeed
  const activeSeed = context.serverSeed ?? savedSeed ?? context.worldSeed
  const terrain = makeSessionTerrainSources(NoiseSeed(activeSeed))
  const bonusChest = context.bonusChestEnabled === true && Option.isNone(context.loadedSession) && context.serverSeed === undefined
    ? bonusChestPlan(activeSeed, await newWorldSpawnColumn(activeSeed, terrain.overworld))
    : Option.none()
  const sources = {
    overworld: Option.isSome(bonusChest) ? bonusChestChunkSource(activeSeed, bonusChest.value) : terrain.overworld,
    // A multiplayer server (mc-server 0.2.0) generates its Nether with the
    // overworld generator, and the client must stand on the terrain it checks.
    nether: context.serverSeed === undefined ? terrain.nether : terrain.overworld,
    end: terrain.end,
  }
  const restored = Option.isSome(context.loadedSession) && !savingSuspended
    ? await context.loadSavedChunks(context.loadedSession.value, context.initialDimension, sources[context.initialDimension])
    : undefined
  const initialKnownChunks = (restored?.chunks ?? []).map(({ dimension, chunk }) => ({
    dimension,
    chunk: chunkSnapshotOf(chunk),
  }))
  const persistedChunks = new Map<string, ChunkWithBlockStates>(
    (restored?.chunks ?? []).map(({ dimension, chunk }) => [
      `${dimension}:${String(chunk.coord.cx)},${String(chunk.coord.cz)}`,
      chunk,
    ]),
  )
  const chunkSourceFor = (dimension: Dimension): ChunkSource =>
    makeSessionChunkSourceFor(dimension, persistedChunks, sources[dimension])
  const rememberRetainedChunk = ({ dimension, chunk }: DimensionChunk): void => {
    persistedChunks.set(`${dimension}:${String(chunk.coord.cx)},${String(chunk.coord.cz)}`, chunkSnapshotOf(chunk))
  }
  const world = await context.makeWorld({
    seed: activeSeed,
    chunkSource: chunkSourceFor(context.initialDimension),
    dimension: context.initialDimension,
  })
  const restoredEntityRosters = normalizePersistedEntityRosters(
    Option.isSome(context.loadedSession) ? context.loadedSession.value.state.entities : undefined,
  )
  // Each saved roster goes through the world's entity manager first, which
  // repairs it the way any loaded roster is repaired (mob behaviours included).
  const canonicalRosters = SAVED_DIMENSIONS.map((dimension) => {
    context.restoreEntities(world, restoredEntityRosters[dimension])
    return { dimension, roster: context.snapshotEntities(world) }
  })
  // Saves written before the entities owner kept one id space per dimension,
  // so one id can name an entity in two dimensions. That is valid data in the
  // old format, not an invalid value, so it is migrated rather than rejected:
  // the host roster's own restore repair (mx-gameplay `repairRoster`) keeps the
  // id for its first holder (overworld, nether, end) and mints every later
  // holder a fresh `<kind>-<serial>` id that no saved entity uses, starting at
  // the highest saved serial, which is also the shared counter from here on.
  const tagged = canonicalRosters.flatMap(({ dimension, roster }) =>
    roster.entities.map((entity) => ({ dimension, entity })))
  const nextSerial = canonicalRosters.reduce(
    (highest, { roster }) => roster.nextSerial > highest ? roster.nextSerial : highest,
    EntitySerial(0),
  )
  const merged = repairRoster<MobBehaviour>(
    { entities: tagged.map(({ entity }) => entity), nextSerial },
    (_kind, behaviour) => behaviour,
  )
  if (Result.isFailure(merged)) return Result.fail(merged.failure)
  // Entities are matched to their dimensions by position, which holds only
  // while the repair keeps every entity.
  if (merged.success.repair.discarded > 0) {
    return Result.fail({ _tag: 'SessionEntityRosterEntitiesDiscarded', discarded: merged.success.repair.discarded })
  }
  const entities = Arr.zipWith(
    tagged,
    merged.success.roster.entities,
    ({ dimension }, entity): MobEntity => ({ ...entity, dimension }),
  )
  for (const dimension of SAVED_DIMENSIONS) {
    const drops = entities.filter((entity) =>
      entity.dimension === dimension && isDroppedItemBehaviour(entity.behaviour))
    context.droppedItemLifetime.restore(
      dimension,
      drops.map((entity) => ({
        entityId: entity.id,
        elapsedSecs: persistedItemDropLifetime(entity.behaviour).elapsedSecs,
      })),
    )
    for (const entity of drops) {
      context.droppedItemMetadata.set(
        context.droppedItemMetadataKey(dimension, entity.id),
        context.droppedItemMetadataFromBehaviour(entity.behaviour),
      )
    }
  }
  const rosterWithDroppedItemLifetimes = (
    dimension: Dimension,
    roster: PersistedEntityRoster,
  ): PersistedEntityRoster => ({
    ...roster,
    entities: roster.entities.map((entity) => {
      if (!isDroppedItemBehaviour(entity.behaviour)) return entity
      const metadata = context.droppedItemMetadata.get(
        context.droppedItemMetadataKey(dimension, entity.id),
      )
      return {
        ...entity,
        behaviour: {
          ...entity.behaviour,
          elapsedSecs: context.droppedItemLifetime.elapsed(dimension, entity.id),
          ...(metadata?.customName === undefined ? {} : { customName: metadata.customName }),
          ...(metadata?.enchantedItem === undefined
            ? {}
            : { enchantments: metadata.enchantedItem.enchantments }),
        },
      }
    }),
  })
  // The save format stays per dimension. Every saved roster carries the shared
  // serial, so reloading reproduces the owner's counter.
  const savedRosterOf = (owner: GameplayEntityRoster, dimension: Dimension): PersistedEntityRoster =>
    rosterWithDroppedItemLifetimes(dimension, {
      entities: owner.entities
        .filter((entity) => entity.dimension === dimension)
        .map(({ id, kind, feetPosition, healthPoints, behaviour }) => ({ id, kind, feetPosition, healthPoints, behaviour })),
      nextSerial: owner.nextSerial,
    })
  const snapshotEntityRosters = (owner: GameplayEntityRoster): SessionState['entities'] => ({
    overworld: savedRosterOf(owner, 'overworld'),
    nether: savedRosterOf(owner, 'nether'),
    end: savedRosterOf(owner, 'end'),
  })

  return Result.succeed({
    bonusChest,
    activeSeed,
    savingSuspended,
    initialKnownChunks,
    rememberRetainedChunk,
    restored,
    world,
    chunkSourceFor,
    entities: {
      entities: entities.map((entity) => ({ ...entity, behaviour: ownerBehaviourOf(entity.behaviour) })),
      nextSerial: merged.success.roster.nextSerial,
    },
    snapshotEntityRosters,
  })
}
