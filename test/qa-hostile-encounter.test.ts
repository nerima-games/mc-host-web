import { describe, expect, it } from 'vitest'
import { EntityId, EntityKind } from '@nerima-games/mc-sim'
import {
  BLAZE_KIND,
  CREEPER_KIND,
  ENDERMAN_KIND,
  ENDERMITE_KIND,
  MAX_SPAWN_DISTANCE_BLOCKS,
  SKELETON_KIND,
  SPIDER_KIND,
  ZOMBIE_KIND,
  ZOMBIFIED_PIGLIN_KIND,
} from '@nerima-games/mx-gameplay'
import {
  qaHostileEncounterDespawnIds,
  qaNaturalHostileDespawnIds,
  type QaHostileEncounterEntity,
} from '../apps/web/qa-hostile-encounter'

const PLAYER_FEET = { x: 10, y: 64, z: -5 }

const at = (id: string, kind: QaHostileEncounterEntity['kind'], x: number, z: number): QaHostileEncounterEntity => ({
  id: EntityId(id),
  kind,
  feetPosition: { x, y: PLAYER_FEET.y, z },
})

describe('qaHostileEncounterDespawnIds', () => {
  it('returns enderman and blaze at any distance', () => {
    const entities = [
      at('enderman-far', ENDERMAN_KIND, PLAYER_FEET.x + 100, PLAYER_FEET.z),
      at('blaze-far', BLAZE_KIND, PLAYER_FEET.x, PLAYER_FEET.z - 100),
    ]

    expect(qaHostileEncounterDespawnIds(entities, PLAYER_FEET)).toEqual(['enderman-far', 'blaze-far'])
  })

  it('returns every natural hostile kind close to the player, in snapshot order', () => {
    const entities = [
      at('zombie', ZOMBIE_KIND, PLAYER_FEET.x + 1, PLAYER_FEET.z),
      at('creeper', CREEPER_KIND, PLAYER_FEET.x, PLAYER_FEET.z + 2),
      at('skeleton', SKELETON_KIND, PLAYER_FEET.x - 3, PLAYER_FEET.z),
      at('spider', SPIDER_KIND, PLAYER_FEET.x, PLAYER_FEET.z - 4),
      at('zombified-piglin', ZOMBIFIED_PIGLIN_KIND, PLAYER_FEET.x + 5, PLAYER_FEET.z),
      at('endermite', ENDERMITE_KIND, PLAYER_FEET.x, PLAYER_FEET.z + 6),
    ]

    expect(qaHostileEncounterDespawnIds(entities, PLAYER_FEET)).toEqual([
      'zombie',
      'creeper',
      'skeleton',
      'spider',
      'zombified-piglin',
      'endermite',
    ])
  })

  it('uses the spawn band boundary strictly: a creeper at it stays, one just inside it goes', () => {
    const inside = MAX_SPAWN_DISTANCE_BLOCKS - 0.5
    const entities = [
      at('creeper-at-boundary', CREEPER_KIND, PLAYER_FEET.x + MAX_SPAWN_DISTANCE_BLOCKS, PLAYER_FEET.z),
      at('creeper-inside', CREEPER_KIND, PLAYER_FEET.x, PLAYER_FEET.z - inside),
    ]

    expect(qaHostileEncounterDespawnIds(entities, PLAYER_FEET)).toEqual(['creeper-inside'])
  })

  it('never returns passive mobs, villagers or dropped items inside the radius', () => {
    const entities = [
      at('cow', EntityKind('cow'), PLAYER_FEET.x + 1, PLAYER_FEET.z),
      at('pig', EntityKind('pig'), PLAYER_FEET.x + 1, PLAYER_FEET.z),
      at('sheep', EntityKind('sheep'), PLAYER_FEET.x + 1, PLAYER_FEET.z),
      at('chicken', EntityKind('chicken'), PLAYER_FEET.x + 1, PLAYER_FEET.z),
      at('villager', EntityKind('villager'), PLAYER_FEET.x + 1, PLAYER_FEET.z),
      at('dropped-item', EntityKind('dropped_item'), PLAYER_FEET.x + 1, PLAYER_FEET.z),
    ]

    expect(qaHostileEncounterDespawnIds(entities, PLAYER_FEET)).toEqual([])
  })

  it('never returns an unknown kind', () => {
    const entities = [at('unknown', EntityKind('snow_golem'), PLAYER_FEET.x + 1, PLAYER_FEET.z)]

    expect(qaHostileEncounterDespawnIds(entities, PLAYER_FEET)).toEqual([])
  })
})

describe('qaNaturalHostileDespawnIds', () => {
  it('returns every natural hostile kind inside the band, in snapshot order', () => {
    const entities = [
      at('zombie', ZOMBIE_KIND, PLAYER_FEET.x + 1, PLAYER_FEET.z),
      at('creeper', CREEPER_KIND, PLAYER_FEET.x, PLAYER_FEET.z + 2),
      at('skeleton', SKELETON_KIND, PLAYER_FEET.x - 3, PLAYER_FEET.z),
      at('spider', SPIDER_KIND, PLAYER_FEET.x, PLAYER_FEET.z - 4),
      at('zombified-piglin', ZOMBIFIED_PIGLIN_KIND, PLAYER_FEET.x + 5, PLAYER_FEET.z),
      at('endermite', ENDERMITE_KIND, PLAYER_FEET.x, PLAYER_FEET.z + 6),
    ]

    expect(qaNaturalHostileDespawnIds(entities, PLAYER_FEET)).toEqual([
      'zombie',
      'creeper',
      'skeleton',
      'spider',
      'zombified-piglin',
      'endermite',
    ])
  })

  it('never returns enderman or blaze inside the band', () => {
    const entities = [
      at('enderman', ENDERMAN_KIND, PLAYER_FEET.x + 1, PLAYER_FEET.z),
      at('blaze', BLAZE_KIND, PLAYER_FEET.x, PLAYER_FEET.z + 1),
    ]

    expect(qaNaturalHostileDespawnIds(entities, PLAYER_FEET)).toEqual([])
  })

  it('uses the band boundary strictly: a creeper at it stays, one just inside it goes', () => {
    const inside = MAX_SPAWN_DISTANCE_BLOCKS - 0.5
    const entities = [
      at('creeper-at-boundary', CREEPER_KIND, PLAYER_FEET.x + MAX_SPAWN_DISTANCE_BLOCKS, PLAYER_FEET.z),
      at('creeper-inside', CREEPER_KIND, PLAYER_FEET.x, PLAYER_FEET.z - inside),
    ]

    expect(qaNaturalHostileDespawnIds(entities, PLAYER_FEET)).toEqual(['creeper-inside'])
  })

  it('never returns passive mobs, villagers, dropped items or unknown kinds', () => {
    const entities = [
      at('cow', EntityKind('cow'), PLAYER_FEET.x + 1, PLAYER_FEET.z),
      at('pig', EntityKind('pig'), PLAYER_FEET.x + 1, PLAYER_FEET.z),
      at('sheep', EntityKind('sheep'), PLAYER_FEET.x + 1, PLAYER_FEET.z),
      at('chicken', EntityKind('chicken'), PLAYER_FEET.x + 1, PLAYER_FEET.z),
      at('villager', EntityKind('villager'), PLAYER_FEET.x + 1, PLAYER_FEET.z),
      at('dropped-item', EntityKind('dropped_item'), PLAYER_FEET.x + 1, PLAYER_FEET.z),
      at('unknown', EntityKind('snow_golem'), PLAYER_FEET.x + 1, PLAYER_FEET.z),
    ]

    expect(qaNaturalHostileDespawnIds(entities, PLAYER_FEET)).toEqual([])
  })
})
