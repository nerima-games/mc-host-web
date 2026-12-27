import { readFileSync, writeFileSync } from 'node:fs'

const [mode, reportPath] = process.argv.slice(2)
if (mode === 'mutate') {
  const path = 'apps/web/entrypoints/host-save-snapshot.ts'
  const source = readFileSync(path, 'utf8')
  const original = 'const revision = crypto.randomUUID()\n        follows.add(revision)\n        return { state, revision }'
  if (source.split(original).length !== 2) throw new Error('Expected exactly one snapshot revision registration')
  writeFileSync(path, source.replace(original, 'const revision = crypto.randomUUID()\n        return { state, revision }'))
} else if (mode === 'check' && reportPath !== undefined) {
  const report = JSON.parse(readFileSync(reportPath, 'utf8'))
  const title = 'adopts a journal written after a save captured its state and before its commit'
  const assertions = report.testResults.flatMap((result) => result.assertionResults).filter((result) => result.title === title)
  if (assertions.length !== 1 || assertions[0].status !== 'failed') {
    throw new Error('Expected exactly the targeted snapshot race to fail')
  }
  const messages = assertions[0].failureMessages.join('\n').replace(/\u001b\[[0-9;]*m/g, '')
  if (!messages.includes('expected null not to be null')) throw new Error(`Unexpected failure: ${messages}`)
  console.log('Removing snapshot revision registration lost the later journal state')
} else {
  throw new Error('Expected mutate or check with a report path')
}
