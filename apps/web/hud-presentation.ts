import { HudPresentationSnapshotSchema, type HudPresentationSnapshot } from '@nerima-games/mx-ui'
import { STATUS_EFFECT_DEFINITIONS, type StatusEffectName } from '@nerima-games/mc-kernel/domain/status-effect'
import { Result, Schema } from 'effect'

import type { DeathScreenFields } from './death-summary'

type HostHudPresentationInput = {
  readonly time: { readonly ticks: number; readonly dayLengthTicks: number }
  readonly feetPosition: { readonly x: number; readonly y: number; readonly z: number }
  readonly effects: ReadonlyArray<{ readonly type: StatusEffectName; readonly remainingSecs: number }>
  readonly absorptionHealthPoints?: number | undefined
  /** The death cause is read only while health is zero. */
  readonly vitals: { readonly healthPoints: number; readonly lastDamageCause: string | undefined }
  /** The extra death-screen lines, read only while health is zero. */
  readonly death?: DeathScreenFields | undefined
}

/**
 * mc-sim counts tick 0 as midnight and mx-ui counts it as sunrise. Shifting the clock back by this fraction of
 * the day aligns mx-ui's night start with mc-sim's `isNight` boundary.
 */
const SUNSET_PHASE_SHIFT = 0.75 - 0.55

const mxUiTicks = ({ ticks, dayLengthTicks }: HostHudPresentationInput['time']): number => {
  const shift = Math.round(dayLengthTicks * SUNSET_PHASE_SHIFT)
  return (((ticks - shift) % dayLengthTicks) + dayLengthTicks) % dayLengthTicks
}

const decode = Schema.decodeUnknownResult(HudPresentationSnapshotSchema)

/**
 * Builds the mx-ui HUD presentation from host state. A clock, position or effect mx-ui rejects is a
 * host defect, so it throws. A death cause outside mx-ui's list is shown as `generic`.
 */
export const hostHudPresentation = (input: HostHudPresentationInput): HudPresentationSnapshot => {
  const dead = input.vitals.healthPoints <= 0
  const snapshot = (deathCause: string | undefined): unknown => ({
    ...(dead ? input.death : {}),
    time: { ticks: mxUiTicks(input.time), dayLengthTicks: input.time.dayLengthTicks },
    position: { xCoordinate: input.feetPosition.x, yCoordinate: input.feetPosition.y, zCoordinate: input.feetPosition.z },
    ...((input.absorptionHealthPoints ?? 0) > 0 ? { absorptionPoints: Math.ceil(input.absorptionHealthPoints ?? 0) } : {}),
    statusEffects: input.effects
      .filter((effect) => effect.remainingSecs > 0)
      .map((effect) => ({
        category: STATUS_EFFECT_DEFINITIONS[effect.type].beneficial ? 'positive' : 'negative',
        remainingSecs: effect.remainingSecs,
      })),
    ...(deathCause === undefined ? {} : { deathCause }),
  })
  const cause = dead ? input.vitals.lastDamageCause : undefined
  const decoded = decode(snapshot(cause))
  return Result.isFailure(decoded) && cause !== undefined
    ? Result.getOrThrow(decode(snapshot('generic')))
    : Result.getOrThrow(decoded)
}
