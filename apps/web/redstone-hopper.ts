import { HOPPER_TRANSFER_COOLDOWN_TICKS } from '@nerima-games/mc-sim'
import {
  GAME_TICKS_PER_REDSTONE_TICK,
  isHopperLocked,
  type HopperTransferEvent,
} from '@nerima-games/mx-redstone'

export type HopperTick = Pick<HopperTransferEvent, 'elapsedRedstoneTicks' | 'powered'>

/** Runs `transfer` when the hopper at `key` is neither cooling down nor locked; a transfer that moved something starts the cooldown. */
export type HopperCooldowns = (key: string, tick: HopperTick, transfer: () => boolean) => void

export const makeHopperCooldowns = (): HopperCooldowns => {
  const remainingGameTicks = new Map<string, number>()
  return (key, { elapsedRedstoneTicks, powered }, transfer) => {
    const remaining = (remainingGameTicks.get(key) ?? 0) - elapsedRedstoneTicks * GAME_TICKS_PER_REDSTONE_TICK
    if (remaining > 0) {
      remainingGameTicks.set(key, remaining)
    } else if (!isHopperLocked(powered) && transfer()) {
      remainingGameTicks.set(key, HOPPER_TRANSFER_COOLDOWN_TICKS)
    } else {
      remainingGameTicks.delete(key)
    }
  }
}
