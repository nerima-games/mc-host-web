import { writeFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

type JobResult = 'success' | 'failure' | 'cancelled' | 'skipped'
type Verdict = 'pass' | 'fail' | 'missing'
export type LiveSmokeCheck = {
  id: 'live/smoke'; title: string; group: 'live'; owner: 'mc-host-web'; verdict: Verdict
  evidence: never[]; testRef: { file: string; line: number }; measuredAt: string; reason?: string
}

const RESULTS: ReadonlyArray<JobResult> = ['success', 'failure', 'cancelled', 'skipped']

const isJobResult = (value: string): value is JobResult => (RESULTS as ReadonlyArray<string>).includes(value)

/**
 * `live/smoke` passes only when the deploy job published the site and the
 * browser smoke then passed against the public URL. A failed or cancelled job
 * fails it, and a job that never ran leaves it unmeasured.
 */
export const liveSmokeCheck = (deploy: string, live: string, measuredAt: string): LiveSmokeCheck => {
  if (!isJobResult(deploy) || !isJobResult(live)) throw new Error(`Unknown job result: deploy=${deploy} live=${live}`)
  const verdict: Verdict = deploy === 'success' && live === 'success'
    ? 'pass'
    : deploy === 'failure' || deploy === 'cancelled' || live === 'failure' || live === 'cancelled'
      ? 'fail'
      : 'missing'
  return {
    id: 'live/smoke',
    title: 'The published site starts a world',
    group: 'live',
    owner: 'mc-host-web',
    verdict,
    evidence: [],
    testRef: { file: 'scripts/pages-smoke.e2e.ts', line: 3 },
    measuredAt,
    ...(verdict === 'pass' ? {} : { reason: `deploy job: ${deploy}; live smoke job: ${live}` }),
  }
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [output, deploy, live] = process.argv.slice(2)
  if (output === undefined || deploy === undefined || live === undefined) {
    throw new Error('Usage: live-smoke-check.ts <output> <deploy-result> <live-result>')
  }
  writeFileSync(output, JSON.stringify([liveSmokeCheck(deploy, live, new Date().toISOString())], null, 2))
}
