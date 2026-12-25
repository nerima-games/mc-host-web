import { ENDERMITE_KIND, MOB_BIOME_SPAWN_TABLE, PASSIVE_MOB_KINDS } from '@nerima-games/mx-gameplay'

/** Every kind the game spawns by itself, plus the endermite a thrown pearl leaves. */
export const MOB_KINDS = [...new Set([...PASSIVE_MOB_KINDS, ...Object.values(MOB_BIOME_SPAWN_TABLE).flat(), ENDERMITE_KIND].map(String))]
/** Listed for the End, where the spawn search never finds a place. */
export const NEVER_SPAWNED = new Set(['shulker'])
