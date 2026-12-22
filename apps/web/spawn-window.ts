import { hostileSpawnsAllowed, NIGHT_START_FRACTION } from '@nerima-games/mx-gameplay'

/** Seconds of play from this clock reading until mx-gameplay first allows hostile spawns. */
export const secondsUntilHostileSpawns = (timeOfDay: number, dayLengthSecs: number): number =>
  hostileSpawnsAllowed(timeOfDay)
    ? 0
    : ((NIGHT_START_FRACTION - timeOfDay + 1) % 1) * dayLengthSecs
