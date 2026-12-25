import { describe, expect, it } from '@effect/vitest'
import { BlockId, blockIdOf, type BlockType } from '@nerima-games/mc-kernel'
import { EnchantmentLevel } from '@nerima-games/mc-kernel/domain/quantities'
import { Effect, Option, Result } from 'effect'

import { countFramesInRoom, debugTarget, type DebugTargetObservation } from '../apps/web/entrypoints/host-debug-target'

const idOf = (type: BlockType) => Option.getOrThrow(blockIdOf(type))

const observe = (overrides: Partial<DebugTargetObservation>): DebugTargetObservation => ({
  language: 'ja',
  position: { x: 112, y: 68, z: -41 },
  block: idOf('stone'),
  heldItem: null,
  efficiencyLevel: Result.getOrThrow(EnchantmentLevel.result(0)),
  miningFraction: undefined,
  comparatorMode: 'compare',
  signalLevel: undefined,
  crop: undefined,
  endFrame: { facing: undefined, filledInRoom: undefined },
  ...overrides,
})

const details = (overrides: Partial<DebugTargetObservation>): readonly string[] =>
  debugTarget(observe(overrides))?.details.map(String) ?? []

describe('F3 targeted block', () => {
  it('names the tool a bare hand is missing', () => {
    expect(debugTarget(observe({}))?.id).toBe('stone')
    expect(details({})).toContain('落ちる: いいえ（木のツルハシ以上が必要）')
  })

  it('reports the drop and the mining stage once the tool suffices', () => {
    const lines = details({ heldItem: 'wooden_pickaxe', miningFraction: 0.25 })
    expect(lines).toContain('落ちる: はい')
    expect(lines.some((line) => line.startsWith('採掘 2/10 · 掘る時間 '))).toBe(true)
  })

  it.each([
    ['repeater', {}, '遅延: 1 tick'],
    ['comparator', { comparatorMode: 'subtract' as const }, 'モード: 減算'],
    ['wheat_crop', {}, '成長: 記録なし'],
    ['end_portal_frame_filled', { endFrame: { facing: 'south', filledInRoom: 11 } }, 'この部屋の枠 11 / 12'],
  ] as const)('shows the state of %s', (type, overrides, line) => {
    expect(details({ block: idOf(type), ...overrides })).toContain(line)
  })

  it.each([
    ['repeater', '向き: 北'],
    ['comparator', '向き: 北'],
    ['piston', '向き: 北'],
    ['observer', '向き: 南'],
  ] as const)('shows the orientation the host simulates for %s', (type, line) => {
    expect(details({ block: idOf(type) })).toContain(line)
  })

  it.each([
    ['redstone_wire', 'ja', 15, '信号 15'],
    ['redstone_wire', 'ja', 0, '信号 0'],
    ['redstone_lamp', 'ja', 13, '信号 13'],
    ['comparator', 'ja', 7, '出力 7'],
    ['redstone_wire', 'en', 15, 'signal 15'],
    ['comparator', 'en', 7, 'output 7'],
  ] as const)('shows the level of %s in %s at %i', (type, language, signalLevel, line) => {
    const lines = details({ block: idOf(type), language, signalLevel })
    expect(lines.filter((text) => /^(信号|出力|signal|output) /u.test(text))).toEqual([line])
  })

  it('shows the comparator mode beside its output', () => {
    const lines = details({ block: idOf('comparator'), signalLevel: 7 })
    expect(lines.slice(-2)).toEqual(['モード: 比較', '出力 7'])
  })

  it('shows no level for a block outside the circuit', () => {
    expect(details({ block: idOf('stone') }).some((line) => /^(信号|出力)/u.test(line))).toBe(false)
  })

  it('shows the orientation of a registered portal frame', () => {
    expect(details({ block: idOf('end_portal_frame'), endFrame: { facing: 'west', filledInRoom: 3 } })).toContain('向き: 西')
  })

  it.effect('counts the filled frames of the aimed room only', () => Effect.gen(function* () {
    // The far ring belongs to another stronghold and sits at the same height.
    const filled = new Set(['1,30,0', '2,30,0', '4,30,2', '900,30,0', '901,30,0', '1,31,0'])
    const count = yield* countFramesInRoom({ x: 1, y: 30, z: 0 }, (position) =>
      Effect.succeed(filled.has(`${position.x},${position.y},${position.z}`)))
    expect(count).toBe(3)
  }))

  it('says bedrock cannot be broken', () => {
    expect(details({ block: idOf('bedrock') })).toContain('壊せない')
  })

  it('shows nothing for an unregistered block id', () => {
    expect(debugTarget(observe({ block: BlockId(250) }))).toBeUndefined()
  })
})
