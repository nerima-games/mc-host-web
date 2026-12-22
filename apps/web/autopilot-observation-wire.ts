import { AutopilotObservationSchema, type AutopilotObservation } from '@nerima-games/mx-gameplay'
import { Effect, Schema } from 'effect'

import { PlayerStorageSchema } from './session-persistence'

/**
 * The JSON form of an `AutopilotObservation`. mc-sim's item stack schema has no JSON
 * form of its own, so storage travels in the saved-session form and the rest in
 * `AutopilotObservationSchema`'s.
 */
type Wire = Readonly<{ observation: unknown; storage: unknown }>

const observationCodec = Schema.toCodecJson(AutopilotObservationSchema)
const WireSchema = Schema.Struct({ observation: Schema.Unknown, storage: Schema.Unknown })

const emptied = ({ inventory }: AutopilotObservation['storage']): AutopilotObservation['storage'] => ({
  inventory: { slots: inventory.slots.map(() => undefined) },
  equipment: { slots: { head: null, chest: null, legs: null, feet: null, offhand: null } },
  inventoryDurability: inventory.slots.map(() => null),
})

export const encodeAutopilotObservation = (
  observation: AutopilotObservation,
): Effect.Effect<Wire, Schema.SchemaError> => Effect.all({
  observation: Schema.encodeEffect(observationCodec)({ ...observation, storage: emptied(observation.storage) }),
  storage: Schema.encodeEffect(PlayerStorageSchema)(observation.storage),
})

export const decodeAutopilotObservation = (value: unknown): AutopilotObservation => {
  const wire = Schema.decodeUnknownSync(WireSchema)(value)
  return {
    ...Schema.decodeUnknownSync(observationCodec)(wire.observation),
    storage: Schema.decodeUnknownSync(PlayerStorageSchema)(wire.storage),
  }
}
