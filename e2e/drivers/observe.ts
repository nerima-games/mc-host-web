import type { Page } from '@playwright/test'
import { isReadOnlyQa } from '../../apps/web/qa-read-only'

export const observe = async <A>(page: Page, command: string): Promise<A> => {
  const separator = command.indexOf('.')
  if (!isReadOnlyQa(command.slice(0, separator), command.slice(separator + 1))) throw new Error('QA operation is not read-only')
  return page.evaluate(async (name) => {
    const transport = window.__NERIMA_GAMES_QA__
    if (transport === undefined) throw new Error('missing QA transport')
    const separator = name.indexOf('.')
    const result = await transport.dispatch(name.slice(0, separator), name.slice(separator + 1), null)
    if (result._tag === 'Failure') throw new Error(JSON.stringify(result.error))
    return result.value as A
  }, command)
}

export const pose = (page: Page): Promise<{ yawRadians: number; pitchRadians: number }> =>
  observe<{ pose: { yawRadians: number; pitchRadians: number } }>(page, 'gameplay.snapshot').then((value) => value.pose)
