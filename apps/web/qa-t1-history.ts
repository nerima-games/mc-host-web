export type SaveTrigger = 'periodic' | 'debounce' | 'exit' | 'other'
export type SaveEvent = { readonly id: number; readonly trigger: SaveTrigger; readonly phase: 'start' | 'success' | 'failure' }
export type RedstoneEvent = { readonly tick: number; readonly dimension: string; readonly position: { readonly x: number; readonly y: number; readonly z: number }; readonly lit: boolean }

const LIMIT = 1024
export const T1_SAVE_HISTORY_KEY = 'qa-t1-save-history'

export type T1HistorySnapshot = { readonly saves: ReadonlyArray<SaveEvent>; readonly redstone: ReadonlyArray<RedstoneEvent>; readonly saveOverflow: boolean; readonly redstoneOverflow: boolean }
export type T1History = {
  readonly snapshot: () => T1HistorySnapshot
  readonly startSave: (trigger: SaveTrigger) => number
  readonly endSave: (id: number, trigger: SaveTrigger, success: boolean) => void
  readonly redstoneTransition: (event: RedstoneEvent) => void
}

export const createT1History = (storage: Storage): T1History => {
  const saves: SaveEvent[] = []
  const redstone: RedstoneEvent[] = []
  let saveOverflow = false
  let redstoneOverflow = false
  let nextSave = 0
  const snapshot = (): T1HistorySnapshot => ({ saves: [...saves], redstone: [...redstone], saveOverflow, redstoneOverflow })
  const persist = (): void => { try { storage.setItem(T1_SAVE_HISTORY_KEY, JSON.stringify(snapshot())) } catch { saveOverflow = true } }
  const appendSave = (event: SaveEvent): void => {
    if (saves.length === LIMIT) { saveOverflow = true; persist(); return }
    saves.push(event)
    persist()
  }
  persist()
  return {
    snapshot,
    startSave: (trigger: SaveTrigger): number => {
      const id = ++nextSave
      appendSave({ id, trigger, phase: 'start' })
      return id
    },
    endSave: (id: number, trigger: SaveTrigger, success: boolean): void => {
      appendSave({ id, trigger, phase: success ? 'success' : 'failure' })
    },
    redstoneTransition: (event: RedstoneEvent): void => {
      if (redstone.length === LIMIT) { redstoneOverflow = true; return }
      redstone.push(event)
    },
  }
}
