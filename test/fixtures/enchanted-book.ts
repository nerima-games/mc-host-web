import { itemComponents, storedEnchantmentsComponent } from '@nerima-games/mc-kernel'
import { itemStack } from '@nerima-games/mc-sim'
import { Result } from 'effect'

/** A book as a structure chest rolls it: its effect lives only in its item components. */
export const STORED_MENDING = Result.getOrThrow(storedEnchantmentsComponent({ 'minecraft:mending': 1 }))

export const mendingBook = () => Result.getOrThrow(itemStack('enchanted_book', 1, {
  components: Result.getOrThrow(itemComponents('enchanted_book', { storedEnchantments: STORED_MENDING })),
}))
