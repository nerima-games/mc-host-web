export type BlockReading = { readonly _tag: 'Block'; readonly block: number } | { readonly _tag: 'Unavailable' }
