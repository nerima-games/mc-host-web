import { DROPPED_ITEM_LIFETIME_SECS } from './dropped-item-lifetime'

export const RESPAWN_DELAY_SECS = 1

/** What the player lost, taken at the moment of death because the inventory is emptied right after. */
export type DeathSummary = {
  readonly dimension: string
  /** The dropped entities. They are spawned together, so any one of them carries the shared age. */
  readonly dropIds: ReadonlyArray<string>
  readonly items: number
  readonly kinds: number
  readonly lostLevels: number
  /** Simulation time, so the respawn delay runs on the same clock as the drops. */
  readonly diedAtSecs: number
}

export type DeathScreenFields = {
  readonly respawnDelaySecs: number
  readonly deathDrops?: { readonly items: number; readonly kinds: number }
  readonly deathExpiry?: { readonly remainingSecs: number; readonly lostLevels: number }
  readonly deathMarker?: true
}

export const deathScreenFields = (
  death: DeathSummary,
  clock: {
    readonly nowSecs: number
    readonly lifetimeElapsedSecs: (dimension: string, entityId: string) => number
  },
): DeathScreenFields => {
  const respawnDelaySecs = Math.max(0, RESPAWN_DELAY_SECS - (clock.nowSecs - death.diedAtSecs))
  const [first] = death.dropIds
  if (first === undefined) return { respawnDelaySecs }
  return {
    respawnDelaySecs,
    deathDrops: { items: death.items, kinds: death.kinds },
    deathExpiry: {
      remainingSecs: Math.max(0, DROPPED_ITEM_LIFETIME_SECS - clock.lifetimeElapsedSecs(death.dimension, first)),
      lostLevels: death.lostLevels,
    },
    deathMarker: true,
  }
}
