import { readFileSync } from 'node:fs'

import { expect, it } from 'vitest'

const workflow = readFileSync(new URL('../.github/workflows/nightly.yaml', import.meta.url), 'utf8')

it('requires a report for every rerun shard before publishing', () => {
  const job = / {2}rerun:\n([\s\S]*?)(?=\n {2}[a-z][a-z0-9-]*:\n)/.exec(workflow)?.[1] ?? ''
  const indices = /shardIndex: \[([^\]]+)\]/.exec(job)?.[1]?.split(',').map(Number)
  const total = Number(/shardTotal: \[(\d+)\]/.exec(job)?.[1])
  const reports = /for shard in ([\d ]+); do\n\s+reports\+=\("reports\/nightly-report-rerun-\$\{shard\}-of-(\d+)\/e2e-browser\.json"\)/.exec(workflow)
  expect(indices).toEqual(Array.from({ length: total }, (_, index) => index + 1))
  expect(reports?.[1]?.split(' ').map(Number)).toEqual(indices)
  expect(Number(reports?.[2])).toBe(total)
})
