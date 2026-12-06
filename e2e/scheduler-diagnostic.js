import { Effect, Scheduler } from 'effect'

export function makeFrameScheduler(registerCleanup) {
  const mode = sessionStorage.getItem('s04-scheduler-mode')
  const probing = sessionStorage.getItem('s04-scheduler-probe') === '1'
  if (mode !== 'A' && mode !== 'B') throw new Error('Missing diagnostic scheduler mode')
  globalThis.__s04SchedulerSelection = mode
  let channel
  let pending
  let posted = 0
  let fired = 0
  let closed = false
  let dispatch
  if (mode === 'B') {
    channel = new MessageChannel()
    pending = new Map()
    let next = 0
    channel.port1.onmessage = ({ data }) => {
      const callback = pending.get(data)
      pending.delete(data)
      if (callback !== undefined) { if (probing) fired++; callback() }
    }
    dispatch = (callback) => {
      const id = ++next
      pending.set(id, callback)
      if (probing) posted++
      channel.port2.postMessage(id)
      return () => pending.delete(id)
    }
    registerCleanup(() => {
      closed = true
      pending.clear()
      channel.port1.close()
      channel.port2.close()
    })
  }
  const scheduler = new Scheduler.MixedScheduler('async', dispatch)
  let fiberDispatches = 0
  if (probing) {
    const setImmediate = scheduler.setImmediate
    scheduler.setImmediate = (callback) => { fiberDispatches++; return setImmediate(callback) }
  }
  const probe = { mode, scheduler, fiber: false, fiberDispatches: () => fiberDispatches, posted: () => posted, fired: () => fired, closed: () => closed, pending: () => pending?.size ?? 0 }
  if (probing) globalThis.__s04SchedulerProbe = probe
  return {
    scheduler,
    frame: (effect) => probing
      ? Effect.andThen(Effect.withFiberSucceed((fiber) => { probe.fiber = fiber.getRef(Scheduler.Scheduler) === scheduler }), Effect.andThen(Effect.yieldNow, effect))
      : effect,
  }
}
