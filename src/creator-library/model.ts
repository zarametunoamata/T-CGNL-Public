import { isUuidV4 } from '../creator'

/**
 * Identity of one Deck Library entry. Deliberately distinct from a Creator
 * `ProjectId`: the same Project (same `.cgnlp`) can live in the Library under
 * several `libraryId`s once duplicate / backup / re-import land in a later
 * Stage. A `libraryId` is a UUID v4, reusing the Creator id convention.
 */
export type DeckLibraryId = string & { readonly __brand: 'DeckLibraryId' }

export function asDeckLibraryId(value: string): DeckLibraryId {
  if (!isUuidV4(value)) {
    throw new Error(`${value} is not a valid DeckLibraryId (UUID v4)`)
  }
  return value as DeckLibraryId
}

/**
 * One stored deck. `cgnlpBytes` is the single source of truth for deck content
 * — it is a complete `.cgnlp v2` archive, so every Library read goes back
 * through the existing import / validation / migration / Asset-integrity path.
 * Everything else on the record is a search / display snapshot kept *beside*
 * the bytes, never re-derived into its own schema.
 */
export interface DeckLibraryRecord {
  readonly libraryId: DeckLibraryId
  /** Creator `ProjectId` taken from the stored `.cgnlp` at save time. */
  readonly projectId: string
  /** Display / search snapshot of the Project name (`''` when unnamed). */
  readonly projectName: string
  /** The complete `.cgnlp v2` archive — the authoritative deck content. */
  readonly cgnlpBytes: Uint8Array
  /** ISO 8601. Set once when the entry is first written. */
  readonly createdAt: string
  /** ISO 8601. Advanced on every overwrite. */
  readonly updatedAt: string
  /** Free-form labels for a future search / filter UI (Stage 8-4C). */
  readonly tags: readonly string[]
}

/** A Library listing row: every field except the (potentially large) archive bytes. */
export type DeckLibraryRecordSummary = Omit<DeckLibraryRecord, 'cgnlpBytes'>

export function summarizeDeckLibraryRecord(record: DeckLibraryRecord): DeckLibraryRecordSummary {
  return {
    libraryId: record.libraryId,
    projectId: record.projectId,
    projectName: record.projectName,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    tags: record.tags,
  }
}

export type DeckLibraryErrorCode =
  | 'LIBRARY_OPEN_FAILED'
  | 'LIBRARY_READ_FAILED'
  | 'LIBRARY_WRITE_FAILED'
  | 'LIBRARY_WRITE_CONFLICT'
  | 'LIBRARY_DELETE_FAILED'
  | 'LIBRARY_QUOTA_EXCEEDED'
  | 'LIBRARY_UNAVAILABLE'

export interface DeckLibraryError {
  readonly code: DeckLibraryErrorCode
  readonly message: string
}

export type DeckLibraryResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: DeckLibraryError }

export function libraryOk<T>(value: T): DeckLibraryResult<T> {
  return { ok: true, value }
}

export function libraryFail<T>(
  code: DeckLibraryErrorCode,
  message: string,
): DeckLibraryResult<T> {
  return { ok: false, error: { code, message } }
}

/**
 * IndexedDB coordinates. Declared once here so no magic string is repeated in
 * the adapter, tests, or a future migration.
 */
export const DECK_LIBRARY_DB_NAME = 't-cgnl-deck-library'
export const DECK_LIBRARY_DB_VERSION = 1
export const DECK_LIBRARY_STORE = 'decks'
export const DECK_LIBRARY_PROJECT_NAME_INDEX = 'by-project-name'
