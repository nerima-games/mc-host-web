import { Effect, Result, Schema } from 'effect'
import {
  isItemType,
  PositionAxis,
  position as worldPosition,
  type BlockPosition,
  type CoordinateConversionFailure,
  type Position,
  type MonotonicTimeSecs,
} from '@nerima-games/mc-kernel'
import type { Vehicle } from '@nerima-games/mc-sim'
import type { Dimension, LightQueueUnderflowError, LightReading } from '@nerima-games/mc-worldgen'
import {
  EntityRenderIdentifierSchema,
  MOB_VISUAL_KINDS,
  MobAnimationInputSchema,
  type RenderEntity,
} from '@nerima-games/mc-render'
import { isDroppedItemBehaviour, isHostileMobSnapshot } from '@nerima-games/mx-gameplay'
import type { AuthoritativeEntityState } from '@nerima-games/mx-multiplayer'
import { lightEntities } from './entity-lighting'
import type { RemotePlayer } from './multiplayer-client'
import type { PersistedVillager, SessionPosition } from './session-persistence'
import { makeQaSurface } from './qa-surface'
import type { TouchLookResetReason } from './touch-input'

// Projected entities originate from the session's registered entities and require stable, non-empty IDs.
const renderEntityId = Schema.decodeUnknownSync(EntityRenderIdentifierSchema)

// mc-render resolves kinds against its entity model catalog and drops unknown
// kinds, but the simulation spells the primed TNT entity `primed_tnt` while
// the catalog calls its model `tnt`.
const catalogRenderKind = (kind: string): string => (kind === 'primed_tnt' ? 'tnt' : kind)

const mobAnimation = Schema.decodeUnknownSync(MobAnimationInputSchema)

const FULL_TURN_RADIANS = Math.PI * 2
const WALK_RADIANS_PER_BLOCK = Math.PI
const MOVEMENT_EPSILON_BLOCKS = 1e-4
// Positions change once per simulation tick while entities sync once per frame,
// so a mob keeps walking this long after it was last seen to move.
const WALK_HOLD_MS = 200
// mc-render draws MOB_VISUAL_KINDS and the humanoid catalog models facing -Z,
// and every other catalog model facing +Z.
const REVERSED_MODEL_KINDS: ReadonlySet<string> = new Set([
  ...MOB_VISUAL_KINDS,
  'player',
  'villager',
  'wandering_trader',
])

type Gait = Readonly<{
  x: number
  z: number
  phaseRadians: number
  facingRadians: number | undefined
  movedAtMs: number | undefined
}>

const advanceGait = (previous: Gait | undefined, entity: RenderEntity, nowMs: number): Gait => {
  const { x, z } = entity.feetPosition
  if (previous === undefined) {
    return { x, z, phaseRadians: 0, facingRadians: undefined, movedAtMs: undefined }
  }
  const dx = x - previous.x
  const dz = z - previous.z
  const distance = Math.hypot(dx, dz)
  if (distance <= MOVEMENT_EPSILON_BLOCKS) return previous
  const sign = REVERSED_MODEL_KINDS.has(entity.kind) ? -1 : 1
  return {
    x,
    z,
    phaseRadians: (previous.phaseRadians + distance * WALK_RADIANS_PER_BLOCK) % FULL_TURN_RADIANS,
    facingRadians: Math.atan2(sign * dx, sign * dz),
    movedAtMs: nowMs,
  }
}

const applyGait = (entity: RenderEntity, gait: Gait, nowMs: number): RenderEntity => ({
  ...entity,
  ...(gait.facingRadians === undefined ? {} : { facingRadians: gait.facingRadians }),
  ...(gait.movedAtMs !== undefined && nowMs - gait.movedAtMs < WALK_HOLD_MS
    ? { animation: mobAnimation({ state: 'walk', phaseRadians: gait.phaseRadians, walkAmount: 1 }) }
    : {}),
})

type LocalEntityProjection = Readonly<{
  id: string
  kind: string
  feetPosition: Position
  behaviour?: unknown
}>

const renderedItem = (item: string): Pick<RenderEntity, 'itemId'> => (isItemType(item) ? { itemId: item } : {})

// Runtime projectile and wither descriptors carry plain string ids; the projection
// decodes each one into the renderer's identifier like every other entity.
type RenderEntityDescriptor = Omit<RenderEntity, 'id'> & Readonly<{ id: string }>

export type PlayerSessionRuntimeContext = {
  readonly getCurrentDimension: () => Dimension
  readonly getLocalEntities: () => ReadonlyArray<LocalEntityProjection>
  readonly getAuthoritativeEntities: () => ReadonlyArray<readonly [string, AuthoritativeEntityState]>
  readonly getProjectileEntities: () => ReadonlyArray<RenderEntityDescriptor>
  readonly getExperienceOrbEntities: () => ReadonlyArray<RenderEntityDescriptor>
  readonly getEyeOfEnderEntities: () => ReadonlyArray<RenderEntityDescriptor>
  readonly getWitherEntities: () => ReadonlyArray<RenderEntityDescriptor>
  readonly getEndCrystalEntities: () => ReadonlyArray<RenderEntityDescriptor>
  readonly getRemotePlayers: () => ReadonlyArray<readonly [string, RemotePlayer]>
  readonly getVillagerResidents: () => ReadonlyArray<PersistedVillager>
  readonly isCurrentChunkLoaded: (position: Position) => Result.Result<boolean, CoordinateConversionFailure>
  readonly readLight: (cell: BlockPosition) => Effect.Effect<LightReading, LightQueueUnderflowError>
  readonly getEndDragonPhase: () => string
  readonly getEndDragonPosition: () => RenderEntity['feetPosition']
  readonly getVehicles: () => ReadonlyArray<Vehicle>
  readonly syncEntities: (entities: ReadonlyArray<RenderEntity>) => Effect.Effect<void, Schema.SchemaError>
}

export type PlayerLifecycleContext = {
  readonly document: Pick<Document, 'addEventListener' | 'removeEventListener' | 'visibilityState'>
  readonly window: Pick<Window, 'setInterval' | 'clearInterval' | 'addEventListener' | 'removeEventListener'>
  readonly autosaveIntervalMs: number
  readonly requestBackgroundFlush: () => void
  readonly requestAutomaticFlush: () => void
  readonly writeJournal: () => 'written' | 'failed' | 'reserved' | 'ignored'
  readonly hasUnsavedChanges: () => boolean
  readonly resetTouchInput: (reason: TouchLookResetReason) => void
  readonly getStopBrowserPreview: () => (() => Promise<void>) | undefined
  readonly closeFrameBoundary: () => void
  readonly hasMultiplayer: () => boolean
  readonly leaveMultiplayer: () => void
  readonly pauseMenu: { readonly destroy: () => void }
  readonly settingsView: { readonly dispose: () => void }
  readonly disposeQaSurface: () => void
  readonly disposeFeedback: () => void
  readonly registerHotDispose: (callback: () => void) => void
}

export type PlayerSessionRuntime = {
  readonly entityRenderProjection: () => Result.Result<ReadonlyArray<RenderEntity>, CoordinateConversionFailure>
  readonly syncRenderedEntities: () => Effect.Effect<
    void,
    CoordinateConversionFailure | LightQueueUnderflowError | Schema.SchemaError
  >
  readonly nearestVillagerForTrade: (
    position: SessionPosition,
    dimension: Dimension,
  ) => PersistedVillager | undefined
}

export type PlayerLifecycleRuntime = {
  readonly disposeMultiplayer: () => void
  readonly disposeRuntime: () => void
}

export const createPlayerSessionRuntime = (
  context: PlayerSessionRuntimeContext,
): PlayerSessionRuntime => {
  const entityRenderProjection = (): Result.Result<ReadonlyArray<RenderEntity>, CoordinateConversionFailure> =>
    Result.gen(function* () {
      const loadedVillagers: Array<PersistedVillager> = []
      for (const villager of context.getVillagerResidents()) {
        if (villager.dimension !== context.getCurrentDimension()) continue
        const loaded = yield* context.isCurrentChunkLoaded(worldPosition(
          PositionAxis(villager.feetPosition.x),
          PositionAxis(villager.feetPosition.y),
          PositionAxis(villager.feetPosition.z),
        ))
        if (loaded) loadedVillagers.push(villager)
      }
      return [
        ...context.getLocalEntities().map((entity) => ({
          id: renderEntityId(entity.id),
          kind: catalogRenderKind(entity.kind),
          feetPosition: entity.feetPosition,
          category: entity.kind === 'dropped_item' ? 'item' : 'hostile',
          ...(entity.kind === 'enderman' && isHostileMobSnapshot(entity.behaviour) && entity.behaviour.endermanAnger?.stareTicks === 5
            ? { endermanState: { angry: true } }
            : {}),
          ...(entity.kind === 'dropped_item' && isDroppedItemBehaviour(entity.behaviour)
            ? renderedItem(entity.behaviour.item)
            : {}),
        } satisfies RenderEntity)),
        ...context.getAuthoritativeEntities().map(([, entity]) => ({
          id: renderEntityId(`authoritative:${String(entity.entityId)}`),
          kind: entity._tag === 'living'
            ? entity.entityType
            : entity._tag === 'vehicle'
              ? entity.vehicleType
              : entity._tag === 'arrow'
                ? 'arrow'
                : entity._tag === 'primed-tnt'
                  ? 'tnt'
                  : 'dropped_item',
          feetPosition: entity.at,
          category: entity._tag === 'item-drop' || entity._tag === 'arrow' ? 'item' as const : 'hostile' as const,
          ...(entity._tag === 'item-drop' ? renderedItem(entity.stack.item) : {}),
        } satisfies RenderEntity)),
        ...context.getProjectileEntities().map((entity) => ({ ...entity, id: renderEntityId(entity.id) } satisfies RenderEntity)),
        ...context.getExperienceOrbEntities().map((entity) => ({ ...entity, id: renderEntityId(entity.id) } satisfies RenderEntity)),
        ...context.getEyeOfEnderEntities().map((entity) => ({ ...entity, id: renderEntityId(entity.id) } satisfies RenderEntity)),
        ...context.getWitherEntities().map((entity) => ({ ...entity, id: renderEntityId(entity.id) } satisfies RenderEntity)),
        ...context.getEndCrystalEntities().map((entity) => ({ ...entity, id: renderEntityId(entity.id) } satisfies RenderEntity)),
        ...context.getRemotePlayers()
          .filter(([, player]) => player.world === context.getCurrentDimension())
          .map(([playerId, player]) => ({
            id: renderEntityId(`multiplayer:${String(playerId)}`),
            // Peers are the catalog's player model, not a host-only kind.
            kind: 'player',
            feetPosition: player.at,
          } satisfies RenderEntity)),
        ...loadedVillagers.map((villager) => ({
          id: renderEntityId(villager.id),
          kind: 'villager',
          feetPosition: villager.feetPosition,
        } satisfies RenderEntity)),
        ...(context.getCurrentDimension() === 'end' && context.getEndDragonPhase() !== 'dead'
          ? [{
              id: renderEntityId('ender-dragon'),
              kind: 'ender_dragon',
              category: 'hostile' as const,
              feetPosition: context.getEndDragonPosition(),
            } satisfies RenderEntity]
          : []),
        ...context.getVehicles()
          .filter((vehicle) => vehicle.dimension === context.getCurrentDimension())
          .map((vehicle) => ({
            id: renderEntityId(String(vehicle.id)),
            kind: vehicle.type,
            feetPosition: vehicle.position,
            // The renderer's RenderEntity contract is the inclusive [-π, π]; the vehicle domain does not wrap yaw.
            facingRadians: Math.atan2(Math.sin(vehicle.yawRadians), Math.cos(vehicle.yawRadians)),
          } satisfies RenderEntity)),
      ]
    })
  let gaits: ReadonlyMap<string, Gait> = new Map()
  const animateWalkers = (entities: ReadonlyArray<RenderEntity>): ReadonlyArray<RenderEntity> => {
    const walkers = new Set([
      ...context.getLocalEntities()
        .filter((entity) => entity.kind !== 'dropped_item' && entity.kind !== 'primed_tnt')
        .map((entity) => entity.id),
      ...context.getAuthoritativeEntities()
        .filter(([, entity]) => entity._tag === 'living')
        .map(([, entity]) => `authoritative:${String(entity.entityId)}`),
    ])
    const next = new Map<string, Gait>()
    const nowMs = performance.now()
    const animated = entities.map((entity) => {
      if (!walkers.has(entity.id)) return entity
      const gait = advanceGait(gaits.get(entity.id), entity, nowMs)
      next.set(entity.id, gait)
      return applyGait(entity, gait, nowMs)
    })
    gaits = next
    return animated
  }
  const syncRenderedEntities: PlayerSessionRuntime['syncRenderedEntities'] = () =>
    Effect.suspend(() => Effect.fromResult(Result.map(entityRenderProjection(), animateWalkers)).pipe(
      Effect.flatMap((entities) => lightEntities(entities, context.readLight)),
      Effect.flatMap(context.syncEntities),
    ))
  const nearestVillagerForTrade = (
    position: SessionPosition,
    dimension: Dimension,
  ): PersistedVillager | undefined => {
    let nearest: PersistedVillager | undefined
    let nearestDistanceSquared = 16
    for (const villager of context.getVillagerResidents()) {
      if (villager.dimension !== dimension) continue
      const dx = villager.feetPosition.x - position.x
      const dy = villager.feetPosition.y - position.y
      const dz = villager.feetPosition.z - position.z
      const distanceSquared = dx * dx + dy * dy + dz * dz
      if (
        distanceSquared < nearestDistanceSquared
        || (distanceSquared === nearestDistanceSquared && villager.id < (nearest?.id ?? ''))
      ) {
        nearest = villager
        nearestDistanceSquared = distanceSquared
      }
    }
    return nearest
  }
  return { entityRenderProjection, syncRenderedEntities, nearestVillagerForTrade }
}

export const installPlayerQaSurface = (
  context: Parameters<typeof makeQaSurface>[0],
  failBoot: (title: string, reason: string) => void,
): boolean => {
  const result = makeQaSurface(context)
  if (result._tag === 'Failure') {
    failBoot('QA composition rejected', JSON.stringify(result.failure))
    return false
  }
  result.success.install()
  return true
}

export const installPlayerLifecycle = (context: PlayerLifecycleContext): PlayerLifecycleRuntime => {
  const autosave = context.window.setInterval(context.requestAutomaticFlush, context.autosaveIntervalMs)
  const beforeUnload = (event: BeforeUnloadEvent): void => {
    if (context.writeJournal() === 'failed' && context.hasUnsavedChanges()) event.preventDefault()
  }
  context.window.addEventListener('beforeunload', beforeUnload)
  let multiplayerDisposeStarted = false
  const disposeMultiplayer = (): void => {
    if (!context.hasMultiplayer() || multiplayerDisposeStarted) return
    multiplayerDisposeStarted = true
    context.leaveMultiplayer()
  }
  let runtimeDisposed = false
  const disposeRuntime = (): void => {
    if (runtimeDisposed) return
    runtimeDisposed = true
    context.window.clearInterval(autosave)
    context.window.removeEventListener('beforeunload', beforeUnload)
    context.document.removeEventListener('visibilitychange', visibilityChanged)
    context.window.removeEventListener('blur', blurred)
    context.window.removeEventListener('pagehide', pageHidden)
    context.disposeQaSurface()
    context.pauseMenu.destroy()
    context.settingsView.dispose()
    context.disposeFeedback()
  }
  const visibilityChanged = (): void => {
    if (context.document.visibilityState === 'hidden') {
      context.writeJournal()
      context.resetTouchInput('visibility-hidden')
      context.requestBackgroundFlush()
    }
  }
  const blurred = (): void => context.resetTouchInput('blur')
  // IndexedDB cannot be made synchronous during pagehide; this is best-effort.
  // Periodic publication persists advancing time and weather without gameplay mutations.
  const pageHidden = (event: PageTransitionEvent): void => {
    context.requestBackgroundFlush()
    context.closeFrameBoundary()
    void context.getStopBrowserPreview()?.()
    disposeMultiplayer()
    if (!event.persisted) disposeRuntime()
  }
  context.document.addEventListener('visibilitychange', visibilityChanged)
  context.window.addEventListener('blur', blurred)
  context.window.addEventListener('pagehide', pageHidden)
  context.registerHotDispose(() => {
    context.closeFrameBoundary()
    void context.getStopBrowserPreview()?.()
    disposeMultiplayer()
    disposeRuntime()
  })
  return { disposeMultiplayer, disposeRuntime }
}

export type PlayerFramePreparationContext<Frame> = {
  readonly makeRunFrame: () => Frame
  readonly readNow: () => MonotonicTimeSecs
}

export const createPlayerFramePreparation = <Frame>(
  context: PlayerFramePreparationContext<Frame>,
): Readonly<{ readonly runFrame: Frame; readonly readNow: () => MonotonicTimeSecs }> => ({
  runFrame: context.makeRunFrame(),
  readNow: context.readNow,
})
