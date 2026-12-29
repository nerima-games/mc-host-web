export type S16StorageSnapshot = {
  readonly dead: boolean
  readonly inventory: {
    readonly slots: ReadonlyArray<unknown>
    readonly equipment: unknown
  }
  readonly containerStorage: unknown
  readonly entities: ReadonlyArray<{
    readonly item?: string
    readonly count?: number
  }>
}

export const countItems = (value: unknown, totals: Map<string, number>): Map<string, number> => {
  if (typeof value !== 'object' || value === null) return totals
  const record = value as { item?: unknown; count?: unknown }
  if (typeof record.item === 'string' && typeof record.count === 'number') {
    totals.set(record.item, (totals.get(record.item) ?? 0) + record.count)
    return totals
  }
  for (const child of Object.values(value)) countItems(child, totals)
  return totals
}

const storageValue = ({ inventory, containerStorage }: S16StorageSnapshot): string =>
  JSON.stringify([inventory.slots, inventory.equipment, containerStorage])

const itemTotals = ({ inventory, entities }: S16StorageSnapshot): string =>
  JSON.stringify([...countItems([
    inventory.slots,
    inventory.equipment,
    entities.map(({ item, count }) => ({ item, count })),
  ], new Map()).entries()].sort(([left], [right]) => left.localeCompare(right)))

export const s16StorageViolations = (
  saved: S16StorageSnapshot,
  loaded: S16StorageSnapshot,
  restored: S16StorageSnapshot,
  restoredContext: string,
): ReadonlyArray<string> => {
  const violations: string[] = []
  const savedStorage = storageValue(saved)
  const loadedStorage = storageValue(loaded)
  if (savedStorage !== loadedStorage) {
    violations.push(`reload changed the initial inventory or containers: ${savedStorage} -> ${loadedStorage}`)
  }

  if (restored.dead) {
    const savedContainers = JSON.stringify(saved.containerStorage)
    const restoredContainers = JSON.stringify(restored.containerStorage)
    if (restoredContainers !== savedContainers) {
      violations.push(`reload changed the containers: ${savedContainers} -> ${restoredContainers} (${restoredContext})`)
    }
    const savedItems = itemTotals(saved)
    const restoredItems = itemTotals(restored)
    if (restoredItems !== savedItems) {
      violations.push(`reload changed the inventory or ground items: ${savedItems} -> ${restoredItems} (${restoredContext})`)
    }
  } else {
    const restoredStorage = storageValue(restored)
    if (restoredStorage !== savedStorage) {
      violations.push(`reload changed the inventory or containers: ${savedStorage} -> ${restoredStorage} (${restoredContext})`)
    }
  }

  return violations
}
