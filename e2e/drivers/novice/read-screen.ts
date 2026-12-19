import type { Page } from '@playwright/test'

export type Screen = { readonly aria: string; readonly text: readonly string[] }

export const readScreen = async (page: Page): Promise<Screen> => {
  const aria = await page.ariaSnapshot()
  const text: unknown = await page.evaluate(async () => {
    const transport = (window as Window & { __NERIMA_GAMES_QA__?: {
      dispatch: (namespace: string, operation: string, input: null) => Promise<{ _tag: string; value?: unknown }>
    } }).__NERIMA_GAMES_QA__
    if (!transport) throw new Error('観測点の欠落: ui.visibleText（S2-QA・HW-1、目標パネル・進行は S2-D1・U12）')
    const result = await transport.dispatch('ui', 'visibleText', null)
    if (result._tag !== 'Success') throw new Error('観測点の欠落: ui.visibleText（S2-QA・HW-1、目標パネル・進行は S2-D1・U12）')
    return result.value
  })
  if (!Array.isArray(text) || !text.every((value) => typeof value === 'string')) {
    throw new Error('観測点の不正: ui.visibleText（S2-QA・HW-1）')
  }
  return { aria, text }
}
