import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { outputDirectory, writeResults } from '../perf/output'

it('writes separate evidence and checks without replacing prior results', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'host-perf-'))
  try {
    expect(outputDirectory([])).toBe('perf/out')
    expect(outputDirectory(['--out', directory])).toBe(directory)
    expect(() => outputDirectory(['--out'])).toThrow()
    const input = { commit: 'a', now: 1_000, runs: [] }
    await writeResults(directory, input)
    const checks = JSON.parse(await readFile(join(directory, 'checks.json'), 'utf8')) as Array<{ id: string; verdict: string }>
    expect(checks.map(check => check.id)).toEqual(['perf/R1', 'perf/R2', 'perf/R3', 'perf/R4', 'perf/R5', 'perf/R6'])
    expect(checks.every(check => check.verdict === 'missing')).toBe(true)
    expect(JSON.parse(await readFile(join(directory, 'R1.json'), 'utf8'))).toEqual([])
    await expect(writeResults(directory, input)).rejects.toThrow()
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})
