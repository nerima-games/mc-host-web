import {
  BlockAxis,
  EntityId,
  EntityKind,
  blockPosition,
  type MonotonicTimeSecs,
  type Position,
} from '@nerima-games/mc-kernel'
import type { TimeServiceApi } from '@nerima-games/mc-sim'
import {
  drainWeatherGameplayEvents,
  resolveBowHits,
  submitWeatherGameplayInput,
} from '@nerima-games/mx-gameplay'
import { Effect } from 'effect'

import type { H5aTickContext } from './h5a-context'
import type { H5bPostFrameContext } from './h5b-context'

export const LIGHTNING_INTERVAL_TICKS = 480
const LIGHTNING_VISIBLE_SECS = 0.35
const FULL_SKY_LIGHT = 15

export const LIGHTNING_PLAYER_ID: EntityId = EntityId('weather-player')
const PLAYER_KIND = EntityKind('player')

export type LightningStrike = Readonly<{ sequence: number; at: Position; expiresAtSecs: number }>

/** Numbers the strikes, so the flash, the thunder and the damage of one strike agree. */
export const lightningSequenceAt = (ticks: number): number => Math.floor(ticks / LIGHTNING_INTERVAL_TICKS)

/** `ticks` is the clock before the tick runs; the tick advances it by one. */
export const lightningDue = (ticks: number): boolean =>
  lightningSequenceAt(ticks + 1) !== lightningSequenceAt(ticks)

export type WeatherTickContext = {
  readonly h5a: Pick<
    H5aTickContext,
    | 'canvas'
    | 'currentChunkStore'
    | 'entityManager'
    | 'gameplayState'
    | 'isDroppedItemBehaviour'
    | 'markSessionDirty'
    | 'multiplayer'
    | 'playerApi'
    | 'survivalHunger'
    | 'weather'
  >
  readonly applyPlayerDamage: H5bPostFrameContext['applyPlayerDamage']
  readonly time: Pick<TimeServiceApi, 'snapshot'>
  readonly showLightning: (strike: LightningStrike) => void
}

type WeatherInputFailure = Effect.Error<
  | WeatherTickContext['time']['snapshot']
  | WeatherTickContext['h5a']['playerApi']['dimension' | 'pose']
  | WeatherTickContext['h5a']['entityManager']['snapshot']
  | WeatherTickContext['h5a']['survivalHunger']['snapshot']
  | WeatherTickContext['h5a']['weather']['snapshot']
  | ReturnType<WeatherTickContext['h5a']['currentChunkStore']['getLight']>
>

// Half a block above the feet, because farmland and slabs fill the cell the feet are in.
const isExposedToSky = (h5a: WeatherTickContext['h5a'], feet: Position) =>
  Effect.map(
    h5a.currentChunkStore.getLight(blockPosition(
      BlockAxis(Math.floor(feet.x)),
      BlockAxis(Math.floor(feet.y + 0.5)),
      BlockAxis(Math.floor(feet.z)),
    )),
    (light) => light._tag === 'Light' && light.sky === FULL_SKY_LIGHT,
  )

const lightningCandidates = (h5a: WeatherTickContext['h5a'], dead: boolean) => Effect.gen(function* () {
  const player = dead
    ? []
    : [{ id: LIGHTNING_PLAYER_ID, kind: PLAYER_KIND, position: (yield* h5a.playerApi.pose).feetPosition }]
  const { entities } = yield* h5a.entityManager.snapshot
  const mobs = entities
    .filter((entity) => !h5a.isDroppedItemBehaviour(entity.behaviour) && entity.kind !== 'primed_tnt')
    .map(({ id, kind, feetPosition }) => ({ id, kind, position: feetPosition }))
  return yield* Effect.forEach([...player, ...mobs], (candidate) =>
    Effect.map(isExposedToSky(h5a, candidate.position), (exposedToSky) => ({ ...candidate, exposedToSky })))
})

/**
 * Hands mx-gameplay this tick's weather input. It strikes on every tick that lists
 * an entity under the open sky and keeps the last input, so every tick submits one.
 */
export const submitWeatherInput = (
  context: WeatherTickContext,
  dead: boolean,
): Effect.Effect<void, WeatherInputFailure> => Effect.gen(function* () {
  const { h5a } = context
  const dimension = yield* h5a.playerApi.dimension
  const strikes = h5a.multiplayer === undefined
    && dimension === 'overworld'
    && (yield* h5a.weather.snapshot).weather === 'thunder'
    && lightningDue((yield* context.time.snapshot).ticks)
  yield* submitWeatherGameplayInput(h5a.gameplayState, {
    dimension,
    difficulty: (yield* h5a.survivalHunger.snapshot).difficulty,
    blocks: [],
    entities: strikes ? yield* lightningCandidates(h5a, dead) : [],
  })
})

/** Applies the lightning of the tick that just ran, whose clock is one past the submitted one. */
export const applyWeatherEvents = (
  context: WeatherTickContext,
  nowSecs: MonotonicTimeSecs,
  dimensionChanged: boolean,
): Effect.Effect<void, Effect.Error<WeatherTickContext['time']['snapshot'] | ReturnType<typeof resolveBowHits>>> => Effect.gen(function* () {
  const { h5a } = context
  const damaged: string[] = []
  for (const event of yield* drainWeatherGameplayEvents(h5a.gameplayState)) {
    switch (event._tag) {
      case 'LightningStrike':
        context.showLightning({
          sequence: lightningSequenceAt((yield* context.time.snapshot).ticks),
          at: event.position,
          expiresAtSecs: nowSecs + LIGHTNING_VISIBLE_SECS,
        })
        break
      case 'EntityLightningDamage':
        if (event.id === LIGHTNING_PLAYER_ID) {
          context.applyPlayerDamage({ amount: event.amount, cause: 'generic' })
        } else if (dimensionChanged) {
          // The roster now belongs to the dimension the player arrived in.
          break
        } else {
          yield* resolveBowHits(h5a.entityManager, [{ id: event.id, damage: event.amount }])
        }
        damaged.push(event.id)
        break
      case 'CreeperCharged':
      case 'EntityTransformationRequested':
      case 'FarmlandHydrated':
      case 'FireExtinguished':
      case 'FireIgnited':
        break
      default:
        event satisfies never
    }
  }
  if (damaged.length === 0) return
  h5a.canvas.setAttribute('data-weather-damaged', damaged.join(' '))
  h5a.markSessionDirty()
})
