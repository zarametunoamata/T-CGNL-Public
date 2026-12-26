/**
 * Stage 6: PlayableDeckBuild -> `.cgnld v1` ZIP. This module never interprets a
 * CreatorProject, resolves a Template, decodes a source Asset, or generates a
 * runtime instanceId — those are Stage 5.5's responsibility. Stage 6 only
 * converts an already-built {@link PlayableDeckBuild} into the archive shape
 * the current Main `src/import` accepts, re-verifying every byte along the way.
 */
export const CGNLD_EXPORT_FORMAT_ID = 'cgnl-deck' as const
export const CGNLD_EXPORT_FORMAT_VERSION = 1 as const

export type CgnldExportErrorCode =
  | 'INVALID_PLAYABLE_DECK'
  | 'INVALID_CARD_NAME'
  | 'INVALID_CONTENT_ID'
  | 'INVALID_ASSET_ID'
  | 'ASSET_MISSING'
  | 'ASSET_HASH_MISMATCH'
  | 'ASSET_MIME_MISMATCH'
  | 'ASSET_PNG_INVALID'
  | 'ASSET_DIMENSIONS_MISMATCH'
  | 'ASSET_DIMENSIONS_EXCEEDED'
  | 'ASSET_TOO_LARGE'
  | 'ARCHIVE_PATH_COLLISION'
  | 'ARCHIVE_LIMIT_EXCEEDED'
  | 'SERIALIZE_FAILED'
  | 'DOWNLOAD_FAILED'
  | 'INTERNAL_EXPORT_ERROR'

export interface CgnldExportError {
  readonly code: CgnldExportErrorCode
  readonly message: string
  readonly cardContentId?: string
  readonly assetId?: string
}

export interface SerializeCgnldSuccess {
  readonly ok: true
  /** The `.cgnld v1` ZIP bytes, ready to hand to a download helper or Main import. */
  readonly bytes: Uint8Array
  readonly fileName: string
}

export interface SerializeCgnldFailure {
  readonly ok: false
  readonly error: CgnldExportError
}

export type SerializeCgnldResult = SerializeCgnldSuccess | SerializeCgnldFailure

export type DownloadCgnldResult = { readonly ok: true } | { readonly ok: false; readonly error: CgnldExportError }
