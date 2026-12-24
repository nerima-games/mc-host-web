import { describe, expect, it } from 'vitest'

import { readFixture } from '../e2e/helpers/open-fixture'
import { isSample } from '../scripts/perf/save-quit-run'
import { CHANGED_CHUNKS, checkpointHeadKeyOf, countChanged, headKeyOf, INJECTED_REVISION, SAVE_QUIT_SESSION_ID, savedChunkKeys, savedWorldRecords } from './fixtures/save-quit-world'

describe('the world Save and Quit is measured on', () => {
  const records = savedWorldRecords(readFixture('F01'))
  const chunks = records.filter((record) => record.key.includes('/chunk/'))
  const head = records.find((record) => record.key === headKeyOf(SAVE_QUIT_SESSION_ID))!

  it('holds 500 chunks, none changed and with no checkpoint', () => {
    expect(CHANGED_CHUNKS).toBe(500)
    expect(chunks).toHaveLength(500)
    expect(countChanged(chunks)).toBe(0)
    expect(records.some((record) => record.key === checkpointHeadKeyOf(SAVE_QUIT_SESSION_ID))).toBe(false)
  })

  it('does not count a quit with nothing changed as a sample', () => {
    const evidence = { unsavedChunks: 0, storedHeadIsInjected: true, checkpointHead: false, dirtyChunks: countChanged(chunks) }
    expect(evidence.dirtyChunks).toBe(0)
    expect(isSample(evidence, CHANGED_CHUNKS)).toBe(false)
  })

  it('counts only a press that had all of them unsaved and wrote them', () => {
    const met = { unsavedChunks: 500, storedHeadIsInjected: true, checkpointHead: false, dirtyChunks: 500 }
    expect(isSample(met, CHANGED_CHUNKS)).toBe(true)
    expect(isSample({ ...met, unsavedChunks: 499 }, CHANGED_CHUNKS)).toBe(false)
    expect(isSample({ ...met, storedHeadIsInjected: false }, CHANGED_CHUNKS)).toBe(false)
    expect(isSample({ ...met, checkpointHead: true }, CHANGED_CHUNKS)).toBe(false)
    expect(isSample({ ...met, dirtyChunks: 499 }, CHANGED_CHUNKS)).toBe(false)
  })

  it('does not take the injected head for a save the game made', () => {
    expect(savedChunkKeys(head.envelope, INJECTED_REVISION)).toBeNull()
  })

  it('reads the chunk keys of a saved head without its chunk records', () => {
    const fixture = readFixture('F02')
    const saved = fixture.records.find((record) => record.key === headKeyOf(fixture.sessionId))!.envelope
    const listed = (saved.payload as { readonly chunks: ReadonlyArray<{ readonly key: string }> }).chunks
    expect(listed.length).toBeGreaterThan(0)
    expect(savedChunkKeys(saved, INJECTED_REVISION)).toEqual(listed.map((entry) => entry.key))
  })
}, 120_000)
