import { expect, it, vi } from 'vitest'
import { createHostSaveRetry } from '../apps/web/entrypoints/host-save-retry'

it('blocks automatic saves during failure while scheduling one retry', () => {
  const schedule = vi.fn((_callback: () => void, _delay: number) => 1)
  const cancel = vi.fn()
  const retry = vi.fn()
  const flush = vi.fn()
  const gate = createHostSaveRetry({ schedule, cancel, now: () => 10, retry })
  gate.automatic(flush)
  gate.failed(40)
  gate.automatic(flush)
  expect(flush).toHaveBeenCalledTimes(1)
  expect(schedule).toHaveBeenCalledWith(expect.any(Function), 30_000)
  schedule.mock.calls[0]![0]()
  expect(retry).toHaveBeenCalledTimes(1)
  gate.failed(70)
  gate.started()
  expect(cancel).toHaveBeenCalledWith(1)
  gate.succeeded()
  gate.automatic(flush)
  expect(flush).toHaveBeenCalledTimes(2)
})
