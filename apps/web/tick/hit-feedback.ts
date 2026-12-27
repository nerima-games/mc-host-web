import * as THREE from 'three'
import { DomainEventSchema, type DeltaTimeSecs, type DomainEvent } from '@nerima-games/mc-kernel'
import {
  advanceHitFeedback,
  applyHitFeedbackEvent,
  createHitFeedbackState,
  createTracerRenderer,
  isHitStopped,
  type DrawPort,
  type ParticleFrameSnapshot,
  type ParticlePool,
  type WorldRenderer,
} from '@nerima-games/mc-render'
import type { DomainEventBusApi } from '@nerima-games/mc-sim'
import { createCrosshairFeedbackView, type DomElement, type DomElementFactory, type UiLanguage } from '@nerima-games/mx-ui'
import { Effect, Result, Schema } from 'effect'

import { makeParticleRuntime, type ParticleEventFailureEntry } from '../particle-runtime'
import type { ProjectileImpact, RuntimeProjectile } from '../projectile-runtime'

type Dimension = ParticleFrameSnapshot['dimension']
type Point = Readonly<{ x: number; y: number; z: number }>

export type DamageDirection = 'left' | 'right' | 'front' | 'back'

export type HitFeedbackSnapshot = Readonly<{
  /** `null` when the platform has no particle pool (no WebGL). */
  particlesActive: number | null
  particleBursts: number
  hitStopped: boolean
  hitStops: number
  skippedDraws: number
  tracersActive: number
  tracersDrawn: number
  damageDirection: DamageDirection | null
}>

/** What the simulation tick reports; everything else runs once per render frame. */
export type HitFeedbackSink = Readonly<{
  observe: (event: DomainEvent) => void
  playerHurt: (direction: DamageDirection) => void
}>

export type HitFeedback = HitFeedbackSink & Readonly<{
  /** The same bus, reporting each committed `EntityDamaged` in the frame that published it. */
  observeBus: (bus: DomainEventBusApi) => DomainEventBusApi
  /** Run once per render frame, before the stage that draws. */
  frame: (deltaSecs: DeltaTimeSecs) => Effect.Effect<void>
  /** The same port, drawing nothing while a hit-stop lasts. */
  drawPort: (port: DrawPort) => DrawPort
  snapshot: () => HitFeedbackSnapshot
  dispose: Effect.Effect<void>
}>

export type HitFeedbackRenderer = Pick<WorldRenderer, 'entitySnapshot' | 'attachSceneObject' | 'detachSceneObject'>

const DAMAGE_DIRECTION_SECS = 0.6
const PLAYER_ENTITY = 'player'
const HAND_RIGHT = 0.25
const HAND_DOWN = 0.2

const decodeEvent = Schema.decodeUnknownSync(DomainEventSchema)

const worldPosition = (dimension: string, { x, y, z }: Point) => ({ dimension, x, y, z })

export const blockBrokenEvent = (tick: number, dimension: string, { x, y, z }: Point, block: number): DomainEvent =>
  decodeEvent({ _tag: 'BlockBroken', tick, actor: PLAYER_ENTITY, address: { dimension, position: { x, y, z } }, block })

/** The player's launch, seen from the hand: a line from the eye would be a single point to the player who shot. */
export const projectileLaunchedEvent = (
  tick: number,
  { id, dimension, arrow }: RuntimeProjectile,
  yawRadians: number,
): DomainEvent =>
  decodeEvent({
    _tag: 'ProjectileLaunched',
    tick,
    projectile: id,
    shooter: PLAYER_ENTITY,
    origin: worldPosition(dimension, {
      x: arrow.position.x + Math.cos(yawRadians) * HAND_RIGHT,
      y: arrow.position.y - HAND_DOWN,
      z: arrow.position.z - Math.sin(yawRadians) * HAND_RIGHT,
    }),
    initialVelocity: { x: arrow.velocity.x, y: arrow.velocity.y, z: arrow.velocity.z },
  })

export const projectileImpactedEvent = (
  tick: number,
  dimension: string,
  { projectileId, hit }: Pick<ProjectileImpact, 'projectileId' | 'hit'>,
): DomainEvent =>
  decodeEvent({
    _tag: 'ProjectileImpacted',
    tick,
    projectile: projectileId,
    position: worldPosition(dimension, hit.point),
    hit: hit.kind === 'entity'
      ? { _tag: 'Entity', entity: hit.entityId }
      : {
          _tag: 'Block',
          address: {
            dimension,
            // The hit point lies on the block's face, so step half a block inwards.
            position: {
              x: Math.floor(hit.point.x - hit.normal.x / 2),
              y: Math.floor(hit.point.y - hit.normal.y / 2),
              z: Math.floor(hit.point.z - hit.normal.z / 2),
            },
          },
        },
  })

/** Which side of the player's view the damage came from. A source on the player itself reads as `front`. */
export const damageDirection = (
  pose: Readonly<{ feetPosition: Readonly<{ x: number; z: number }>; yawRadians: number }>,
  source: Readonly<{ x: number; z: number }>,
): DamageDirection => {
  const dx = source.x - pose.feetPosition.x
  const dz = source.z - pose.feetPosition.z
  const ahead = -Math.sin(pose.yawRadians) * dx - Math.cos(pose.yawRadians) * dz
  const rightward = Math.cos(pose.yawRadians) * dx - Math.sin(pose.yawRadians) * dz
  if (Math.abs(ahead) >= Math.abs(rightward)) return ahead >= 0 ? 'front' : 'back'
  return rightward > 0 ? 'right' : 'left'
}

const particlePoolOf = (renderer: HitFeedbackRenderer): ParticlePool | undefined =>
  'particlePool' in renderer ? renderer.particlePool as ParticlePool : undefined

// A target that is no longer drawn, or stands in another dimension, has nowhere to show particles.
const isUndrawable = ({ failure }: ParticleEventFailureEntry): boolean =>
  failure._tag === 'ParticleRequestRejected' || failure._tag === 'ParticleEntityMissing'

export const createHitFeedback = (deps: {
  readonly document: DomElementFactory
  readonly parent: DomElement
  readonly renderer: HitFeedbackRenderer
  readonly dimension: () => Dimension
  readonly language: () => UiLanguage
}): Effect.Effect<HitFeedback> => Effect.gen(function* () {
  const { renderer } = deps
  const pool = particlePoolOf(renderer)
  let entities: ParticleFrameSnapshot['entities'] = []
  const particles = pool === undefined ? undefined : makeParticleRuntime(pool, {
    renderContext: () => ({
      dimension: deps.dimension(),
      entities,
    }),
  })
  const tracers = createTracerRenderer<
    THREE.Texture,
    THREE.BufferGeometry,
    THREE.MeshBasicMaterial,
    THREE.LineBasicMaterial,
    THREE.PointsMaterial
  >(THREE)
  yield* renderer.attachSceneObject(tracers.sceneObject)
  const directionView = createCrosshairFeedbackView(deps.document, deps.parent)

  let state = createHitFeedbackState()
  let pending: DomainEvent[] = []
  let hurt: { readonly direction: DamageDirection; readonly remainingSecs: number } | undefined
  let particleBursts = 0
  let hitStops = 0
  let skippedDraws = 0

  const observe = (event: DomainEvent): void => { pending.push(event) }

  const spawnParticles = (events: ReadonlyArray<DomainEvent>): Effect.Effect<void> => Effect.gen(function* () {
    if (particles === undefined || events.length === 0) return
    entities = (yield* renderer.entitySnapshot).map(({ id, feetPosition: { x, y, z } }) => ({
      id, feetPosition: { x, y, z },
    }))
    const spawned = yield* Effect.result(particles.spawnEvents(events))
    const outcomes = Result.isSuccess(spawned) ? spawned.success : spawned.failure.outcomes
    particleBursts += outcomes.filter(({ result }) => Result.isSuccess(result) && result.success === 'spawned').length
    if (Result.isSuccess(spawned)) return
    const faults = spawned.failure.failures.filter((entry) => !isUndrawable(entry))
    if (faults.length > 0) console.error('[hit-feedback] particles rejected', faults)
  })

  return {
    observe,
    playerHurt: (direction) => { hurt = { direction, remainingSecs: DAMAGE_DIRECTION_SECS } },
    observeBus: (bus) => ({
      ...bus,
      publish: (event) => bus.publish(event).pipe(
        Effect.tap(() => Effect.sync(() => { if (event._tag === 'EntityDamaged') observe(event) })),
      ),
    }),
    frame: (deltaSecs) => Effect.gen(function* () {
      const events = pending
      pending = []
      const advanced = advanceHitFeedback(state, deltaSecs)
      state = events.reduce((current, event) => applyHitFeedbackEvent(current, event), advanced)
      if (state.hitStopRemainingSecs > advanced.hitStopRemainingSecs) hitStops += 1
      // A launch follows its shooter, and the player is not a drawn entity.
      yield* spawnParticles(events.filter(({ _tag }) => _tag !== 'ProjectileLaunched'))
      tracers.update(state.tracers)
      directionView.render(hurt === undefined ? undefined : { kind: 'damageDirection', direction: hurt.direction }, deps.language())
      if (hurt !== undefined) {
        const remainingSecs = hurt.remainingSecs - deltaSecs
        hurt = remainingSecs > 0 ? { ...hurt, remainingSecs } : undefined
      }
    }),
    drawPort: (port) => ({
      ...port,
      draw: (camera) => Effect.suspend(() => {
        if (!isHitStopped(state)) return port.draw(camera)
        skippedDraws += 1
        return Effect.void
      }),
    }),
    snapshot: () => ({
      particlesActive: pool === undefined ? null : pool.activeCount(),
      particleBursts,
      hitStopped: isHitStopped(state),
      hitStops,
      skippedDraws,
      tracersActive: state.tracers.length,
      tracersDrawn: state.nextTracerId,
      damageDirection: hurt?.direction ?? null,
    }),
    dispose: renderer.detachSceneObject(tracers.sceneObject).pipe(Effect.andThen(Effect.sync(() => {
      tracers.dispose()
      directionView.destroy()
    }))),
  }
})
