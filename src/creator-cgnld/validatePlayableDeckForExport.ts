import type { PlayableDeckBuild } from '../creator-playable/model'
import type { CgnldExportError } from './model'
import { snapshotPlayableDeck, type CgnldExportSnapshot } from './snapshotPlayableDeck'

/** Main requires every one of these identity strings to be non-empty after trim; Stage 6 matches that, no stronger. */
function isNonBlank(value: string): boolean {
  return typeof value === 'string' && value.trim().length > 0
}

/**
 * Stage 6 entry-point defense, run against a {@link CgnldExportSnapshot} (never
 * the live `PlayableDeckBuild`) so a runtime mutation after the snapshot was
 * taken cannot change what this validates:
 *
 * - every identity string Main's own import requires non-blank — a Card's
 *   `cardContentId`/`name`/`imageAssetId`, an Asset's own `assetId`, and every
 *   `deckOrder` entry — is rejected while blank/whitespace-only, with no
 *   fallback name ever substituted
 * - `cards` has no duplicate `cardContentId`
 * - every Card's `imageAssetId` resolves to a known Playable Asset id
 * - `deckOrder` references only known `cardContentId`s
 *
 * A Playable Asset's own `assetId` field — not the Map key it happened to be
 * stored under in the source `PlayableDeckBuild` — is its identity; the
 * snapshot no longer carries Map keys at all.
 *
 * Returns the first violation found, or `null` when the deck is structurally
 * sound (an empty deck — no cards, no assets, no order — is sound).
 */
export function validateSnapshotForExport(snapshot: CgnldExportSnapshot): CgnldExportError | null {
  const assetIds = new Set<string>()
  for (const asset of snapshot.assets) {
    if (!isNonBlank(asset.assetId)) {
      return {
        code: 'INVALID_ASSET_ID',
        message: 'A Playable Asset has a blank assetId',
      }
    }
    assetIds.add(asset.assetId)
  }

  const knownCardIds = new Set<string>()
  for (const card of snapshot.cards) {
    if (!isNonBlank(card.cardContentId)) {
      return {
        code: 'INVALID_CONTENT_ID',
        message: 'A Playable Card has a blank cardContentId',
      }
    }
    if (knownCardIds.has(card.cardContentId)) {
      return {
        code: 'INVALID_PLAYABLE_DECK',
        message: `Duplicate cardContentId in Playable cards: ${card.cardContentId}`,
        cardContentId: card.cardContentId,
      }
    }
    knownCardIds.add(card.cardContentId)

    if (!isNonBlank(card.name)) {
      return {
        code: 'INVALID_CARD_NAME',
        message: `Card ${card.cardContentId} has a blank name; Main import requires a non-empty Card name and Stage 6 does not substitute a fallback`,
        cardContentId: card.cardContentId,
      }
    }

    if (!isNonBlank(card.imageAssetId)) {
      return {
        code: 'INVALID_ASSET_ID',
        message: `Card ${card.cardContentId} has a blank imageAssetId`,
        cardContentId: card.cardContentId,
      }
    }
    if (!assetIds.has(card.imageAssetId)) {
      return {
        code: 'ASSET_MISSING',
        message: `Card ${card.cardContentId} references a missing Playable Asset ${card.imageAssetId}`,
        cardContentId: card.cardContentId,
        assetId: card.imageAssetId,
      }
    }
  }

  for (const contentId of snapshot.deckOrder) {
    if (!isNonBlank(contentId)) {
      return {
        code: 'INVALID_CONTENT_ID',
        message: 'deckOrder contains a blank ContentId',
      }
    }
    if (!knownCardIds.has(contentId)) {
      return {
        code: 'INVALID_PLAYABLE_DECK',
        message: `deckOrder references an unknown CardContent ${contentId}`,
        cardContentId: contentId,
      }
    }
  }

  return null
}

/** Convenience wrapper for validating a live `PlayableDeckBuild` in isolation (e.g. in tests). */
export function validatePlayableDeckForExport(deck: PlayableDeckBuild): CgnldExportError | null {
  return validateSnapshotForExport(snapshotPlayableDeck(deck))
}
