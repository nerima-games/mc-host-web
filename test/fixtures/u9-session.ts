import { MapSnapshotSchema, unknownWorldSpawnSnapshot, type MapSnapshot, type WorldSpawnSnapshot } from '@nerima-games/mc-sim'
import { Schema } from 'effect'

export const emptySessionFields: { readonly maps: MapSnapshot; readonly worldSpawn: WorldSpawnSnapshot } = {
  maps: Schema.decodeUnknownSync(MapSnapshotSchema)({ version: 1, nextId: 1, maps: [] }),
  worldSpawn: unknownWorldSpawnSnapshot(),
}
