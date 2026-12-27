import {
  absorbStatusEffectDamage,
  statusEffectModifiers,
  type Damage,
  type ValidatedStatusEffectState,
} from '@nerima-games/mx-gameplay'

/**
 * The damage the host deals itself (fall, block contact, drowning, arrows, the void, suffocation). Damage from
 * mx-gameplay's stages arrives with its effects already applied, so it must not
 * pass through here a second time.
 */
export const isHostDealtDamage = (cause: string): boolean =>
  cause === 'fall' || cause === 'lava' || cause === 'cactus' || cause === 'drowning'
  || cause === 'projectile' || cause === 'void' || cause === 'suffocation'

/** Immunity, then resistance (which the void ignores), then absorption. Call this after armour. */
export const damageAfterStatusEffects = (
  state: ValidatedStatusEffectState,
  damage: Damage,
): ReturnType<typeof absorbStatusEffectDamage> => {
  const modifiers = statusEffectModifiers(state)
  const immune = (damage.cause === 'lava' && modifiers.fireResistance)
    || (damage.cause === 'drowning' && modifiers.waterBreathing)
    || (damage.cause === 'fall' && modifiers.slowFalling)
  const multiplier = damage.cause === 'void' ? 1 : modifiers.damageTakenMultiplier
  return absorbStatusEffectDamage(state, immune ? 0 : damage.amount * multiplier)
}
