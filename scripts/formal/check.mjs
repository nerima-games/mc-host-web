import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { assertGraphFresh, parseGraph } from './graph.mjs'

const formal = fileURLToPath(new URL('../../formal/', import.meta.url))
const expected = JSON.parse(readFileSync(new URL('../../formal/expected.json', import.meta.url), 'utf8'))
const correct = ['StaleSave.cfg', 'JournalAdoption.cfg', 'StaleSaveBrokenOldLoss.cfg', 'JournalAdoptionLifecycle.cfg', 'BrewingPending.cfg']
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
  'BrewingPendingBroken.cfg': 'NoSendAfterCancel',
  'BrewingPendingBrokenDrop.cfg': 'FirstHeldSent',
}
const configs = [...correct, ...Object.keys(broken)].sort()
const actualConfigs = readdirSync(formal).filter((name) => name.endsWith('.cfg')).sort()
if (JSON.stringify(configs) !== JSON.stringify(actualConfigs)) throw new Error('Unclassified formal configuration')

const tests = spawnSync(process.execPath, ['--test', fileURLToPath(new URL('./graph.test.mjs', import.meta.url))], { stdio: 'inherit' })
if (tests.error) throw tests.error
if (tests.status !== 0) throw new Error(`Graph tests failed (exit ${tests.status})`)

function run(config, seconds, extra = []) {
  const module = config.startsWith('StaleSave') ? 'StaleSave.tla'
    : config.startsWith('JournalAdoption') ? 'JournalAdoption.tla'
      : config.startsWith('BrewingPending') ? 'BrewingPending.tla' : undefined
  if (module === undefined) throw new Error(`Unknown formal module for ${config}`)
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
  try {
    const modelStarted = Date.now()
    const result = run(config, remaining, graph === null ? [] : ['-dump', 'dot,actionlabels', graph])
    const count = result.output.match(/^[\d,]+ states generated, ([\d,]+) distinct states found, 0 states left on queue\.$/m)
    if (result.status !== 0 || !result.output.includes('Model checking completed. No error has been found.') ||
        !count || Number(count[1].replaceAll(',', '')) !== expected[config]) {
      throw new Error(`${config} failed (exit ${result.status}):\n${result.output}`)
    }
    if (graph !== null) {
      const actual = parseGraph(readFileSync(graph, 'utf8'))
      const parsed = JSON.parse(actual)
      if (parsed.nodes.length !== expected[config]) throw new Error(`${config}: graph state count differs from TLC`)
      assertGraphFresh(actual, fileURLToPath(new URL('../../formal/journal-adoption-lifecycle.graph.json', import.meta.url)))
      process.stdout.write(`${config}: ${parsed.nodes.length} states, ${parsed.edges.length} edges, graph checked in ${Date.now() - modelStarted} ms\n`)
    } else process.stdout.write(`${config}: ${expected[config]} distinct states, passed\n`)
  } finally {
    if (directory !== null) rmSync(directory, { recursive: true, force: true })
  }
}
for (const [config, property] of Object.entries(broken)) {
  const result = run(config, 300)
  if (result.status !== 12 || !result.output.includes(`Invariant ${property} is violated`)) {
    throw new Error(`${config} failed (exit ${result.status}):\n${result.output}`)
  }
  process.stdout.write(`${config}: detected ${property}\n`)
}
