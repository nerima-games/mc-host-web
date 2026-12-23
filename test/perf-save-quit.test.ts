import { describe, expect, it } from 'vitest'

import { readFixture } from '../e2e/helpers/open-fixture'
import { CHANGED_CHUNKS, changedWorldRecords, countChanged, headKeyOf, SAVE_QUIT_SESSION_ID, savedChunkKeys } from './fixtures/save-quit-world'

describe('the world Save and Quit is measured on', () => {
  const records = changedWorldRecords(readFixture('F01'))
  const chunks = records.filter((record) => record.key.includes('/chunk/'))
  const head = records.find((record) => record.key === headKeyOf(SAVE_QUIT_SESSION_ID))!

  it('holds 500 changed chunks', () => {
    expect(CHANGED_CHUNKS).toBe(500)
    expect(chunks).toHaveLength(500)
    expect(countChanged(chunks)).toBe(500)
  })

  it('does not count an unchanged generated chunk', () => {
    const generated = readFixture('F02').records.filter((record) => record.key.includes('/chunk/'))
    expect(countChanged(generated)).toBe(0)
  })

  it('does not take the injected head for a save the game made', () => {
    expect(savedChunkKeys(head.envelope)).toBeNull()
  })

  it('reads the chunk keys of a saved head without its chunk records', () => {
    const fixture = readFixture('F02')
    const saved = fixture.records.find((record) => record.key === headKeyOf(fixture.sessionId))!.envelope
    const listed = (saved.payload as { readonly chunks: ReadonlyArray<{ readonly key: string }> }).chunks
    expect(listed.length).toBeGreaterThan(0)
    expect(savedChunkKeys(saved)).toEqual(listed.map((entry) => entry.key))
  })
}, 120_000)
