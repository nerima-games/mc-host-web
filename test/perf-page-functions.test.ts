import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { describe, expect, it } from 'vitest'

const execute = promisify(execFile)

describe('functions sent into the page', () => {
  it('carry no helper that only exists in Node when loaded with tsx', async () => {
    const { stdout } = await execute('node_modules/.bin/tsx', ['test/fixtures/perf-page-functions.ts'])
    const { injected, reached } = JSON.parse(stdout) as { injected: Array<string>; reached: Array<string> }
    expect(reached).toEqual(expect.arrayContaining(['startWindowRecording', 'startFrameCounter', 'readStoredRecords', 'holdAutosave', 'waitForIdleSave']))
    expect(injected).toEqual([])
  })
})
