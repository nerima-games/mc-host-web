export type MutableState<T> = {
  readonly get: () => T
  readonly set: (value: T) => void
}

export const mutableState = <T>(get: () => T, set: (value: T) => void): MutableState<T> => ({ get, set })

export const createMutableState = <T>(initial: T): MutableState<T> => {
  let value = initial
  return mutableState(() => value, (next) => { value = next })
}
