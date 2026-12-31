import { describe, expect, it } from '@effect/vitest'
import { DeltaTimeSecs, EpochMillis, FixedClockLayer, MonotonicTimeSecs, PositionAxis, blockIdOf, position, type BlockStateValues, type BlockType } from '@nerima-games/mc-kernel'
import { blockShapesAt } from '@nerima-games/mc-physics'
import { makeCropService, makeSimFrameState, simStages } from '@nerima-games/mc-sim'
import { makeGeneratedWorld } from '@nerima-games/mx-gameplay'
import { Effect, Option, Ref, Result } from 'effect'

import { createHostEnvironmentalContacts } from '../apps/web/entrypoints/host-environmental-contacts'
import { createHostPhysics, hostBlockShapesAt } from '../apps/web/entrypoints/host-physics'
import { collisionBoxesOf, fitsAt } from '../apps/web/standing-place'
import { enderPearlFlight } from '../apps/web/ender-pearl-landing'

const makeStore = (withFloor = false) => {
  let block: BlockType = 'air'
  let state: BlockStateValues = {}
  const read = ({ x, y, z }: { x: number; y: number; z: number }) => {
    if (y < 0 || y >= 384) return { _tag: 'OutOfWorld' as const }
    if (x >= 16 || x < 0 || z >= 16 || z < 0) return { _tag: 'ChunkNotLoaded' as const }
    return { _tag: 'Block' as const, block: Option.getOrThrow(blockIdOf(x === 0 && y === 64 && z === 0 ? block : withFloor && y === 63 ? 'stone' : 'air')), state: x === 0 && y === 64 && z === 0 ? state : {} }
  }
  const store = {
    getBlock: (position: { x: number; y: number; z: number }) => Effect.succeed(read(position)),
    getBlockWithState: (position: { x: number; y: number; z: number }) => Effect.succeed(read(position)),
  } as unknown as Parameters<typeof hostBlockShapesAt>[0]
  return { store, set: (next: BlockType, values: object = {}) => { block = next; state = values as BlockStateValues } }
}

describe('host stateful collision shapes', () => {
  it('uses changed door state in the movement stage without changing the ID', async () => {
    const { store, set } = makeStore(true)
    const world = await Effect.runPromise(makeGeneratedWorld({ dimension: 'overworld', spawnX: 0.5, spawnZ: 0.5 }))
    const sim = await Effect.runPromise(makeSimFrameState)
    const stages = simStages(sim, world.time, world.player, await Effect.runPromise(makeCropService()))
    const config = createHostPhysics(store, { stepHeight: 0, walkSpeed: 4, jumpSpeed: 1, openBelowWorld: true }).simPhysicsConfig
    const travel = (open: boolean) => {
      set('door', { facing: 'north', half: 'lower', hinge: 'left', powered: false, open })
      Effect.runSync(world.player.moveTo(position(PositionAxis(0.5), PositionAxis(64), PositionAxis(1.4))))
      Effect.runSync(Ref.set(sim.physicsConfig, Option.some(config)))
      Effect.runSync(Ref.set(sim.movementIntent, { forward: 1, strafe: 0 }))
      for (let i = 0; i < 10; i += 1) Effect.runSync(stages[0]!.run(DeltaTimeSecs(0.05)).pipe(Effect.provide(FixedClockLayer({ monotonicSecs: MonotonicTimeSecs(12), wallClockEpochMillis: EpochMillis(0) }))))
      return Effect.runSync(world.player.pose).feetPosition.z
    }
    expect(travel(false)).toBeGreaterThan(1.2)
    expect(travel(true)).toBeLessThan(0.8)
  })

  it('lands on the current snow layer height through the movement stage', async () => {
    const { store, set } = makeStore(true)
    set('snow', { layers: 4 })
    const world = await Effect.runPromise(makeGeneratedWorld({ dimension: 'overworld', spawnX: 0.5, spawnZ: 0.5 }))
    const sim = await Effect.runPromise(makeSimFrameState)
    const stages = simStages(sim, world.time, world.player, await Effect.runPromise(makeCropService()))
    Effect.runSync(world.player.moveTo(position(PositionAxis(0.5), PositionAxis(65.2), PositionAxis(0.5))))
    Effect.runSync(Ref.set(sim.physicsConfig, Option.some(createHostPhysics(store, { stepHeight: 0, walkSpeed: 4, jumpSpeed: 1, openBelowWorld: true }).simPhysicsConfig)))
    for (let i = 0; i < 20; i += 1) Effect.runSync(stages[0]!.run(DeltaTimeSecs(0.05)).pipe(Effect.provide(FixedClockLayer({ monotonicSecs: MonotonicTimeSecs(12), wallClockEpochMillis: EpochMillis(0) }))))
    expect(Effect.runSync(world.player.pose).feetPosition.y).toBeCloseTo(64.375, 4)
  })
  it.each(['chest', 'hopper'] as const)('does not detect eye contact beside a %s collision box', (block) => {
    const { store, set } = makeStore()
    set(block)
    const blocks = createHostEnvironmentalContacts(store).eyeBlocksForPose({ feetPosition: { x: -0.239, y: 62.4, z: 0.5 } })
    expect(blocks).not.toContain(Option.getOrThrow(blockIdOf(block)))
  })

  it('reuses cells within a pearl flight and reads them again on the next flight', () => {
    let reads = 0
    const read = () => { reads += 1; return Effect.succeed({ _tag: 'Block' as const, block: Option.getOrThrow(blockIdOf('air')), state: {} }) }
    const store = { getBlock: read, getBlockWithState: read } as unknown as Parameters<typeof hostBlockShapesAt>[0]
    Effect.runSync(enderPearlFlight(store, { x: 0.5, y: 64, z: 0.5 }, { x: 1, y: 0, z: 0 }))
    const first = reads
    expect(first).toBeLessThan(100)
    Effect.runSync(enderPearlFlight(store, { x: 0.5, y: 64, z: 0.5 }, { x: 1, y: 0, z: 0 }))
    expect(reads).toBe(first * 2)
  })
  it('uses the brewing stand post and the cauldron floor and walls', () => {
    const { store, set } = makeStore()
    const boxes = collisionBoxesOf(store)
    const fits = (x: number, y: number, z: number) => Effect.runSync(fitsAt(boxes, { x, y, z }, 0.05, 0.2))
    set('brewing_stand')
    expect(fits(0.25, 64.5, 0.5)).toBe(true)
    expect(fits(0.5, 64.5, 0.5)).toBe(false)
    set('cauldron')
    expect(fits(0.5, 64.3, 0.5)).toBe(true)
    expect(fits(0.95, 64.3, 0.5)).toBe(false)
    expect(fits(0.5, 64.2, 0.5)).toBe(false)
    set('water_cauldron')
    expect(fits(0.5, 64.3, 0.5)).toBe(true)
  })

  it('follows door state and stair support without retaining an old shape', () => {
    const { store, set } = makeStore()
    const boxes = collisionBoxesOf(store)
    const fits = (x: number, z: number) => Effect.runSync(fitsAt(boxes, { x, y: 64.1, z }, 0.05, 0.2))
    set('door_open', { facing: 'north', half: 'lower', hinge: 'left', powered: false })
    expect(fits(0.5, 0.5)).toBe(true)
    expect(fits(0.1, 0.5)).toBe(false)
    set('stone')
    expect(fits(0.5, 0.5)).toBe(false)
    set('oak_stairs', { facing: 'north', half: 'bottom', shape: 'straight', waterlogged: false })
    const contacts = createHostEnvironmentalContacts(store)
    expect(contacts.isStandingOnCell({ x: 0.5, y: 65, z: 0.25 }, 0, 64, 0)).toBe(true)
    expect(contacts.isStandingOnCell({ x: 0.5, y: 64.5, z: 0.85 }, 0, 64, 0)).toBe(true)
  })

  it('retains solid snow at state zero and updates other layers', () => {
    const { store, set } = makeStore()
    const top = () => Math.max(...Result.getOrThrow(hostBlockShapesAt(store, 0, 64, 0)).map((box) => box.maxY))
    const movement = createHostPhysics(store, { stepHeight: 0.6, walkSpeed: 1, jumpSpeed: 1, openBelowWorld: true }).simPhysicsConfig.resolve
    set('snow', { layers: 1 })
    expect(top()).toBe(65)
    set('snow', { layers: 2 })
    expect(top()).toBe(64.125)
    set('snow', { layers: 4 })
    expect(top()).toBe(64.375)
    expect(Result.getOrThrow(blockShapesAt(movement, 0, 64, 0))).toEqual(Result.getOrThrow(hostBlockShapesAt(store, 0, 64, 0)))
  })

  it('distinguishes air, unloaded cells and both below-world policies', () => {
    const { store } = makeStore()
    expect(Result.getOrThrow(hostBlockShapesAt(store, 0, 64, 0))).toHaveLength(0)
    expect(Result.getOrThrow(hostBlockShapesAt(store, 16, 64, 0))).toHaveLength(1)
    const config = (openBelowWorld: boolean) => createHostPhysics(store, { stepHeight: 0.6, walkSpeed: 1, jumpSpeed: 1, openBelowWorld }).simPhysicsConfig.resolve
    expect(Result.getOrThrow(blockShapesAt(config(true), 0, -1, 0))).toHaveLength(0)
    expect(Result.getOrThrow(blockShapesAt(config(false), 0, -1, 0))).toHaveLength(1)
    expect(Effect.runSync(fitsAt(collisionBoxesOf(store), { x: 0.5, y: 384, z: 0.5 }))).toBe(true)
    expect(Effect.runSync(collisionBoxesOf(store).read(0, -1, 0))).toEqual([])
  })

  it('keeps cactus, slab and non-colliding blocks distinct', () => {
    const { store, set } = makeStore()
    const boxes = () => Result.getOrThrow(hostBlockShapesAt(store, 0, 64, 0))
    set('cactus')
    expect(boxes()[0]?.maxX).toBe(0.9375)
    set('stone_slab', { type: 'bottom', waterlogged: false })
    expect(boxes()[0]?.maxY).toBe(64.5)
    set('torch')
    expect(boxes()).toHaveLength(0)
  })
})
