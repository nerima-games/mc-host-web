import type { Position } from '@nerima-games/mc-kernel'
import { NoiseSeed, generatedChunkSource } from '@nerima-games/mc-worldgen'
import { makeGeneratedWorld } from '@nerima-games/mx-gameplay'
import { Effect } from 'effect'

/** Where `locateNewWorldSpawn` in the host puts the feet of the player of a new world. */
export const newWorldSpawn = (seed: number): Promise<Position> =>
  Effect.runPromise(Effect.gen(function* () {
    const world = yield* makeGeneratedWorld({ seed, chunkSource: generatedChunkSource(NoiseSeed(seed)), dimension: 'overworld' })
    return (yield* world.player.pose).feetPosition
  }))
