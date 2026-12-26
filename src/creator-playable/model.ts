/**
 * Playable Deck — the semantic intermediate representation between a
 * CreatorProject and any consumer that plays it (Stage 6 `.cgnld` export, and
 * later a Deck Library). It carries no Creator editing state (Template, field
 * definitions, custom layout, source Asset references, dirty/revision) and no
 * runtime instanceId — those are generated only when a consumer actually seats
 * the deck at a table.
 */
export const PLAYABLE_DECK_FORMAT_VERSION = 1 as const

/** The Stage 5 Renderer's standard finished-card output; Playable Assets are always PNG. */
export type PlayableImageMediaType = 'image/png'

/**
 * One finished card image. This is the rendered PNG (background + image +
 * name + fields composited by the Stage 5 Renderer) — never a Creator source
 * Asset. `sha256` is computed from these exact final bytes, independent of any
 * source Asset hash.
 */
export interface PlayableImageAsset {
  readonly assetId: string
  readonly mediaType: PlayableImageMediaType
  readonly sha256: string
  readonly fileName: string
  readonly width: number
  readonly height: number
  readonly bytes: Uint8Array
}

/**
 * One playable card. `cardContentId` reuses the CreatorProject's
 * CardContentId (a stable identity, not a runtime instanceId).
 * `imageAssetId` always points at a {@link PlayableImageAsset} — every Card,
 * even one with no Template and no image, still gets one finished PNG.
 */
export interface PlayableCardContent {
  readonly cardContentId: string
  readonly name: string
  readonly imageAssetId: string
}

/**
 * The full playable-deck intermediate. `deckOrder` mirrors
 * `CreatorProject.deck.order`: one entry per copy, so the same `cardContentId`
 * repeats for multiple copies. `cards` and `assets` hold exactly one entry per
 * *unique* `cardContentId` that appears in `deckOrder` — rendering is deduped.
 */
export interface PlayableDeckBuild {
  readonly formatVersion: typeof PLAYABLE_DECK_FORMAT_VERSION
  readonly projectId: string
  /** Carried as-is; a consumer (e.g. Stage 6 export) resolves a blank/null name itself. */
  readonly projectName: string | null
  readonly cards: readonly PlayableCardContent[]
  readonly deckOrder: readonly string[]
  readonly assets: ReadonlyMap<string, PlayableImageAsset>
}

export type PlayableDeckBuildErrorCode =
  | 'INVALID_PROJECT'
  | 'UNKNOWN_CARD'
  | 'ASSET_MISSING'
  | 'IMAGE_DECODE_FAILED'
  | 'CARD_RENDER_FAILED'
  | 'PNG_INVALID'
  | 'PNG_DIMENSIONS_EXCEEDED'
  | 'HASH_FAILED'
  | 'ASSET_ID_COLLISION'
  | 'INTERNAL_BUILD_ERROR'

export interface PlayableDeckBuildError {
  readonly code: PlayableDeckBuildErrorCode
  readonly message: string
  readonly cardContentId?: string
}

export type BuildPlayableDeckResult =
  | { readonly ok: true; readonly deck: PlayableDeckBuild }
  | { readonly ok: false; readonly error: PlayableDeckBuildError }
