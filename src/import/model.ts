import type {
  AssetId,
  CardContent,
  CardSize,
  ContentId,
  CoreEvent,
  CoreOperationErrorCode,
  InstanceId,
  Point,
  TableState,
} from '../core'

export const CGNLD_IMPORT_LIMITS = Object.freeze({
  maxSourceBytes: 80 * 1024 * 1024,
  maxEntries: 256,
  maxEntryUncompressedBytes: 16 * 1024 * 1024,
  maxTotalUncompressedBytes: 64 * 1024 * 1024,
  maxCompressionRatio: 100,
})

export const CGNLD_IMAGE_LIMITS = Object.freeze({
  maxLongSidePixels: 2640,
  maxShortSidePixels: 1890,
})

export type SupportedCgnldImageMimeType = 'image/png' | 'image/jpeg'

export interface CgnldImageDimensions {
  readonly width: number
  readonly height: number
}

export type CgnldImageDecoder = (
  bytes: Uint8Array,
  mimeType: SupportedCgnldImageMimeType,
) => Promise<CgnldImageDimensions>

export interface NormalizedCgnldAsset {
  readonly assetId: AssetId
  readonly kind: 'image'
  readonly path: string
  readonly mimeType: string
  readonly sha256: string
}

export interface NormalizedCgnldPackage {
  readonly deckName: string
  readonly assets: readonly NormalizedCgnldAsset[]
  readonly cardContents: readonly CardContent[]
  /** Ordered content references. Index 0 becomes the Core deck top. */
  readonly deckEntries: readonly ContentId[]
}

export type CgnldImportErrorCode =
  | 'INVALID_ARCHIVE'
  | 'UNSAFE_ARCHIVE_PATH'
  | 'ARCHIVE_LIMIT_EXCEEDED'
  | 'ENCRYPTED_ARCHIVE'
  | 'UNSUPPORTED_ARCHIVE'
  | 'MISSING_REQUIRED_ENTRY'
  | 'MALFORMED_JSON'
  | 'INVALID_MANIFEST'
  | 'INVALID_FORMAT_ID'
  | 'UNSUPPORTED_FORMAT_VERSION'
  | 'INVALID_DECK_NAME'
  | 'DUPLICATE_ASSET_ID'
  | 'INVALID_ASSET'
  | 'MISSING_ASSET_FILE'
  | 'DUPLICATE_CONTENT_ID'
  | 'INVALID_CARD'
  | 'INVALID_CARD_NAME'
  | 'BROKEN_ASSET_REFERENCE'
  | 'INVALID_PRIMARY_IMAGE_INDEX'
  | 'INVALID_DECK'
  | 'BROKEN_DECK_REFERENCE'
  | 'TABLE_NOT_EMPTY'
  | 'INSTANCE_ID_GENERATION_FAILED'
  | 'IMPORT_REQUIRES_CONFIRMATION'
  | 'INVALID_PREPARED_IMPORT'
  | 'IMPORT_COMMIT_FAILURE'
  | 'INTERNAL_IMPORT_ERROR'

export interface CgnldImportError {
  readonly code: CgnldImportErrorCode
  readonly message: string
  readonly entryName?: string
  readonly coreErrorCode?: CoreOperationErrorCode
}

export type CgnldImportSource = Uint8Array | ArrayBuffer | Blob

export interface CgnldImportOptions {
  readonly deckPosition: Point
  readonly cardSize: CardSize
  /** Override only at trusted application boundaries, primarily for deterministic tests. */
  readonly createInstanceId?: () => InstanceId
  /** Override only at trusted application boundaries, primarily for deterministic tests. */
  readonly decodeImage?: CgnldImageDecoder
}

export type CgnldImportWarningCode =
  | 'ASSET_HASH_MISMATCH'
  | 'ASSET_MIME_MISMATCH'
  | 'ASSET_UNSUPPORTED_IMAGE_FORMAT'
  | 'ASSET_DECODE_FAILED'
  | 'ASSET_DIMENSIONS_EXCEEDED'

export interface CgnldImportWarning {
  readonly code: CgnldImportWarningCode
  readonly assetId: AssetId
  readonly path: string
  readonly declaredMimeType?: string
  readonly detectedMimeType?: SupportedCgnldImageMimeType
  readonly width?: number
  readonly height?: number
}

export interface CgnldRuntimeAsset {
  readonly assetId: AssetId
  readonly mimeType: SupportedCgnldImageMimeType
  readonly width: number
  readonly height: number
  /** Verified package bytes. Runtime-only and never part of Core TableState. */
  readonly bytes: Uint8Array
}

export type CgnldRuntimeAssetRegistry = Readonly<Record<string, CgnldRuntimeAsset>>

/**
 * An opaque, immutable preparation result. Only candidates returned by
 * prepareCgnldImport() are accepted by commitPreparedCgnldImport(), and a
 * successful commit consumes the candidate.
 */
export interface PreparedCgnldImport {
  readonly model: NormalizedCgnldPackage
  readonly warnings: readonly CgnldImportWarning[]
  readonly runtimeAssets: CgnldRuntimeAssetRegistry
}

export interface CgnldPrepareSuccess {
  readonly ok: true
  /** The exact input reference; preparation never mutates Core. */
  readonly state: TableState
  readonly events: readonly []
  readonly candidate: PreparedCgnldImport
  readonly model: NormalizedCgnldPackage
  readonly warnings: readonly CgnldImportWarning[]
  readonly runtimeAssets: CgnldRuntimeAssetRegistry
}

export type CgnldPrepareFailure = CgnldImportFailure
export type CgnldPrepareResult = CgnldPrepareSuccess | CgnldPrepareFailure

export interface CgnldImportSuccess {
  readonly ok: true
  readonly state: TableState
  readonly events: readonly CoreEvent[]
  readonly model: NormalizedCgnldPackage
}

export interface CgnldImportFailure {
  readonly ok: false
  /** The exact input reference; import failures never expose a partial state. */
  readonly state: TableState
  readonly events: readonly []
  readonly error: CgnldImportError
}

export type CgnldImportResult = CgnldImportSuccess | CgnldImportFailure
