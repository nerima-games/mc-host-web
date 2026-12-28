export type SavedStorage = {
  readonly inventory: {
    readonly slots: unknown
    readonly equipment: unknown
  }
  readonly containerStorage: unknown
}

export const sameSavedStorage = (left: SavedStorage, right: SavedStorage): boolean =>
  JSON.stringify([left.inventory.slots, left.inventory.equipment, left.containerStorage])
  === JSON.stringify([right.inventory.slots, right.inventory.equipment, right.containerStorage])
