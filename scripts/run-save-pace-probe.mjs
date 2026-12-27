import { readFileSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { resolve } from 'node:path'

const runner = Number(process.env.SAVE_PROBE_RUNNER)
if (!Number.isInteger(runner) || runner < 0 || runner > 2) throw new Error('Expected runner 0, 1, or 2')
const arms = [
  { name: 'A0', directory: 'baseline', mode: 'plain', observed: false, control: true },
  { name: 'A1', directory: 'baseline', mode: 'plain', observed: false },
  { name: 'A2', directory: 'baseline', mode: 'plain', observed: false },
  { name: 'Ao', directory: 'baseline', mode: 'plain', observed: true },
  { name: 'B0', directory: 'candidate', mode: 'plain', observed: false, control: true },
  { name: 'B', directory: 'candidate', mode: 'plain', observed: false },
  { name: 'Bo', directory: 'candidate', mode: 'plain', observed: true },
  { name: 'C0', directory: 'candidate', mode: 'channel', observed: false, control: true },
  { name: 'C', directory: 'candidate', mode: 'channel', observed: false },
  { name: 'Co', directory: 'candidate', mode: 'channel', observed: true },
  { name: 'D', directory: 'baseline', mode: 'hold', observed: false },
  { name: 'Do', directory: 'baseline', mode: 'hold', observed: true },
  { name: 'E', directory: 'candidate', mode: 'hold', observed: false },
  { name: 'Eo', directory: 'candidate', mode: 'hold', observed: true },
]
const paths = ['apps/web/browser-preview.ts', 'apps/web/session-save-coordinator.ts']
writeFileSync(resolve('candidate', 'probe-verdict.txt'), 'INCONCLUSIVE: raw observations only; compare A/A and instrumentation overhead before applying the unchanged acceptance criteria.\n')
const smoke = process.env.SAVE_PROBE_SMOKE === '1'
const selected = smoke ? arms.filter((arm) => arm.name === 'B' || arm.name === 'Bo') : arms
for (let round = 0; round < (smoke ? 1 : 5); round += 1) {
  const offset = (runner * 3 + round * 2) % selected.length
  const ordered = [...selected.slice(offset), ...selected.slice(0, offset)]
  if ((runner + round) % 2 === 1) ordered.reverse()
  for (const arm of ordered) {
    const cwd = resolve(arm.directory)
    const original = paths.map((path) => [path, readFileSync(resolve(cwd, path))])
    try {
      if (arm.observed) {
        const prepare = spawnSync('node', ['scripts/install-save-observation.mjs'], { cwd, stdio: 'inherit', timeout: 30_000 })
        if (prepare.status !== 0 || prepare.error !== undefined) throw new Error(`Observation installation failed: ${arm.name}`)
      }
      const result = spawnSync('pnpm', [
        'exec', 'playwright', 'test', '--config', 'playwright.matrix.config.ts', '--project=webkit-webgl',
        '--retries=0', '--workers=1', 'e2e/g22-observed-pace.e2e.ts',
      ], {
        cwd,
        stdio: 'inherit',
        timeout: 720_000,
        env: { ...process.env, SAVE_PROBE_MODE: arm.mode, SAVE_PROBE_OBSERVED: arm.observed ? '1' : '0', SAVE_PROBE_CONTROL: arm.control ? '1' : '0', SAVE_PROBE_ARM: arm.name, SAVE_PROBE_ROUND: String(round), SAVE_PROBE_RUNNER: String(runner) },
      })
      if (result.status !== 0 || result.error !== undefined) throw new Error(`Probe failed: ${arm.name} round ${String(round)} status ${String(result.status)} ${String(result.error)}`)
    } finally {
      for (const [path, content] of original) writeFileSync(resolve(cwd, path), content)
    }
  }
}
