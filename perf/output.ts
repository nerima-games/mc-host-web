import { type Run, checks } from './contract'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

const ZERO = 0
const FIRST = 0
const SECOND = 1
const ARG_COUNT = 2
const INDENT = 2

export const outputDirectory = (args: ReadonlyArray<string>): string => {
  if (args.length === ZERO) { return 'perf/out' }
  if (args.length !== ARG_COUNT || args[FIRST] !== '--out' || !args[SECOND]) { throw new Error('expected --out <dir>') }
  return args[SECOND]
}

export const writeResults = async (directory: string, input: { readonly commit: string; readonly now: number; readonly runs: ReadonlyArray<Run> }): Promise<void> => {
  await mkdir(directory, { recursive: true })
  await Promise.all((['R1', 'R2', 'R3', 'R4', 'R5', 'R6'] as const).map(id =>
    writeFile(join(directory, `${id}.json`), `${JSON.stringify(input.runs.filter(run => run.id === id), null, INDENT)}\n`, { flag: 'wx' })))
  await writeFile(join(directory, 'checks.json'), `${JSON.stringify(checks(input), null, INDENT)}\n`, { flag: 'wx' })
}
