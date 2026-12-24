import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

// Usage: tsx scripts/e2e-browser-shard.ts <shardIndex> <shardTotal> [--list]
//
// Runs the browser E2E spec files that Playwright discovers and that belong to
// one shard. Files are assigned longest-first to the least-loaded shard, using
// the measured durations in e2e-browser-durations.json. A file without a
// measurement gets DEFAULT_SECONDS. Every discovered file belongs to exactly one shard.

const DEFAULT_SECONDS = 20
const durationsPath = join(fileURLToPath(new URL('.', import.meta.url)), 'e2e-browser-durations.json')

type ListedSpec = { readonly file: string }
type ListedSuite = { readonly specs?: ReadonlyArray<ListedSpec>; readonly suites?: ReadonlyArray<ListedSuite> }
type ListReport = {
  readonly config: { readonly projects: ReadonlyArray<{ readonly testDir: string }> }
  readonly suites: ReadonlyArray<ListedSuite>
}

const parseShardNumber = (text: string | undefined, name: string): number => {
  const value = Number(text)
  if (text === undefined || !Number.isInteger(value) || value < 1) throw new Error(`${name} must be a positive integer, got ${String(text)}`)
  return value
}

const parseDurations = (text: string): ReadonlyMap<string, number> => {
  const parsed: unknown = JSON.parse(text)
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) throw new Error('durations file must be a JSON object')
  const entries = Object.entries(parsed).map(([file, seconds]): readonly [string, number] => {
    if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds <= 0) throw new Error(`invalid duration for ${file}`)
    return [file, seconds]
  })
  return new Map(entries)
}

const specFiles = (suite: ListedSuite): ReadonlyArray<string> => [
  ...(suite.specs ?? []).map((spec) => spec.file),
  ...(suite.suites ?? []).flatMap(specFiles),
]

const assignShards = (
  files: ReadonlyArray<{ readonly file: string; readonly seconds: number }>,
  shardTotal: number,
): ReadonlyArray<ReadonlyArray<string>> => {
  const bins = Array.from({ length: shardTotal }, () => ({ load: 0, files: [] as string[] }))
  const longestFirst = [...files].sort((a, b) => b.seconds - a.seconds || a.file.localeCompare(b.file))
  for (const item of longestFirst) {
    const target = bins.reduce((best, bin) => (bin.load < best.load ? bin : best))
    target.load += item.seconds
    target.files.push(item.file)
  }
  return bins.map((bin) => [...bin.files].sort((a, b) => a.localeCompare(b)))
}

const listErrorMessages = (stdout: string): ReadonlyArray<string> => {
  let parsed: { readonly errors?: ReadonlyArray<{ readonly message?: string }> }
  try {
    parsed = JSON.parse(stdout) as typeof parsed
  } catch {
    return ['e2e-browser-shard: playwright --list stdout is not JSON']
  }
  return (parsed.errors ?? []).map((error) => error.message ?? 'playwright --list reported an error without a message')
}

const escapeRegExp =(text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

const main = (): void => {
  const [indexText, totalText, ...options] = process.argv.slice(2)
  const shardTotal = parseShardNumber(totalText, 'shardTotal')
  const shardIndex = parseShardNumber(indexText, 'shardIndex')
  if (shardIndex > shardTotal) throw new Error(`shardIndex ${shardIndex} exceeds shardTotal ${shardTotal}`)
  if (options.some((option) => option !== '--list')) throw new Error(`unknown options: ${options.join(' ')}`)
  const listOnly = options.includes('--list')

  const listed = spawnSync('pnpm', ['exec', 'playwright', 'test', '--list', '--reporter=json'], {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  })
  const listFailures = listErrorMessages(listed.stdout)
  if (listed.status !== 0 || listFailures.length > 0) {
    process.stderr.write(listed.stderr)
    for (const message of listFailures) process.stderr.write(`${message}\n`)
    process.exit(listed.status || 1)
  }
  const report = JSON.parse(listed.stdout) as ListReport
  const testDir = report.config.projects[0]?.testDir
  if (testDir === undefined) throw new Error('playwright --list reported no projects')
  const discovered = [...new Set(report.suites.flatMap(specFiles))].sort((a, b) => a.localeCompare(b))
  if (discovered.length === 0) throw new Error('playwright --list discovered no spec files')

  const durations = parseDurations(readFileSync(durationsPath, 'utf8'))
  const weighted = discovered.map((file) => {
    const measured = durations.get(file)
    if (measured === undefined) process.stderr.write(`e2e-browser-shard: no measured duration for ${file}; using ${DEFAULT_SECONDS}s\n`)
    return { file, seconds: measured ?? DEFAULT_SECONDS }
  })

  const shards = assignShards(weighted, shardTotal)
  const mine = shards[shardIndex - 1]
  if (mine === undefined || mine.length === 0) throw new Error(`shard ${shardIndex}/${shardTotal} has no spec files`)
  const predicted = weighted.filter((item) => mine.includes(item.file)).reduce((sum, item) => sum + item.seconds, 0)
  process.stderr.write(`e2e-browser-shard: ${shardIndex}/${shardTotal} runs ${mine.length} files, predicted ${predicted}s\n`)

  const filters = mine.map((file) => `${escapeRegExp(join(testDir, file))}$`)
  const run = spawnSync('pnpm', ['exec', 'playwright', 'test', ...(listOnly ? ['--list'] : []), ...filters], { stdio: 'inherit' })
  process.exit(run.status ?? 1)
}

main()
