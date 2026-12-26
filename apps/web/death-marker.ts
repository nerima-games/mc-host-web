import { AngleRadians } from '@nerima-games/mc-kernel'
import { ScreenNumberSchema, type DeathMarker } from '@nerima-games/mx-ui'
import { Schema } from 'effect'

type Point = { readonly x: number; readonly z: number }

export type DeathSite = {
  readonly dimension: string
  readonly position: Point
  /** The entities dropped at death. The marker lasts while any of them is still in the world. */
  readonly dropIds: ReadonlySet<string>
}

export const followDeathDropMerges = (
  site: DeathSite | undefined,
  merges: ReadonlyArray<Readonly<{ sourceId: string; targetId: string; sourceRemaining: boolean }>>,
): DeathSite | undefined => {
  if (site === undefined || merges.length === 0) return site
  const dropIds = new Set(site.dropIds)
  for (const merge of merges) {
    if (!dropIds.has(merge.sourceId)) continue
    if (!merge.sourceRemaining) dropIds.delete(merge.sourceId)
    dropIds.add(merge.targetId)
  }
  return { ...site, dropIds }
}

const decodeDistance = Schema.decodeUnknownSync(ScreenNumberSchema)

/**
 * The HUD marker pointing from the player to the last death site. The bearing is clockwise from the
 * direction the player faces, where yaw 0 faces -z.
 */
export const deathMarkerFor = (
  site: DeathSite | undefined,
  player: { readonly dimension: string; readonly position: Point; readonly yawRadians: number; readonly alive: boolean },
  presentEntityIds: ReadonlySet<string>,
): DeathMarker | undefined => {
  if (site === undefined || !player.alive || player.dimension !== site.dimension) return undefined
  if (![...site.dropIds].some((id) => presentEntityIds.has(id))) return undefined
  const x = site.position.x - player.position.x
  const z = site.position.z - player.position.z
  const sin = Math.sin(player.yawRadians)
  const cos = Math.cos(player.yawRadians)
  return {
    distance: decodeDistance(Math.round(Math.hypot(x, z))),
    bearing: AngleRadians(Math.atan2(x * cos - z * sin, -x * sin - z * cos)),
    belowBoss: player.dimension === 'end',
  }
}
