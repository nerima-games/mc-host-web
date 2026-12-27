import type { Dimension } from '@nerima-games/mc-worldgen'

export type HeldUse = Readonly<{
  dimension: Dimension
  /**
   * `pressed` waits one tick to learn whether the click was spent on something else.
   * `spent` lasts until the button is pressed again.
   */
  phase: 'up' | 'pressed' | 'down' | 'spent'
}>

export type HeldUseTick = Readonly<{
  dimension: Dimension
  held: boolean
  triggered: boolean
  /** The previous tick's click opened, placed, fed, ate or otherwise used something. */
  spent: boolean
}>

/** Only `down` reaches gameplay, so one click never both uses something and raises a shield. */
export const advanceHeldUse = (previous: HeldUse, tick: HeldUseTick): HeldUse => {
  const { dimension } = tick
  if (!tick.held) return { dimension, phase: 'up' }
  if (tick.triggered) return { dimension, phase: 'pressed' }
  if (dimension !== previous.dimension) return { dimension, phase: 'spent' }
  switch (previous.phase) {
    case 'up':
    case 'spent':
      return { dimension, phase: 'spent' }
    case 'pressed':
      return { dimension, phase: tick.spent ? 'spent' : 'down' }
    case 'down':
      return { dimension, phase: 'down' }
  }
}
