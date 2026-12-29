import { describe, expect, it } from 'vitest'
import { ScreenIndexSchema, ScreenNumberSchema, UiMessageTextSchema } from '@nerima-games/mx-ui'
import { Schema } from 'effect'
import { BlockId } from '@nerima-games/mc-kernel'

import { createCrosshairFeedbackRuntime, miningFeedbackOf, selectCrosshairFeedback } from '../apps/web/crosshair-feedback-runtime'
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
  it('updates the damage direction when the player turns during the feedback', () => {
    const dom = createOverlayDom()
    let yawRadians = 0
    const runtime = createCrosshairFeedbackRuntime({
      document: dom.factory,
      parent: dom.parent,
      language: () => 'en',
      pose: () => ({ feetPosition: { x: 0, z: 0 }, yawRadians }),
    })
    runtime.playerHurt('front', { x: 0, z: -5 })
    runtime.frame(0.1)
    expect(runtime.damageDirection()).toBe('front')
    yawRadians = Math.PI / 2
    runtime.frame(0.1)
    expect(runtime.damageDirection()).toBe('right')
    runtime.dispose()
  })

  it('shows fall damage without a directional edge and clears it after 0.6 seconds', () => {
    const dom = createOverlayDom()
    const runtime = createCrosshairFeedbackRuntime({ document: dom.factory, parent: dom.parent, language: () => 'en' })
    const root = dom.parent.children[0] as unknown as FakeElement
    runtime.playerFell(21)
    runtime.frame(0.6)
    const children = root.children as unknown as FakeElement[]
    expect(children.some((child) => (child.children as unknown as FakeElement[])
      .some((label) => label.textContent?.includes('21')))).toBe(true)
    expect(children.some((child) => child.attributes.get('data-mx-ui') === 'damage-direction')).toBe(false)
    expect(runtime.damageDirection()).toBeNull()
    runtime.frame(0)
    expect(root.attributes.has('hidden')).toBe(true)
    runtime.dispose()
  })

  it('shows a wrong tool for three seconds, then a long dig, and suppresses the same block type for thirty seconds', () => {
    const dom = createOverlayDom()
    const runtime = createCrosshairFeedbackRuntime({ document: dom.factory, parent: dom.parent, language: () => 'en' })
    const root = dom.parent.children[0] as unknown as FakeElement
    const mining = miningFeedbackOf({ blockKey: '0,0,0', blockId: BlockId(2), elapsedSecs: 0, requiredSecs: 10, accumulatedWork: 0, completed: false }, null, 'en')
    expect(mining).toBeDefined()
    runtime.frame(3, [], mining)
    expect(root.attributes.get('data-screen-state')).toBe('wrongTool')
    runtime.frame(0, [], mining)
    expect(root.attributes.get('data-screen-state')).toBe('longMining')
    runtime.frame(0)
    runtime.frame(0, [], mining)
    expect(root.attributes.get('data-screen-state')).toBe('longMining')
    runtime.frame(27, [], mining)
    runtime.frame(0)
    runtime.frame(0, [], mining)
    expect(root.attributes.get('data-screen-state')).toBe('wrongTool')
    runtime.dispose()
  })

  it('does not show a long dig when the estimated duration is below two seconds', () => {
    const mining = miningFeedbackOf({ blockKey: '0,0,0', blockId: BlockId(2), elapsedSecs: 0, requiredSecs: 1.9, accumulatedWork: 0, completed: false }, null, 'en')
    expect(mining?.longMining).toBeUndefined()
  })

  it('shows riding for five seconds only once per mount', () => {
    const dom = createOverlayDom()
    const runtime = createCrosshairFeedbackRuntime({ document: dom.factory, parent: dom.parent, language: () => 'en' })
    const root = dom.parent.children[0] as unknown as FakeElement
    const riding = { kind: 'riding' as const, key: Schema.decodeUnknownSync(UiMessageTextSchema)('Shift') }
    runtime.frame(4.9, [riding])
    expect(root.attributes.get('data-screen-state')).toBe('riding')
    runtime.frame(0.1, [riding])
    expect(root.attributes.get('data-screen-state')).toBe('riding')
    runtime.frame(0, [riding])
    expect(root.attributes.has('hidden')).toBe(true)
    runtime.frame(0, [])
    runtime.frame(0, [riding])
    expect(root.attributes.get('data-screen-state')).toBe('riding')
    runtime.dispose()
  })

  it('hides riding immediately after dismount and shows it again on remount', () => {
    const dom = createOverlayDom()
    const runtime = createCrosshairFeedbackRuntime({ document: dom.factory, parent: dom.parent, language: () => 'en' })
    const root = dom.parent.children[0] as unknown as FakeElement
    const riding = { kind: 'riding' as const, key: Schema.decodeUnknownSync(UiMessageTextSchema)('Shift') }
    runtime.frame(0.1, [riding])
    expect(root.attributes.get('data-screen-state')).toBe('riding')
    runtime.frame(0.1)
    expect(root.attributes.has('hidden')).toBe(true)
    runtime.frame(0.1, [riding])
    expect(root.attributes.get('data-screen-state')).toBe('riding')
    runtime.dispose()
  })

  it('keeps a sprint refusal for three seconds after the input stops', () => {
    const dom = createOverlayDom()
    const runtime = createCrosshairFeedbackRuntime({ document: dom.factory, parent: dom.parent, language: () => 'en' })
    const root = dom.parent.children[0] as unknown as FakeElement
    runtime.frame(2.9, [{ kind: 'hungerNoSprint' }])
    runtime.frame(0.1)
    expect(root.attributes.get('data-screen-state')).toBe('hungerNoSprint')
    runtime.frame(0)
    expect(root.attributes.has('hidden')).toBe(true)
    runtime.dispose()
  })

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
