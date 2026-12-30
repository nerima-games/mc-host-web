import { describe, expect, it } from '@effect/vitest'
import { blockIdOf, type BlockStateValues, type BlockType } from '@nerima-games/mc-kernel'
import { blockShapesAt } from '@nerima-games/mc-physics'
import { Effect, Option, Result } from 'effect'

import { createHostEnvironmentalContacts } from '../apps/web/entrypoints/host-environmental-contacts'
import { createHostPhysics, hostBlockShapesAt } from '../apps/web/entrypoints/host-physics'
import { collisionBoxesOf, fitsAt } from '../apps/web/standing-place'

const makeStore = () => {
  let block: BlockType = 'air'
  let state: BlockStateValues = {}
  const read = ({ x, y, z }: { x: number; y: number; z: number }) => {
    if (y < 0 || y >= 384) return { _tag: 'OutOfWorld' as const }
    if (x >= 16 || x < 0 || z >= 16 || z < 0) return { _tag: 'ChunkNotLoaded' as const }
    return { _tag: 'Block' as const, block: Option.getOrThrow(blockIdOf(x === 0 && y === 64 && z === 0 ? block : 'air')), state: x === 0 && y === 64 && z === 0 ? state : {} }
  }
  const store = {
    getBlock: (position: { x: number; y: number; z: number }) => Effect.succeed(read(position)),
    getBlockWithState: (position: { x: number; y: number; z: number }) => Effect.succeed(read(position)),
  } as unknown as Parameters<typeof hostBlockShapesAt>[0]
  return { store, set: (next: BlockType, values: object = {}) => { block = next; state = values as BlockStateValues } }
}

describe('host stateful collision shapes', () => {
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
