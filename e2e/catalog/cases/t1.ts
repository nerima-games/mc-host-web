export type CatalogTier = 't1' | 't2' | 't3' | 't4' | 'extra' | 'sensory'

export type RawCase = {
  readonly id: string
  readonly tier: CatalogTier
  readonly ref: string
  readonly title: string
  readonly method?: string
  readonly specs: readonly string[]
}

export const splitRow = (line: string): readonly string[] | undefined => {
  const trimmed = line.trim()
  if (!trimmed.startsWith('|') || !trimmed.endsWith('|')) return undefined
  const cells = trimmed.slice(1, -1).split('|').map((cell) => cell.trim())
  return cells.every((cell) => /^:?-{3,}:?$/.test(cell)) ? undefined : cells
}

// The T1 tables name an existing spec in ASCII parentheses, e.g. `(escape-priority)`
// or `(smoke #11)`; the first word is the spec's file name without `.e2e.ts`.
const specsOf = (title: string): readonly string[] => {
  const names = new Set<string>()
  for (const match of title.matchAll(/\(([a-z][a-z0-9-]*)(?=[\s)])/g)) names.add(match[1]!)
  return [...names]
}

/** T1 angles: one case per row of the `### <letter>` tables under `## 角度の一覧`. */
export const parseT1 = (lines: readonly string[]): readonly RawCase[] => {
  const cases: RawCase[] = []
  let inAngles = false
  let letter: string | undefined
  for (const line of lines) {
    if (line.startsWith('## ')) {
      inAngles = line.startsWith('## 角度の一覧')
      letter = undefined
      continue
    }
    if (!inAngles) continue
    const heading = /^### ([A-Z]) /.exec(line)
    if (heading !== null) {
      letter = heading[1]
      continue
    }
    if (line.startsWith('#')) {
      letter = undefined
      continue
    }
    const cells = splitRow(line)
    if (letter === undefined || cells === undefined) continue
    const ref = cells[0]!
    if (!new RegExp(`^${letter}-\\d\\d$`).test(ref)) continue
    const title = cells[1] ?? ''
    cases.push({ id: `t1/${ref}`, tier: 't1', ref, title, method: cells[2] ?? '', specs: specsOf(title) })
  }
  return cases
}
