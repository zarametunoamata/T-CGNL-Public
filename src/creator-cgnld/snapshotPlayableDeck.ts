import type { PlayableCardContent, PlayableDeckBuild, PlayableImageAsset } from '../creator-playable/model'

/**
 * Stage 6's own internal, structurally-isolated copy of a {@link PlayableDeckBuild}.
 * Never exposed to Stage 5.5 or a future Deck Library — those keep using
 * `PlayableDeckBuild` itself. `PlayableDeckBuild`'s `ReadonlyMap`/arrays are
 * still mutable at runtime, so `serializePlayableDeck` takes exactly one of
 * these, synchronously, before any `await`, and never reads the live
 * `PlayableDeckBuild` again — every later step (structural validation, Asset
 * re-verification, JSON generation, archive limits, ZIP write) only ever sees
 * this snapshot, so a caller mutating the original object mid-export cannot
 * change what gets written.
 */
export interface CgnldExportSnapshot {
  readonly formatVersion: 1
  readonly projectId: string
  readonly projectName: string | null
  readonly cards: readonly PlayableCardContent[]
  readonly deckOrder: readonly string[]
  readonly assets: readonly PlayableImageAsset[]
}

/**
 * Copies every field Stage 6 needs out of a live `PlayableDeckBuild` in one
 * synchronous pass: new card objects, a new `deckOrder` array, and — critically
 * — a new Asset array whose `bytes` are each `.slice()`d, so the exact bytes
 * this call captured are the ones later hashed and written to the archive,
 * regardless of what happens to the original `Uint8Array`/Map afterwards.
 */
export function snapshotPlayableDeck(deck: PlayableDeckBuild): CgnldExportSnapshot {
  return {
    formatVersion: deck.formatVersion,
    projectId: deck.projectId,
    projectName: deck.projectName,
    cards: deck.cards.map((card) => ({
      cardContentId: card.cardContentId,
      name: card.name,
      imageAssetId: card.imageAssetId,
    })),
    deckOrder: [...deck.deckOrder],
    assets: [...deck.assets.values()].map((asset) => ({
      assetId: asset.assetId,
      mediaType: asset.mediaType,
      sha256: asset.sha256,
      fileName: asset.fileName,
      width: asset.width,
      height: asset.height,
      bytes: asset.bytes.slice(),
    })),
  }
}
