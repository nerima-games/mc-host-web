import { readFileSync, writeFileSync } from 'node:fs'

const [mode, reportPath] = process.argv.slice(2)
const firstTitle = 'adopts a journal written after a save captured its state and before its commit'
const secondTitle = 'does not apply an older journal after the save captures a newer state'
if (mode === 'mutate' || mode === 'mutate-reuse') {
  const path = 'apps/web/entrypoints/host-save-snapshot.ts'
  const source = readFileSync(path, 'utf8')
  const original = 'const revision = crypto.randomUUID()\n        follows.add(revision)\n        return { state, revision }'
  if (source.split(original).length !== 2) throw new Error('Expected exactly one snapshot revision registration')
  let changed = source
  if (mode === 'mutate') {
    changed = changed.replace(original, 'const revision = crypto.randomUUID()\n        return { state, revision }')
  } else {
    const anchor = '  const coordinator = createSessionSaveCoordinator<'
    if (changed.split(anchor).length !== 2) throw new Error('Expected exactly one save coordinator')
    changed = changed.replace(anchor, '  const fixedSnapshotRevision = crypto.randomUUID()\n' + anchor)
    changed = changed.replace(original, 'const revision = fixedSnapshotRevision\n        follows.add(revision)\n        return { state, revision }')
  }
  writeFileSync(path, changed)
} else if ((mode === 'check' || mode === 'check-reuse') && reportPath !== undefined) {
  const report = JSON.parse(readFileSync(reportPath, 'utf8'))
  const title = mode === 'check' ? firstTitle : secondTitle
  const assertions = report.testResults.flatMap((result) => result.assertionResults).filter((result) => result.title === title)
  if (assertions.length !== 1 || assertions[0].status !== 'failed') {
    throw new Error('Expected exactly the targeted snapshot race to fail')
  }
  const messages = assertions[0].failureMessages.join('\n').replace(/\u001b\[[0-9;]*m/g, '')
  const expected = mode === 'check' ? 'expected null not to be null' : 'to be null'
  if (!messages.includes(expected)) throw new Error(`Unexpected failure: ${messages}`)
  console.log(`Expected snapshot race failure observed: ${title}`)
} else {
  throw new Error('Expected mutation or check mode')
}
