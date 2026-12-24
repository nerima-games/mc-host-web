import { InMemoryStorageLayer, indexedDbStorageLayer, type IndexedDbDatabaseName, type StorageError, type StoragePort } from '@nerima-games/mc-save'
import type { Layer } from 'effect'

/** `memory` is the player's "play without saving" choice: nothing outlives the document. */
export type HostStorage =
  | { readonly kind: 'indexeddb'; readonly factory: IDBFactory }
  | { readonly kind: 'memory' }

export const hostStorageLayer = (
  storage: HostStorage,
  databaseName: IndexedDbDatabaseName,
): Layer.Layer<StoragePort, StorageError> =>
  storage.kind === 'memory'
    ? InMemoryStorageLayer
    : indexedDbStorageLayer({ factory: storage.factory, databaseName })
