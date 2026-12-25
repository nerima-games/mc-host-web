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

it('relabels the notice on screen without a frame, including the last save', async () => {
  const render = vi.fn()
  let frozen = false
  const controller = createHostSaveIndicator({ render, language: () => 'ja', retry: vi.fn(), schedule: () => 1, cancel: vi.fn(), shouldRender: () => !frozen })
  controller.relabel('en')
  expect(render).not.toHaveBeenCalled()
  await controller.request(async () => {}, false)
  await expect(controller.request(() => Promise.reject(new Error('failed')), false)).rejects.toThrow('failed')
  controller.render(10)
  frozen = true
  controller.relabel('en')
  const [japanese, english] = render.mock.calls
  expect(english![1]).toBe('en')
  expect(english![2]).toBe(japanese![2])
  expect(english![0]).toMatchObject({ state: 'failed', reason: 'other', retryIn: japanese![0].retryIn })
  expect(english![0].relative).not.toBe(japanese![0].relative)
})

it('relabels the time of a recovered save', async () => {
  const render = vi.fn()
  const controller = createHostSaveIndicator({ render, language: () => 'ja', retry: vi.fn(), schedule: () => 1, cancel: vi.fn(), shouldRender: undefined })
  await expect(controller.request(() => Promise.reject(new Error('failed')), false)).rejects.toThrow('failed')
  controller.render(0)
  await controller.request(async () => {}, false)
  controller.render(1)
  controller.relabel('en')
  const [japanese, english] = render.mock.calls.slice(-2)
  expect(english![0]).toMatchObject({ state: 'recovered' })
  expect(english![0].time).toMatch(/[AP]M/u)
  expect(japanese![0].time).not.toMatch(/[AP]M/u)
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

it('keeps the error of a failed save until another save starts', async () => {
  const controller = createHostSaveIndicator({ render: vi.fn(), language: () => 'ja', retry: vi.fn(), schedule: () => 1, cancel: vi.fn(), shouldRender: undefined })
  const error = new Error('failed')
  expect(controller.failure()).toBeUndefined()
  await expect(controller.request(() => Promise.reject(error), false)).rejects.toBe(error)
  expect(controller.failure()).toEqual({ error })
  const retried = controller.request(async () => {}, false)
  expect(controller.failure()).toBeUndefined()
  await retried
  expect(controller.failure()).toBeUndefined()
})
