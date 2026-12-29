import { describe, expect, it } from 'vitest'

import { createT1History, T1_SAVE_HISTORY_KEY } from '../apps/web/qa-t1-history'

const memoryStorage = (): Storage => {
  const entries = new Map<string, string>()
  return {
    get length() { return entries.size },
    clear: () => entries.clear(),
    getItem: (key) => entries.get(key) ?? null,
    key: (index) => [...entries.keys()][index] ?? null,
    removeItem: (key) => { entries.delete(key) },
    setItem: (key, value) => { entries.set(key, value) },
  }
}

describe('T1 observation history', () => {
  it('matches overlapping saves by id and records their outcomes', () => {
    const storage = memoryStorage()
    const history = createT1History(storage)
    const first = history.startSave('periodic')
    const second = history.startSave('exit')
    history.endSave(second, 'exit', true)
    history.endSave(first, 'periodic', false)
    expect(history.snapshot().saves).toEqual([
      { id: first, trigger: 'periodic', phase: 'start' },
      { id: second, trigger: 'exit', phase: 'start' },
      { id: second, trigger: 'exit', phase: 'success' },
      { id: first, trigger: 'periodic', phase: 'failure' },
    ])
    expect(JSON.parse(storage.getItem(T1_SAVE_HISTORY_KEY) ?? 'null')).toEqual(history.snapshot())
  })

  it('reports truncated save and redstone histories without losing the overflow flag', () => {
    const storage = memoryStorage()
    const history = createT1History(storage)
    for (let tick = 0; tick <= 1024; tick += 1) {
      history.startSave('periodic')
      history.redstoneTransition({ tick, dimension: 'overworld', position: { x: 0, y: 0, z: 0 }, lit: true })
    }
    const snapshot = history.snapshot()
    expect(snapshot.saves).toHaveLength(1024)
    expect(snapshot.redstone).toHaveLength(1024)
    expect(snapshot.saveOverflow).toBe(true)
    expect(snapshot.redstoneOverflow).toBe(true)
    expect(JSON.parse(storage.getItem(T1_SAVE_HISTORY_KEY) ?? 'null').saveOverflow).toBe(true)
  })

  it('links a publication to an exit that joins an automatic save', () => {
    const history = createT1History(memoryStorage())
    const automatic = history.startSave('periodic')
    const exit = history.startSave('exit')
    const save = new Promise<void>(() => {})
    history.linkSave(automatic, 'periodic', save)
    history.linkSave(exit, 'exit', save)
    history.published()
    history.endSave(exit, 'exit', true)
    expect(history.snapshot().saves).toContainEqual({ id: exit, trigger: 'exit', phase: 'published' })
  })

  it('does not claim publication when an exit save does nothing', async () => {
    const history = createT1History(memoryStorage())
    const exit = history.startSave('exit')
    const save = Promise.resolve()
    history.linkSave(exit, 'exit', save)
    await save
    history.endSave(exit, 'exit', true)
    expect(history.snapshot().saves).not.toContainEqual({ id: exit, trigger: 'exit', phase: 'published' })
  })

  it('links an exit that joins after publication but before the shared save settles', () => {
    const history = createT1History(memoryStorage())
    const automatic = history.startSave('debounce')
    const save = new Promise<void>(() => {})
    history.linkSave(automatic, 'debounce', save)
    history.published()
    const exit = history.startSave('exit')
    history.linkSave(exit, 'exit', save)
    expect(history.snapshot().saves).toContainEqual({ id: exit, trigger: 'exit', phase: 'published' })
  })
})
