import { execFileSync } from 'node:child_process'
import { loadavg } from 'node:os'

import { MAX_LOAD_1M } from './harness'

// Playwright-driven browsers run from the ms-playwright cache or over a debugging pipe;
// desktop apps with their own Chromium (Electron, Chrome) do not. This check runs before
// the perf run's own browser exists, so any match belongs to another run.
// The interactive Playwright MCP browser (`ms-playwright-mcp` profile) stays open and idle between
// tool calls; it is not a run, so it is excluded.
const BROWSER_PATTERN = /(ms-playwright|--remote-debugging-pipe)/
const IDLE_MCP_BROWSER = /ms-playwright-mcp/

const globalSetup = (): void => {
  if (process.env['PERF_ALLOW_BUSY'] === '1') return
  const load1 = loadavg()[0] ?? Number.POSITIVE_INFINITY
  if (load1 > MAX_LOAD_1M) {
    throw new Error(`refusing to measure: 1-minute load ${load1.toFixed(1)} > ${String(MAX_LOAD_1M)}`)
  }
  const processes = execFileSync('/bin/ps', ['-axo', 'pid=,command='], { encoding: 'utf8' }).split('\n')
  const others = processes.filter((line) => BROWSER_PATTERN.test(line) && !IDLE_MCP_BROWSER.test(line))
  if (others.length > 0) {
    throw new Error(`refusing to measure: ${String(others.length)} other browser process(es) running, e.g. ${others[0]?.trim().slice(0, 120) ?? ''}`)
  }
}

export default globalSetup
