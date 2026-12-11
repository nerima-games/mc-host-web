/**
 * GitHub Pages serves every project site of the organisation from one origin,
 * so IndexedDB and localStorage are shared with unrelated pages. Every name the
 * host persists under is derived from this one constant.
 */
export const STORAGE_NAMESPACE = 'tsumiki-lands'

export const namespacedKey = (name: string): string => `${STORAGE_NAMESPACE}:${name}`
