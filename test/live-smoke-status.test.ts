import { execFileSync } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { liveSmokeCheck } from '../scripts/status/live-smoke-check'

const root = path.resolve(import.meta.dirname, '..')
// A workflow expression, built so the literal does not look like an unfilled template string.
const expr = (inner: string): string => '$'.concat('{{ ', inner, ' }}')
const quoted = (name: string): string => '"$'.concat('{', name, '}"')
const at = '2026-01-01T00:00:00.000Z'

describe('live/smoke verdict', () => {
  it('passes only when the deploy and the smoke on the published site both succeeded', () => {
    expect(liveSmokeCheck('success', 'success', at)).toMatchObject({ id: 'live/smoke', group: 'live', verdict: 'pass' })
    expect(liveSmokeCheck('success', 'success', at)).not.toHaveProperty('reason')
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
    expect(check.reason).toMatch(/^[^\n]+。$/u)
  })

  it('leaves the check unmeasurable when the live smoke did not run after a good deploy', () => {
    const check = liveSmokeCheck('success', 'skipped', at)
    expect(check.verdict).toBe('unmeasurable')
    expect(check.reason).toMatch(/^[^\n]+。$/u)
  })

  it.each([
    ['success', ''],
    ['', 'success'],
    ['timed_out', 'success'],
    ['success', 'SUCCESS'],
  ])('rejects a job result it does not know (%j, %j)', (deploy, live) => {
    expect(() => liveSmokeCheck(deploy, live, at)).toThrow('Unknown job result')
  })
})

describe('deploy.yaml publishes live/smoke after the deploy', () => {
  const jobLines = async (name: string): Promise<ReadonlyArray<string>> => {
    const text = await readFile(path.join(root, '.github', 'workflows', 'deploy.yaml'), 'utf8')
    const start = text.search(new RegExp(`^  ${name}:$`, 'mu'))
    expect(start).toBeGreaterThanOrEqual(0)
    const rest = text.slice(start + 1)
    const next = rest.search(/^ {2}[a-z][a-z-]*:$/mu)
    return (next === -1 ? rest : rest.slice(0, next)).split('\n').map((line) => line.trim())
  }

  it('hands the published URL from the deploy job to the live job', async () => {
    expect(await jobLines('deploy')).toContain(`page_url: ${expr('steps.deployment.outputs.page_url')}`)
    const live = await jobLines('live')
    expect(live).toContain('needs: deploy')
    expect(live).toContain(`LIVE_PAGE_URL: ${expr('needs.deploy.outputs.page_url')}`)
  })

  it("runs the live smoke only after a successful deploy, and not for a rollback that skips smoke", async () => {
    expect(await jobLines('live')).toContain(`if: ${expr("needs.deploy.result == 'success' && !inputs.skip_smoke")}`)
  })

  it('lets a failing smoke fail the live job', async () => {
    const live = await jobLines('live')
    expect(live).toContain('run: pnpm exec playwright test --config playwright.live.config.ts')
  })

  it('fails the wait for the published version when it never arrives', async () => {
    const live = await jobLines('live')
    const error = live.findIndex((line) => line.startsWith("printf '::error::"))
    expect(error).toBeGreaterThanOrEqual(0)
    expect(live[error + 1]).toBe('exit 1')
    expect(live.filter((line) => line === 'exit 0')).toHaveLength(1)
  })

  it('publishes from main only, also when the deploy or the smoke failed, with the real job results', async () => {
    const status = await jobLines('status')
    expect(status).toContain('needs: [deploy, live]')
    expect(status).toContain(`if: ${expr("always() && github.ref == 'refs/heads/main' && needs.deploy.result != 'skipped'")}`)
    expect(status).toContain(`DEPLOY_RESULT: ${expr('needs.deploy.result')}`)
    expect(status).toContain(`LIVE_RESULT: ${expr('needs.live.result')}`)
    expect(status).toContain(`node scripts/status/live-smoke-check.ts status-checks.json ${quoted('DEPLOY_RESULT')} ${quoted('LIVE_RESULT')}`)
    expect(status).toContain('workflow: deploy')
    expect(status).toContain('tier: live')
  })

  it('does not let any job that gates the deploy depend on the new jobs', async () => {
    expect((await jobLines('deploy')).filter((line) => /^needs:.*\b(live|status)\b/u.test(line))).toEqual([])
  })
})

describe('playwright.live.config.ts', () => {
  const load = async () => {
    vi.resetModules()
    return (await import('../playwright.live.config')).default
  }

  it('reads only the published site: no server, no retry, one spec file', async () => {
    vi.stubEnv('LIVE_PAGE_URL', 'https://example.test/mc-host-web/')
    const config = await load()
    expect(config.webServer).toEqual([])
    expect(config.retries).toBe(0)
    expect(config.testDir).toBe('./scripts')
    expect(config.testMatch).toBe('pages-smoke.e2e.ts')
    expect(config.use?.baseURL).toBe('https://example.test')
    vi.unstubAllEnvs()
  })

  it('refuses to run without the published URL', async () => {
    vi.stubEnv('LIVE_PAGE_URL', '')
    await expect(load()).rejects.toThrow('LIVE_PAGE_URL is required')
    vi.unstubAllEnvs()
  })

  it('lists only the two smoke tests', () => {
    const listing = execFileSync('pnpm', ['exec', 'playwright', 'test', '--config', 'playwright.live.config.ts', '--list'], {
      cwd: root, encoding: 'utf8', env: { ...process.env, LIVE_PAGE_URL: 'https://example.test/mc-host-web/' },
    })
    expect(listing).toContain('Total: 2 tests in 1 file')
  })
})
