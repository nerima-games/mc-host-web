import type { PlayerStorage } from '@nerima-games/mc-sim'
import { contentAt, quickMoveSteps, withContentAt, withCount, type HeldItem } from './slot-moves'

export const returnWorkstationItems = (
  initial: PlayerStorage,
  initialNames: ReadonlyMap<string, string>,
  items: ReadonlyArray<HeldItem>,
): { storage: PlayerStorage; names: Map<string, string>; overflow: ReadonlyArray<HeldItem> } => {
  let storage = initial
  const names = new Map(initialNames)
  const overflow: HeldItem[] = []
  for (const item of items) {
    const targets = storage.inventory.slots.map((_, slotIndex) => {
      const target = { _tag: 'Inventory', slotIndex } as const
      return { target, content: contentAt(storage, names, target) }
    })
    const steps = quickMoveSteps(item, targets)
    for (const { target, result } of steps) {
      storage = withContentAt(storage, target, result)
      if (result.name === undefined) names.delete(String(target.slotIndex))
      else names.set(String(target.slotIndex), result.name)
    }
    const remaining = withCount(item, item.stack.count - steps.reduce((sum, step) => sum + step.count, 0))
    if (remaining !== undefined) overflow.push(remaining)
  }
  return { storage, names, overflow }
}
