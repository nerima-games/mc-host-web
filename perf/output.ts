import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { checks, type Run } from './contract'

export const outputDirectory = (args: ReadonlyArray<string>): string => {
  if (args.length === 0) return 'perf/out'
  if (args.length !== 2 || args[0] !== '--out' || !args[1]) throw new Error('expected --out <dir>')
  return args[1]
}

export const writeResults = async (directory: string, input: { readonly commit: string; readonly now: number; readonly runs: ReadonlyArray<Run> }): Promise<void> => {
  await mkdir(directory, { recursive: true })
  for (const id of ['R1', 'R2', 'R3', 'R4', 'R5'] as const) {
    await writeFile(join(directory, `${id}.json`), `${JSON.stringify(input.runs.filter(run => run.id === id), null, 2)}\n`, { flag: 'wx' })
  }
  await writeFile(join(directory, 'checks.json'), `${JSON.stringify(checks(input), null, 2)}\n`, { flag: 'wx' })
}
