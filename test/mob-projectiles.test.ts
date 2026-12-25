import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { mobProjectileRenderDescriptors } from '../apps/web/mob-projectiles'
import { makeArena as makeGameplayArena } from './helpers/gameplay-arena'

const MAX_TICKS = 400

const makeArena = (...args: Parameters<typeof makeGameplayArena>) => Effect.map(
  makeGameplayArena(...args),
  (arena) => ({ ...arena, drawn: mobProjectileRenderDescriptors(arena.coordinator, 'overworld') }),
)

/** Ticks until the player is hurt, recording what was drawn on the way. */
const runUntilHurt = (arena: Effect.Success<ReturnType<typeof makeArena>>) => Effect.gen(function* () {
  const start = yield* arena.health
  const drawnKinds = new Set<string>()
  for (let tick = 0; tick < MAX_TICKS; tick += 1) {
    yield* arena.tick
    for (const { kind } of yield* arena.drawn) drawnKinds.add(kind)
    if ((yield* arena.health) < start) return { hurt: true, drawnKinds: [...drawnKinds] }
  }
  return { hurt: false, drawnKinds: [...drawnKinds] }
})

describe('mob projectiles through the host wiring', () => {
  it.effect.each([
    { mob: 'skeleton', drawn: 'arrow' },
    { mob: 'witch', drawn: 'potion_of_poison' },
    { mob: 'blaze', drawn: 'fire_charge' },
    { mob: 'ghast', drawn: 'fire_charge' },
    { mob: 'shulker', drawn: 'shulker_shell' },
  ])('a $mob at range shoots something that is drawn and hurts', ({ mob, drawn }) => Effect.gen(function* () {
    const arena = yield* makeArena(mob, 12)
    assert.deepStrictEqual(yield* runUntilHurt(arena), { hurt: true, drawnKinds: [drawn] })
  }))

  it.effect('leaves a creative player unharmed', () => Effect.gen(function* () {
    const arena = yield* makeArena('skeleton', 12, true)
    assert.isFalse((yield* runUntilHurt(arena)).hurt)
  }))

  // With the owner id missing, a landed fireball aborts the whole mob stage on every later tick.
  it.effect('keeps shooting after a ghast fireball has landed', () => Effect.gen(function* () {
    const arena = yield* makeArena('ghast', 12)
    assert.isTrue((yield* runUntilHurt(arena)).hurt)
    let inFlight = yield* arena.drawn
    for (let tick = 0; tick < MAX_TICKS && inFlight.length === 0; tick += 1) {
      yield* arena.tick
      inFlight = yield* arena.drawn
    }
    assert.isNotEmpty(inFlight)
  }))

  it.effect('retires an arrow whose shooter died while it was in flight', () => Effect.gen(function* () {
    const arena = yield* makeArena('skeleton', 12)
    let inFlight = yield* arena.drawn
    for (let tick = 0; tick < MAX_TICKS && inFlight.length === 0; tick += 1) {
      yield* arena.tick
      inFlight = yield* arena.drawn
    }
    assert.isNotEmpty(inFlight)
    yield* arena.owned.views.entities.despawn(arena.shooter.id)
    for (let tick = 0; tick < 100; tick += 1) yield* arena.tick
    assert.isEmpty(yield* arena.drawn)
  }))
})
