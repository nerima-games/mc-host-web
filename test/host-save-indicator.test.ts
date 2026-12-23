import { QUOTA_EXCEEDED_MARKER, StorageError } from '@nerima-games/mc-save'
import { expect, it, vi } from 'vitest'
import { createHostSaveIndicator } from '../apps/web/entrypoints/host-save-indicator'

it('keeps failed and recovered status references until their content changes', async () => {
  const render = vi.fn()
  let frozen = true
  const controller = createHostSaveIndicator({ render, language: () => 'ja', retry: vi.fn(), schedule: () => 1, cancel: vi.fn(), shouldRender: () => !frozen })
  await expect(controller.request(() => Promise.reject(new Error('failed')), false)).rejects.toThrow('failed')
  controller.render(10)
  expect(render).not.toHaveBeenCalled()
  frozen = false
  controller.render(10)
  const failed = render.mock.calls.at(-1)![0]
  controller.render(10)
  expect(render.mock.calls.at(-1)![0]).toBe(failed)
  expect(failed).toMatchObject({ state: 'failed', reason: 'other' })
  await controller.request(async () => {}, false)
  controller.render(11)
  const recovered = render.mock.calls.at(-1)![0]
  controller.render(12)
  expect(recovered).toMatchObject({ state: 'recovered' })
  expect(render.mock.calls.at(-1)![0]).toBe(recovered)
})

it.each([
  ['SecurityError', 'permission'],
  ['NotAllowedError', 'permission'],
  ['UnknownError', 'other'],
])('names the cause of a %s storage failure', async (name, reason) => {
  const render = vi.fn()
  const controller = createHostSaveIndicator({ render, language: () => 'ja', retry: vi.fn(), schedule: () => 1, cancel: vi.fn(), shouldRender: undefined })
  const error = new StorageError({ operation: 'put', cause: new DOMException('refused', name) })
  await expect(controller.request(() => Promise.reject(error), false)).rejects.toBe(error)
  controller.render(0)
  expect(render.mock.calls[0]![0]).toMatchObject({ state: 'failed', reason })
})

it('names a lack of space from the marker mc-save puts on the operation', async () => {
  const render = vi.fn()
  const controller = createHostSaveIndicator({ render, language: () => 'ja', retry: vi.fn(), schedule: () => 1, cancel: vi.fn(), shouldRender: undefined })
  const error = new StorageError({ operation: `put${QUOTA_EXCEEDED_MARKER}`, cause: new DOMException('refused', 'QuotaExceededError') })
  await expect(controller.request(() => Promise.reject(error), false)).rejects.toBe(error)
  controller.render(0)
  expect(render.mock.calls[0]![0]).toMatchObject({ state: 'failed', reason: 'quota' })
})

it('follows a language change while the capture is frozen', async () => {
  const render = vi.fn()
  let frozen = false
  let language: 'ja' | 'en' = 'ja'
  const controller = createHostSaveIndicator({ render, language: () => language, retry: vi.fn(), schedule: () => 1, cancel: vi.fn(), shouldRender: () => !frozen })
  await expect(controller.request(() => Promise.reject(new Error('failed')), false)).rejects.toThrow('failed')
  controller.render(10)
  frozen = true
  language = 'en'
  controller.render(11)
  controller.render(12)
  expect(render.mock.calls.map((call) => call[1])).toEqual(['ja', 'en'])
  expect(render.mock.calls[1]![0]).toBe(render.mock.calls[0]![0])
  expect(render.mock.calls[1]![2]).toBe(render.mock.calls[0]![2])
})

it('names the last successful save once there is one', async () => {
  const render = vi.fn()
  const controller = createHostSaveIndicator({ render, language: () => 'ja', retry: vi.fn(), schedule: () => 1, cancel: vi.fn(), shouldRender: undefined })
  await expect(controller.request(() => Promise.reject(new Error('failed')), false)).rejects.toThrow('failed')
  controller.render(0)
  expect(render.mock.calls.at(-1)![0]).not.toHaveProperty('time')
  await controller.request(async () => {}, false)
  await expect(controller.request(() => Promise.reject(new Error('failed again')), false)).rejects.toThrow('failed again')
  controller.render(1)
  expect(render.mock.calls.at(-1)![0]).toMatchObject({ state: 'failed', time: expect.any(String), relative: expect.any(String) })
})

it('does not start or show a suspended save', async () => {
  const render = vi.fn()
  const save = vi.fn(async () => {})
  const controller = createHostSaveIndicator({ render, language: () => 'ja', retry: vi.fn(), schedule: () => 1, cancel: vi.fn(), shouldRender: () => true })
  await expect(controller.request(save, true)).rejects.toThrow('saving is suspended')
  expect(save).not.toHaveBeenCalled()
  controller.render(0)
  expect(render.mock.calls[0]![0]).toEqual({ state: 'idle' })
})

it('renders when capture freeze is unavailable', () => {
  const render = vi.fn()
  const controller = createHostSaveIndicator({ render, language: () => 'ja', retry: vi.fn(), schedule: () => 1, cancel: vi.fn(), shouldRender: undefined })
  controller.render(0)
  expect(render).toHaveBeenCalledOnce()
})
