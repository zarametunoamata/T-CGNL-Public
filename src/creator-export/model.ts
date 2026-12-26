import type {
  CreatorAssetId,
  CreatorInvariantViolation,
  CreatorProject,
} from '../creator'

/** The `.cgnlp` container format version this serializer writes (Model v2). */
export const CGNLP_FORMAT_VERSION = 2 as const

export type CgnlpExportErrorCode =
  | 'INVALID_PROJECT'
  | 'INVALID_PROJECT_NAME'
  | 'INVALID_ASSET_HASH'
  | 'ASSET_HASH_MISMATCH'
  | 'ASSET_BYTES_UNAVAILABLE'
  | 'ASSET_BYTES_RESOLVER_FAILED'
  | 'ARCHIVE_LIMIT_EXCEEDED'
  | 'ARCHIVE_FAILED'
  | 'INTERNAL_EXPORT_ERROR'

export interface CgnlpExportError {
  readonly code: CgnlpExportErrorCode
  readonly message: string
  readonly assetId?: string
  readonly violations?: readonly CreatorInvariantViolation[]
}

/**
 * Resolves Asset binary content by id. Stage 1 keeps raw bytes out of the
 * CreatorProject model, so the serializer takes them from this trusted callback.
 */
export type CreatorAssetBytesResolver = (
  assetId: CreatorAssetId,
) => Uint8Array | undefined | Promise<Uint8Array | undefined>

/** Optional external name-collision resolver, e.g. `"新規"` -> `"新規(1)"`. */
export type CgnlpProjectNameResolver = (candidate: string) => string

export interface SerializeCgnlpOptions {
  /** Creator version persisted into `project.json` on a successful save. */
  readonly creatorVersion: string
  /** Supplies Asset binary content by CreatorAssetId. */
  readonly resolveAssetBytes: CreatorAssetBytesResolver
  /** User-supplied name for this save; empty or absent falls back to `"新規"`. */
  readonly requestedProjectName?: string | null
  /** Optional collision resolver applied to the name established for this save. */
  readonly resolveProjectName?: CgnlpProjectNameResolver
  /** Injectable clock; enables a deterministic `updatedAt`. */
  readonly now?: () => Date
}

export interface SerializeCgnlpSuccess {
  readonly ok: true
  /** The saved project with advanced metadata; deeply frozen and independent of the input. */
  readonly project: CreatorProject
  /** The `.cgnlp` v1 ZIP archive. */
  readonly bytes: Uint8Array
}

export interface SerializeCgnlpFailure {
  readonly ok: false
  /** The exact input reference; a failed export never advances or mutates the project. */
  readonly project: CreatorProject
  readonly error: CgnlpExportError
}

export type SerializeCgnlpResult = SerializeCgnlpSuccess | SerializeCgnlpFailure
