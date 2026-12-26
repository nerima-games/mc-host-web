import { position, PositionAxis, type Position } from '@nerima-games/mc-kernel'
import type { AuthoritativeEntityState } from '@nerima-games/mx-multiplayer'
import type { MultiplayerClientApi } from '../multiplayer-client'

const BOARDING_REACH = 2
/** The server moves a vehicle one block per command, so this is four blocks a second. */
const MOVE_INTERVAL_SECS = 0.25

type NetworkVehicle = Extract<AuthoritativeEntityState, { readonly _tag: 'vehicle' }>

/** The vehicles only the server owns; who rides one is read from the server's entities on every call. */
export type HostNetworkVehicles = Readonly<{
  ridden: () => Readonly<{ id: string; position: Position }> | undefined
  /** Asks for the nearest free vehicle in reach; `false` when there is none. */
  board: (feetPosition: Readonly<{ x: number; y: number; z: number }>) => boolean
  /** Asks to leave; `false` when no vehicle is ridden. `next` runs once the server has freed the vehicle. */
  leave: (next?: () => void) => boolean
  drive: (throttle: number, nowSecs: number) => void
  /** Runs what `leave` was given, or drops it when the player is dead. */
  settle: (dead: boolean) => void
}>

/** Sends a portal command at once on foot, or once the ridden vehicle is freed: the server moves only the player. */
export const portalUseOnFoot = (
  vehicles: Pick<HostNetworkVehicles, 'leave'>,
  send: MultiplayerClientApi['sendPortalUseCommand'],
): MultiplayerClientApi['sendPortalUseCommand'] => (portal, tag) =>
  vehicles.leave(() => { send(portal, tag) }) || send(portal, tag)

export const createHostNetworkVehicles = ({ entities, player, sendEntityCommand }: {
  readonly entities: ReadonlyMap<string, AuthoritativeEntityState>
  readonly player: () => string | undefined
  readonly sendEntityCommand: MultiplayerClientApi['sendEntityCommand']
}): HostNetworkVehicles => {
  let leaving = false
  let afterLeaving: (() => void) | undefined
  let lastMoveAtSecs = Number.NEGATIVE_INFINITY
  const vehicles = (): ReadonlyArray<NetworkVehicle> =>
    [...entities.values()].filter((entity) => entity._tag === 'vehicle')
  const occupied = (): NetworkVehicle | undefined => {
    const rider = player()
    return rider === undefined ? undefined : vehicles().find(({ occupant }) => occupant === rider)
  }
  return {
    ridden: () => {
      const vehicle = occupied()
      return vehicle === undefined ? undefined : {
        id: vehicle.entityId,
        position: position(PositionAxis(vehicle.at.x), PositionAxis(vehicle.at.y), PositionAxis(vehicle.at.z)),
      }
    },
    board: (feetPosition) => {
      const nearest = vehicles()
        .filter(({ occupant }) => occupant === null)
        .map(({ entityId, at }) => ({
          entityId,
          distance: Math.hypot(at.x - feetPosition.x, at.y - feetPosition.y, at.z - feetPosition.z),
        }))
        .filter(({ distance }) => distance <= BOARDING_REACH)
        .sort((left, right) => left.distance - right.distance)[0]
      if (nearest === undefined) return false
      sendEntityCommand({ _tag: 'VehicleCommand', entityId: nearest.entityId, action: 'mount' })
      return true
    },
    leave: (next) => {
      const vehicle = occupied()
      if (vehicle === undefined) return false
      leaving = true
      if (next !== undefined) afterLeaving = next
      sendEntityCommand({ _tag: 'VehicleCommand', entityId: vehicle.entityId, action: 'dismount' })
      return true
    },
    drive: (throttle, nowSecs) => {
      if (leaving || throttle === 0 || nowSecs - lastMoveAtSecs < MOVE_INTERVAL_SECS) return
      const vehicle = occupied()
      if (vehicle === undefined) return
      lastMoveAtSecs = nowSecs
      sendEntityCommand({
        _tag: 'VehicleCommand',
        entityId: vehicle.entityId,
        action: { _tag: 'move', direction: throttle > 0 ? 'forward' : 'backward' },
      })
    },
    settle: (dead) => {
      if (dead) afterLeaving = undefined
      if (!leaving || occupied() !== undefined) return
      const next = afterLeaving
      leaving = false
      afterLeaving = undefined
      next?.()
    },
  }
}
