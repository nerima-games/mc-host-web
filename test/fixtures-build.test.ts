import { readFileSync } from 'node:fs'

import { describe, expect, it } from '@effect/vitest'
import { Effect, Layer, Option } from 'effect'
import { SaveKey, StoragePort, type SaveEnvelope, type StorageService } from '@nerima-games/mc-save'

import { openSession } from '../apps/web/session-persistence'
import {
  buildFixtureFiles,
  type FixtureFile,
  type FixtureId,
  type FixtureManifest,
} from '../scripts/fixtures/build'

const FIXTURE_IDS: ReadonlyArray<FixtureId> = ['F01', 'F02', 'F03', 'F12']

const committed = (name: string): string =>
  readFileSync(new URL(`../e2e/fixtures/${name}`, import.meta.url), 'utf8')

const storageOf = (fixture: FixtureFile): Layer.Layer<StoragePort> => {
  const entries = new Map<string, SaveEnvelope>(fixture.records.map(({ key, envelope }) => [key, envelope]))
  const storage: StorageService = {
    get: (key) => Effect.succeed(Option.fromNullishOr(entries.get(key))),
    put: () => Effect.die('read-only fixture storage'),
    remove: () => Effect.die('read-only fixture storage'),
    commitBatch: () => Effect.die('read-only fixture storage'),
    readBatch: (keys) => Effect.sync(() => keys.map((key) => Option.fromNullishOr(entries.get(key)))),
    keys: Effect.sync(() => [...entries.keys()].map(SaveKey)),
  }
  return Layer.succeed(StoragePort, storage)
}

describe('fixture worlds', () => {
  // One build per describe: a build generates terrain chunks, which takes a few seconds.
  const first = buildFixtureFiles()

  it('regenerates to the same bytes and the same manifest hashes', () => {
    const second = buildFixtureFiles()
    expect(Object.keys(second)).toEqual(Object.keys(first))
    for (const name of Object.keys(first)) expect(second[name], name).toBe(first[name])
    const manifest = JSON.parse(first['manifest.json'] ?? '') as FixtureManifest
    expect(Object.keys(manifest.fixtures)).toEqual(FIXTURE_IDS)
  }, 60_000)

  it('matches the files committed under e2e/fixtures', () => {
    for (const [name, text] of Object.entries(first)) {
      expect(committed(name), `${name} is stale: run scripts/fixtures/build.ts`).toBe(text)
    }
  })

  it.each(FIXTURE_IDS)('%s opens as a live session of the current format', (id) => {
    const fixture = JSON.parse(first[`${id}.json`] ?? '') as FixtureFile
    const opened = Effect.runSync(openSession(fixture.sessionId).pipe(Effect.provide(storageOf(fixture))))
    expect(Option.isSome(opened) && opened.value._tag).toBe('Live')
  })
})
