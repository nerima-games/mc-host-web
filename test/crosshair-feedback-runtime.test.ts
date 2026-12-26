import { describe, expect, it } from 'vitest'
import { ScreenIndexSchema, ScreenNumberSchema } from '@nerima-games/mx-ui'
import { Schema } from 'effect'

import { createCrosshairFeedbackRuntime, selectCrosshairFeedback } from '../apps/web/crosshair-feedback-runtime'
import { createOverlayDom, type FakeElement } from './helpers/overlay-dom'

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

  it('gives a sprint refusal priority over absorption when both start together', () => {
    expect(selectCrosshairFeedback([
      { feedback: { kind: 'absorption', points: Schema.decodeUnknownSync(ScreenIndexSchema)(2) }, startedAt: 1 },
      { feedback: { kind: 'hungerNoSprint' }, startedAt: 1 },
    ])).toEqual({ kind: 'hungerNoSprint' })
  })
})

describe('crosshair feedback runtime', () => {
  it('shows a newer fishing event after a hit, then clears it when fishing stops', () => {
    const dom = createOverlayDom()
    const runtime = createCrosshairFeedbackRuntime({ document: dom.factory, parent: dom.parent, language: () => 'en' })
    const root = dom.parent.children[0] as unknown as FakeElement
    runtime.playerHurt('left')
    runtime.frame(0.05)
    expect(root.attributes.get('data-screen-state')).toBe('damageDirection')
    runtime.frame(0.05, [{ kind: 'fishing' }])
    expect(root.attributes.get('data-screen-state')).toBe('fishing')
    runtime.frame(0.05)
    expect(root.attributes.get('data-screen-state')).toBe('damageDirection')
    runtime.dispose()
  })
})
