import { HudPresentationSnapshotSchema, type HudPresentationSnapshot } from '@nerima-games/mx-ui'
import { STATUS_EFFECT_DEFINITIONS, type StatusEffectName } from '@nerima-games/mc-kernel/domain/status-effect'
import { Result, Schema } from 'effect'

type HostHudPresentationInput = {
  readonly time: { readonly ticks: number; readonly dayLengthTicks: number }
  readonly feetPosition: { readonly x: number; readonly y: number; readonly z: number }
  readonly effects: ReadonlyArray<{ readonly type: StatusEffectName; readonly remainingSecs: number }>
  /** The death cause is read only while health is zero. */
  readonly vitals: { readonly healthPoints: number; readonly lastDamageCause: string | undefined }
}

const decode = Schema.decodeUnknownResult(HudPresentationSnapshotSchema)

/**
 * Builds the mx-ui HUD presentation from host state. A clock, position or effect mx-ui rejects is a
 * host defect, so it throws. A death cause outside mx-ui's list is shown as `generic`.
 */
export const hostHudPresentation = (input: HostHudPresentationInput): HudPresentationSnapshot => {
  const snapshot = (deathCause: string | undefined): unknown => ({
    time: { ticks: input.time.ticks, dayLengthTicks: input.time.dayLengthTicks },
    position: { xCoordinate: input.feetPosition.x, yCoordinate: input.feetPosition.y, zCoordinate: input.feetPosition.z },
    statusEffects: input.effects
      .filter((effect) => effect.remainingSecs > 0)
      .map((effect) => ({
        category: STATUS_EFFECT_DEFINITIONS[effect.type].beneficial ? 'positive' : 'negative',
        remainingSecs: effect.remainingSecs,
      })),
    ...(deathCause === undefined ? {} : { deathCause }),
  })
  const cause = input.vitals.healthPoints <= 0 ? input.vitals.lastDamageCause : undefined
  const decoded = decode(snapshot(cause))
  return Result.isFailure(decoded) && cause !== undefined
    ? Result.getOrThrow(decode(snapshot('generic')))
    : Result.getOrThrow(decoded)
}
