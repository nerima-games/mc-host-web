import { execFile } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { decodeRuns, mergeRuns } from './merge-runs'
import { outputDirectory, writeResults } from '../../perf/output'

const execute = promisify(execFile)
let outputArgs: Array<string> = []
let frames: string | undefined
const soaks: Array<string> = []
for (let i = 2; i < process.argv.length; i += 2) {
  const [arg, value] = [process.argv[i], process.argv[i + 1]]
  if (arg === '--out' && value) outputArgs = ['--out', value]
  else if (arg === '--frames' && value && frames === undefined) frames = value
  else if (arg === '--soak' && value) soaks.push(value)
  else throw new Error(`unknown, repeated or incomplete argument: ${String(arg)}`)
}
if (frames === undefined || soaks.length === 0) throw new Error('expected --frames <dir> and at least one --soak <dir>')

const read = async (directory: string, ids: ReadonlyArray<string>) =>
  (await Promise.all(ids.map(async (id) => decodeRuns(await readFile(join(directory, `${id}.json`), 'utf8'))))).flat()
const { stdout: revision } = await execute('jj', ['--ignore-working-copy', 'log', '-r', '@-', '--no-graph', '-T', 'commit_id'])
const runs = mergeRuns({
  frames: await read(frames, ['R1', 'R2', 'R3', 'R4']),
  soaks: (await Promise.all(soaks.map((directory) => read(directory, ['R5', 'R6'])))).flat(),
})
await writeResults(outputDirectory(outputArgs), { commit: revision.trim(), now: Date.now(), runs })
