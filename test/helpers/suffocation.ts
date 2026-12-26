import {
  INITIAL_SUFFOCATION_DAMAGE_STATE,
  resolveSuffocationDamage,
  SuffocationDamageElapsedSecs,
  type Damage,
} from '@nerima-games/mx-gameplay'
import { Result } from 'effect'

import { createHostEnvironmentalContacts } from '../../apps/web/entrypoints/host-environmental-contacts'

type ChunkStore = Parameters<typeof createHostEnvironmentalContacts>[0]
type FeetPosition = Readonly<{ x: number; y: number; z: number }>

/** The suffocation damage a survival player takes on the first tick with their feet here. */
export const suffocationAt = (chunkStore: ChunkStore, feetPosition: FeetPosition): ReadonlyArray<Damage> =>
  Result.getOrThrow(resolveSuffocationDamage(
    INITIAL_SUFFOCATION_DAMAGE_STATE,
    { eyeBlocks: createHostEnvironmentalContacts(chunkStore).eyeBlocksForPose({ feetPosition }), gameMode: 'survival' },
    SuffocationDamageElapsedSecs(0),
  )).damages
