import type { HudPresentationSnapshot } from '@nerima-games/mx-ui'

import { DROPPED_ITEM_LIFETIME_SECS } from './dropped-item-lifetime'

export const RESPAWN_DELAY_SECS = 1

/** What the player lost, taken at the moment of death because the inventory is emptied right after. */
export type DeathSummary = {
  readonly items: number
  readonly kinds: number
  readonly lostLevels: number
  /** Simulation time: the clock the drops age by, so it also gives their remaining lifetime. */
  readonly diedAtSecs: number
}

/** What the sentence about the cause names: the attacker, or how far the player fell. */
export type DeathDetail = Pick<HudPresentationSnapshot, 'deathMob' | 'deathFallBlocks'>

export type DeathScreenFields = DeathDetail & {
  readonly respawnDelaySecs: number
  readonly deathDrops?: { readonly items: number; readonly kinds: number }
  readonly deathExpiry?: { readonly remainingSecs: number; readonly lostLevels: number }
  readonly deathMarker?: true
}

export const deathScreenFields = (
  death: DeathSummary,
  nowSecs: number,
): DeathScreenFields => {
  const elapsedSecs = nowSecs - death.diedAtSecs
  const respawnDelaySecs = Math.max(0, RESPAWN_DELAY_SECS - elapsedSecs)
  if (death.items === 0) return { respawnDelaySecs }
  return {
    respawnDelaySecs,
    deathDrops: { items: death.items, kinds: death.kinds },
    deathExpiry: {
      remainingSecs: Math.max(0, DROPPED_ITEM_LIFETIME_SECS - elapsedSecs),
      lostLevels: death.lostLevels,
    },
    deathMarker: true,
  }
}
