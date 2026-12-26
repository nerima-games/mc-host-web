import { Effect } from 'effect'

import type { snapshotHostSession } from '../../apps/web/entrypoints/host-save-snapshot'
import type { sessionState } from './session-state'

export const journalSnapshot = (state: ReturnType<typeof sessionState>, seed: number): Parameters<typeof snapshotHostSession>[0] => ({
  seed,
  owned: () => Effect.succeed({ dimension: state.dimension, player: state.player, storage: state.storage,
    vitals: state.vitals, entities: state.entities, crops: state.crops, maps: state.maps }),
  containerStorage: Effect.succeed(state.containerStorage),
  time: Effect.succeed(state.time),
  worldSpawn: Effect.succeed(state.worldSpawn),
  weather: Effect.succeed(state.weather),
  levers: () => state.redstone.levers,
  redstoneOutputs: Effect.succeed(state.redstone.outputs),
  furnaces: () => state.furnaces,
  portals: () => state.portals,
  villagers: () => state.villagers.residents,
  trades: Effect.succeed(state.villagers.trades),
  brewing: Effect.succeed(state.brewing),
  statusEffects: () => Effect.succeed(state.statusEffects),
  wither: () => state.wither,
  fishing: () => ({ result: 'idle', phase: 'idle', water: null }),
  vehicles: () => [],
  mountedVehicleId: () => undefined,
  end: () => state.end,
  statistics: Effect.succeed({ counters: {}, unlocked: [] }),
  endingSeen: () => false,
  enchantmentSeed: () => 1,
  customNames: new Map<string, string>(),
  deathDropDimension: () => undefined,
  respawn: () => null,
})
