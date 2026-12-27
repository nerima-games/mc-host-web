import { Scheduler } from 'effect'

export const storageScheduler: Scheduler.Scheduler = new Scheduler.MixedScheduler('async', (run) => {
  const channel = new MessageChannel()
  const close = () => {
    channel.port1.close()
    channel.port2.close()
  }
  channel.port1.onmessage = () => {
    close()
    run()
  }
  channel.port2.postMessage(undefined)
  return close
})
