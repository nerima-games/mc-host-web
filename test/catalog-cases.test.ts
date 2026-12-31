import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { CATALOG_STREAMS, type CatalogFile, SPEC_DOES_NOT_COVER, buildCases, loadCatalog, validateCatalog } from '../e2e/catalog/cases/generate.ts'

// The case set is generated from mc-compose's verification catalog and checked
// in as e2e/catalog/cases/cases.json. This repository cannot read the source, so
// it checks the structure of the stored file; scripts/status/generate-catalog-cases.ts
// --check compares it with the source.

const specFiles = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
  entry.isDirectory() ? specFiles(join(dir, entry.name)) : entry.name.endsWith('.e2e.ts') ? [join(dir, entry.name)] : [])

// A source small enough to read: T1 D-01, one T1 row of its own per stream so no other
// row is shared, the T2 row G-01, and the 20-row stream table.
const own = (stream: string): string => String.fromCharCode(70 + CATALOG_STREAMS.indexOf(stream))
const source = (ranges: Readonly<Record<string, string>>, extra: readonly string[] = []): string => [
  '## 角度の一覧',
  '### D 移動',
  '| D-01 | walk (movement-jump-sprint) | x |',
  ...CATALOG_STREAMS.flatMap((stream) => [`### ${own(stream)} x`, `| ${own(stream)}-01 | row | x |`]),
  '## データから作る項目',
  '| G-01 | block | 1 | x | 1 |',
  '## Phase 1: x',
  '| ID | a | b | c |',
  '|---|---|---|---|',
  ...CATALOG_STREAMS.map((stream) => `| ${stream} | x | ${ranges[stream] ?? `T1の${own(stream)}`} | x |`),
  ...extra,
].join('\n')

const SPLIT = { S01: 'T1のD', S02a: 'G-01の採掘部分', S02b: 'G-01の見た目部分' }

describe('buildCases', () => {
  it('splits a row across streams only where every range names its part', () => {
    const { cases } = buildCases(source(SPLIT))
    expect(cases.filter((item) => item.ref === 'G-01').map((item) => [item.id, item.stream])).toEqual([
      ['t2/G-01/S02a', 'S02a'],
      ['t2/G-01/S02b', 'S02b'],
    ])
    expect(cases.find((item) => item.ref === 'D-01')).toMatchObject({ id: 't1/D-01', stream: 'S01' })
  })

  it('refuses a row owned by two streams when the source names no part (T1のD in S01 and S14)', () => {
    expect(() => buildCases(source({ ...SPLIT, S14: 'T1のD' }))).toThrow('t1/D-01 is owned by S01, S14 without a qualified part')
  })

  it('refuses a split where only one of the ranges names its part', () => {
    expect(() => buildCases(source({ ...SPLIT, S02b: 'G-01' }))).toThrow('t2/G-01 is owned by S02a, S02b without a qualified part')
  })

  it('refuses a duplicate case id in the source', () => {
    expect(() => buildCases(source(SPLIT).replace('### F x', '| D-01 | again | x |\n### F x'))).toThrow('duplicate case id: t1/D-01')
  })

  it('refuses a stream row the 20 checks do not include', () => {
    expect(() => buildCases(source(SPLIT, ['| S18 | x | T1のD | x |']))).toThrow('stream table has unexpected rows: S18')
  })
})

describe('validateCatalog', () => {
  const clean = (): CatalogFile => structuredClone(loadCatalog())
  const first = (file: CatalogFile): CatalogFile['cases'][number] => file.cases[0]!

  it('accepts the stored catalog', () => {
    expect(validateCatalog(clean())).toEqual([])
  })

  it('reports a duplicate id', () => {
    const file = clean()
    expect(validateCatalog({ ...file, cases: [...file.cases, first(file)] })).toEqual([`duplicate id: ${first(file).id}`])
  })

  it('reports an id that is also unassigned', () => {
    const file = clean()
    expect(validateCatalog({ ...file, unassigned: [...file.unassigned, { ...first(file), tier: first(file).tier }] })).toEqual([`duplicate id: ${first(file).id}`])
  })

  it('reports an unknown stream', () => {
    const file = clean()
    const moved = { ...first(file), stream: 'S99' }
    const problems = validateCatalog({ ...file, cases: [moved, ...file.cases.slice(1)] })
    expect(problems).toContain(`${moved.id}: unknown stream S99`)
  })

  it('reports a stream without a case', () => {
    const file = clean()
    expect(validateCatalog({ ...file, cases: file.cases.filter((item) => item.stream !== 'S16') })).toEqual(['S16 has no case'])
  })

  it('reports an id that is not a status tag', () => {
    const file = clean()
    const bad = { ...first(file), id: 'bad id!' }
    expect(validateCatalog({ ...file, cases: [bad, ...file.cases.slice(1)] })).toEqual(['id is not a status tag: bad id!'])
  })
})

describe('verification catalog cases', () => {
  const catalog = loadCatalog()

  it('is well formed: unique ids, one known stream per case, all 20 checks populated', () => {
    expect(validateCatalog(catalog)).toEqual([])
    expect(CATALOG_STREAMS).toHaveLength(20)
    for (const stream of CATALOG_STREAMS) expect(catalog.cases.some((item) => item.stream === stream)).toBe(true)
    for (const item of catalog.cases) expect(typeof item.stream).toBe('string')
    expect(catalog.unassigned.every((item) => !('stream' in item))).toBe(true)
  })

  it('records where it came from', () => {
    expect(catalog.source).toMatchObject({
      repository: 'nerima-games/mc-compose',
      path: 'docs/execution/verification-catalog.md',
      commit: expect.stringMatching(/^[0-9a-f]{40}$/),
      sha256: expect.stringMatching(/^[0-9a-f]{64}$/),
    })
  })

  it('names only specs that exist, and every spec that calls catalogTags is named by a case', () => {
    const files = specFiles('e2e').map((file) => ({ file, name: file.slice(file.lastIndexOf('/') + 1).replace('.e2e.ts', '') }))
    const names = new Set(files.map((entry) => entry.name))
    const named = new Set(catalog.cases.flatMap((item) => [...item.specs]))
    expect([...named].filter((name) => !names.has(name))).toEqual([])
    const wrapped = files.filter((entry) => readFileSync(entry.file, 'utf8').includes('catalogTags(')).map((entry) => entry.name)
    expect(wrapped.filter((name) => !named.has(name))).toEqual([])
    // These specs open extra browser contexts inside the test, whose QA counts the
    // measuring fixture cannot see, so their cases stay not-run until they are measured.
    expect([...named].filter((name) => !wrapped.includes(name)).sort()).toEqual([
      'multiplayer',
      'multiplayer-survival-authority',
    ])
  })

  it('tags every test a catalog spec declares, except where a case names one test of the spec', () => {
    // t1/K-08 is "smoke #11": only that test may report it, so a failure of another smoke test cannot fail it.
    const only: Readonly<Record<string, readonly string[]>> = {
      multiplayer: ['joins a saved world from the title screen multiplayer form'],
      smoke: ['#11 chunks stream in and out as the player walks'],
    }
    for (const file of specFiles('e2e')) {
      const text = readFileSync(file, 'utf8')
      if (!text.includes('catalogTags(') && !text.includes('@catalog:')) continue
      const name = file.slice(file.lastIndexOf('/') + 1).replace('.e2e.ts', '')
      const declared = [...text.matchAll(/^\s*(?:test|catalogTest)(?:\.fixme)?\(\s*'([^']*)'(.*)$/gm)]
      const tagged = declared.filter((match) => match[2]!.includes('tag: CATALOG_TAGS') || match[2]!.includes('@catalog:')).map((match) => match[1]!)
      expect({ file, tagged }).toEqual({ file, tagged: only[name] ?? declared.map((match) => match[1]!) })
    }
  })

  it('leaves a row unnamed when its spec does not overturn the claim', () => {
    for (const id of Object.keys(SPEC_DOES_NOT_COVER)) {
      expect(catalog.cases.find((item) => item.id === id)?.specs).toEqual([])
    }
  })

  it('has every spec that calls catalogTags take its test from the measuring fixture', () => {
    for (const file of specFiles('e2e')) {
      const text = readFileSync(file, 'utf8')
      if (!text.includes('catalogTags(')) continue
      expect({ file, measured: /import \{[^}]*\btest\b[^}]*\} from '\.\/catalog\/cases\/measured'/.test(text) }).toEqual({ file, measured: true })
      expect({ file, playwright: /import \{[^}]*\btest\b[^}]*\} from '@playwright\/test'/.test(text) }).toEqual({ file, playwright: false })
    }
  })

  // One passing test without the fixture has no QA count, and the converter then publishes nothing.
  it('has every tagged catalog executor take its test from the measuring fixture', () => {
    const tagged = readdirSync('e2e/catalog/exec', { recursive: true, encoding: 'utf8' })
      .filter((name) => name.endsWith('.ts'))
      .map((name) => join('e2e/catalog/exec', name))
      .filter((file) => /@catalog:|catalogTags\(/.test(readFileSync(file, 'utf8')))
    expect(tagged.length).toBeGreaterThan(0)
    for (const file of tagged) {
      const text = readFileSync(file, 'utf8')
      expect({ file, measured: /import \{[^}]*\btest\b(?! as)[^}]*\} from '(\.\.\/)+cases\/measured(\.ts)?'/.test(text) }).toEqual({ file, measured: true })
      expect({ file, playwright: /import \{[^}]*\btest\b[^}]*\} from '@playwright\/test'/.test(text) }).toEqual({ file, playwright: false })
    }
  })

  it('refuses a source without a stream table instead of assigning nothing', () => {
    expect(() => buildCases('# Verification catalog\n')).toThrow('stream table has no row for')
  })

  it('refuses a stream range that names no case', () => {
    const table = CATALOG_STREAMS.map((stream) => `| ${stream} | x | ${stream === 'S01' ? 'G-99' : 'T1のD'} | x |`)
    expect(() => buildCases(['## Phase 1: x', '| ID | a | b | c |', '|---|---|---|---|', ...table].join('\n'))).toThrow('no case for')
  })
})
