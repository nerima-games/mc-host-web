import type { StoragePort } from '@nerima-games/mc-save'
import { Effect, Option, type Context } from 'effect'

import {
  installRecipePack,
  readInstalledRecipePack,
  recipePackFailureText,
  removeRecipePack,
  type InstalledRecipePack,
} from './recipe-packs'

type RecipePackState = {
  readonly status: string
  readonly removable: boolean
  readonly error: string
}

const NOT_READ: RecipePackState = { status: '', removable: false, error: '' }
const NO_PACK: RecipePackState = { status: 'No recipe pack is installed.', removable: false, error: '' }

const installedState = ({ name, recipes }: InstalledRecipePack): RecipePackState => ({
  status: `${name} is installed (${String(recipes)} ${recipes === 1 ? 'recipe' : 'recipes'}). Worlds use it the next time they are opened, but servers do not.`,
  removable: true,
  error: '',
})

export type RecipePackSettings = {
  /** Adds the controls to the settings dialog and returns what to run each time it opens. */
  readonly mount: (parent: HTMLElement) => () => void
  /** Resolves when no installation or removal is still running. */
  readonly settled: () => Promise<void>
}

export const createRecipePackSettings = (
  document: Document,
  storageContext: Context.Context<StoragePort>,
): RecipePackSettings => {
  let state = NOT_READ
  let render = (): void => {}
  let work: Promise<void> = Promise.resolve()

  // One at a time, so the text always describes what the last operation left on the device.
  const enqueue = (operation: () => Effect.Effect<RecipePackState, never, StoragePort>): void => {
    work = work.then(async () => {
      try {
        state = await Effect.runPromise(Effect.provide(operation(), storageContext))
      } catch (error: unknown) {
        state = { ...state, error: 'The recipe pack could not be changed.' }
        console.error('[mc-compose] recipe pack operation failed', error)
      }
      render()
    })
  }

  const read = (): Effect.Effect<RecipePackState, never, StoragePort> => readInstalledRecipePack.pipe(Effect.match({
    onSuccess: (installed) => Option.match(installed, { onNone: () => NO_PACK, onSome: installedState }),
    onFailure: (failure): RecipePackState => failure._tag === 'StorageError'
      ? { ...NOT_READ, error: 'The recipe pack could not be read from this device.' }
      : { status: 'The installed recipe pack is not used.', removable: true, error: recipePackFailureText(failure) },
  }))

  const install = (file: File) => (): Effect.Effect<RecipePackState, never, StoragePort> =>
    installRecipePack(file).pipe(Effect.match({
      onSuccess: installedState,
      onFailure: (failure): RecipePackState => ({
        ...state,
        error: `${file.name} was not installed. ${
          failure._tag === 'RecipePackRejected' ? failure.reason : 'It could not be saved on this device.'
        }`,
      }),
    }))

  const remove = (): Effect.Effect<RecipePackState, never, StoragePort> => removeRecipePack.pipe(Effect.match({
    onSuccess: () => NO_PACK,
    onFailure: (): RecipePackState => ({ ...state, error: 'The recipe pack could not be removed from this device.' }),
  }))

  return {
    mount: (parent) => {
      const section = document.createElement('fieldset')
      section.dataset['recipePack'] = ''
      const legend = document.createElement('legend')
      legend.textContent = 'Recipe pack'
      const status = document.createElement('p')
      status.dataset['recipePackStatus'] = ''
      status.setAttribute('role', 'status')
      const error = document.createElement('p')
      error.className = 'settings-error'
      error.dataset['recipePackError'] = ''
      error.setAttribute('role', 'alert')
      const choose = document.createElement('button')
      choose.type = 'button'
      choose.dataset['recipePackChoose'] = ''
      choose.textContent = 'Choose file'
      const removeButton = document.createElement('button')
      removeButton.type = 'button'
      removeButton.dataset['recipePackRemove'] = ''
      removeButton.textContent = 'Remove'

      // Kept out of the dialog, whose focus trap counts every input in it, even a hidden one.
      const picker = document.createElement('input')
      picker.type = 'file'
      picker.accept = '.json,application/json'
      picker.addEventListener('change', () => {
        const file = picker.files?.[0]
        // Without this, choosing the same file again after correcting it reports no change.
        picker.value = ''
        if (file !== undefined) enqueue(install(file))
      })
      choose.addEventListener('click', () => picker.click())
      removeButton.addEventListener('click', () => enqueue(remove))

      section.append(legend, status, error, choose, ' ')
      parent.append(section)
      render = () => {
        status.textContent = state.status
        error.textContent = state.error
        if (state.removable) {
          if (!section.contains(removeButton)) section.append(removeButton)
          return
        }
        const focused = document.activeElement === removeButton
        removeButton.remove()
        if (focused) choose.focus()
      }
      return () => enqueue(read)
    },
    settled: () => work,
  }
}
