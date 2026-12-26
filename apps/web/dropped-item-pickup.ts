/** Java's pickup delay for an item a player threw. */
export const THROW_PICKUP_DELAY_TICKS = 40
/** How long a pickup the server refused waits before it is asked for again. */
export const PICKUP_RETRY_TICKS = 5

export const isDroppedItemPickupEligible = (
  currentFrame: number,
  eligibleFromFrame: number | undefined,
): boolean => eligibleFromFrame === undefined || currentFrame >= eligibleFromFrame
