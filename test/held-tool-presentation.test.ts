import { AngleRadians, PositionAxis, position } from '@nerima-games/mc-kernel'
import { heldToolHidesHud, HeldToolScreenInputSchema } from '@nerima-games/mx-ui'
import { HeldToolViewSchema } from '@nerima-games/mc-render'
import { Result, Schema } from 'effect'
import { describe, expect, it } from 'vitest'
import { heldToolPresentation } from '../apps/web/held-tool-presentation'

describe('held tool presentation', () => {
  it('keeps the accessible bearing and reverses only the rendered needle', () => {
    const value = heldToolPresentation(Result.succeed({ kind: 'compass', compass: {
      kind: 'target', bearingRadians: AngleRadians(Math.PI / 2),
      target: position(PositionAxis(0), PositionAxis(0), PositionAxis(0)),
    } }), 'overworld')
    expect(value.screen).toEqual({ kind: 'compass', compass: { kind: 'target', bearingRadians: Math.PI / 2 } })
    expect(value.render).toEqual({ kind: 'compass', compass: { kind: 'target', bearingRadians: -Math.PI / 2 } })
    expect(Result.isSuccess(Schema.decodeUnknownResult(HeldToolScreenInputSchema)(value.screen))).toBe(true)
    expect(Result.isSuccess(Schema.decodeUnknownResult(HeldToolViewSchema)(value.render))).toBe(true)
  })

  it('restores both scales and HUD on release', () => {
    const active = heldToolPresentation(Result.succeed({ kind: 'spyglass', active: true }), 'overworld')
    const released = heldToolPresentation(Result.succeed({ kind: 'spyglass', active: false }), 'overworld')
    expect([active.fovScale, active.sensitivityScale, heldToolHidesHud(active.screen)]).toEqual([0.1, 0.1, true])
    expect([released.fovScale, released.sensitivityScale, heldToolHidesHud(released.screen)]).toEqual([1, 1, false])
  })

  it('clears an unavailable map rather than retaining a previous frame', () => {
    const value = heldToolPresentation(Result.fail({ kind: 'map-id-missing' }), 'overworld')
    expect(value.screen).toEqual({ kind: 'mapUnavailable' })
    expect(value.render).toEqual({ kind: 'none' })
  })
})
