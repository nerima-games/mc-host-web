import { describe, expect, it } from '@effect/vitest'
import { AngleRadians, EnchantmentLevel, itemStack, MonotonicTimeSecs, position, PositionAxis, StackCount } from '@nerima-games/mc-kernel'
import type { DrawPort, InputAction, InputSnapshot } from '@nerima-games/mc-render'
import { emptyPlayerStorage, makeSimFrameState, type PlayerStorage } from '@nerima-games/mc-sim'
import { Effect, Ref, Result } from 'effect'

import { withEnchantments } from '../apps/web/enchanted-item-state'
import { createHostPerspective, perspectiveCamera } from '../apps/web/perspective-camera'
import {
  applyMovementAbilities,
  dropRequestFromInput,
  throwHeldItem,
  throwSelectedItem,
  type ThrowContext,
} from '../apps/web/tick/basic-controls'

const noWall = (): boolean => false
/** Ground whose top face is at y = 64, where the test player stands. */
const flatGround = (_x: number, y: number): boolean => y < 64

describe('movement abilities', () => {
  const apply = (
    overrides: Partial<Readonly<{ sneak: boolean; dead: boolean; mounted: boolean; creative: boolean; multiplayer: boolean; flying: boolean }>>,
  ) => {
    const simState = Effect.runSync(makeSimFrameState)
    Effect.runSync(Ref.update(simState.flight, (flight) => ({ ...flight, enabled: overrides.flying ?? false })))
    const abilities = Effect.runSync(applyMovementAbilities(simState, {
      held: (action: InputAction) => (action === 'sneak' && overrides.sneak === true ? 1 : 0),
      dead: overrides.dead ?? false,
      mounted: overrides.mounted ?? false,
      creative: overrides.creative ?? false,
      multiplayer: overrides.multiplayer ?? false,
    }))
    return {
      ...abilities,
      sneakIntent: Effect.runSync(Ref.get(simState.sneakIntent)),
      flightAllowed: Effect.runSync(Ref.get(simState.flightAllowed)),
      flightEnabled: Effect.runSync(Ref.get(simState.flight)).enabled,
    }
  }

  it('sneaks on foot and allows flight only in single-player creative', () => {
    expect(apply({ sneak: true })).toMatchObject({ sneaking: true, sneakIntent: true, flightAllowed: false })
    expect(apply({ creative: true })).toMatchObject({ sneaking: false, flightAllowed: true })
    expect(apply({ sneak: true, creative: true, multiplayer: true }))
      .toMatchObject({ sneaking: false, sneakIntent: false, flightAllowed: false })
    expect(apply({ sneak: true, mounted: true })).toMatchObject({ sneaking: false, sneakIntent: false })
  })

  it('uses the sneak key to descend while flying instead of crouching', () => {
    expect(apply({ sneak: true, creative: true, flying: true }))
      .toMatchObject({ sneaking: false, flying: true, sneakIntent: true })
  })

  it('ends the flight and the crouch of a dead player', () => {
    expect(apply({ sneak: true, creative: true, flying: true, dead: true }))
      .toMatchObject({ sneaking: false, flying: false, sneakIntent: false, flightEnabled: false })
  })
})

describe('drop request', () => {
  const input = (keys: ReadonlyArray<string>, bindings: Record<string, string> = {}): InputSnapshot => ({
    pressed: new Set(keys),
    justPressed: new Set(keys),
    bindings,
  }) as unknown as InputSnapshot

  it('asks for one item, or the stack with Control held', () => {
    expect(dropRequestFromInput(input(['KeyQ']), true)).toBe('one')
    expect(dropRequestFromInput(input(['KeyQ', 'ControlLeft']), true)).toBe('stack')
    expect(dropRequestFromInput(input(['KeyQ', 'ControlRight']), true)).toBe('stack')
  })

  it('asks for nothing when not allowed, not pressed, or the key is bound to an action', () => {
    expect(dropRequestFromInput(input(['KeyQ']), false)).toBeUndefined()
    expect(dropRequestFromInput(input(['KeyW']), true)).toBeUndefined()
    expect(dropRequestFromInput(input(['KeyQ'], { sneak: 'KeyQ' }), true)).toBeUndefined()
  })
})

describe('throwing the selected item', () => {
  const storageWith = (item: 'dirt' | 'iron_sword', count: number): PlayerStorage => {
    const storage = emptyPlayerStorage()
    const slots = [...storage.inventory.slots]
    slots[0] = Result.getOrThrow(itemStack(item, StackCount(count)))
    return { ...storage, inventory: { slots } }
  }

  const harness = (storage: PlayerStorage, isSolid: ThrowContext['isSolid'] = flatGround, feetY = 64) => {
    const restored: PlayerStorage[] = []
    const spawned: Array<Parameters<ThrowContext['spawnDroppedItem']>[0]> = []
    const context: ThrowContext = {
      slotIndex: 0,
      storage,
      restoreStorage: (next) => Effect.sync(() => { restored.push(next) }),
      pose: { feetPosition: position(PositionAxis(0.5), PositionAxis(feetY), PositionAxis(0.5)), yawRadians: AngleRadians(0) },
      dimension: 'overworld',
      currentTick: 100,
      isSolid,
      customNames: new Map(),
      droppedItemMetadata: new Map(),
      droppedItemMetadataKey: (dimension, entityId) => `${dimension}:${entityId}`,
      spawnDroppedItem: (drop) => Effect.sync(() => {
        spawned.push(drop)
        return { id: 'dropped' }
      }),
    }
    return { context, restored, spawned }
  }

  it('moves one item two blocks ahead and delays its pickup', () => {
    const { context, restored, spawned } = harness(storageWith('dirt', 5))

    expect(Effect.runSync(throwSelectedItem(context, 'one'))).toBe(true)

    expect(spawned).toMatchObject([{ item: 'dirt', count: 1, eligibleFromFrame: 140, at: { x: 0.5, y: 64 } }])
    expect(spawned[0]!.at.z).toBeCloseTo(-1.5)
    expect(restored[0]!.inventory.slots[0]).toMatchObject({ item: 'dirt', count: 4 })
  })

  it('empties the slot and hands its name to the dropped entity', () => {
    const { context, restored, spawned } = harness(storageWith('iron_sword', 1))
    context.customNames.set('0', 'Keeper')

    expect(Effect.runSync(throwSelectedItem(context, 'stack'))).toBe(true)

    expect(spawned).toHaveLength(1)
    expect(restored[0]!.inventory.slots[0]).toBeUndefined()
    expect(restored[0]!.inventoryDurability[0]).toBeNull()
    expect(context.customNames.size).toBe(0)
    expect(context.droppedItemMetadata.get('overworld:dropped')).toMatchObject({ customName: 'Keeper' })
  })

  it('hands the enchantments of the item to the dropped entity', () => {
    const storage = storageWith('iron_sword', 1)
    const enchantments = [{ id: 'sharpness' as const, level: EnchantmentLevel(3) }]
    const { context, restored } = harness({
      ...storage,
      inventory: {
        slots: storage.inventory.slots.map((stack) => stack === undefined ? undefined : withEnchantments(stack, enchantments)),
      },
    })

    expect(Effect.runSync(throwSelectedItem(context, 'one'))).toBe(true)

    expect(restored[0]!.inventory.slots[0]).toBeUndefined()
    expect(context.droppedItemMetadata.get('overworld:dropped')).toMatchObject({
      enchantedItem: { item: 'iron_sword', enchantments },
    })
  })

  it('lands short of a wall', () => {
    const { context, spawned } = harness(storageWith('dirt', 1), (x, y, z) => flatGround(x, y) || z === -1)

    expect(Effect.runSync(throwSelectedItem(context, 'one'))).toBe(true)

    expect(spawned[0]!.at.z).toBeGreaterThan(0)
    expect(spawned[0]!.at.z).toBeLessThan(0.5)
  })

  const thrownFrom = (isSolid: ThrowContext['isSolid'], feetY: number) => {
    const { context, spawned } = harness(storageWith('dirt', 1), isSolid, feetY)
    Effect.runSync(throwSelectedItem(context, 'one'))
    return spawned[0]!.at
  }

  it('lands on the ground below a player in flight', () => {
    expect(thrownFrom(flatGround, 90)).toMatchObject({ y: 64, z: -1.5 })
  })

  it('lands on the ground below a cliff edge', () => {
    const cliff: ThrowContext['isSolid'] = (_x, y, z) => y < (z >= 0 ? 64 : 40)

    expect(thrownFrom(cliff, 64)).toMatchObject({ y: 40, z: -1.5 })
  })

  it('lands in the column of the player when nothing is below the throw', () => {
    const ledge: ThrowContext['isSolid'] = (_x, y, z) => z >= 0 && y < 60

    expect(thrownFrom(ledge, 64)).toMatchObject({ x: 0.5, y: 60, z: 0.5 })
    expect(thrownFrom(noWall, 64)).toMatchObject({ x: 0.5, y: 64, z: 0.5 })
  })

  it('lands on the ground from above the world, where every cell reads as solid', () => {
    const outOfWorldIsSolid: ThrowContext['isSolid'] = (x, y) => y >= 256 || flatGround(x, y)

    expect(thrownFrom(outOfWorldIsSolid, 300)).toMatchObject({ x: 0.5, y: 64 })
  })

  it('does nothing with an empty slot', () => {
    const { context, restored, spawned } = harness(emptyPlayerStorage())

    expect(Effect.runSync(throwSelectedItem(context, 'stack'))).toBe(false)
    expect(restored).toEqual([])
    expect(spawned).toEqual([])
  })

  it('throws a stack that already left its slot without touching the storage', () => {
    const { context, restored, spawned } = harness(emptyPlayerStorage())
    const stack = { ...Result.getOrThrow(itemStack('iron_sword', StackCount(1))), durability: { current: 7, max: 250 } }

    Effect.runSync(throwHeldItem(context, { stack, name: 'Keeper' }))

    expect(spawned).toMatchObject([
      { item: 'iron_sword', count: 1, eligibleFromFrame: 140, durability: { current: 7, max: 250 } },
    ])
    expect(restored).toEqual([])
    expect(context.droppedItemMetadata.get('overworld:dropped')).toMatchObject({ customName: 'Keeper' })
  })
})

describe('perspective', () => {
  const eye: Parameters<DrawPort['draw']>[0] = {
    position: position(PositionAxis(0.5), PositionAxis(65.5), PositionAxis(0.5)),
    rotation: { x: 0, y: 0, z: 0, order: 'YXZ' },
    sourceCapturedAtSecs: MonotonicTimeSecs(0),
  }

  it('moves behind the eye, then in front of it facing back', () => {
    expect(perspectiveCamera(eye, 'first', noWall)).toBe(eye)

    const back = perspectiveCamera(eye, 'third-back', noWall)
    expect(back.position.z).toBeCloseTo(4.5)
    expect(back.rotation).toBe(eye.rotation)

    const front = perspectiveCamera(eye, 'third-front', noWall)
    expect(front.position.z).toBeCloseTo(-3.5)
    expect(front.rotation.y).toBeCloseTo(Math.PI)
  })

  it('stops short of a wall behind the player', () => {
    const back = perspectiveCamera(eye, 'third-back', (_x, _y, z) => z === 2)

    expect(back.position.z).toBeGreaterThan(1.5)
    expect(back.position.z).toBeLessThan(2)
  })

  it('cycles the three views and draws through the current one', () => {
    const attributes = new Map<string, string>()
    const perspective = createHostPerspective({ setAttribute: (name, value) => { attributes.set(name, value) } })
    const drawn: number[] = []
    const port = perspective.drawPort({
      draw: (camera: Parameters<DrawPort['draw']>[0]) => Effect.sync(() => { drawn.push(camera.position.z) }),
    } as unknown as DrawPort, noWall)

    const views = [0, 1, 2].map(() => {
      Effect.runSync(port.draw(eye))
      const view = [perspective.current(), attributes.get('data-perspective'), attributes.get('data-camera-distance')]
      perspective.cycle()
      return view
    })

    expect(views).toEqual([
      ['first', 'first', '0.00'],
      ['third-back', 'third-back', '4.00'],
      ['third-front', 'third-front', '4.00'],
    ])
    expect(perspective.current()).toBe('first')
  })
})
