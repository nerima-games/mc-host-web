import { test } from '@playwright/test'
import { startGameSession } from './helpers/session'
import { travel } from './helpers/world'

type Paced = { channel: boolean; readonly frames: Array<number> }

const PLACES = [[400, 400], [800, 0], [0, 800], [-400, -400]] as const

for (const mode of ['timer', 'channel'] as const) {
  test(`G22PACE frames while saving with the ${mode}`, async ({ page }) => {
    test.setTimeout(6 * 60_000)
    await page.addInitScript(() => {
      const paced: Paced = { channel: false, frames: [] }
      Reflect.set(window, '__paced', paced)
      const tick = (): void => { paced.frames.push(performance.now()); window.requestAnimationFrame(tick) }
      window.requestAnimationFrame(tick)
      const timeout = window.setTimeout
      const queue: Array<() => void> = []
      const channel = new MessageChannel()
      channel.port1.onmessage = () => { queue.shift()?.() }
      window.setTimeout = ((handler: TimerHandler, delay?: number, ...rest: unknown[]) => {
        if (!paced.channel || delay !== 0 || typeof handler !== 'function') return Reflect.apply(timeout, window, [handler, delay, ...rest]) as number
        queue.push(() => { Reflect.apply(handler, window, rest) })
        channel.port2.postMessage(null)
        return 0
      }) as typeof window.setTimeout
    })
    await startGameSession(page)
    await page.waitForFunction(() => document.body.dataset['mcComposeBoot'] === 'running', undefined, { timeout: 120_000 })

    const save = (label: string) => page.evaluate(async ({ chosen, name }) => {
      const paced = Reflect.get(window, '__paced') as Paced
      const qa = Reflect.get(window, '__NERIMA_GAMES_QA__') as { dispatch: (namespace: string, operation: string, value: unknown) => Promise<{ _tag: string }> }
      const paceOf = (from: number, to: number) => {
        const before = paced.frames.filter((at) => at < from).at(-1) ?? from
        const after = paced.frames.find((at) => at > to) ?? to
        const at = [before, ...paced.frames.filter((time) => time >= from && time <= to), after]
        const gaps = at.slice(1).map((time, index) => time - at[index]!).sort((one, other) => other - one)
        return { ms: Math.round(to - from), frames: gaps.length, largest: gaps.slice(0, 5).map(Math.round), middle: Math.round(gaps[Math.floor(gaps.length / 2)] ?? 0), over100: gaps.filter((gap) => gap > 100).length }
      }
      const from = performance.now()
      paced.channel = chosen === 'channel'
      const outcome = (await qa.dispatch('persistence', 'flush', null))._tag
      paced.channel = false
      const to = performance.now()
      await new Promise((resolve) => { window.setTimeout(resolve, 500) })
      const saving = paceOf(from, to)
      const calmFrom = performance.now()
      await new Promise((resolve) => { window.setTimeout(resolve, 3_000) })
      return { name, outcome, quality: document.querySelector('#game-canvas')?.getAttribute('data-render-quality') ?? null, saving, calm: paceOf(calmFrom, performance.now()) }
    }, { chosen: mode, name: label })

    const measured = [await save('first')]
    await page.waitForTimeout(10_000)
    for (const [x, z] of PLACES) {
      await travel(page, { x, z })
      await page.waitForTimeout(3_000)
      measured.push(await save(`${String(x)},${String(z)}`))
    }
    for (const line of measured) console.log(`CAUSE ${test.info().project.name} pace ${mode} ${JSON.stringify(line)}`)
  })
}
