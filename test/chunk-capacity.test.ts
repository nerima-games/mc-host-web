import { describe, expect, it } from '@effect/vitest'

import { MAX_STREAM_CHUNK_CAPACITY } from '../apps/web/chunk-capacity'

describe('chunk capacity', () => {
  it('holds two maximum-distance squares', () => {
    expect(MAX_STREAM_CHUNK_CAPACITY).toBe(2178)
  })
})
