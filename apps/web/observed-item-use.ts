import type { ItemUseResult } from '@nerima-games/mx-gameplay'

/**
 * An item-use result as the host saw it. `ignitedBlock` is the block in the lit
 * cell in the frame the result arrived; natural fire burns out within 8 ticks,
 * so a later world read cannot tell whether it was ever placed.
 */
export type ObservedItemUse = ItemUseResult & { readonly ignitedBlock?: number | null }
