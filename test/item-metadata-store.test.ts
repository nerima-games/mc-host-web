import { describe, expect, it } from 'vitest'

import { createItemMetadataStore } from '../apps/web/item-metadata-store'

describe('item metadata store', () => {
  it('builds stable keys and parses container locations', () => {
    const store = createItemMetadataStore()

    expect(store.droppedItemMetadataKey('nether', 'drop-1')).toBe('nether:drop-1')
    expect(store.equipmentMetadataKey('head')).toBe('equipment:head')
    expect(store.containerMetadataKey('chest-1', 3)).toBe('container:chest-1:3')
    expect(store.containerMetadataLocation('container:chest-1:3')).toEqual({
      containerId: 'chest-1',
      slot: 3,
    })
    expect(store.containerMetadataLocation('container:chest-1:-1')).toBeUndefined()
    expect(store.containerMetadataLocation('container:chest-1:bad')).toBeUndefined()
  })

  it('copies and compares a custom name', () => {
    const store = createItemMetadataStore()
    store.customNames.set('source', 'Swift')

    store.copyItemMetadata('source', 'target')

    expect(store.sameItemMetadata('source', 'target')).toBe(true)
    expect(store.customNames.get('target')).toBe('Swift')
  })

  it('clears a stale target name when copying unannotated metadata', () => {
    const store = createItemMetadataStore()
    store.customNames.set('target', 'stale')

    store.copyItemMetadata('source', 'target')

    expect(store.sameItemMetadata('source', 'target')).toBe(true)
    expect(store.customNames.has('target')).toBe(false)
  })

  it('moves metadata and removes the source', () => {
    const store = createItemMetadataStore()
    store.customNames.set('source', 'Swift')

    store.moveItemMetadata('source', 'target')

    expect(store.sameItemMetadata('target', 'source')).toBe(false)
    expect(store.customNames.get('target')).toBe('Swift')
    expect(store.customNames.has('source')).toBe(false)
  })

  it('deletes item metadata without affecting dropped item metadata', () => {
    const store = createItemMetadataStore()
    store.customNames.set('item', 'Swift')
    store.droppedItemMetadata.set('overworld:drop-1', { customName: 'Drop' })

    store.deleteItemMetadata('item')

    expect(store.sameItemMetadata('item', 'missing')).toBe(true)
    expect(store.droppedItemMetadata.get('overworld:drop-1')).toEqual({ customName: 'Drop' })
  })

  it('deletes metadata for one container only', () => {
    const store = createItemMetadataStore()
    store.customNames.set('container:chest-1:0', 'One')
    store.customNames.set('container:chest-1:1', 'Uno')
    store.customNames.set('container:chest-2:0', 'Two')

    store.deleteContainerMetadata('chest-1')

    expect(store.customNames.has('container:chest-1:0')).toBe(false)
    expect(store.customNames.has('container:chest-1:1')).toBe(false)
    expect(store.customNames.get('container:chest-2:0')).toBe('Two')
  })
})
