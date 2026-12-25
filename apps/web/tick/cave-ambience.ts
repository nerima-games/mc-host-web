import { BlockAxis, blockPosition } from '@nerima-games/mc-kernel'
import { EYE_LEVEL_OFFSET } from '@nerima-games/mx-gameplay'
import { Effect } from 'effect'

import { playAudioEvent, type AudioRuntime } from '../audio-runtime'
import type { MutableState } from '../mutable-state'
import { FIXED_TICK_SECS } from './fixed-step-frame'
import type { H5aTickContext } from './h5a-context'

/** Block light from here up counts as lit. */
const LIT_BLOCK_LIGHT = 8
const MIN_INTERVAL_SECS = 120
const MAX_INTERVAL_SECS = 300

export const caveAmbienceInterval = (random: () => number): number =>
  MIN_INTERVAL_SECS + random() * (MAX_INTERVAL_SECS - MIN_INTERVAL_SECS)

type CaveChunks = Pick<H5aTickContext['currentChunkStore'], 'getLight'>
type CavePlayer = Pick<H5aTickContext['playerApi'], 'dimension' | 'pose'>

export type CaveAmbienceContext = {
  readonly h5a: { readonly currentChunkStore: CaveChunks; readonly playerApi: CavePlayer }
  readonly audio: Pick<AudioRuntime, 'play'>
  readonly random: () => number
  /** Seconds left to spend in the dark before the next sound; time elsewhere does not count. */
  readonly remainingSecs: MutableState<number>
}

export const runCaveAmbience = (
  { h5a, audio, random, remainingSecs }: CaveAmbienceContext,
  dead: boolean,
): Effect.Effect<
  void,
  Effect.Error<CavePlayer['dimension'] | CavePlayer['pose'] | ReturnType<CaveChunks['getLight']>>
> => Effect.gen(function* () {
  if (dead || (yield* h5a.playerApi.dimension) !== 'overworld') return
  const feet = (yield* h5a.playerApi.pose).feetPosition
  const light = yield* h5a.currentChunkStore.getLight(blockPosition(
    BlockAxis(Math.floor(feet.x)),
    BlockAxis(Math.floor(feet.y + EYE_LEVEL_OFFSET)),
    BlockAxis(Math.floor(feet.z)),
  ))
  if (light._tag !== 'Light' || light.sky !== 0 || light.block >= LIT_BLOCK_LIGHT) return
  const remaining = remainingSecs.get() - FIXED_TICK_SECS
  if (remaining > 0) {
    remainingSecs.set(remaining)
    return
  }
  playAudioEvent(audio, { kind: 'ambient', layer: 'cave' })
  remainingSecs.set(caveAmbienceInterval(random))
})
