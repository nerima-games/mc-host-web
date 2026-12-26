import { readFileSync } from 'node:fs'

const report = JSON.parse(readFileSync(process.argv[2], 'utf8'))
const specs = []
const visit = (suite) => {
  specs.push(...(suite.specs ?? []))
  for (const child of suite.suites ?? []) visit(child)
}
for (const suite of report.suites ?? []) visit(suite)
const title = 'keeps the creation URL until the first save of a new world succeeds'
const tests = specs.filter((spec) => spec.title === title).flatMap((spec) => spec.tests)
if (tests.length !== 1 || tests[0].projectName !== 'chromium-webgl'
  || tests[0].expectedStatus !== 'passed' || tests[0].status !== 'unexpected'
  || tests[0].results.length !== 1 || tests[0].results[0].status !== 'failed') {
  throw new Error('Expected exactly one failed execution of the journal recovery test')
}
const error = (tests[0].results[0].error?.message ?? '').replace(/\u001b\[[0-9;]*m/g, '')
if (!error.includes('expect(page).toHaveURL(expected) failed')
  || !/Expected(?: string)?:[^\n]*loadError=session-storage-failure/.test(error)) {
  throw new Error(`Unexpected mutation failure: ${error}`)
}
console.log('Removing adoption made the storage failure URL assertion fail')
