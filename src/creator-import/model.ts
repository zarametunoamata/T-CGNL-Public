import {
  CGNLP_LIMITS,
  type CreatorAssetId,
  type CreatorInvariantViolation,
  type CreatorProject,
} from '../creator'

/** The `.cgnlp` container version the importer normalizes every archive to (Model v2). */
export const CGNLP_IMPORT_FORMAT_VERSION = 2 as const

/**
 * Container versions this importer accepts. A v1 archive is validated and then
 * migrated to v2 in memory; a v2 archive is read directly.
 */
export const CGNLP_SUPPORTED_IMPORT_FORMAT_VERSIONS = Object.freeze([1, 2] as const)

export type SupportedCreatorImageMediaType = 'image/png' | 'image/jpeg'

/**
 * α ver.1 archive ceilings. These names are kept for the archive reader; the
 * numbers now come from the shared {@link CGNLP_LIMITS} so Stage 2 export,
 * Stage 3 import, and Stage 5 Asset registration cannot drift apart.
 */
export const CGNLP_IMPORT_LIMITS = Object.freeze({
  maxSourceBytes: CGNLP_LIMITS.rawBytes,
  maxEntries: CGNLP_LIMITS.entries,
  maxEntryUncompressedBytes: CGNLP_LIMITS.singleExpandedBytes,
  maxTotalUncompressedBytes: CGNLP_LIMITS.totalExpandedBytes,
  maxCompressionRatio: CGNLP_LIMITS.compressionRatio,
})

export type CgnlpImportSource = Uint8Array | ArrayBuffer | Blob

export type CgnlpImportErrorCode =
  | 'MALFORMED_ARCHIVE'
  | 'UNSAFE_ARCHIVE_PATH'
  | 'DUPLICATE_ARCHIVE_ENTRY'
  | 'ARCHIVE_LIMIT_EXCEEDED'
  | 'ENCRYPTED_ARCHIVE'
  | 'UNSUPPORTED_ARCHIVE'
  | 'MISSING_REQUIRED_ENTRY'
  | 'MALFORMED_JSON'
  | 'UNSUPPORTED_FORMAT_VERSION'
  | 'INVALID_SCHEMA'
  | 'INVALID_ID'
  | 'INVALID_PROJECT_NAME'
  | 'BROKEN_REFERENCE'
  | 'DECK_ORDER_MISMATCH'
  | 'MISSING_ASSET_BINARY'
  | 'ASSET_PATH_MISMATCH'
  | 'ASSET_HASH_MISMATCH'
  | 'ASSET_MIME_MISMATCH'
  | 'UNSUPPORTED_IMAGE_FORMAT'
  | 'MALFORMED_IMAGE_HEADER'
  | 'ASSET_DIMENSIONS_EXCEEDED'
  | 'INVALID_V1_PROJECT'
  | 'INVALID_V1_LAYOUT'
  | 'INVALID_NORMALIZED_PROJECT'
  | 'MIGRATION_FIELD_LABEL_CONFLICT'
  | 'MIGRATION_FAILED'
  | 'INTERNAL_IMPORT_ERROR'

export interface CgnlpImportError {
  readonly code: CgnlpImportErrorCode
  readonly message: string
  /** Archive entry or JSON file the failure is anchored to. */
  readonly entry?: string
  readonly assetId?: string
  readonly violations?: readonly CreatorInvariantViolation[]
}

export interface CgnlpImportSuccess {
  readonly ok: true
  /** Deeply frozen CreatorProject restored from the archive, independent of any input. */
  readonly project: CreatorProject
  /** Verified Asset binaries as isolated copies, keyed by CreatorAssetId. */
  readonly assets: ReadonlyMap<CreatorAssetId, Uint8Array>
}

export interface CgnlpImportFailure {
  readonly ok: false
  /** Import failures never expose a partial project. */
  readonly error: CgnlpImportError
}

export type CgnlpImportResult = CgnlpImportSuccess | CgnlpImportFailure
