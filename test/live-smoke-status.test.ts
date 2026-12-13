import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { liveSmokeCheck } from '../scripts/status/live-smoke-check'

const root = path.resolve(import.meta.dirname, '..')
const at = '2026-01-01T00:00:00.000Z'

describe('live/smoke verdict', () => {
  it('passes only when the deploy and the smoke on the published site both succeeded', () => {
    expect(liveSmokeCheck('success', 'success', at)).toMatchObject({ id: 'live/smoke', group: 'live', verdict: 'pass' })
  })

  it.each([
    ['failure', 'skipped'],
    ['cancelled', 'skipped'],
    ['failure', 'success'],
    ['success', 'failure'],
    ['success', 'cancelled'],
  ])('fails when the deploy is %s and the live smoke is %s', (deploy, live) => {
    const check = liveSmokeCheck(deploy, live, at)
    expect(check.verdict).toBe('fail')
    expect(check).toHaveProperty('reason')
  })

  it('leaves the check unmeasured when the live smoke did not run after a good deploy', () => {
    expect(liveSmokeCheck('success', 'skipped', at).verdict).toBe('missing')
  })

  it('rejects a job result it does not know', () => {
    expect(() => liveSmokeCheck('success', '', at)).toThrow('Unknown job result')
  })
})

describe('deploy.yaml publishes live/smoke after the deploy', () => {
  const jobBlock = async (name: string): Promise<string> => {
    const text = await readFile(path.join(root, '.github', 'workflows', 'deploy.yaml'), 'utf8')
    const start = text.search(new RegExp(`^  ${name}:$`, 'mu'))
    expect(start).toBeGreaterThanOrEqual(0)
    const rest = text.slice(start + 1)
    const next = rest.search(/^ {2}[a-z][a-z-]*:$/mu)
    return next === -1 ? rest : rest.slice(0, next)
  }

  it('runs the smoke against the published URL only after a successful deploy', async () => {
    const live = await jobBlock('live')
    expect(live).toMatch(/^ {4}needs: deploy$/mu)
    expect(live).toContain("needs.deploy.result == 'success'")
    expect(live).toMatch(/LIVE_PAGE_URL: \$\{\{ needs\.deploy\.outputs\.page_url \}\}/u)
    expect(live).toContain('--config playwright.live.config.ts')
  })

  it('publishes from main only, and also when the deploy or the smoke failed', async () => {
    const status = await jobBlock('status')
    expect(status).toMatch(/^ {4}needs: \[deploy, live\]$/mu)
    expect(status).toMatch(/^ {4}if: .*always\(\)/mu)
    expect(status).toContain("github.ref == 'refs/heads/main'")
    expect(status).toMatch(/DEPLOY_RESULT: \$\{\{ needs\.deploy\.result \}\}/u)
    expect(status).toMatch(/LIVE_RESULT: \$\{\{ needs\.live\.result \}\}/u)
    expect(status).toMatch(/workflow: deploy$/mu)
    expect(status).toMatch(/tier: live$/mu)
  })

  it('does not let any job that gates the deploy depend on the new jobs', async () => {
    const deploy = await jobBlock('deploy')
    expect(deploy).not.toMatch(/needs:.*\b(live|status)\b/u)
  })
})
