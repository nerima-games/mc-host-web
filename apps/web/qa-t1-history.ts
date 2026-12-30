export type SaveTrigger = 'periodic' | 'debounce' | 'exit' | 'other'
export type SaveEvent = { readonly id: number; readonly trigger: SaveTrigger; readonly phase: 'start' | 'published' | 'success' | 'failure' }
export type RedstoneEvent = { readonly tick: number; readonly dimension: string; readonly position: { readonly x: number; readonly y: number; readonly z: number }; readonly lit: boolean }

const LIMIT = 1024
export const T1_SAVE_HISTORY_KEY = 'qa-t1-save-history'

export type T1HistorySnapshot = { readonly saves: ReadonlyArray<SaveEvent>; readonly redstone: ReadonlyArray<RedstoneEvent>; readonly saveOverflow: boolean; readonly redstoneOverflow: boolean }
export type T1History = {
  readonly snapshot: () => T1HistorySnapshot
  readonly startSave: (trigger: SaveTrigger) => number
  readonly linkSave: (id: number, trigger: SaveTrigger, save: Promise<void>) => void
  readonly published: () => void
  readonly endSave: (id: number, trigger: SaveTrigger, success: boolean) => void
  readonly redstoneTransition: (event: RedstoneEvent) => void
}

export const createT1History = (storage: Storage): T1History => {
  const saves: SaveEvent[] = []
  const redstone: RedstoneEvent[] = []
  let saveOverflow = false
  let redstoneOverflow = false
  let nextSave = 0
  type Batch = { published: boolean; readonly requests: Array<{ readonly id: number; readonly trigger: SaveTrigger }> }
  const byPromise = new WeakMap<Promise<void>, Batch>()
  const active = new Set<Batch>()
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
    linkSave: (id: number, trigger: SaveTrigger, save: Promise<void>): void => {
      let batch = byPromise.get(save)
      if (batch === undefined) {
        batch = { published: false, requests: [] }
        byPromise.set(save, batch)
        active.add(batch)
        const tracked = batch
        void save.then(() => { active.delete(tracked) }, () => { active.delete(tracked) })
      }
      if (batch.published) appendSave({ id, trigger, phase: 'published' })
      else if (saves.length < LIMIT) batch.requests.push({ id, trigger })
    },
    published: (): void => {
      for (const batch of active) {
        if (batch.published) continue
        batch.published = true
        for (const request of batch.requests) appendSave({ ...request, phase: 'published' })
        batch.requests.length = 0
      }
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
