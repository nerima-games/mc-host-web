import { AngleRadians, BlockAxis, InterpolationFraction, MapId, PositionAxis, position } from '@nerima-games/mc-kernel'
import { heldToolHidesHud, HeldToolScreenInputSchema } from '@nerima-games/mx-ui'
import { HELD_TOOL_SIDE, heldToolPixels, HeldToolViewSchema } from '@nerima-games/mc-render'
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

  it('paints the needle in the left half when the world spawn is on the left', () => {
    const value = heldToolPresentation(Result.succeed({ kind: 'compass', compass: {
      kind: 'target', bearingRadians: AngleRadians(Math.PI / 2),
      target: position(PositionAxis(0), PositionAxis(0), PositionAxis(0)),
    } }), 'overworld')
    const pixels = Result.getOrThrow(heldToolPixels(value.render, 0))
    const needle = { left: 0, right: 0 }
    for (let offset = 0; offset < pixels.length; offset += 4) {
      // Needle red; the dial face and rim have no channel pair this far apart.
      if (pixels[offset] === 0xd2 && pixels[offset + 1] === 0x1e && pixels[offset + 2] === 0x1e) {
        needle[(offset / 4) % HELD_TOOL_SIDE < HELD_TOOL_SIDE / 2 ? 'left' : 'right'] += 1
      }
    }
    expect(needle.left).toBeGreaterThan(0)
    expect(needle.right).toBe(0)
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

  it('passes a map and the player dimension to the renderer', () => {
    const map = { id: MapId(1), dimension: 'overworld' as const, center: { x: BlockAxis(0), z: BlockAxis(0) }, scale: 0 as const, pixels: [null] }
    const player = position(PositionAxis(2), PositionAxis(64), PositionAxis(3))
    const value = heldToolPresentation(Result.succeed({ kind: 'map', map, player }), 'nether')
    expect(value.screen).toEqual({ kind: 'map' })
    expect(value.render).toEqual({ kind: 'map', map, player, playerDimension: 'nether' })
  })

  it('preserves clock and empty-hand views', () => {
    const clock = { kind: 'clock' as const, clock: { kind: 'time' as const, dayFraction: InterpolationFraction(0.5) } }
    const clockPresentation = heldToolPresentation(Result.succeed(clock), 'overworld')
    expect(clockPresentation.screen).toEqual(clock)
    expect(clockPresentation.render).toEqual(clock)
    const empty = heldToolPresentation(Result.succeed({ kind: 'none' }), 'overworld')
    expect(empty.screen).toEqual({ kind: 'none' })
    expect(empty.render).toEqual({ kind: 'none' })
  })

  it('spins the compass when the world spawn is unavailable', () => {
    const value = heldToolPresentation(Result.fail({ kind: 'world-spawn-unavailable', error: { kind: 'unknown' } }), 'overworld')
    const spinning = { kind: 'compass', compass: { kind: 'spinning' } }
    expect(value.screen).toEqual(spinning)
    expect(value.render).toEqual(spinning)
  })
})
