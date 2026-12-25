import { firefox, test, webkit, type Page } from '@playwright/test'
import { observeTeleport } from '../perf/observe'
import { offsetOf } from '../perf/scenarios'
import { E2E_PERF_DEBUG_BASE_URL } from '../playwright.config'
import { callQa } from './helpers/qa'
import { startGameSession } from './helpers/session'

test.use({ baseURL: E2E_PERF_DEBUG_BASE_URL })

const say = (label: string, value: unknown): void => { console.log(`CAUSE ${test.info().project.name} ${label} ${JSON.stringify(value)}`) }

/** Watches lock events and the answer to every request, without changing either. */
const watchLock = (): void => {
  const seen: string[] = []
  ;(window as unknown as { __lock: string[] }).__lock = seen
  for (const type of ['pointerlockchange', 'pointerlockerror']) document.addEventListener(type, () => { seen.push(type) }, true)
  const original = Element.prototype.requestPointerLock as (this: Element, ...rest: unknown[]) => unknown
  seen.push(`supported=${String(typeof original)}`)
  if (typeof original !== 'function') return
  Element.prototype.requestPointerLock = function (this: Element, ...rest: unknown[]): never {
    seen.push(`requested on ${this.tagName} active=${String(navigator.userActivation?.isActive)} focus=${String(document.hasFocus())} visible=${document.visibilityState}`)
    const answer = original.apply(this, rest)
    seen.push(`answer ${answer instanceof Promise ? 'promise' : String(answer)}`)
    if (answer instanceof Promise) answer.then(() => seen.push('resolved'), (error: unknown) => seen.push(`rejected ${String(error)}`))
    return answer as never
  }
}
const lockState = (page: Page) => page.evaluate(() => ({
  seen: (window as unknown as { __lock: string[] }).__lock,
  locked: document.pointerLockElement?.id ?? null,
  attribute: document.querySelector('#game-canvas')?.getAttribute('data-pointer-lock') ?? null,
}))

const plainPage = async (page: Page): Promise<unknown> => {
  await page.addInitScript(watchLock)
  await page.goto('/favicon.ico').catch(() => undefined)
  await page.goto('/')
  await page.evaluate(() => {
    document.body.innerHTML = '<div id="plain" style="position:fixed;inset:0;background:#fff;z-index:9999"></div>'
    document.querySelector('#plain')!.addEventListener('click', (event) => { void (event.currentTarget as Element).requestPointerLock() })
  })
  await page.mouse.click(300, 300)
  await page.waitForTimeout(5_000)
  return lockState(page)
}

test('pointer lock on a plain element and on the game', async ({ page, browserName }) => {
  test.setTimeout(6 * 60_000)
  say('plain headless-as-configured', await plainPage(page))
  const type = { firefox, webkit }[browserName as 'firefox' | 'webkit']
  if (type !== undefined) {
    const browser = await type.launch({ headless: false }).catch((error: unknown) => { say('headed launch', String(error).slice(0, 300)); return undefined })
    if (browser !== undefined) {
      say('plain headed', await plainPage(await browser.newPage({ baseURL: E2E_PERF_DEBUG_BASE_URL })))
      await browser.close()
    }
  }
})

test('pointer lock on the game canvas', async ({ page }) => {
  test.setTimeout(4 * 60_000)
  await page.addInitScript(watchLock)
  await startGameSession(page)
  await page.waitForFunction(() => document.body.dataset['mcComposeBoot'] === 'running', undefined, { timeout: 120_000 })
  await page.locator('#game-canvas').click()
  await page.waitForTimeout(15_000)
  say('game', await lockState(page))
})

const frames = (page: Page) => page.evaluate(() => ({ at: Math.round(performance.now()), frames: Number(document.body.dataset['frames']), fps: document.querySelector('#fps-value')?.textContent }))
const columns = async (page: Page): Promise<Record<string, number>> => {
  const { columns: found } = await callQa<{ columns: Record<string, string> }>(page, 'perf.columns')
  const counts: Record<string, number> = {}
  for (const state of Object.values(found)) counts[state] = (counts[state] ?? 0) + 1
  return counts
}

test('frames and columns while standing, turning and after a move north', async ({ page }) => {
  test.setTimeout(8 * 60_000)
  await startGameSession(page)
  await page.waitForFunction(() => document.body.dataset['mcComposeBoot'] === 'running', undefined, { timeout: 120_000 })
  say('renderer', await page.evaluate(() => {
    const gl = document.createElement('canvas').getContext('webgl2')
    return gl === null ? null : String(gl.getParameter(gl.getExtension('WEBGL_debug_renderer_info')?.UNMASKED_RENDERER_WEBGL ?? gl.RENDERER))
  }))
  await page.locator('#game-canvas').click()
  const watch = async (label: string, seconds: number): Promise<void> => {
    const until = Date.now() + seconds * 1_000
    let turn = 0
    let next = 0
    while (Date.now() < until) {
      turn += 1
      await page.mouse.move(640 + (turn % 40) * 20, 360 + [0, -300, 300][Math.floor(turn / 40) % 3]!)
      await page.waitForTimeout(25)
      if (Date.now() >= next) {
        next = Date.now() + 10_000
        say(label, { ...await frames(page), turn, columns: await columns(page) })
      }
    }
  }
  await watch('start', 60)
  say('teleport', await observeTeleport(page, offsetOf('north', 200)))
  await watch('north', 200)
})
