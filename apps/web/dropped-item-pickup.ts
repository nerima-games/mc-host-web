/** Java's pickup delay for an item a player threw. */
export const THROW_PICKUP_DELAY_TICKS = 40

export const isDroppedItemPickupEligible = (
  currentFrame: number,
  eligibleFromFrame: number | undefined,
): boolean => eligibleFromFrame === undefined || currentFrame >= eligibleFromFrame
