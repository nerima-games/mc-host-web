import type { ItemType } from '@nerima-games/mc-kernel'
import type { ContainerKind } from '@nerima-games/mc-sim'

export type HopperObservation = {
  readonly powered: boolean
  /** The container the hopper faces, or null when there is none. */
  readonly target: ContainerKind | null
}

/** What the redstone stage last observed for each hopper and dispenser, for the container screen to describe. */
export type ContainerMachineStatus = {
  readonly hopper: (containerId: string) => HopperObservation | undefined
  readonly recordHopper: (containerId: string, observation: HopperObservation) => void
  /** The item a dispenser released since `forgetDispensed`, or undefined while it has released nothing. */
  readonly dispensedItem: (containerId: string) => ItemType | undefined
  readonly recordDispensed: (containerId: string, item: ItemType) => void
  readonly forgetDispensed: (containerId: string) => void
}

export const createContainerMachineStatus = (): ContainerMachineStatus => {
  const hoppers = new Map<string, HopperObservation>()
  const dispensed = new Map<string, ItemType>()
  return {
    hopper: (containerId) => hoppers.get(containerId),
    recordHopper: (containerId, observation) => { hoppers.set(containerId, observation) },
    dispensedItem: (containerId) => dispensed.get(containerId),
    recordDispensed: (containerId, item) => { dispensed.set(containerId, item) },
    forgetDispensed: (containerId) => { dispensed.delete(containerId) },
  }
}
