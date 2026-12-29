import { AngleRadians, DeltaTimeSecs, DomainEventSchema, EntityId, FixedDurationSecs, position, PositionAxis } from '@nerima-games/mc-kernel'
import { BlocksPerSecond } from '@nerima-games/mc-physics'
import { advanceParticles, makeParticlePool, NO_DRAW_TARGET, type MirroredCameraState, type RenderEntity } from '@nerima-games/mc-render'
import { Effect, Result, Schema, Stream } from 'effect'
import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  blockBrokenEvent,
  createHitFeedback,
  damageDirection,
  projectileImpactedEvent,
  projectileLaunchedEvent,
  type HitFeedback,
} from '../apps/web/tick/hit-feedback'
import { launchRuntimeProjectile } from '../apps/web/projectile-runtime'
import { createCrosshairFeedbackRuntime } from '../apps/web/crosshair-feedback-runtime'
import { createOverlayDom, type FakeElement } from './helpers/overlay-dom'

const FRAME = DeltaTimeSecs(0.05)
const CAMERA = {} as MirroredCameraState
const decodeEvent = Schema.decodeUnknownSync(DomainEventSchema)
const at = { dimension: 'overworld', x: 2, y: 65, z: -2 }
const mobHit = decodeEvent({ _tag: 'EntityDamaged', tick: 1, entity: 'zombie-1', position: at, amount: 4, cause: 'mob' })
const fallHit = decodeEvent({ _tag: 'EntityDamaged', tick: 1, entity: 'zombie-1', position: at, amount: 4, cause: 'fall' })
const launched = decodeEvent({
  _tag: 'ProjectileLaunched', tick: 1, projectile: 'arrow-1', shooter: 'player',
  origin: { ...at, z: 4 }, initialVelocity: { x: 0, y: 0, z: -20 },
})
const landed = decodeEvent({
  _tag: 'ProjectileImpacted', tick: 2, projectile: 'arrow-1', position: at,
  hit: { _tag: 'Block', address: { dimension: 'overworld', position: { x: 2, y: 65, z: -3 } } },
})
const zombie = { id: 'zombie-1', kind: 'zombie', feetPosition: { x: 2, y: 64, z: -2 } } as RenderEntity

const setup = (dimension: 'overworld' | 'nether' | 'end' = 'overworld') => {
  const dom = createOverlayDom()
  const scene = new Set<unknown>()
  let entities: ReadonlyArray<RenderEntity> = [zombie]
  const renderer = {
    particlePool: Result.getOrThrow(makeParticlePool()),
    entitySnapshot: Effect.sync(() => entities),
    attachSceneObject: (object: unknown) => Effect.sync(() => { scene.add(object) }),
    detachSceneObject: (object: unknown) => Effect.sync(() => { scene.delete(object) }),
  }
  const crosshairFeedback = createCrosshairFeedbackRuntime({
    document: dom.factory,
    parent: dom.parent,
    language: () => 'en',
  })
  const feedback = Effect.runSync(createHitFeedback({
    crosshairFeedback,
    renderer,
    dimension: () => dimension,
  }))
  const root = dom.parent.children[0] as unknown as FakeElement
  return {
    feedback,
    crosshairFeedback,
    scene,
    root,
    pool: renderer.particlePool,
    setEntities: (next: ReadonlyArray<RenderEntity>) => { entities = next },
    frame: () => { Effect.runSync(feedback.frame(FRAME)); crosshairFeedback.frame(FRAME) },
  }
}

const countDraws = (feedback: HitFeedback) => {
  let draws = 0
  const port = feedback.drawPort({ ...NO_DRAW_TARGET, draw: () => Effect.sync(() => { draws += 1 }) })
  return { draw: () => Effect.runSync(port.draw(CAMERA)), draws: () => draws }
}

afterEach(() => { vi.restoreAllMocks() })

describe('hit-stop', () => {
  it('skips draws from the frame of the hit until 0.06 s have passed', () => {
    const { feedback, frame } = setup()
    const target = countDraws(feedback)
    const drawn = Array.from({ length: 4 }, (_, index) => {
      if (index === 1) feedback.observe(mobHit)
      frame()
      target.draw()
      return target.draws()
    })

    expect(drawn).toEqual([1, 1, 1, 2])
    expect(feedback.snapshot()).toMatchObject({ hitStops: 1, skippedDraws: 2, hitStopped: false })
  })

  it('does not stop for environmental damage, a broken block or an arrow in a block', () => {
    const { feedback, frame } = setup()
    feedback.observe(fallHit)
    feedback.observe(blockBrokenEvent(1, 'overworld', { x: 2, y: 64, z: -2 }, 1))
    feedback.observe(launched)
    feedback.observe(landed)
    frame()

    expect(feedback.snapshot()).toMatchObject({ hitStops: 0, hitStopped: false })
  })
})

describe('particles', () => {
  it.each(['overworld', 'nether', 'end'] as const)('stays visible in the %s after the pool advances', (dimension) => {
    const { feedback, frame, pool } = setup(dimension)
    feedback.observe(blockBrokenEvent(1, dimension, { x: 2, y: 64, z: -2 }, 1))
    frame()
    // The renderer this host builds advances its pool without naming a dimension.
    Result.getOrThrow(advanceParticles(pool, FRAME))

    expect(pool.activeCount()).toBeGreaterThan(0)
    expect(Array.from(pool.scales).filter((scale) => scale > 0)).toHaveLength(pool.activeCount())
  })

  it('spawns for a hit on a drawn entity, once per event', () => {
    const { feedback, frame } = setup()
    feedback.observe(mobHit)
    frame()
    const { particlesActive } = feedback.snapshot()
    frame()

    expect(particlesActive).toBeGreaterThan(0)
    expect(feedback.snapshot()).toMatchObject({ particleBursts: 1, particlesActive })
  })

  it('spawns at a broken block and at an arrow landing, but not for the launch', () => {
    const { feedback, frame, setEntities } = setup()
    setEntities([])
    feedback.observe(launched)
    frame()
    expect(feedback.snapshot().particleBursts).toBe(0)

    feedback.observe(blockBrokenEvent(1, 'overworld', { x: 2, y: 64, z: -2 }, 1))
    feedback.observe(landed)
    frame()
    expect(feedback.snapshot().particleBursts).toBe(2)
  })

  it('stays silent when the target is no longer drawn or the event is in another dimension', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const { feedback, frame, setEntities } = setup()
    setEntities([])
    feedback.observe(mobHit)
    feedback.observe(blockBrokenEvent(1, 'nether', { x: 2, y: 64, z: -2 }, 1))
    frame()

    expect(feedback.snapshot()).toMatchObject({ particleBursts: 0, particlesActive: 0, hitStops: 1 })
    expect(error).not.toHaveBeenCalled()
  })

  it('keeps the other reactions on a platform without a particle pool', () => {
    const dom = createOverlayDom()
    const crosshairFeedback = createCrosshairFeedbackRuntime({ document: dom.factory, parent: dom.parent, language: () => 'en' })
    const feedback = Effect.runSync(createHitFeedback({
      crosshairFeedback,
      renderer: {
        entitySnapshot: Effect.succeed([zombie]),
        attachSceneObject: () => Effect.void,
        detachSceneObject: () => Effect.void,
      },
      dimension: () => 'overworld',
    }))
    feedback.observe(mobHit)
    Effect.runSync(feedback.frame(FRAME))

    expect(feedback.snapshot()).toMatchObject({ particlesActive: null, particleBursts: 0, hitStops: 1 })
  })
})

describe('tracers', () => {
  it('draws a line from the launch to the landing and removes it after 0.12 s', () => {
    const { feedback, frame, scene } = setup()
    const group = [...scene][0] as { readonly children: ReadonlyArray<unknown> }
    feedback.observe(launched)
    frame()
    expect(group.children).toHaveLength(0)

    feedback.observe(landed)
    const lines = Array.from({ length: 4 }, () => {
      frame()
      return group.children.length
    })
    expect(lines).toEqual([1, 1, 1, 0])
    expect(feedback.snapshot()).toMatchObject({ tracersDrawn: 1, tracersActive: 0 })
  })
})

describe('tracer origin', () => {
  const eye = { x: 8.5, y: 66.6, z: 10.5 }

  it.each([
    { name: 'level north', yaw: 0, pitch: 0 },
    { name: 'level west', yaw: Math.PI / 2, pitch: 0 },
    { name: 'down to the south-east', yaw: -2.3, pitch: -0.7 },
    { name: 'straight up', yaw: 0.4, pitch: Math.PI / 2 },
    { name: 'straight down', yaw: 0.4, pitch: -Math.PI / 2 },
  ])('starts at the right hand, off the line of sight, when the player shoots $name', ({ yaw, pitch }) => {
    const shot = launchRuntimeProjectile({ nextId: 0, projectiles: [] }, {
      dimension: 'overworld',
      position: position(PositionAxis(eye.x), PositionAxis(eye.y), PositionAxis(eye.z)),
      yawRadians: AngleRadians(yaw),
      pitchRadians: AngleRadians(-pitch),
      speed: BlocksPerSecond(32),
      damage: 1,
      knockback: 0,
      shooterId: EntityId('player'),
    }).projectiles[0]!
    const event = projectileLaunchedEvent(1, shot, yaw)
    if (event._tag !== 'ProjectileLaunched') throw new Error(`unexpected ${event._tag}`)
    const offset = { x: event.origin.x - eye.x, y: event.origin.y - eye.y, z: event.origin.z - eye.z }
    const sight = { x: -Math.sin(yaw) * Math.cos(pitch), y: Math.sin(pitch), z: -Math.cos(yaw) * Math.cos(pitch) }
    const along = offset.x * sight.x + offset.y * sight.y + offset.z * sight.z
    const apart = Math.hypot(offset.x - along * sight.x, offset.y - along * sight.y, offset.z - along * sight.z)

    expect(apart).toBeGreaterThan(0.2)
    expect(offset.x * Math.cos(yaw) - offset.z * Math.sin(yaw)).toBeCloseTo(0.25)
    expect(offset.y).toBeCloseTo(-0.2)
  })
})

describe('damage direction', () => {
  const facing = (yawRadians: number) => ({ feetPosition: { x: 10, z: 10 }, yawRadians })

  it.each([
    { name: 'north of a player facing north', yaw: 0, source: { x: 10, z: 5 }, side: 'front' },
    { name: 'south of a player facing north', yaw: 0, source: { x: 10, z: 15 }, side: 'back' },
    { name: 'east of a player facing north', yaw: 0, source: { x: 15, z: 10 }, side: 'right' },
    { name: 'west of a player facing north', yaw: 0, source: { x: 5, z: 10 }, side: 'left' },
    { name: 'west of a player facing west', yaw: Math.PI / 2, source: { x: 5, z: 10 }, side: 'front' },
    { name: 'north of a player facing west', yaw: Math.PI / 2, source: { x: 10, z: 5 }, side: 'right' },
    { name: 'at the player', yaw: 0, source: { x: 10, z: 10 }, side: 'front' },
  ] as const)('reads a source $name as $side', ({ yaw, source, side }) => {
    expect(damageDirection(facing(yaw), source)).toBe(side)
  })

  it('shows the latest direction for 0.6 seconds', () => {
    const { feedback, frame, root } = setup()
    feedback.playerHurt('left')
    frame()
    expect(root.attributes.get('data-screen-state')).toBe('damageDirection')
    feedback.playerHurt('right')
    frame()
    expect(feedback.snapshot().damageDirection).toBe('right')

    for (let elapsed = 0; elapsed < 10; elapsed += 1) frame()
    expect(root.attributes.has('hidden')).toBe(false)
    for (let elapsed = 0; elapsed < 3; elapsed += 1) frame()
    expect(root.attributes.has('hidden')).toBe(true)
    expect(feedback.snapshot().damageDirection).toBeNull()
  })
})

describe('event sources', () => {
  it('reports only the entity damage a bus accepted, and still publishes everything', () => {
    const { feedback, frame } = setup()
    const published: string[] = []
    const bus = feedback.observeBus({
      publish: (event) => Effect.sync(() => { published.push(event._tag) }),
      events: Stream.empty,
    })
    Effect.runSync(bus.publish(landed))
    Effect.runSync(bus.publish(mobHit))
    frame()

    expect(published).toEqual(['ProjectileImpacted', 'EntityDamaged'])
    expect(feedback.snapshot()).toMatchObject({ particleBursts: 1, hitStops: 1 })
  })

  it('ignores an event whose publication failed', () => {
    const { feedback, frame } = setup()
    const bus = feedback.observeBus({ publish: () => Effect.die('closed'), events: Stream.empty })
    Effect.runSyncExit(bus.publish(mobHit))
    frame()

    expect(feedback.snapshot()).toMatchObject({ particleBursts: 0, hitStops: 0 })
  })

  it('names the block behind the face an arrow landed on', () => {
    const event = projectileImpactedEvent(3, 'overworld', {
      projectileId: 'arrow-1',
      hit: {
        kind: 'block',
        point: position(PositionAxis(8.5), PositionAxis(65.25), PositionAxis(3)),
        normal: position(PositionAxis(0), PositionAxis(0), PositionAxis(1)),
        flightTimeSeconds: FixedDurationSecs(0.05),
      },
    })

    expect(event).toMatchObject({
      _tag: 'ProjectileImpacted',
      position: { dimension: 'overworld', x: 8.5, y: 65.25, z: 3 },
      hit: { _tag: 'Block', address: { dimension: 'overworld', position: { x: 8, y: 65, z: 2 } } },
    })
  })
})

it('releases the tracer object and the direction view on disposal', () => {
  const { feedback, crosshairFeedback, frame, scene, root } = setup()
  feedback.playerHurt('back')
  frame()
  Effect.runSync(feedback.dispose)
  crosshairFeedback.dispose()

  expect(scene.size).toBe(0)
  expect(root.attributes.has('hidden')).toBe(true)
})
