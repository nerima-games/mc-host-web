import { Effect, Ref, Result } from 'effect'
import { blockTypeOfId, type BlockPosition, type StageRegistration } from '@nerima-games/mc-kernel'
import type { PlayerServiceApi } from '@nerima-games/mc-sim'
import type { GameplayFrameState } from '@nerima-games/mx-gameplay'
import type { ChunkStoreApi } from '@nerima-games/mc-worldgen'

import { asBlockPosition } from './entrypoints/host-redstone'

type PortalDwell = GameplayFrameState['portalDwell'] extends Ref.Ref<infer Dwell> ? Dwell : never

export type PortalUseTag = 'EndPortalUseCommand' | 'NetherPortalUseCommand'

/** Returns false when the command could not be sent, for example before the handshake. */
export type SendPortalUse = (portal: BlockPosition, tag: PortalUseTag) => boolean

const PORTAL_WAIT_SECS = 4
const PORTAL_REENTRY_SECS = 4
const HELD: PortalDwell = { _tag: 'Cooling', remainingSecs: Number.POSITIVE_INFINITY }
const OUTSIDE: PortalDwell = { _tag: 'Outside' }

/**
 * Runs the interactions stage for a multiplayer client, where only the server
 * may move a player between dimensions. The stage would commit the travel
 * locally, so it never sees the portal timer run out; the timer advances here
 * and asks the server instead.
 */
export const askServerForPortalTravel = (
  stage: StageRegistration,
  { state, player, store, sendPortalUse }: {
    readonly state: Pick<GameplayFrameState, 'portalDwell'>
    readonly player: Pick<PlayerServiceApi, 'pose'>
    readonly store: Pick<ChunkStoreApi, 'getBlock'>
    readonly sendPortalUse: SendPortalUse
  },
): StageRegistration => {
  const portalAtFeet = Effect.gen(function* () {
    const { x, y, z } = (yield* player.pose).feetPosition
    const at = asBlockPosition({ x: Math.floor(x), y: Math.floor(y), z: Math.floor(z) })
    const reading = yield* store.getBlock(at)
    const block = reading._tag === 'Block' ? Result.getOrUndefined(blockTypeOfId(reading.block)) : undefined
    if (block === 'end_portal') return { at, tag: 'EndPortalUseCommand' as const }
    return block === 'nether_portal' ? { at, tag: 'NetherPortalUseCommand' as const } : undefined
  })
  const advance = (
    dwell: PortalDwell,
    portal: Effect.Success<typeof portalAtFeet>,
    dt: number,
  ): PortalDwell => {
    if (dwell._tag === 'Cooling') {
      const remainingSecs = dwell.remainingSecs - dt
      return remainingSecs > 0 ? { _tag: 'Cooling', remainingSecs } : OUTSIDE
    }
    if (portal === undefined) return OUTSIDE
    const dwelledSecs = (dwell._tag === 'Standing' ? dwell.dwelledSecs : 0) + dt
    if (dwelledSecs < PORTAL_WAIT_SECS) return { _tag: 'Standing', dwelledSecs }
    return sendPortalUse(portal.at, portal.tag)
      ? { _tag: 'Cooling', remainingSecs: PORTAL_REENTRY_SECS }
      : { _tag: 'Standing', dwelledSecs: PORTAL_WAIT_SECS }
  }
  return {
    ...stage,
    run: (dt) => Effect.gen(function* () {
      const dwell = yield* Ref.getAndSet(state.portalDwell, HELD)
      yield* Effect.ensuring(stage.run(dt), Ref.set(state.portalDwell, dwell))
      yield* Ref.set(state.portalDwell, advance(dwell, yield* portalAtFeet, dt))
    }),
  }
}
