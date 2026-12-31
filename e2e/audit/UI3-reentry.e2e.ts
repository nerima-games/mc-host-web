import { expect } from '@playwright/test'
import { E2E_DEBUG_BASE_URL } from '../../playwright.config'
import { test } from '../catalog/cases/measured'
import { autoStartSessions } from '../helpers/session'
import { createWorldFromTitle, openWorldList, playWorld, worldRow } from '../helpers/title'

test('keeps saved inventory separate across worlds in one document', async ({ page }) => {
  await page.addInitScript(() => { Reflect.set(window, '__isolationDocument', crypto.randomUUID()) })
  await autoStartSessions(page)
  await page.goto('/?session=isolation-first&create=1&name=isolation-first&mode=survival')
  const documentId = await page.evaluate(() => Reflect.get(window, '__isolationDocument'))
  await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')
  const seed = () => page.evaluate(async () => {
    const qa = Reflect.get(window, '__NERIMA_GAMES_QA__') as { dispatch: (namespace: string, operation: string, input: null) => Promise<{ _tag: string }> }
    return qa.dispatch('gameplay', 'seedCraftingLog', null)
  })
  const inventory = () => page.evaluate(async () => {
    const qa = Reflect.get(window, '__NERIMA_GAMES_QA__') as { dispatch: (namespace: string, operation: string, input: null) => Promise<{ _tag: string; value: { inventory: { slots: Array<{ item: string } | null> } } }> }
    const result = await qa.dispatch('gameplay', 'snapshot', null)
    if (result._tag !== 'Success') throw new Error('gameplay snapshot failed')
    return result.value.inventory.slots
  })
  expect((await seed())._tag).toBe('Success')
  expect((await inventory()).some((slot) => slot?.item === 'oak_log')).toBe(true)
  await page.keyboard.press('Escape')
  await page.getByTestId('save-quit-button').click()
  await expect(page.getByTestId('title-screen')).toBeVisible()
  await createWorldFromTitle(page, { name: 'isolation-second' })
  await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')
  expect(await page.evaluate(() => Reflect.get(window, '__isolationDocument'))).toBe(documentId)
  expect((await inventory()).some((slot) => slot?.item === 'oak_log')).toBe(false)
  await page.keyboard.press('Escape')
  await page.getByTestId('save-quit-button').click()
  await expect(page.getByTestId('title-screen')).toBeVisible()
  await openWorldList(page)
  await playWorld(worldRow(page, 'isolation-first'))
  await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')
  expect(await page.evaluate(() => Reflect.get(window, '__isolationDocument'))).toBe(documentId)
  expect((await inventory()).some((slot) => slot?.item === 'oak_log')).toBe(true)
})

test('cancels a held boot and starts another world after cleanup', async ({ page }) => {
  await page.addInitScript(() => {
    Reflect.set(globalThis, '__SCREENS_LOADING_HOLD__', 'generation-0.25')
    Reflect.set(globalThis, '__reentryDocument', crypto.randomUUID())
    const contexts = new Set<WebGLRenderingContext | WebGL2RenderingContext>()
    const original = HTMLCanvasElement.prototype.getContext
    HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, ...args: unknown[]) {
      const result: unknown = Reflect.apply(original, this, args)
      if (result instanceof WebGLRenderingContext || result instanceof WebGL2RenderingContext) contexts.add(result)
      return result
    } as typeof HTMLCanvasElement.prototype.getContext
    Reflect.set(window, '__bootGraphics', () => [...contexts].filter((context) => !context.isContextLost()).length)
  })
  await page.goto(`${E2E_DEBUG_BASE_URL}/?session=cancel-boot&create=1&name=cancel-boot&mode=survival`)
  const documentId = await page.evaluate(() => Reflect.get(window, '__reentryDocument'))
  await expect.poll(() => page.evaluate(async () => {
    const qa = Reflect.get(window, '__NERIMA_GAMES_QA__') as { dispatch: (namespace: string, operation: string, input: string) => Promise<unknown> } | undefined
    return qa?.dispatch('screens.debug', 'holdLoading', 'status')
  })).toEqual({ _tag: 'Success', value: 'generation-0.25' })
  expect(await page.evaluate(() => Reflect.get(window, '__bootGraphics')() as number)).toBeGreaterThan(0)
  await page.getByTestId('btn-S04-cancel').click()
  await expect(page.getByTestId('title-screen')).toBeVisible()
  await expect.poll(() => page.evaluate(() => Reflect.get(window, '__bootGraphics')() as number)).toBe(0)
  expect(await page.evaluate(() => Reflect.get(window, '__reentryDocument'))).toBe(documentId)
  await page.evaluate(() => { Reflect.deleteProperty(globalThis, '__SCREENS_LOADING_HOLD__') })
  await createWorldFromTitle(page, { name: 'after-cancel' })
  await expect(page.getByTestId('btn-S04-start')).toBeVisible()
  await page.getByTestId('btn-S04-start').click()
  await expect(page.locator('#loading-root [data-mx-ui="S04"]')).toBeHidden()
})

test('returns to the title and re-enters five times in one document', { tag: '@audit:UI3/loading-screen' }, async ({ page }) => {
  await page.addInitScript(() => {
    const graphics = new Set<WebGLRenderingContext | WebGL2RenderingContext>()
    const audio = new Set<AudioContext>()
    const retired: Array<{ graphics: Array<WebGLRenderingContext | WebGL2RenderingContext>; audio: AudioContext[] }> = []
    let clicks = 0
    let pointerRequests = 0
    Element.prototype.requestPointerLock = () => {
      pointerRequests += 1
      queueMicrotask(() => document.dispatchEvent(new Event('pointerlockerror')))
      return Promise.reject(new DOMException('refused by the test', 'WrongDocumentError'))
    }
    const originalContext = HTMLCanvasElement.prototype.getContext
    HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, ...args: unknown[]) {
      const context: unknown = Reflect.apply(originalContext, this, args)
      if (context instanceof WebGLRenderingContext || context instanceof WebGL2RenderingContext) graphics.add(context)
      return context
    } as typeof HTMLCanvasElement.prototype.getContext
    const Audio = window.AudioContext
    window.AudioContext = new Proxy(Audio, {
      construct: (target, args, newTarget) => {
        const context = Reflect.construct(target, args, newTarget) as AudioContext
        audio.add(context)
        return context
      },
    })
    const add = EventTarget.prototype.addEventListener
    const remove = EventTarget.prototype.removeEventListener
    const registrations = new Map<string, Set<EventListenerOrEventListenerObject>>()
    const qaHandles = new Set<{ dispatch: (namespace: string, operation: string, input: null) => Promise<{ _tag: string }> }>()
    const defineProperty = Object.defineProperty
    Object.defineProperty = function (target, key, descriptor) {
      if (target === window && key === '__NERIMA_GAMES_QA__' && descriptor.value !== undefined) qaHandles.add(descriptor.value)
      return defineProperty(target, key, descriptor)
    }
    const registrationKey = (target: EventTarget, type: string, options?: boolean | EventListenerOptions): string | undefined => {
      if (!(target instanceof HTMLElement) || (target.id !== 'inventory-root' && target.id !== 'trade-root')) return undefined
      const capture = typeof options === 'boolean' ? options : options?.capture === true
      return `${target.id}:${type}:${String(capture)}`
    }
    const wrapped = new WeakMap<EventTarget, Map<EventListenerOrEventListenerObject, Map<boolean, EventListener>>>()
    EventTarget.prototype.addEventListener = function (type, listener, options) {
      const key = registrationKey(this, type, options)
      if (key !== undefined && listener !== null) {
        const listeners = registrations.get(key) ?? new Set<EventListenerOrEventListenerObject>()
        listeners.add(listener)
        registrations.set(key, listeners)
      }
      if (this instanceof HTMLCanvasElement && this.id === 'game-canvas' && type === 'click' && listener !== null) {
        const capture = typeof options === 'boolean' ? options : options?.capture === true
        const byListener = wrapped.get(this) ?? new Map<EventListenerOrEventListenerObject, Map<boolean, EventListener>>()
        const byCapture = byListener.get(listener) ?? new Map<boolean, EventListener>()
        let handler = byCapture.get(capture)
        if (handler === undefined) {
          handler = (event) => {
            clicks += 1
            if (typeof listener === 'function') listener.call(this, event)
            else listener.handleEvent(event)
          }
          byCapture.set(capture, handler)
          byListener.set(listener, byCapture)
          wrapped.set(this, byListener)
        }
        return add.call(this, type, handler, options)
      }
      return add.call(this, type, listener, options)
    }
    EventTarget.prototype.removeEventListener = function (type, listener, options) {
      const key = registrationKey(this, type, options)
      if (key !== undefined && listener !== null) registrations.get(key)?.delete(listener)
      if (!(this instanceof HTMLCanvasElement) || this.id !== 'game-canvas' || type !== 'click') {
        return remove.call(this, type, listener, options)
      }
      const capture = typeof options === 'boolean' ? options : options?.capture === true
      const byCapture = listener === null ? undefined : wrapped.get(this)?.get(listener)
      const handler = byCapture?.get(capture)
      byCapture?.delete(capture)
      return remove.call(this, type, handler ?? listener, options)
    }
    Reflect.set(window, '__reentryProbe', () => ({
      graphics: [...graphics].filter((context) => !context.isContextLost()).length,
      audio: [...audio].filter((context) => context.state !== 'closed').length,
      qa: Reflect.has(window, '__NERIMA_GAMES_QA__') ? 1 : 0,
      clicks,
      pointerRequests,
      inventoryListeners: [...registrations].filter(([key]) => key.startsWith('inventory-root:')).reduce((total, [, listeners]) => total + listeners.size, 0),
      tradeListeners: [...registrations].filter(([key]) => key.startsWith('trade-root:')).reduce((total, [, listeners]) => total + listeners.size, 0),
    }))
    Reflect.set(window, '__reentryQaLive', async () => {
      const results = await Promise.all([...qaHandles].map((handle) => handle.dispatch('gameplay', 'snapshot', null)))
      return results.filter((result) => result._tag === 'Success').length
    })
    Reflect.set(window, '__reentryRetire', () => {
      retired.push({ graphics: [...graphics].filter((context) => !context.isContextLost()), audio: [...audio].filter((context) => context.state !== 'closed') })
    })
    Reflect.set(window, '__reentryReleased', () => retired.every((entry) =>
      entry.graphics.every((context) => context.isContextLost()) && entry.audio.every((context) => context.state === 'closed')))
    Reflect.set(window, '__reentryDocument', crypto.randomUUID())
    Reflect.set(window, '__reentryOldQa', [])
  })
  await autoStartSessions(page)
  await page.goto('/?session=audit-reentry&create=1&name=audit-reentry&mode=survival')
  const documentId = await page.evaluate(() => Reflect.get(window, '__reentryDocument'))
  let baseline: { graphics: number; audio: number; qa: number } | undefined
  for (let round = 0; round < 5; round += 1) {
    await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')
    await expect(page.locator('#loading-root [data-mx-ui="S04"]')).toBeHidden()
    const beforeClick = await page.evaluate(() => Reflect.get(window, '__reentryProbe')() as { clicks: number; pointerRequests: number })
    await page.locator('#game-canvas').click()
    await expect.poll(() => page.evaluate(() => Reflect.get(window, '__reentryProbe')().audio as number)).toBeGreaterThan(0)
    const resources = await page.evaluate(() => Reflect.get(window, '__reentryProbe')() as { graphics: number; audio: number; qa: number; clicks: number; pointerRequests: number; inventoryListeners: number; tradeListeners: number })
    if (baseline === undefined) baseline = { graphics: resources.graphics, audio: resources.audio, qa: resources.qa }
    expect({ graphics: resources.graphics, audio: resources.audio, qa: resources.qa }).toEqual(baseline)
    expect(resources.graphics).toBeGreaterThan(0)
    expect(resources.qa).toBe(1)
    expect(resources.inventoryListeners).toBe(10)
    expect(resources.tradeListeners).toBe(1)
    expect(await page.evaluate(() => Reflect.get(window, '__reentryQaLive')())).toBe(1)
    await page.keyboard.press('KeyE')
    const inventory = page.locator('#inventory-root')
    await expect(inventory).toBeVisible()
    await inventory.locator('[data-region="hotbar"] [data-slot-index="0"]').click()
    await page.keyboard.press('KeyE')
    await expect(inventory).toBeHidden()
    const activeQa = await page.evaluate(async () => {
      const handle = Reflect.get(window, '__NERIMA_GAMES_QA__') as { dispatch: (namespace: string, operation: string, input: unknown) => Promise<{ _tag: string }> }
      return handle.dispatch('gameplay', 'snapshot', null)
    })
    expect(activeQa._tag).toBe('Success')
    if (round === 1) {
      expect(resources.clicks - beforeClick.clicks).toBe(1)
      expect(resources.pointerRequests - beforeClick.pointerRequests).toBe(1)
    }
    await page.evaluate(() => {
      const retired = Reflect.get(window, '__reentryOldQa') as unknown[]
      retired.push(Reflect.get(window, '__NERIMA_GAMES_QA__'))
      Reflect.get(window, '__reentryRetire')()
    })
    await page.keyboard.press('Escape')
    await page.getByTestId('save-quit-button').click()
    await expect(page.getByTestId('title-screen')).toBeVisible()
    expect(await page.evaluate(() => Reflect.get(window, '__reentryDocument'))).toBe(documentId)
    expect(await page.evaluate(() => performance.getEntriesByType('navigation').length)).toBe(1)
    await expect.poll(() => page.evaluate(() => Reflect.get(window, '__reentryReleased')() as boolean)).toBe(true)
    await expect.poll(() => page.evaluate(() => Reflect.get(window, '__reentryProbe')().graphics as number)).toBe(0)
    expect(await page.evaluate(() => Reflect.get(window, '__reentryProbe')().inventoryListeners)).toBe(0)
    expect(await page.evaluate(() => Reflect.get(window, '__reentryProbe')().tradeListeners)).toBe(0)
    expect(await page.evaluate(() => Reflect.get(window, '__reentryQaLive')())).toBe(0)
    expect(await page.evaluate(() => Reflect.get(window, '__reentryProbe')().audio)).toBe(0)
    await page.getByTestId('title-screen').click({ position: { x: 5, y: 5 } })
    await expect.poll(() => page.evaluate(() => Reflect.get(window, '__reentryProbe')().audio as number)).toBe(1)
    const retired = await page.evaluate(async () => {
      const handles = Reflect.get(window, '__reentryOldQa') as Array<{ dispatch: (namespace: string, operation: string, input: unknown) => Promise<{ _tag: string }> }>
      return Promise.all(handles.map((handle) => handle.dispatch('gameplay', 'snapshot', null)))
    })
    expect(retired.every((result) => result._tag === 'Failure')).toBe(true)
    if (round < 4) {
      await openWorldList(page)
      await playWorld(worldRow(page, 'audit-reentry'))
    }
  }
})
