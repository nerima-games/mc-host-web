import { Result, Schema } from 'effect'
import { applyUiLanguage, createQuitView, ScreenIndexSchema, UiMessageTextSchema, type QuitViewModel, type UiLanguage } from '@nerima-games/mx-ui'

const text = Schema.decodeUnknownSync(UiMessageTextSchema)
const index = Schema.decodeUnknownSync(ScreenIndexSchema)

export type HostQuit = {
  readonly start: () => void
  readonly progress: (chunk: number, total: number) => void
  readonly sessionSaved: () => void
  /** A failed save returns to the pause menu, which reports it and can retry. */
  readonly abort: () => void
  /** Whether the player is waiting on the screen for the session to be saved. */
  readonly saving: () => boolean
}

export const createHostQuit = (context: {
  readonly document: Document
  readonly parent: HTMLElement
  readonly worldName: () => string
  readonly multiplayer: () => boolean
  readonly language: () => UiLanguage
}): HostQuit => {
  const view = createQuitView(context.document, context.parent, {
    // These belong to the failed and done phases, which this host never renders.
    retry: () => {},
    exportThenQuit: () => {},
    quitWithoutSaving: () => {},
    reload: () => {},
    toTitle: () => {},
  })
  let state: { step: 0 | 1; chunksDone: number; chunksTotal: number } | undefined
  const render = (): void => {
    context.parent.hidden = state === undefined
    if (state === undefined) {
      view.render(undefined)
      return
    }
    const model: QuitViewModel = {
      mode: context.multiplayer() ? 'multiplayer' : 'single',
      phase: 'running',
      step: state.step,
      worldName: text(context.worldName()),
      reason: text(''),
      lastSave: text(''),
      chunksDone: index(state.chunksDone),
      chunksTotal: index(state.chunksTotal),
    }
    view.render(model)
    Result.getOrThrow(applyUiLanguage(context.parent, context.language()))
  }
  return {
    start: () => {
      state = { step: 0, chunksDone: 0, chunksTotal: 0 }
      render()
    },
    progress: (chunksDone, chunksTotal) => {
      if (state === undefined) return
      state = { ...state, chunksDone, chunksTotal }
      render()
    },
    sessionSaved: () => {
      if (state === undefined) return
      state = { ...state, step: 1 }
      render()
    },
    abort: () => {
      state = undefined
      render()
    },
    saving: () => state?.step === 0,
  }
}
