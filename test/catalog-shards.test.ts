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
  it('requires every ten-seed save and reload report before publishing', () => {
    const job = / {2}s07-save-reload:\n([\s\S]*?)(?=\n {2}[a-z][a-z0-9-]*:\n)/.exec(workflow)?.[1] ?? ''
    const starts = /first: \[([^\]]+)\]/.exec(job)?.[1]?.split(',').map(Number)
    expect(starts).toEqual(Array.from({ length: 100 }, (_, index) => 1 + index * 10))
    expect(job).toContain('S07_FIRST_SEED: $' + '{{ matrix.first }}')
    expect(job).toContain("--grep 'R-01 save and reload, seed'")
    expect(workflow).toMatch(/needs: \[[^\]]*\bs07-save-reload\b[^\]]*\]/)
    expect(workflow).toContain('for first in $(seq 1 10 991); do')
    expect(workflow).toContain('report="reports/nightly-report-s07-save-$' + '{first}/catalog.json"')
    expect(workflow).toContain('range($first; $first + 10)')
  })

  it('rejects missing or repeated seeds in a save and reload report', () => {
    const expression = /if ! jq -e --argjson first "\$first" '([\s\S]*?)' "\$report"/.exec(workflow)?.[1]
    expect(expression).toBeDefined()
    const accepted = (seeds: readonly number[]): boolean => {
      const input = JSON.stringify({ suites: seeds.map((seed) => ({ title: `R-01 save and reload, seed ${String(seed)}` })) })
      try {
        execFileSync('jq', ['-e', '--argjson', 'first', '11', expression!], { input })
        return true
      } catch {
        return false
      }
    }
    const seeds = Array.from({ length: 10 }, (_, index) => index + 11)
    expect(accepted(seeds)).toBe(true)
    expect(accepted(seeds.slice(1))).toBe(false)
    expect(accepted([...seeds.slice(1), seeds[1]!])).toBe(false)
  })

  it('requires the two-hour random play report before publishing', () => {
    const job = / {2}s16-two-hours:\n([\s\S]*?)(?=\n {2}[a-z][a-z0-9-]*:\n)/.exec(workflow)?.[1]
    expect(job).toContain('S16_DURATION_MS: "7200000"')
    expect(job).toContain('catalog/exec/s16-random-play.catalog.ts')
    expect(job).toContain('name: nightly-report-s16-two-hours')
    expect(workflow).toMatch(/needs: \[[^\]]*\bs16-two-hours\b[^\]]*\]/)
    expect(workflow).toContain('reports/nightly-report-s16-two-hours/catalog.json')
  })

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
