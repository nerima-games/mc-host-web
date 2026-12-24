import { describe, expect, it } from 'vitest'

import { deathScreenFields, type DeathSummary } from '../apps/web/death-summary'
import { hostHudPresentation } from '../apps/web/hud-presentation'

const death: DeathSummary = { dimension: 'nether', dropIds: ['a', 'b'], items: 66, kinds: 2, lostLevels: 7, diedAtSecs: 10 }

const at = (nowSecs: number, elapsedSecs = 0, summary: DeathSummary = death) => deathScreenFields(summary, {
  nowSecs,
  lifetimeElapsedSecs: (dimension, entityId) => dimension === 'nether' && entityId === 'a' ? elapsedSecs : Number.NaN,
})

describe('death screen fields', () => {
  it('holds the respawn button for one second of simulation time', () => {
    expect(at(10).respawnDelaySecs).toBe(1)
    expect(at(10.25).respawnDelaySecs).toBe(0.75)
    expect(at(11).respawnDelaySecs).toBe(0)
    expect(at(60).respawnDelaySecs).toBe(0)
  })

  it('counts down the lifetime of the drops in the dimension of the death', () => {
    expect(at(12, 2)).toMatchObject({
      deathDrops: { items: 66, kinds: 2 },
      deathExpiry: { remainingSecs: 298, lostLevels: 7 },
      deathMarker: true,
    })
    expect(at(400, 301).deathExpiry?.remainingSecs).toBe(0)
  })

  it('says nothing about drops when nothing was dropped', () => {
    expect(at(10, 0, { ...death, dropIds: [], items: 0, kinds: 0 })).toStrictEqual({ respawnDelaySecs: 1 })
  })

  it('reaches the HUD only while the player is dead', () => {
    const present = (healthPoints: number) => hostHudPresentation({
      time: { ticks: 0, dayLengthTicks: 24_000 },
      feetPosition: { x: 0, y: 64, z: 0 },
      effects: [],
      vitals: { healthPoints, lastDamageCause: undefined },
      death: at(10),
    })
    expect(present(0)).toMatchObject({ respawnDelaySecs: 1, deathDrops: { items: 66, kinds: 2 }, deathMarker: true })
    expect(present(20).respawnDelaySecs).toBeUndefined()
    expect(present(20).deathDrops).toBeUndefined()
  })
})
