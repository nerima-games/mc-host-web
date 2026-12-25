import type { Page } from '@playwright/test'

type QaResult =
  | { readonly _tag: 'Success'; readonly value: unknown }
  | { readonly _tag: 'Failure'; readonly error: unknown }

/** Operation input as the transport accepts it: nothing, a count, a named scene, or a block position. */
type QaInput = null | number | string | Readonly<{ x: number; y: number; z: number }>

declare global {
  interface Window {
    __NERIMA_GAMES_QA__?: {
      readonly dispatch: (
        namespace: string,
        operation: string,
        input: QaInput,
      ) => Promise<QaResult>
      readonly stateChangingQaCommands: number
    }
  }
}

export const callQa = <A>(
  page: Page,
  command: string,
  input: QaInput = null,
): Promise<A> => page.evaluate(async ({ commandName, commandInput }) => {
  const transport = window.__NERIMA_GAMES_QA__
  if (transport === undefined) throw new Error('missing QA transport')
  const separator = commandName.indexOf('.')
  const result = await transport.dispatch(
    commandName.slice(0, separator),
    commandName.slice(separator + 1),
    commandInput,
  )
  if (result._tag === 'Failure') {
    throw new Error(`QA command failed: ${commandName}: ${JSON.stringify(result.error)}`)
  }
  return result.value
}, { commandName: command, commandInput: input }) as Promise<A>

/**
 * Runs a command and reads the frame count in the same round trip. A command can
 * run between frames, so a read right after another can carry the same count;
 * `afterFrames` holds the command until the count has passed that value.
 */
export const callQaWithFrames = <A>(
  page: Page,
  command: string,
  input: QaInput = null,
  afterFrames = -1,
): Promise<{ frames: number; value: A }> => page.evaluate(async ({ commandName, commandInput, seenFrames }) => {
  while (Number(document.body.getAttribute('data-frames')) <= seenFrames) {
    await new Promise((resolve) => { requestAnimationFrame(resolve) })
  }
  const transport = window.__NERIMA_GAMES_QA__
  if (transport === undefined) throw new Error('missing QA transport')
  const separator = commandName.indexOf('.')
  const result = await transport.dispatch(
    commandName.slice(0, separator),
    commandName.slice(separator + 1),
    commandInput,
  )
  if (result._tag === 'Failure') {
    throw new Error(`QA command failed: ${commandName}: ${JSON.stringify(result.error)}`)
  }
  return { frames: Number(document.body.getAttribute('data-frames')), value: result.value }
}, { commandName: command, commandInput: input, seenFrames: afterFrames }) as Promise<{ frames: number; value: A }>
