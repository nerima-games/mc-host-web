export type NoviceAction = 'mine' | 'inventory' | 'table' | 'place' | 'recipe'
export type NovicePhrase = { readonly text: string; readonly goal: string; readonly action: NoviceAction }

const actions = ['mine', 'inventory', 'table', 'place', 'recipe'] as const
const missing = '観測点の欠落: 文言表（mx-ui の pin 更新待ち、割り当て先 S3-WD ほか）'

export const novicePhrases = async (): Promise<readonly NovicePhrase[]> => {
  const module: unknown = await import('@nerima-games/mx-ui')
  if (typeof module !== 'object' || module === null || !('SCREEN_STRINGS' in module)) throw new Error(missing)
  const strings: unknown = module.SCREEN_STRINGS
  if (typeof strings !== 'object' || strings === null) throw new Error(missing)
  return actions.flatMap((action, index) => {
    const entry: unknown = (strings as Record<string, unknown>)[`goal.1.hint.${index + 1}`]
    const goal: unknown = (strings as Record<string, unknown>)[`goal.1.${index + 1}`]
    if (typeof entry !== 'object' || entry === null || !('ja' in entry) || !('en' in entry) ||
        typeof entry.ja !== 'string' || !entry.ja || typeof entry.en !== 'string' || !entry.en ||
        typeof goal !== 'object' || goal === null || !('ja' in goal) || !('en' in goal) ||
        typeof goal.ja !== 'string' || !goal.ja || typeof goal.en !== 'string' || !goal.en) {
      throw new Error(missing)
    }
    return [{ text: entry.ja, goal: goal.ja, action }, { text: entry.en, goal: goal.en, action }]
  })
}
