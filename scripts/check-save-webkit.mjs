import { readFileSync } from 'node:fs'

const portal = process.argv[2] === 'portal'
const report = JSON.parse(readFileSync(portal ? 'test-results/webkit-portal.json' : 'test-results/webkit-save.json', 'utf8'))
const specs = []
const visit = (suite) => {
  specs.push(...(suite.specs ?? []))
  for (const child of suite.suites ?? []) visit(child)
}
for (const suite of report.suites ?? []) visit(suite)
const titles = portal ? ['materializes, persists, and reuses a portal round trip without duplicates'] : [
  'publishes a mined world, inventory, and exact pose across reload',
  'brews through the normal UI and persists brewing and poison',
]
const count = portal ? 1 : 2
for (const title of titles) {
  const tests = specs.filter((spec) => spec.title === title).flatMap((spec) => spec.tests)
  if (tests.length !== count || tests.some((test) => test.projectName !== 'webkit-webgl'
    || test.expectedStatus !== 'passed' || test.status !== 'expected'
    || test.results.length !== 1 || test.results[0].status !== 'passed')) {
    throw new Error(`Expected ${String(count)} successful WebKit runs of ${title}`)
  }
  console.log(`${String(count)} successful WebKit runs: ${title}`)
}
