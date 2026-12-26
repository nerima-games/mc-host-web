import { describe, expect, it } from 'vitest'
import { ScreenIndexSchema, ScreenNumberSchema } from '@nerima-games/mx-ui'
import { Schema } from 'effect'

import { selectCrosshairFeedback } from '../apps/web/crosshair-feedback-runtime'

describe('crosshair feedback selection', () => {
  it('shows the latest started feedback', () => {
    expect(selectCrosshairFeedback([
      { feedback: { kind: 'fishing' }, startedAt: 1 },
      { feedback: { kind: 'damageDirection', direction: 'back' }, startedAt: 0 },
    ])).toEqual({ kind: 'fishing' })
  })

  it('chooses damage ahead of bow and fishing when they start together', () => {
    expect(selectCrosshairFeedback([
      { feedback: { kind: 'fishing' }, startedAt: 1 },
      { feedback: { kind: 'bow', drawSecs: Schema.decodeUnknownSync(ScreenNumberSchema)(0), arrows: Schema.decodeUnknownSync(ScreenIndexSchema)(0) }, startedAt: 1 },
      { feedback: { kind: 'damageDirection', direction: 'back' }, startedAt: 1 },
    ])).toEqual({ kind: 'damageDirection', direction: 'back' })
  })

  it('shows nothing when no feedback is active', () => {
    expect(selectCrosshairFeedback([])).toBeUndefined()
  })
})
