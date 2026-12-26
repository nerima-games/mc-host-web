export const isDroppedItemPickupEligible = (
  currentFrame: number,
  eligibleFromFrame: number | undefined,
): boolean => eligibleFromFrame === undefined || currentFrame >= eligibleFromFrame

/** Java Edition: a thrown item cannot be picked up for 40 ticks (https://minecraft.wiki/w/Item_(entity)). */
export const THROW_PICKUP_DELAY_TICKS = 40

/**
 * Whether the local player may ask for an item on the server. The server puts a
 * thrown stack at the feet of the player who threw it, with the id
 * `<player>:drop:<command>` and no delay of its own, so the client waits here.
 */
export const createServerDropPickup = (player: string | undefined): ((
  entities: ReadonlyMap<string, unknown>,
  entityId: string,
  tick: number,
) => boolean) => {
  const firstSeen = new Map<string, number>()
  return (entities, entityId, tick) => {
    if (player === undefined || !entityId.startsWith(`${player}:drop:`)) return true
    for (const seen of firstSeen.keys()) if (!entities.has(seen)) firstSeen.delete(seen)
    const since = firstSeen.get(entityId) ?? tick
    firstSeen.set(entityId, since)
    return tick >= since + THROW_PICKUP_DELAY_TICKS
  }
}
