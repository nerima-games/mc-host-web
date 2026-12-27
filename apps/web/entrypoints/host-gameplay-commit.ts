import {
  makeProjectileService,
  makeTntService,
  PROJECTILE_REPLICATED_OWNER_ID,
  TNT_REPLICATED_OWNER_ID,
  WorldCommitCoordinator,
  DomainEventBus,
} from '@nerima-games/mc-sim'
import {
  GAMEPLAY_BREWING_OWNER_ID,
  GAMEPLAY_CROPS_OWNER_ID,
  GAMEPLAY_DROPPED_ITEMS_OWNER_ID,
  GAMEPLAY_ENTITIES_OWNER_ID,
  GAMEPLAY_EXPERIENCE_ORBS_OWNER_ID,
  GAMEPLAY_MAPS_OWNER_ID,
  GAMEPLAY_PLAYER_OWNER_ID,
  GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
  GAMEPLAY_STATUS_EFFECTS_OWNER_ID,
  GAMEPLAY_TNT_SOURCES_OWNER_ID,
  GAMEPLAY_VILLAGER_TRADES_OWNER_ID,
  GAMEPLAY_VITALS_OWNER_ID,
} from '@nerima-games/mx-gameplay'
import { Effect } from 'effect'
import type { GameplayCommitServices } from '../host-modules'

type HostGameplayCommitDeps = Readonly<{
  coordinator: GameplayCommitServices['coordinator']
  brewingService: NonNullable<GameplayCommitServices['brewingService']>
  mapService: NonNullable<GameplayCommitServices['mapService']>
  eventBus: NonNullable<GameplayCommitServices['eventBus']>
}>

/** The one set of commit services every reader of the gameplay owners shares. */
export const makeHostGameplayCommit = (deps: HostGameplayCommitDeps): Effect.Effect<GameplayCommitServices> =>
  Effect.map(
    // mx-gameplay launches no mob projectile and detonates no TNT without both the service and the owner id.
    Effect.all({
      projectileService: makeProjectileService(),
      tntService: makeTntService(TNT_REPLICATED_OWNER_ID),
    }).pipe(
      Effect.provideService(WorldCommitCoordinator, deps.coordinator),
      Effect.provideService(DomainEventBus, deps.eventBus),
    ),
    ({ projectileService, tntService }): GameplayCommitServices => ({
      coordinator: deps.coordinator,
      playerOwnerId: GAMEPLAY_PLAYER_OWNER_ID,
      playerStorageOwnerId: GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
      cropOwnerId: GAMEPLAY_CROPS_OWNER_ID,
      droppedItemsOwnerId: GAMEPLAY_DROPPED_ITEMS_OWNER_ID,
      entitiesOwnerId: GAMEPLAY_ENTITIES_OWNER_ID,
      experienceOrbsOwnerId: GAMEPLAY_EXPERIENCE_ORBS_OWNER_ID,
      vitalsOwnerId: GAMEPLAY_VITALS_OWNER_ID,
      statusEffectsOwnerId: GAMEPLAY_STATUS_EFFECTS_OWNER_ID,
      villagerTradesOwnerId: GAMEPLAY_VILLAGER_TRADES_OWNER_ID,
      brewingOwnerId: GAMEPLAY_BREWING_OWNER_ID,
      brewingService: deps.brewingService,
      mapsOwnerId: GAMEPLAY_MAPS_OWNER_ID,
      mapService: deps.mapService,
      projectileOwnerId: PROJECTILE_REPLICATED_OWNER_ID,
      projectileService,
      tntOwnerId: TNT_REPLICATED_OWNER_ID,
      tntSourcesOwnerId: GAMEPLAY_TNT_SOURCES_OWNER_ID,
      tntService,
      eventBus: deps.eventBus,
    }),
  )
