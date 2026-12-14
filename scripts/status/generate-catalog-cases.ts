import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

import { type CatalogFile, SOURCE_PATH, buildCases, validateCatalog } from '../../e2e/catalog/cases/generate.ts'

const OUTPUT = new URL('../../e2e/catalog/cases/cases.json', import.meta.url)

export const generate = (markdown: string, commit: string): CatalogFile => ({
  source: {
    repository: 'nerima-games/mc-compose',
    path: SOURCE_PATH,
    commit,
    sha256: createHash('sha256').update(markdown).digest('hex'),
  },
  ...buildCases(markdown),
})

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2)
  const check = args.includes('--check')
  const commitAt = args.indexOf('--commit')
  const root = args.find((arg, index) => !arg.startsWith('--') && index !== commitAt + 1)
  if (root === undefined) throw new Error('Usage: generate-catalog-cases.ts <mc-compose checkout> [--commit <sha>] [--check]')
  const markdown = readFileSync(join(root, SOURCE_PATH), 'utf8')
  const commit = commitAt >= 0
    ? args[commitAt + 1]!
    : execFileSync('git', ['-C', root, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
  const fresh = generate(markdown, commit)
  const problems = validateCatalog(fresh)
  if (problems.length > 0) throw new Error(`generated cases are malformed:\n${problems.join('\n')}`)
  if (check) {
    const stored = JSON.parse(readFileSync(OUTPUT, 'utf8')) as CatalogFile
    // The commit is provenance; the source hash and the cases are what must agree.
    const same = (file: CatalogFile): string => JSON.stringify({ sha256: file.source.sha256, cases: file.cases, unassigned: file.unassigned })
    if (same(stored) !== same(fresh)) {
      console.error('cases.json does not match the catalog source; regenerate it')
      process.exit(1)
    }
    console.log(`cases.json matches the source (${String(fresh.cases.length)} cases, ${String(fresh.unassigned.length)} unassigned)`)
  } else {
    writeFileSync(OUTPUT, `${JSON.stringify(fresh, null, 2)}\n`)
    console.log(`wrote ${String(fresh.cases.length)} cases and ${String(fresh.unassigned.length)} unassigned`)
  }
}
