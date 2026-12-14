import { createSaveIndicator, saveStatus, saveStatusMessage, type SaveState, type SaveStatus } from '@nerima-games/mx-ui'
import { Effect } from 'effect'
import { browserClock } from '../clock'

export const createHostSaveIndicator = (
  indicator: ReturnType<typeof createSaveIndicator>,
  setStatus: (status: SaveStatus) => void,
  shouldRender: () => boolean = () => true,
): ((state: SaveState) => void) => (state) => {
  const status = saveStatus(state, Effect.runSync(browserClock.monotonicSecs))
  setStatus(status)
  if (shouldRender()) indicator.render(saveStatusMessage(status, status.sinceSecs))
}

export const requestHostSave = (context: {
  readonly dirtyGeneration: () => number
  readonly savedGeneration: () => number
  readonly saveStatus: () => SaveStatus
  readonly enterSaveState: (state: SaveState) => void
  readonly requestSave: () => Promise<void>
  /** The world is not the saved one: nothing is written, no save state is shown, and the request fails. */
  readonly suspended: boolean
}): Promise<void> => {
  // A resolved request would let `requestFlush` loop forever, since the saved generation never advances.
  if (context.suspended) return Promise.reject(new Error('saving is suspended: the saved world was made from another seed'))
  // The autosave runs even when nothing changed; only a dirty session's
  // save is shown, so the indicator does not stay up forever.
  const indicate = context.dirtyGeneration() !== context.savedGeneration()
  if (indicate) context.enterSaveState('saving')
  return context.requestSave().then(
    () => { if (indicate || context.saveStatus().state === 'failed') context.enterSaveState('saved') },
    (error: unknown) => {
      context.enterSaveState('failed')
      throw error
    },
  )
}

export const reportHostPersistenceFailure = (error: unknown): void => {
  document.body.setAttribute('data-session-persistence', 'failed')
  console.error('[mc-compose] session persistence failed', error)
}
