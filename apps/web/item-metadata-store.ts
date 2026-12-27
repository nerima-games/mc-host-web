import type { Dimension } from '@nerima-games/mc-worldgen'
import type { EquipmentSlotId } from '@nerima-games/mx-ui'

import type { DroppedItemMetadata } from './dropped-item-metadata'

export type ItemMetadataStore = {
  readonly customNames: Map<string, string>
  readonly droppedItemMetadata: Map<string, DroppedItemMetadata>
  readonly droppedItemMetadataKey: (dimension: Dimension, entityId: string) => string
  readonly equipmentMetadataKey: (slot: EquipmentSlotId) => string
  readonly containerMetadataKey: (containerId: string, slot: number) => string
  readonly containerMetadataLocation: (
    key: string,
  ) => { readonly containerId: string; readonly slot: number } | undefined
  readonly sameItemMetadata: (left: string, right: string) => boolean
  readonly copyItemMetadata: (source: string, target: string) => void
  readonly deleteItemMetadata: (key: string) => void
  readonly deleteContainerMetadata: (containerId: string) => void
  readonly moveItemMetadata: (source: string, target: string) => void
}

export const equipmentMetadataKey = (slot: EquipmentSlotId): string => `equipment:${slot}`

export const containerMetadataKey = (containerId: string, slot: number): string =>
  `container:${containerId}:${String(slot)}`

/** Custom names live beside the stacks. Enchantments are part of a stack's own components. */
export const createItemMetadataStore = (): ItemMetadataStore => {
  const customNames = new Map<string, string>()
  const droppedItemMetadata = new Map<string, DroppedItemMetadata>()
  const droppedItemMetadataKey = (dimension: Dimension, entityId: string): string =>
    `${dimension}:${entityId}`
  const containerMetadataLocation = (
    key: string,
  ): { readonly containerId: string; readonly slot: number } | undefined => {
    if (!key.startsWith('container:')) return undefined
    const separator = key.lastIndexOf(':')
    const slot = Number(key.slice(separator + 1))
    if (separator <= 'container:'.length || !Number.isInteger(slot) || slot < 0) return undefined
    return { containerId: key.slice('container:'.length, separator), slot }
  }
  const sameItemMetadata = (left: string, right: string): boolean =>
    customNames.get(left) === customNames.get(right)
  const copyItemMetadata = (source: string, target: string): void => {
    const customName = customNames.get(source)
    if (customName === undefined) customNames.delete(target)
    else customNames.set(target, customName)
  }
  const deleteItemMetadata = (key: string): void => {
    customNames.delete(key)
  }
  const deleteContainerMetadata = (containerId: string): void => {
    const prefix = `container:${containerId}:`
    for (const key of [...customNames.keys()]) {
      if (key.startsWith(prefix)) deleteItemMetadata(key)
    }
  }
  const moveItemMetadata = (source: string, target: string): void => {
    copyItemMetadata(source, target)
    deleteItemMetadata(source)
  }

  return {
    customNames,
    droppedItemMetadata,
    droppedItemMetadataKey,
    equipmentMetadataKey,
    containerMetadataKey,
    containerMetadataLocation,
    sameItemMetadata,
    copyItemMetadata,
    deleteItemMetadata,
    deleteContainerMetadata,
    moveItemMetadata,
  }
}
