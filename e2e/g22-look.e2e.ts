import { test, type Page } from '@playwright/test'
import { callQa } from './helpers/qa'
import { startGameSession } from './helpers/session'

const say = (label: string, value: unknown): void => {
  console.log(`CAUSE ${test.info().project.name} ${label} ${JSON.stringify(value)}`)
}
const running = (page: Page) => page.waitForFunction(() => document.body.dataset['mcComposeBoot'] === 'running', undefined, { timeout: 120_000 })

test('G22PROBE-gpu timer extension', async ({ page }) => {
  await page.goto('about:blank')
  say('gpu', await page.evaluate(() => {
    const gl = document.createElement('canvas').getContext('webgl2')
    if (gl === null) return 'no webgl2'
    const names = gl.getSupportedExtensions() ?? []
    const info = gl.getExtension('WEBGL_debug_renderer_info')
    return {
      agent: navigator.userAgent,
      webgl2IsNull: gl.getExtension('EXT_disjoint_timer_query_webgl2') === null,
      webgl1NameIsNull: gl.getExtension('EXT_disjoint_timer_query') === null,
      listed: names.filter((name) => name.includes('timer')),
      count: names.length,
      renderer: info === null ? gl.getParameter(gl.RENDERER) : gl.getParameter(info.UNMASKED_RENDERER_WEBGL),
      memory: 'memory' in performance,
    }
  }))
})

test('G22PROBE-fps quality and frame rate over a minute', async ({ page }) => {
  test.setTimeout(4 * 60_000)
  await startGameSession(page, `performance-${crypto.randomUUID()}`)
  await running(page)
  const started = Date.now()
  const samples: Array<{ at: number; frames: number; fps: string | null; quality: string | null }> = []
  while (Date.now() - started < 60_000) {
    samples.push(await page.evaluate(() => ({
      at: Math.round(performance.now()),
      frames: Number(document.body.dataset['frames']),
      fps: document.querySelector('#fps-value')?.textContent ?? null,
      quality: document.querySelector('#game-canvas')?.getAttribute('data-render-quality') ?? null,
    })))
    await page.waitForTimeout(500)
  }
  const first = samples[0]!
  const changes = samples.filter((sample, index) => index === 0 || sample.quality !== samples[index - 1]!.quality)
    .map(({ at, frames, quality }) => ({ afterMs: at - first.at, frames: frames - first.frames, quality }))
  const rate = (from: number, to: number) => {
    const part = samples.filter(({ at }) => at - first.at >= from && at - first.at < to)
    const [a, b] = [part[0], part.at(-1)]
    return a === undefined || b === undefined || a === b ? null : Number(((b.frames - a.frames) / ((b.at - a.at) / 1_000)).toFixed(2))
  }
  say('quality', changes)
  say('fps by 10 s', [0, 1, 2, 3, 4, 5].map((part) => rate(part * 10_000, (part + 1) * 10_000)))
  say('shown', samples.filter((_, index) => index % 10 === 0).map(({ fps }) => fps))
})

const boxes = (page: Page) => page.evaluate(() => {
  const texts: Record<string, string> = {
    'projectile-hud': 'Arrows 1',
    'swimming-hud': '8 / 10',
    'status-effects-hud': 'speed: 4s | regeneration: 1s',
    'multiplayer-status': 'Connected to multiplayer server (overworld)',
    'fps-counter': 'FPS: 60',
  }
  for (const [id, text] of Object.entries(texts)) {
    const element = document.getElementById(id)!
    element.textContent = text
    element.hidden = false
  }
  const describe = (name: string, element: Element | null) => {
    if (element === null) return [name, null]
    const { left, top, right, bottom } = element.getBoundingClientRect()
    const style = getComputedStyle(element)
    return [name, [left, top, right, bottom].map((value) => Number(value.toFixed(3))), style.fontSize, style.lineHeight, style.position, style.bottom]
  }
  return [
    ...Object.keys(texts).map((id) => describe(id, document.getElementById(id))),
    describe('hud-stack parent', document.getElementById('swimming-hud')!.parentElement),
    describe('time-cue', document.querySelector('[data-mx-ui="time-cue"]')),
    describe('show-controls', document.querySelector('[data-session-action="show-controls"]')),
    describe('onboarding', document.querySelector('#session-onboarding')),
    describe('hotbar', document.querySelector('[data-mx-ui="hotbar"]')),
  ]
})

for (const hasTouch of [false, true]) {
  test.describe(`touch ${String(hasTouch)}`, () => {
    test.use({ hasTouch })
    test('G22PROBE-hud positions', async ({ page }) => {
      test.setTimeout(3 * 60_000)
      await startGameSession(page)
      await running(page)
      await page.locator('[data-mx-ui="heart-row"] [data-mx-ui="icon"]').first().waitFor()
      for (const [width, height] of [[736, 414], [667, 375], [320, 568]] as const) {
        await page.setViewportSize({ width, height })
        for (const row of await boxes(page)) say(`hud touch=${String(hasTouch)} ${String(width)}x${String(height)}`, row)
      }
    })
  })
}

test('G22PROBE-drag events of an inventory drag', async ({ page }) => {
  test.setTimeout(4 * 60_000)
  await startGameSession(page)
  await running(page)
  await callQa(page, 'gameplay.seedCreativeBreakEncounter')
  const inventory = page.locator('#inventory-root')
  const source = inventory.locator('[data-region="hotbar"] [data-slot-index="0"]')
  const destination = inventory.locator('[data-region="main"] [data-slot-index="0"]')
  await page.keyboard.press('KeyE')
  await source.waitFor()
  await page.evaluate(() => {
    const log: Array<unknown> = []
    Reflect.set(window, '__drag', log)
    const start = performance.now()
    let sourceNode: Element | null = null
    for (const type of ['pointerdown', 'mousedown', 'mousemove', 'dragstart', 'dragenter', 'dragover', 'drop', 'dragend', 'pointercancel', 'mouseup', 'click']) {
      document.addEventListener(type, (event) => {
        const slot = event.target instanceof Element ? event.target.closest('[data-slot-index]') : null
        if (type === 'dragstart') sourceNode = event.target as Element
        log.push([Math.round(performance.now() - start), type, slot?.closest('[data-region]')?.getAttribute('data-region') ?? null, slot?.getAttribute('data-slot-index') ?? null,
          event.defaultPrevented, sourceNode === null ? null : sourceNode.isConnected])
      })
    }
  })
  const label = async (when: string) => { say(when, [await source.getAttribute('aria-label'), await destination.getAttribute('aria-label'), await page.locator('body').getAttribute('data-frames')]) }
  const events = async (when: string) => {
    say(when, await page.evaluate(() => (Reflect.get(window, '__drag') as Array<unknown>).splice(0)))
  }
  await label('drag before')
  await source.dragTo(destination)
  await page.waitForTimeout(6_000)
  await events('drag dragTo events')
  await label('drag after dragTo')
  await source.hover()
  await page.mouse.down()
  const target = (await destination.boundingBox())!
  for (let step = 1; step <= 6; step += 1) {
    await page.mouse.move(target.x + target.width / 2 + step % 2, target.y + target.height / 2)
    await page.waitForTimeout(700)
  }
  await page.mouse.up()
  await page.waitForTimeout(6_000)
  await events('drag slow events')
  await label('drag after slow')
})

test('G22PROBE-flush time, frames and yields of a save', async ({ page }) => {
  test.setTimeout(6 * 60_000)
  await page.addInitScript(() => {
    const original = window.setTimeout
    const counts = { zeroTimers: 0, waitedMs: 0 }
    Reflect.set(window, '__timers', counts)
    window.setTimeout = ((handler: TimerHandler, delay?: number, ...rest: unknown[]) => {
      if (delay !== 0 || typeof handler !== 'function') return original(handler, delay, ...rest)
      const asked = performance.now()
      return original(() => {
        counts.zeroTimers += 1
        counts.waitedMs += performance.now() - asked
        Reflect.apply(handler, window, rest)
      }, 0)
    }) as typeof window.setTimeout
  })
  await startGameSession(page)
  await running(page)
  const measure = async (when: string) => {
    const read = () => page.evaluate(() => ({
      at: performance.now(),
      frames: Number(document.body.dataset['frames']),
      quality: document.querySelector('#game-canvas')?.getAttribute('data-render-quality') ?? null,
      ...(Reflect.get(window, '__timers') as { zeroTimers: number; waitedMs: number }),
    }))
    const before = await read()
    await callQa(page, 'persistence.flush')
    const after = await read()
    say(`flush ${when}`, {
      ms: Math.round(after.at - before.at),
      frames: after.frames - before.frames,
      zeroTimers: after.zeroTimers - before.zeroTimers,
      waitedMs: Math.round(after.waitedMs - before.waitedMs),
      quality: [before.quality, after.quality],
    })
  }
  await measure('at the start')
  await page.waitForTimeout(30_000)
  await measure('after 30 s')
})

for (const seed of ['gameplay.seedCreativeBreakEncounter', 'gameplay.seedCraftingLog'] as const) {
  for (const [region, index] of [['main', 0], ['main', 1], ['main', 18], ['crafting-grid', 0]] as const) {
    for (const tooltip of ['shown', 'removed'] as const) {
      test(`G22PROBE-origin ${seed} to ${region} ${index} tooltip ${tooltip}`, async ({ page }) => {
        test.setTimeout(3 * 60_000)
        await startGameSession(page)
        await running(page)
        await callQa(page, seed)
        const inventory = page.locator('#inventory-root')
        const source = inventory.locator('[data-region="hotbar"] [data-slot-index="0"]')
        const destination = inventory.locator(`[data-region="${region}"] [data-slot-index="${index}"]`)
        await page.keyboard.press('KeyE')
        await source.waitFor()
        if (tooltip === 'removed') await page.addStyleTag({ content: '[data-mx-ui="slot-tooltip"] { display: none !important; }' })
        await page.evaluate(() => {
          const log: Array<unknown> = []
          Reflect.set(window, '__origin', log)
          let origin = { x: 0, y: 0 }
          let grabbed: Element | null = null
          const describe = (element: Element | null) => element === null ? null
            : [element.tagName, element.getAttribute('data-mx-ui'), element.closest('[data-region]')?.getAttribute('data-region') ?? null, grabbed?.contains(element) ?? null]
          const rect = () => { const box = grabbed?.getBoundingClientRect(); return box === undefined ? null : [box.x, box.y, box.width, box.height].map(Math.round) }
          for (const type of ['mousedown', 'mousemove', 'dragstart', 'dragover', 'drop', 'dragend', 'mouseup']) {
            window.addEventListener(type, (event) => {
              const mouse = event as MouseEvent
              if (type === 'mousedown') {
                origin = { x: mouse.clientX, y: mouse.clientY }
                grabbed = (event.target as Element).closest('[data-slot-index]')
              }
              if (grabbed === null) return
              log.push([type, [mouse.clientX, mouse.clientY], describe(event.target as Element), describe(document.elementFromPoint(origin.x, origin.y)), rect(),
                type === 'dragstart' ? { data: [...((event as DragEvent).dataTransfer?.types ?? [])], effect: (event as DragEvent).dataTransfer?.effectAllowed } : null])
            })
          }
        })
        await source.dragTo(destination)
        await page.waitForTimeout(3_000)
        say(`origin ${seed.split('.')[1]} ${region}-${index} tooltip-${tooltip}`, {
          source: await source.getAttribute('aria-label'),
          destination: await destination.getAttribute('aria-label'),
          events: await page.evaluate(() => Reflect.get(window, '__origin') as unknown),
        })
      })
    }
  }
}
