import { HeldInventorySlotIndexSchema, type HeldInventorySlotIndex } from '@nerima-games/mx-gameplay'
import { Result, Schema } from 'effect'

export const hostHeldSlotIndex = (selection: number): HeldInventorySlotIndex | undefined => {
  const result = Schema.decodeUnknownResult(HeldInventorySlotIndexSchema)(selection)
  return Result.isSuccess(result) && selection >= 0 && selection < 9 ? result.success : undefined
}
