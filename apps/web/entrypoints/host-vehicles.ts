import { createMutableState, type MutableState } from '../mutable-state'
import { PositionAxis } from '@nerima-games/mc-kernel'
import { makeVehicleService, OccupantId, type Vehicle } from '@nerima-games/mc-sim'
import { Effect, Option } from 'effect'
import type { DecodedVehicle } from '../multiplayer-client'
import type { PlatformAdapters } from '../platform-adapters'

export const createHostVehicles = ({ loadedSession, getMountedVehicleId, setMountedVehicleId, getMultiplayerPlayer }: {
  readonly loadedSession: PlatformAdapters['loadedSession']
  readonly getMountedVehicleId: () => string | undefined
  readonly setMountedVehicleId: (value: string | undefined) => void
  readonly getMultiplayerPlayer: () => string | undefined
}): {
  readonly vehicleService: Effect.Success<ReturnType<typeof makeVehicleService>>
  readonly vehicleList: () => ReadonlyArray<Vehicle>
  readonly vehicleById: (id: string) => Vehicle | undefined
  readonly replaceVehicle: (vehicle: Vehicle) => void
  readonly applyAuthoritativeVehicle: (value: DecodedVehicle) => void
  readonly localVehicleOccupant: ReturnType<typeof OccupantId>
} => {
  const restoredVehicles = Option.isSome(loadedSession) ? loadedSession.value.state.vehicles ?? [] : []
  const vehicleNextSerial = restoredVehicles.reduce((nextSerial, vehicle) => {
    const match = /^v:(\d+)$/.exec(String(vehicle.id))
    return match === null ? nextSerial : Math.max(nextSerial, Number(match[1]) + 1)
  }, 0)
  const vehicleService = Effect.runSync(makeVehicleService({
    vehicles: restoredVehicles,
    nextSerial: vehicleNextSerial,
  }))
  const vehicleList = (): ReadonlyArray<Vehicle> => Effect.runSync(vehicleService.vehicles)
  const vehicleById = (id: string): Vehicle | undefined => vehicleList().find((vehicle) => String(vehicle.id) === id)
  const replaceVehicle = (vehicle: Vehicle): void => {
    Effect.runSync(vehicleService.updateState(vehicle.id, {
      dimension: vehicle.dimension,
      position: vehicle.position,
      velocity: vehicle.velocity,
      yawRadians: vehicle.yawRadians,
    }))
}
  const applyAuthoritativeVehicle = ({ entity, occupant }: DecodedVehicle): void => {
    const current = vehicleById(String(entity.entityId))
    if (current === undefined) return
    Effect.runSync(vehicleService.updateState(current.id, {
      dimension: current.dimension,
      // mx-multiplayer's Vec3 wire schema rejects non-finite axes at decodeFrame.
      position: { x: PositionAxis(entity.at.x), y: PositionAxis(entity.at.y), z: PositionAxis(entity.at.z) },
      velocity: current.velocity,
      yawRadians: current.yawRadians,
      occupant,
    }))
    if (entity.occupant === null && getMountedVehicleId() === String(current.id)) {
      setMountedVehicleId(undefined)
    }
    if (entity.occupant === getMultiplayerPlayer()) setMountedVehicleId(String(current.id))
  }
  const localVehicleOccupant = OccupantId('local-player')
  return { vehicleService, vehicleList, vehicleById, replaceVehicle, applyAuthoritativeVehicle, localVehicleOccupant }
}

export type HostVehicleState = {
  readonly mountedVehicleId: MutableState<string | undefined>
  readonly vehicleControls: MutableState<{ throttle: number; steering: number }>
}

export const createHostVehicleState = (loadedSession: PlatformAdapters['loadedSession']): HostVehicleState => ({
  mountedVehicleId: createMutableState(Option.isSome(loadedSession) ? loadedSession.value.state.mountedVehicleId ?? undefined : undefined),
  vehicleControls: createMutableState({ throttle: 0, steering: 0 }),
})
