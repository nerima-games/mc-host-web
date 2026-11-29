import { createMutableState, type MutableState } from '../mutable-state'
import type { FishingSession } from '@nerima-games/mx-gameplay'
import type { SessionPosition, SessionState } from '../session-persistence'

export type HostFishingState = {
  readonly fishingSession: MutableState<FishingSession | undefined>
  readonly fishingWater: MutableState<{ readonly dimension: SessionState['dimension']; readonly position: SessionPosition } | undefined>
  readonly fishingResult: MutableState<string>
  readonly nextFishingRoll: MutableState<number>
}

export const createHostFishingState = (): HostFishingState => ({
  fishingSession: createMutableState<FishingSession | undefined>(undefined),
  fishingWater: createMutableState<{ readonly dimension: SessionState['dimension']; readonly position: SessionPosition } | undefined>(undefined),
  fishingResult: createMutableState('idle'),
  nextFishingRoll: createMutableState(1),
})
