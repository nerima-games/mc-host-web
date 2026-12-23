import type { ChunkUploadState } from '@nerima-games/mc-render'
import { describe, expect, it } from 'vitest'
import { movementVerdict, ringReady } from '../perf/readiness'

describe('render readiness', () => {
  it('requires every column in the ring, including off-axis columns', () => {
    const columns: Record<string, ChunkUploadState> = {}
    for (let x = -1; x <= 1; x += 1) for (let z = -1; z <= 1; z += 1) columns[`${x},${z}`] = 'uploaded'
    const observation = { columns }
    expect(ringReady(observation, { centerX: 0, centerZ: 0 }, 1)).toBe(true)
    for (const key of Object.keys(columns)) {
      for (const state of ['absent', 'failed', 'pending', 'meshed', 'unobservable'] as const) {
        columns[key] = state
        expect(ringReady(observation, { centerX: 0, centerZ: 0 }, 1), `${key} ${state}`).toBe(false)
      }
      columns[key] = 'empty'
      expect(ringReady(observation, { centerX: 0, centerZ: 0 }, 1), key).toBe(true)
      columns[key] = 'uploaded'
    }
    delete columns['-1,-1']
    expect(ringReady(observation, { centerX: 0, centerZ: 0 }, 1)).toBe(false)
  })
  it('requires all four directions in five runs and applies the five-second limit to each', () => {
    const valid = { north: 5, south: 5, east: 5, west: 5 }
    expect(movementVerdict(Array(5).fill(valid))).toBe('pass')
    expect(movementVerdict(Array(4).fill(valid))).toBe('unmeasurable')
    for (const direction of ['north', 'south', 'east', 'west']) {
      expect(movementVerdict([valid, valid, valid, valid, { ...valid, [direction]: 5.01 }])).toBe('fail')
    }
    expect(movementVerdict([valid, valid, valid, valid, { north: 1 }])).toBe('unmeasurable')
    expect(movementVerdict([valid, valid, valid, valid, { ...valid, north: -1 }])).toBe('unmeasurable')
  })
})
