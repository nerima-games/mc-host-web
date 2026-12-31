import { expect, it } from 'vitest'

import { onStage } from '../e2e/catalog/exec/s12-wire'

it('uses the overworld by default and the selected world for resynchronisation', async () => {
  await onStage(async ({ alice }) => {
    expect((await alice.authoritative())['world']).toBe('overworld')
  })
  await onStage(async ({ alice }) => {
    expect((await alice.authoritative())['world']).toBe('end')
  }, undefined, undefined, 'end')
}, 60_000)
