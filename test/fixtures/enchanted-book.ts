import { itemComponents, storedEnchantmentsComponent } from '@nerima-games/mc-kernel'
import { itemStack, type ItemStack } from '@nerima-games/mc-sim'
import { Result } from 'effect'

/** A book as a structure chest rolls it: its effect lives only in its item components. */
export const STORED_MENDING: Result.Result.Success<ReturnType<typeof storedEnchantmentsComponent>> = Result.getOrThrow(storedEnchantmentsComponent({ 'minecraft:mending': 1 }))

const bookWith = (storedEnchantments: typeof STORED_MENDING): ItemStack => Result.getOrThrow(itemStack('enchanted_book', 1, {
  components: Result.getOrThrow(itemComponents('enchanted_book', { storedEnchantments })),
}))

export const mendingBook = (): ItemStack => bookWith(STORED_MENDING)

export const enchantedBook = (levels: Parameters<typeof storedEnchantmentsComponent>[0]): ItemStack =>
  bookWith(Result.getOrThrow(storedEnchantmentsComponent(levels)))
