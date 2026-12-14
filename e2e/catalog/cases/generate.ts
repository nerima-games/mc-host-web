import { readFileSync } from 'node:fs'

import { type CatalogTier, type RawCase, parseT1, splitRow } from './t1.ts'

export type CatalogCase = RawCase & { readonly stream: string }
export type CatalogFile = {
  readonly source: {
    readonly repository: string
    readonly path: string
    readonly commit: string
    readonly sha256: string
  }
  readonly cases: readonly CatalogCase[]
  /** Cases the source assigns to no stream. Their handling is decided outside this file. */
  readonly unassigned: readonly RawCase[]
}

export const SOURCE_PATH = 'docs/execution/verification-catalog.md'

/** The 20 `catalog/*` checks of DoD-3 (mc-compose `CATALOG_CHECK_IDS`). */
export const CATALOG_STREAMS: readonly string[] = [
  'S01', 'S02a', 'S02b', 'S02c', 'S03a', 'S03b',
  'S04', 'S05', 'S06', 'S07', 'S08', 'S09', 'S10', 'S11', 'S12', 'S13', 'S14', 'S15', 'S16', 'S17',
]

type Selector =
  | { readonly kind: 'letter'; readonly letter: string }
  | { readonly kind: 'ref'; readonly tier: CatalogTier; readonly ref: string; readonly qualified: boolean }
  | { readonly kind: 'tier'; readonly tier: CatalogTier }
  | { readonly kind: 'extra'; readonly title: string }

// The source names ID families without a tier prefix. Its own legend gives each
// family: G-nn and M-nn are the T2 rows, X-nn the T3 rows, R-nn the T4 rows, and
// every other letter is a T1 angle.
const tierOfRef = (ref: string): CatalogTier => {
  const family = ref[0]!
  if (family === 'G' || family === 'M') return 't2'
  if (family === 'X') return 't3'
  if (family === 'R') return 't4'
  return 't1'
}

/**
 * Rows whose parenthesised spec does not overturn the row's claim, so they stay
 * not-run until a spec does. Each value says what the named spec does not check.
 */
export const SPEC_DOES_NOT_COVER: Readonly<Record<string, string>> = {
  't1/D-01': 'movement-jump-sprint checks jump height and sprint faster than walk, not the walk and crouch speeds',
  't1/R-06': 'player-settings has no test for IndexedDB unavailable or quota exceeded',
}

const refs = (first: string, last: string): readonly string[] => {
  const family = first[0]!
  if (last[0] !== family) throw new Error(`range crosses families: ${first}〜${last}`)
  const from = Number(first.slice(2))
  const to = Number(last.slice(2))
  const out: string[] = []
  for (let n = from; n <= to; n++) out.push(`${family}-${String(n).padStart(2, '0')}`)
  return out
}

const selectorsOf = (range: string): readonly Selector[] => {
  const out: Selector[] = []
  for (const raw of range.split('、')) {
    const token = raw.trim().replace(/^T1の/, '')
    let match: RegExpExecArray | null
    if (/^[A-Z]$/.test(token)) out.push({ kind: 'letter', letter: token })
    else if ((match = /^([A-Z]-\d\d)〜([A-Z]-\d\d)$/.exec(token)) !== null) {
      for (const ref of refs(match[1]!, match[2]!)) out.push({ kind: 'ref', tier: tierOfRef(ref), ref, qualified: false })
    } else if ((match = /^([A-Z]-\d\d)(の.+)?$/.exec(token)) !== null) {
      out.push({ kind: 'ref', tier: tierOfRef(match[1]!), ref: match[1]!, qualified: match[2] !== undefined })
    } else if (token === '感覚表') out.push({ kind: 'tier', tier: 'sensory' })
    else if ((match = /^「(.+)」$/.exec(token)) !== null) out.push({ kind: 'extra', title: match[1]! })
    else throw new Error(`unreadable stream range token: ${raw}`)
  }
  return out
}

const rows = (lines: readonly string[], heading: string, tier: CatalogTier, idPattern: RegExp): RawCase[] => {
  const out: RawCase[] = []
  let inside = false
  for (const line of lines) {
    if (line.startsWith('#')) inside = line.includes(heading)
    if (!inside) continue
    const cells = splitRow(line)
    if (cells === undefined || !idPattern.test(cells[0]!)) continue
    out.push({ id: `${tier}/${cells[0]!}`, tier, ref: cells[0]!, title: cells[1] ?? '', specs: [] })
  }
  return out
}

const orderedRows = (lines: readonly string[], heading: string, tier: CatalogTier): RawCase[] => {
  const out: RawCase[] = []
  let inside = false
  for (const line of lines) {
    if (line.startsWith('#')) inside = line.includes(heading)
    if (!inside) continue
    const cells = splitRow(line)
    if (cells === undefined || cells[0] === '軸' || cells[0] === '項目') continue
    const ref = String(out.length + 1).padStart(2, '0')
    const title = tier === 'extra' ? `${cells[0]!}: ${cells[1] ?? ''}` : cells[0]!
    out.push({ id: `${tier}/${ref}`, tier, ref, title, specs: [] })
  }
  return out
}

const streamSelectors = (lines: readonly string[]): Map<string, readonly Selector[]> => {
  const out = new Map<string, readonly Selector[]>()
  let inside = false
  for (const line of lines) {
    if (line.startsWith('#')) inside = line.startsWith('## Phase 1')
    if (!inside) continue
    const cells = splitRow(line)
    if (cells === undefined || !/^S\d\d[abc]?$/.test(cells[0]!)) continue
    out.set(cells[0]!, selectorsOf(cells[2] ?? ''))
  }
  return out
}

/** Builds the case set from the catalog markdown. Throws when the source and its stream table disagree. */
export const buildCases = (markdown: string): Pick<CatalogFile, 'cases' | 'unassigned'> => {
  const lines = markdown.split('\n')
  const all: RawCase[] = [
    ...parseT1(lines).map((item) => (item.id in SPEC_DOES_NOT_COVER ? { ...item, specs: [] } : item)),
    ...rows(lines, 'データから作る項目', 't2', /^G-\d\d$/),
    ...rows(lines, '組み合わせの行列', 't2', /^M-\d\d$/),
    ...rows(lines, 'T3 組み合わせの展開', 't3', /^X-\d\d$/),
    ...rows(lines, 'T4 ランダム検証', 't4', /^R-\d\d$/),
    ...orderedRows(lines, '追加の手作業の角度', 'extra'),
    ...orderedRows(lines, '感覚系の代理指標', 'sensory'),
  ]
  const ids = new Set<string>()
  for (const item of all) {
    if (ids.has(item.id)) throw new Error(`duplicate case id: ${item.id}`)
    ids.add(item.id)
  }
  const selectors = streamSelectors(lines)
  const missingStreams = CATALOG_STREAMS.filter((stream) => !selectors.has(stream))
  if (missingStreams.length > 0) throw new Error(`stream table has no row for: ${missingStreams.join(', ')}`)
  const unknown = [...selectors.keys()].filter((stream) => !CATALOG_STREAMS.includes(stream))
  if (unknown.length > 0) throw new Error(`stream table has unexpected rows: ${unknown.join(', ')}`)

  const matched = (selector: Selector, item: RawCase): boolean => {
    if (selector.kind === 'letter') return item.tier === 't1' && item.ref.startsWith(`${selector.letter}-`)
    if (selector.kind === 'ref') return item.tier === selector.tier && item.ref === selector.ref
    if (selector.kind === 'tier') return item.tier === selector.tier
    return item.tier === 'extra' && item.title.startsWith(`${selector.title}:`)
  }
  // A selector that matches nothing means the table names a case the source does not define.
  for (const [stream, list] of selectors) {
    for (const selector of list) {
      if (!all.some((item) => matched(selector, item))) throw new Error(`${stream}: no case for ${JSON.stringify(selector)}`)
    }
  }

  const cases: CatalogCase[] = []
  const unassigned: RawCase[] = []
  for (const item of all) {
    const hits = [...selectors].map(([stream, list]) => ({
      stream,
      explicit: list.some((selector) => selector.kind === 'ref' && matched(selector, item)),
      qualified: list.some((selector) => selector.kind === 'ref' && selector.qualified && matched(selector, item)),
      any: list.some((selector) => matched(selector, item)),
    })).filter((hit) => hit.any)
    // An explicit ID (P-08 in S01) outranks a whole-letter selection (P in S10).
    const owners = hits.some((hit) => hit.explicit) ? hits.filter((hit) => hit.explicit) : hits
    if (owners.length === 0) unassigned.push(item)
    else if (owners.length === 1) cases.push({ ...item, stream: owners[0]!.stream })
    // The source splits one row across several streams only where each range names its
    // part (G-01: mining and appearance). Any other double ownership is a source error.
    else if (!owners.every((owner) => owner.qualified)) {
      throw new Error(`${item.id} is owned by ${owners.map((owner) => owner.stream).join(', ')} without a qualified part`)
    } else for (const owner of owners) cases.push({ ...item, id: `${item.id}/${owner.stream}`, stream: owner.stream })
  }
  return { cases, unassigned }
}

/** Structural problems of a case file; empty when it is well formed. */
export const validateCatalog = (file: Pick<CatalogFile, 'cases' | 'unassigned'>): readonly string[] => {
  const problems: string[] = []
  const seen = new Set<string>()
  for (const item of [...file.cases, ...file.unassigned]) {
    if (!/^[a-z0-9][a-z0-9/-]*$/i.test(item.id)) problems.push(`id is not a status tag: ${item.id}`)
    if (seen.has(item.id)) problems.push(`duplicate id: ${item.id}`)
    seen.add(item.id)
  }
  for (const item of file.cases) {
    if (!CATALOG_STREAMS.includes(item.stream)) problems.push(`${item.id}: unknown stream ${item.stream}`)
  }
  for (const stream of CATALOG_STREAMS) {
    if (!file.cases.some((item) => item.stream === stream)) problems.push(`${stream} has no case`)
  }
  return problems
}

export const loadCatalog = (): CatalogFile =>
  JSON.parse(readFileSync(new URL('./cases.json', import.meta.url), 'utf8')) as CatalogFile
