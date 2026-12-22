export type BlockBreakCounters = Readonly<{
  readonly requested: number
  readonly completed: number
}>

export const EMPTY_BLOCK_BREAK_COUNTERS: BlockBreakCounters = {
  requested: 0,
  completed: 0,
}

export const recordBlockBreakRequest = (
  counters: BlockBreakCounters,
): BlockBreakCounters => ({
  requested: counters.requested + 1,
  completed: counters.completed,
})

export const observeBlockBreakCompletion = (
  counters: BlockBreakCounters,
  expectedBlockId: number,
  observedBlockId: number | undefined,
): BlockBreakCounters => (
  observedBlockId === undefined || observedBlockId === expectedBlockId
    ? counters
    : {
        requested: counters.requested,
        completed: counters.completed + 1,
      }
)

export type CountedSlots = ReadonlyArray<Readonly<{ item: string; count: number }> | null | undefined>

const countOf = (slots: CountedSlots, item: string): number =>
  slots.reduce((total, slot) => slot?.item === item ? total + slot.count : total, 0)

export const inventoryGained = (before: CountedSlots, after: CountedSlots): boolean =>
  after.some((slot) => slot !== null && slot !== undefined && countOf(after, slot.item) > countOf(before, slot.item))
