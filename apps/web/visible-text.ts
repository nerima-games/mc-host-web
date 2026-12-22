import { startUiQaObserver, UiQaMillisecondsSchema } from '@nerima-games/mx-ui'
import { Schema } from 'effect'

const decodeMilliseconds = Schema.decodeUnknownSync(UiQaMillisecondsSchema)

/** The text on screen as mx-ui's `ui.visibleText` defines it, read once. */
export const readVisibleText = (root: HTMLElement): ReadonlyArray<string> => {
  const { observer } = startUiQaObserver({
    root,
    clock: () => decodeMilliseconds(performance.now()),
    nextFrame: (callback) => { requestAnimationFrame(callback) },
  })
  try {
    return observer.read.visibleText()
  } finally {
    observer.dispose()
  }
}
