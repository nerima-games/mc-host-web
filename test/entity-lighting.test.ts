import { position, PositionAxis, type BlockPosition } from '@nerima-games/mc-kernel'
import { decodeRenderEntities, type RenderEntity } from '@nerima-games/mc-render'
import { LightQueueUnderflowError, type LightReading } from '@nerima-games/mc-worldgen'
import { Effect, Result } from 'effect'
import { describe, expect, it } from 'vitest'

import { lightEntities, renderDaylight } from '../apps/web/entity-lighting'

const entityAt = (x: number, y: number, z: number): RenderEntity => {
  const [entity] = Effect.runSync(Effect.fromResult(decodeRenderEntities([{
    id: 'zombie:1',
    kind: 'zombie',
    feetPosition: position(PositionAxis(x), PositionAxis(y), PositionAxis(z)),
  }])))
  if (entity === undefined) throw new Error('missing entity')
  return entity
}

const readCell = (entity: RenderEntity): BlockPosition | undefined => {
  let read: BlockPosition | undefined
  Effect.runSync(lightEntities([entity], (cell) => {
    read = cell
    return Effect.succeed({ _tag: 'OutOfWorld' })
  }))
  return read
}

describe('lightEntities', () => {
  it('adds the sky and block light of the cell', () => {
    const lit = Effect.runSync(lightEntities([entityAt(1, 65, 2)], () => Effect.succeed({ _tag: 'Light', sky: 12, block: 3 })))
    expect(lit).toMatchObject([{ id: 'zombie:1', skyLight: 12, blockLight: 3 }])
  })

  it.each([{ _tag: 'ChunkNotLoaded' }, { _tag: 'OutOfWorld' }] satisfies ReadonlyArray<LightReading>)(
    'leaves an entity without light when the cell reads $_tag',
    (reading) => {
      const entity = entityAt(1, 65, 2)
      expect(Effect.runSync(lightEntities([entity], () => Effect.succeed(reading)))).toEqual([entity])
    },
  )

  it('reads the cell above farmland and slabs instead of the block underfoot', () => {
    expect(readCell(entityAt(-0.5, 64.9375, 2.5))).toEqual({ x: -1, y: 65, z: 2 })
    expect(readCell(entityAt(0.5, 64.5, 2.5))).toEqual({ x: 0, y: 65, z: 2 })
    expect(readCell(entityAt(0.5, 65, 2.5))).toEqual({ x: 0, y: 65, z: 2 })
  })

  it('reports a failed light read', () => {
    const failure = new LightQueueUnderflowError({ index: 0 })
    expect(Effect.runSync(Effect.result(lightEntities([entityAt(1, 65, 2)], () => Effect.fail(failure))))).toEqual(Result.fail(failure))
  })
})

describe('renderDaylight', () => {
  it('is full at noon and stays at the minimum through the night', () => {
    expect(renderDaylight(0.5)).toBe(1)
    expect([0, 0.1, 0.9].map(renderDaylight)).toEqual([0.08, 0.08, 0.08])
  })

  it.each([['sunrise', 0.25], ['sunset', 0.75]] as const)('is between midnight and noon at %s', (_name, timeOfDay) => {
    expect(renderDaylight(timeOfDay)).toBeCloseTo(0.316, 2)
  })

  it('never darkens from midnight to noon and mirrors the morning in the evening', () => {
    const morning = Array.from({ length: 501 }, (_, index) => renderDaylight(index / 1000))
    expect(morning).toEqual([...morning].sort((left, right) => left - right))
    for (const timeOfDay of [0.21, 0.24, 0.27, 0.3]) {
      expect(Math.abs(renderDaylight(1 - timeOfDay) - renderDaylight(timeOfDay))).toBeLessThanOrEqual(1 / 128)
    }
  })

  it('takes few values during a second of dawn', () => {
    const frame = 1 / (1200 * 60)
    const dawn = Array.from({ length: 60 }, (_, index) => renderDaylight(0.25 + index * frame))
    expect(new Set(dawn).size).toBeLessThanOrEqual(4)
  })
})
