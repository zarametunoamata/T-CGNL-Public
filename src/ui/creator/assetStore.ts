import type { CreatorAssetBytesResolver } from '../../creator-export'

/**
 * A runtime store for Creator Asset binaries kept out of the immutable
 * CreatorProject. Every entry is copied on write and copied on read, so no UI
 * component can ever hold a reference that mutates the stored bytes.
 */
export interface CreatorAssetStore {
  readonly size: number
  /** Sum of every stored binary's byte length. */
  readonly totalBytes: number
  readonly has: (assetId: string) => boolean
  /** Returns a fresh copy of the stored bytes, or `undefined`. */
  readonly get: (assetId: string) => Uint8Array | undefined
  readonly ids: () => readonly string[]
  /** Returns a new store with `bytes` (copied) registered under `assetId`. */
  readonly withAsset: (assetId: string, bytes: Uint8Array) => CreatorAssetStore
  /** A resolver for serializeCgnlp() that also hands out copies. */
  readonly toResolver: () => CreatorAssetBytesResolver
}

export function createCreatorAssetStore(
  entries: Iterable<readonly [string, Uint8Array]> = [],
): CreatorAssetStore {
  const bytes = new Map<string, Uint8Array>()
  for (const [assetId, value] of entries) {
    bytes.set(assetId, value.slice())
  }

  const store: CreatorAssetStore = {
    get size() {
      return bytes.size
    },
    get totalBytes() {
      let total = 0
      for (const value of bytes.values()) total += value.byteLength
      return total
    },
    has: (assetId) => bytes.has(assetId),
    get: (assetId) => {
      const stored = bytes.get(assetId)
      return stored ? stored.slice() : undefined
    },
    ids: () => [...bytes.keys()],
    withAsset: (assetId, value) =>
      createCreatorAssetStore([...bytes.entries(), [assetId, value]]),
    toResolver: () => (assetId) => {
      const stored = bytes.get(String(assetId))
      return stored ? stored.slice() : undefined
    },
  }
  return Object.freeze(store)
}
