export const DROPPED_ITEM_LIFETIME_SECS = 300

export type DroppedStack = Readonly<{ entityId: string; item: string; count: number }>

export type DroppedItemLifetimeTracker = {
  readonly elapsed: (dimension: string, entityId: string) => number
  readonly restore: (
    dimension: string,
    entries: ReadonlyArray<{ readonly entityId: string; readonly elapsedSecs: number }>,
  ) => void
  readonly advance: (
    dimension: string,
    deltaSecs: number,
    stacks: ReadonlyArray<DroppedStack>,
  ) => ReadonlyArray<string>
}

type TrackedStack = Readonly<{ elapsedSecs: number; stack: DroppedStack | undefined }>
type Transfer = Readonly<{ grown: number; lost: number; youngestLostSecs: number }>

const NO_TRANSFER: Transfer = { grown: 0, lost: 0, youngestLostSecs: Number.POSITIVE_INFINITY }

/** What each item's stacks gained and lost since the last advance. */
const transfersByItem = (
  previous: ReadonlyMap<string, TrackedStack>,
  present: ReadonlyMap<string, DroppedStack>,
): ReadonlyMap<string, Transfer> => {
  const transfers = new Map<string, Transfer>()
  for (const [entityId, { elapsedSecs, stack }] of previous) {
    if (stack === undefined) continue
    const change = (present.get(entityId)?.count ?? 0) - stack.count
    if (change === 0) continue
    const transfer = transfers.get(stack.item) ?? NO_TRANSFER
    transfers.set(stack.item, change > 0
      ? { ...transfer, grown: transfer.grown + change }
      : { ...transfer, lost: transfer.lost - change, youngestLostSecs: Math.min(transfer.youngestLostSecs, elapsedSecs) })
  }
  return transfers
}

/**
 * Age of the youngest items that could have merged into a grown stack. Growth that no
 * tracked stack accounts for came from items dropped since the last advance.
 */
const youngestMergedSecs = ({ grown, lost, youngestLostSecs }: Transfer): number =>
  grown > lost ? 0 : youngestLostSecs

export const createDroppedItemLifetimeTracker = (
  lifetimeSecs: number = DROPPED_ITEM_LIFETIME_SECS,
): DroppedItemLifetimeTracker => {
  const trackedByDimension = new Map<string, ReadonlyMap<string, TrackedStack>>()

  return {
    elapsed: (dimension, entityId) => trackedByDimension.get(dimension)?.get(entityId)?.elapsedSecs ?? 0,
    restore: (dimension, entries) => {
      trackedByDimension.set(
        dimension,
        new Map(entries.map(({ entityId, elapsedSecs }) =>
          [entityId, { elapsedSecs: Math.max(0, elapsedSecs), stack: undefined }])),
      )
    },
    advance: (dimension, deltaSecs, stacks) => {
      const previous = trackedByDimension.get(dimension) ?? new Map<string, TrackedStack>()
      const present = new Map(stacks.map((stack) => [stack.entityId, stack]))
      const transfers = transfersByItem(previous, present)
      const next = new Map<string, TrackedStack>()
      const expired: string[] = []
      for (const [entityId, stack] of present) {
        const tracked = previous.get(entityId)
        const own = tracked?.elapsedSecs ?? 0
        const grew = tracked?.stack !== undefined && stack.count > tracked.stack.count
        const elapsedSecs = deltaSecs
          + (grew ? Math.min(own, youngestMergedSecs(transfers.get(stack.item) ?? NO_TRANSFER)) : own)
        if (elapsedSecs >= lifetimeSecs) expired.push(entityId)
        else next.set(entityId, { elapsedSecs, stack })
      }
      trackedByDimension.set(dimension, next)
      return expired
    },
  }
}
