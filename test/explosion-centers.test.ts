import { blockIdOf, EntitySerial, mintEntityId, PositionAxis, position } from '@nerima-games/mc-kernel'
import { emptyPlayerStorage, witherSkullProjectile, type InventoryServiceApi } from '@nerima-games/mc-sim'
import { advanceWitherRuntime, initialWitherRuntimeState } from '@nerima-games/mc-server/shared'
import { Effect, Option, Result } from 'effect'
import { describe, expect, it, vi } from 'vitest'
import { createPlayerUiRuntimeHarness } from './helpers/player-ui-runtime-harness'

const AIR = Option.getOrThrow(blockIdOf('air'))
const STONE = Option.getOrThrow(blockIdOf('stone'))
const DIRT = Option.getOrThrow(blockIdOf('dirt'))
const key = ({ x, y, z }: Readonly<{ x: number; y: number; z: number }>): string => `${String(x)},${String(y)},${String(z)}`

describe('explosion centers', () => {
  it.each(['normal', 'blue'] as const)('uses the actual %s skull impact for entity damage', (variant) => {
    const origin = position(PositionAxis(variant === 'normal' ? 0.75 : 0.65), PositionAxis(64.5), PositionAxis(0.5))
    const target = position(PositionAxis(10), PositionAxis(64.5), PositionAxis(0.5))
    const skull = { id: 'skull', ownerId: 'wither', dimension: 'overworld',
      descriptor: witherSkullProjectile(origin, target, variant), position: origin, ageSecs: 0 }
    const advanced = Result.getOrThrow(advanceWitherRuntime(
      { ...initialWitherRuntimeState(), skulls: [skull] }, 'overworld',
      { x: 10, y: 63.6, z: 0.5 }, 0.05, (_skull, to) => Math.floor(to.x) === 1,
    ))
    expect(advanced.explosions).toHaveLength(1)
    const explosion = advanced.explosions[0]!
    expect(explosion.position.x).toBeCloseTo(0.999999, 7)
    expect(explosion.position.x).toBeLessThan(1)
    expect(explosion.blockCenter).toEqual({ x: 0.5, y: 64.5, z: 0.5 })
    const id = mintEntityId(EntitySerial(1))
    const harness = createPlayerUiRuntimeHarness({
      readBlockAt: (cell) => Effect.succeed({ _tag: 'Block', block: key(cell) === '1,64,0' ? STONE : AIR }),
      getEntitiesForExplosion: () => [{ id, feetPosition: position(PositionAxis(0.65), PositionAxis(63.6), PositionAxis(0.5)) }],
    })
    expect(Result.isSuccess(harness.runtime.applyWorldExplosion(
      explosion.position, explosion.power, 1, explosion.destroysResistantBlocks, explosion.blockCenter,
    ))).toBe(true)
    const effects = vi.mocked(harness.context.resolveExplosionEffects).mock.calls[0]?.[0]
    expect(effects).toHaveLength(1)
    expect(effects?.[0]).toMatchObject({ id, exposure: 1 })
    expect(effects?.[0]?.damage).toBeCloseTo(4.75376, 4)
    const edits = harness.calls.writeBlocks.mock.calls.flatMap(([, batch]) => batch.map(({ position }) => key(position)))
    expect(edits.includes('1,64,0')).toBe(variant === 'blue')
  })

  it.each([false, true])('damages a nearby entity when a skull hits stone (blue=%s)', (blue) => {
    const id = mintEntityId(EntitySerial(1))
    const harness = createPlayerUiRuntimeHarness({
      readBlockAt: (cell) => Effect.succeed({ _tag: 'Block', block: key(cell) === '101,64,100' ? STONE : AIR }),
      getEntitiesForExplosion: () => [{ id, feetPosition: position(PositionAxis(100.65), PositionAxis(63.6), PositionAxis(100.5)) }],
    })
    const result = harness.runtime.applyWorldExplosion(
      { x: 100.999999, y: 64.5, z: 100.5 }, 1, 1, blue, { x: 100.5, y: 64.5, z: 100.5 },
    )
    expect(Result.isSuccess(result)).toBe(true)
    const effects = vi.mocked(harness.context.resolveExplosionEffects).mock.calls[0]?.[0]
    expect(effects?.find((effect) => effect.id === id)?.damage ?? 0).toBeGreaterThan(0)
    expect(effects?.find((effect) => effect.id === id)?.damage).toBeCloseTo(4.75376, 4)
  })

  it('uses the incoming cell to destroy dirt while the hit stone remains', () => {
    const blocks = new Map([['101,64,100', STONE], ['100,64,101', DIRT]])
    const harness = createPlayerUiRuntimeHarness({
      readBlockAt: (cell) => Effect.succeed({ _tag: 'Block', block: blocks.get(key(cell)) ?? AIR }),
    })
    const result = harness.runtime.applyWorldExplosion(
      { x: 101.1, y: 64.5, z: 100.5 }, 1, 1, false, { x: 100.5, y: 64.5, z: 100.5 },
    )
    expect(Result.isSuccess(result)).toBe(true)
    const edits = harness.calls.writeBlocks.mock.calls.flatMap(([, batch]) => batch.map(({ position }) => key(position)))
    expect(edits).toContain('100,64,101')
    expect(edits).not.toContain('101,64,100')
  })

  it('uses the impact position for entity damage when a block center is supplied', () => {
    const id = mintEntityId(EntitySerial(1))
    const harness = createPlayerUiRuntimeHarness({
      readBlockAt: () => Effect.succeed({ _tag: 'Block', block: AIR }),
      getEntitiesForExplosion: () => [{ id, feetPosition: position(PositionAxis(99.5), PositionAxis(63.6), PositionAxis(100.5)) }],
    })
    const result = harness.runtime.applyWorldExplosion(
      { x: 100.1, y: 64.5, z: 100.5 }, 1, 1, false, { x: 100.5, y: 64.5, z: 100.5 },
    )
    expect(Result.isSuccess(result)).toBe(true)
    const effects = vi.mocked(harness.context.resolveExplosionEffects).mock.calls[0]?.[0]
    expect(effects).toHaveLength(1)
    expect(effects?.[0]?.id).toBe(id)
    const impact = 1 - Math.hypot(99.5 - 100.1, 63.6 + 0.9 - 64.5, 100.5 - 100.5)
    expect(effects?.[0]?.damage).toBe((impact * impact + impact) * 0.5 * 7 + 1)
    const reference = createPlayerUiRuntimeHarness({
      readBlockAt: () => Effect.succeed({ _tag: 'Block', block: AIR }),
      getEntitiesForExplosion: () => [{ id, feetPosition: position(PositionAxis(99.5), PositionAxis(63.6), PositionAxis(100.5)) }],
    })
    expect(Result.isSuccess(reference.runtime.applyWorldExplosion({ x: 100.1, y: 64.5, z: 100.5 }, 1, 1, false))).toBe(true)
    expect(effects).toEqual(vi.mocked(reference.context.resolveExplosionEffects).mock.calls[0]?.[0])
  })

  it('uses the impact position for player damage distance', () => {
    const harness = createPlayerUiRuntimeHarness({
      readBlockAt: () => Effect.succeed({ _tag: 'Block', block: AIR }),
      getMultiplayer: () => false,
      worldInventory: { equipmentSnapshot: Effect.succeed(emptyPlayerStorage().equipment) } as InventoryServiceApi,
    })
    const result = harness.runtime.applyWorldExplosion(
      { x: 0, y: 64.9, z: 0 }, 1, 1, false, { x: 2, y: 64.9, z: 0 },
    )
    expect(Result.isSuccess(result)).toBe(true)
    expect(harness.context.applyVitalsDamage).toHaveBeenCalledExactlyOnceWith({ amount: 8, cause: 'generic' })
  })
})
