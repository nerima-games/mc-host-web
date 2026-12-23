import { execFileSync } from 'node:child_process'
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

const workflow = readFileSync(new URL('../.github/workflows/nightly.yaml', import.meta.url), 'utf8')
const shards = [...workflow.matchAll(/- shard: (\S+)\n\s+specs: "([^"]*)"\n\s+options: "([^"]*)"/g)]
  .map(([, name, specs, options]) => ({ name: name!, specs: specs!, options: options! }))
const specFiles = readdirSync(new URL('../e2e/catalog/exec', import.meta.url), { recursive: true, encoding: 'utf8' })
  .filter((name) => name.endsWith('.catalog.ts'))
  .map((name) => `e2e/catalog/exec/${name}`)

/** Spec names the catalog plan uses, so a later spec is covered before it exists. */
const planned = [
  ...Array.from({ length: 17 }, (_, index) => `e2e/catalog/exec/s${String(index + 1).padStart(2, '0')}.catalog.ts`),
  'e2e/catalog/exec/t1/s13-input.catalog.ts',
]

describe('nightly catalog shards', () => {
  it('runs every spec in one group, and a split group in every part of its split', () => {
    for (const file of [...specFiles, ...planned]) {
      const matched = shards.filter((shard) => new RegExp(shard.specs).test(file))
      expect(new Set(matched.map((shard) => shard.specs)).size, file).toBe(1)
      const split = matched.map((shard) => /--shard=(\d+)\/(\d+)/.exec(shard.options))
      if (matched.length === 1) expect(split[0], file).toBeNull()
      else {
        const total = matched.length
        expect(split.map((part) => `${part?.[1] ?? ''}/${part?.[2] ?? ''}`), file)
          .toEqual(Array.from({ length: total }, (_, index) => `${String(index + 1)}/${String(total)}`))
      }
    }
  })

  it('requires the report of every shard before publishing', () => {
    const list = /for shard in (s02a-1[^;]*); do\n\s+reports\+=\("reports\/nightly-report-catalog-\$\{shard\}\/catalog\.json"\)/.exec(workflow)
    expect(list?.[1]?.split(' ')).toEqual(shards.map((shard) => shard.name))
  })

  it('treats a report with run errors like a missing one', () => {
    const loop = /for report in "\$\{reports\[@\]\}"; do\n[\s\S]*?\n {10}done\n/.exec(workflow)![0]
    const directory = mkdtempSync(join(tmpdir(), 'catalog-shards-'))
    const accepted = (content: string): boolean => {
      const report = join(directory, 'catalog.json')
      writeFileSync(report, content)
      try {
        return execFileSync('bash', ['-c', `reports=("$1")\n${loop}echo accepted`, 'bash', report]).toString().trim() === 'accepted'
      } catch {
        // The loop exits 1 for a rejected report.
        return false
      }
    }
    try {
      expect(accepted('{"suites":[],"errors":[]}')).toBe(true)
      expect(accepted('{"suites":[],"errors":[{"message":"webServer failed"}]}')).toBe(false)
      expect(accepted('{"suites":[]}')).toBe(false)
      expect(accepted('not json')).toBe(false)
    } finally {
      rmSync(directory, { recursive: true, force: true })
    }
  })
})
