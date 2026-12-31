import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gzipSync } from 'node:zlib'

const formal = fileURLToPath(new URL('../../formal/', import.meta.url))
const expected = JSON.parse(readFileSync(new URL('../../formal/expected.json', import.meta.url), 'utf8'))
const correct = ['StaleSave.cfg', 'JournalAdoption.cfg', 'StaleSaveBrokenOldLoss.cfg', 'JournalAdoptionLifecycle.cfg']
const broken = {
  'StaleSaveBroken.cfg': 'NoRollback',
  'StaleSaveBrokenAdoption.cfg': 'NoLoss',
  'StaleSaveBrokenResurrection.cfg': 'NoResurrection',
  'StaleSaveBrokenRelease.cfg': 'FailedReleaseNoIssue',
  'JournalAdoptionBrokenDelete.cfg': 'NoResurrection',
  'JournalAdoptionBrokenDiscard.cfg': 'NoLoss',
  'JournalAdoptionBrokenFollows.cfg': 'NoRollback',
  'JournalAdoptionBrokenFuture.cfg': 'FutureRetained',
  'JournalAdoptionBrokenInflight.cfg': 'NoLoss',
  'JournalAdoptionBrokenLock.cfg': 'NoUnlockedRemoval',
  'JournalAdoptionBrokenRetain.cfg': 'ConsumedRemoved',
  'JournalAdoptionBrokenMatchFollows.cfg': 'AdoptionMatches',
  'JournalAdoptionBrokenMatchCheckpoint.cfg': 'AdoptionMatches',
  'JournalAdoptionLateIndex.cfg': 'NoResurrection',
  'JournalAdoptionLateWrite.cfg': 'NoResurrection',
}
const configs = [...correct, ...Object.keys(broken)].sort()
const actualConfigs = readdirSync(formal).filter((name) => name.endsWith('.cfg')).sort()
if (JSON.stringify(configs) !== JSON.stringify(actualConfigs)) throw new Error('Unclassified formal configuration')

function run(config, seconds, extra = []) {
  const module = config.startsWith('StaleSave') ? 'StaleSave.tla' : 'JournalAdoption.tla'
  const result = spawnSync('timeout', [String(seconds), 'tlc', '-fp', '0', '-workers', '2', ...extra, '-config', config, module], {
    cwd: formal, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024,
  })
  if (result.error) throw result.error
  return { status: result.status, output: `${result.stdout ?? ''}${result.stderr ?? ''}` }
}

const started = Date.now()
for (const config of correct) {
  const remaining = Math.floor((300000 - (Date.now() - started)) / 1000)
  if (remaining <= 0) throw new Error('Correct models exceeded 300 seconds')
  const directory = config === 'JournalAdoptionLifecycle.cfg' ? mkdtempSync(join(tmpdir(), 'lifecycle-')) : null
  const graph = directory === null ? null : join(directory, 'lifecycle.dot')
  const modelStarted = Date.now()
  const result = run(config, remaining, graph === null ? [] : ['-dump', 'dot,actionlabels', graph])
  const count = result.output.match(/^[\d,]+ states generated, ([\d,]+) distinct states found, 0 states left on queue\.$/m)
  if (result.status !== 0 || !result.output.includes('Model checking completed. No error has been found.') ||
      !count || Number(count[1].replaceAll(',', '')) !== expected[config]) {
    throw new Error(`${config} failed (exit ${result.status}):\n${result.output}`)
  }
  process.stdout.write(`${config}: ${expected[config]} distinct states, passed\n`)
  if (graph !== null) {
    process.stdout.write(`Lifecycle graph generated in ${Date.now() - modelStarted} ms\n`)
    process.stdout.write(`LIFECYCLE_DOT_GZIP_BASE64=${gzipSync(readFileSync(graph)).toString('base64')}\n`)
    rmSync(directory, { recursive: true })
  }
}
for (const [config, property] of Object.entries(broken)) {
  const result = run(config, 300)
  if (result.status !== 12 || !result.output.includes(`Invariant ${property} is violated`)) {
    throw new Error(`${config} failed (exit ${result.status}):\n${result.output}`)
  }
  process.stdout.write(`${config}: detected ${property}\n`)
}
