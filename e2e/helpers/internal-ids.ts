// A namespace always carries a letter, which keeps clock texts such as "0:30" out of the count.
const INTERNAL_ID = /(^|\s)[a-z0-9_]*[a-z_][a-z0-9_]*:[a-z0-9_]+|\b[a-z]+_[a-z_]+\b/g

export const countInternalIds = (lines: readonly string[]): number =>
  lines.reduce((count, line) => count + [...line.matchAll(INTERNAL_ID)].length, 0)
