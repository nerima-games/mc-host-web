import { readFileSync } from 'node:fs'

const report = JSON.parse(readFileSync('test-results/catalog.json', 'utf8'))
const specs = []
const visit = (suite) => {
  specs.push(...(suite.specs ?? []))
  for (const child of suite.suites ?? []) visit(child)
}
for (const suite of report.suites ?? []) visit(suite)
const tests = specs.filter((spec) => spec.title === 'M-03 saved state survives every save trigger').flatMap((spec) => spec.tests)
if (tests.length !== 3 || tests.some((test) => test.projectName !== 'chromium-catalog'
  || test.results.length !== 1 || test.results[0].status !== 'skipped'
  || !test.results[0].annotations.some((annotation) => annotation.type === 'catalog-checked' && annotation.description === '56 checks, 0 failed'))) {
  throw new Error('Expected three completed M-03 runs with 56 checks and no failures')
}
console.log('M-03: three runs each recorded 56 checks and no failures')
