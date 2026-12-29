import { blockIdOf, EntitySerial, mintEntityId, PositionAxis, position } from '@nerima-games/mc-kernel'
import { Effect, Option, Result } from 'effect'
import { describe, expect, it, vi } from 'vitest'
import { createPlayerUiRuntimeHarness } from './helpers/player-ui-runtime-harness'

const AIR = Option.getOrThrow(blockIdOf('air'))
const STONE = Option.getOrThrow(blockIdOf('stone'))
const DIRT = Option.getOrThrow(blockIdOf('dirt'))
const key = ({ x, y, z }: Readonly<{ x: number; y: number; z: number }>): string => `${String(x)},${String(y)},${String(z)}`

describe('explosion centers', () => {
  it.each([false, true])('damages a nearby entity when a skull hits stone (blue=%s)', (blue) => {
    const id = mintEntityId(EntitySerial(1))
    const harness = createPlayerUiRuntimeHarness({
      readBlockAt: (cell) => Effect.succeed({ _tag: 'Block', block: key(cell) === '101,64,100' ? STONE : AIR }),
      getEntitiesForExplosion: () => [{ id, feetPosition: position(PositionAxis(99.5), PositionAxis(63.6), PositionAxis(100.5)) }],
    })
    const result = harness.runtime.applyWorldExplosion(
      { x: 101.1, y: 64.5, z: 100.5 }, 1, 1, blue, { x: 100.5, y: 64.5, z: 100.5 },
    )
    expect(Result.isSuccess(result)).toBe(true)
    const effects = vi.mocked(harness.context.resolveExplosionEffects).mock.calls[0]?.[0]
    expect(effects?.find((effect) => effect.id === id)?.damage ?? 0).toBeGreaterThan(0)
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

  it('uses the incoming cell for entity damage when an impact position is supplied', () => {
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
    expect(effects?.[0]?.damage).toBe(1)
    const reference = createPlayerUiRuntimeHarness({
      readBlockAt: () => Effect.succeed({ _tag: 'Block', block: AIR }),
      getEntitiesForExplosion: () => [{ id, feetPosition: position(PositionAxis(99.5), PositionAxis(63.6), PositionAxis(100.5)) }],
    })
    expect(Result.isSuccess(reference.runtime.applyWorldExplosion({ x: 100.5, y: 64.5, z: 100.5 }, 1, 1, false))).toBe(true)
    expect(effects).toEqual(vi.mocked(reference.context.resolveExplosionEffects).mock.calls[0]?.[0])
  })

  it('uses the incoming cell for player damage distance', () => {
    const harness = createPlayerUiRuntimeHarness({
      readBlockAt: () => Effect.succeed({ _tag: 'Block', block: AIR }),
    })
    const result = harness.runtime.applyWorldExplosion(
      { x: 0, y: 64.9, z: 0 }, 1, 1, false, { x: 2, y: 64.9, z: 0 },
    )
    expect(Result.isSuccess(result)).toBe(true)
    expect(harness.context.applyVitalsDamage).not.toHaveBeenCalled()
  })
})
