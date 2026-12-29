/** The server settles one inventory command and one facility command at a time. */
export type SlotCommandChannel = 'inventory' | 'facility'

export type SlotCommandStep = Readonly<{
  channel: SlotCommandChannel
  /** `busy` means that another command holds the channel; `stop` that the slots no longer allow the step. */
  send: () => 'sent' | 'busy' | 'stop'
}>

export type SlotCommandSteps = Readonly<{
  /** Sends the first step. False means that nothing was sent and nothing waits. */
  start: (steps: ReadonlyArray<SlotCommandStep>) => boolean
  /** Sends the next step once the command it waits for is settled. */
  settled: (channel: SlotCommandChannel, accepted: boolean) => void
}>

/**
 * One gesture on a slot that takes several server commands. Each settled command
 * sends the next step, and a rejected one drops the rest, so every item stays in
 * the slot the last accepted command gave it.
 */
export const createSlotCommandSteps = (): SlotCommandSteps => {
  let waiting: Readonly<{ channel: SlotCommandChannel; own: boolean; rest: ReadonlyArray<SlotCommandStep> }> | undefined
  const send = (steps: ReadonlyArray<SlotCommandStep>): 'sent' | 'busy' | 'stop' => {
    waiting = undefined
    const [step, ...rest] = steps
    if (step === undefined) return 'stop'
    const outcome = step.send()
    if (outcome === 'busy') waiting = { channel: step.channel, own: false, rest: steps }
    if (outcome === 'sent' && rest.length > 0) waiting = { channel: step.channel, own: true, rest }
    return outcome
  }
  return {
    start: (steps) => {
      if (waiting !== undefined) return false
      const outcome = send(steps)
      if (outcome !== 'sent') waiting = undefined
      return outcome === 'sent'
    },
    settled: (channel, accepted) => {
      if (waiting === undefined || waiting.channel !== channel) return
      const { own, rest } = waiting
      if (own && !accepted) waiting = undefined
      else send(rest)
    },
  }
}
