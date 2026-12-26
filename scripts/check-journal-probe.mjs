import { readFileSync } from 'node:fs'

const [path, browser, title, expectedText] = process.argv.slice(2)
const expected = Number(expectedText)
const report = JSON.parse(readFileSync(path, 'utf8'))
const specs = []
const visit = (suite) => {
  specs.push(...(suite.specs ?? []))
  for (const child of suite.suites ?? []) visit(child)
}
for (const suite of report.suites ?? []) visit(suite)
const tests = specs.filter((spec) => spec.title === title).flatMap((spec) => spec.tests)
if (tests.length !== expected || tests.some((test) => test.projectName !== `${browser}-webgl`
  || test.expectedStatus !== 'passed' || test.status !== 'expected'
  || test.results.length !== 1 || test.results[0].status !== 'passed')) {
  throw new Error(`${browser}: expected ${String(expected)} successful executions of ${title}, got ${String(tests.length)}`)
}
console.log(`${browser}: ${String(tests.length)} successful executions of ${title}`)
