import { describe, expect, it } from 'vitest'
import { sameSavedStorage, type SavedStorage } from '../apps/web/s16-storage-equivalence'

const sand: SavedStorage = {
  inventory: { slots: [{ item: 'sand', count: 4 }], equipment: [] },
  containerStorage: [],
}
const empty: SavedStorage = {
  inventory: { slots: [], equipment: [] },
  containerStorage: [],
}

describe('sameSavedStorage', () => {
  it.each([
    { defect: 'loading drops sand', saved: sand, loaded: empty },
    { defect: 'saving drops sand', saved: empty, loaded: sand },
  ])('rejects storage when $defect', ({ saved, loaded }) => {
    expect(sameSavedStorage(saved, loaded)).toBe(false)
  })
})
