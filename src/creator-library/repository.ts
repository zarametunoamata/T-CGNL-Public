import type {
  DeckLibraryId,
  DeckLibraryRecord,
  DeckLibraryRecordSummary,
  DeckLibraryResult,
} from './model'

/**
 * The persistence boundary for the Deck Library. Application code and (later)
 * React UI depend only on this interface — never on IndexedDB directly — so the
 * store can be swapped for an in-memory fake in tests and, in principle, for
 * another backend later.
 *
 * Every method resolves to a {@link DeckLibraryResult}: a storage failure is a
 * value, never a rejected promise, and a promise here never stays pending.
 */
export interface DeckLibraryRepository {
  /** All entries as listing rows (no archive bytes), newest `updatedAt` first. */
  list(): Promise<DeckLibraryResult<readonly DeckLibraryRecordSummary[]>>
  /** One full entry, or `null` when the id is unknown. */
  get(libraryId: DeckLibraryId): Promise<DeckLibraryResult<DeckLibraryRecord | null>>
  /** Insert or overwrite the entry keyed by `record.libraryId`. */
  put(record: DeckLibraryRecord): Promise<DeckLibraryResult<void>>
  /**
   * Atomically write `record` only when the currently stored entry is exactly
   * `expected`. Passing `null` means "create only while absent". The comparison
   * and write must share one storage transaction so a delete/update cannot land
   * between them. `false` is an expected concurrency conflict, not an adapter
   * failure.
   */
  putIfUnchanged(
    record: DeckLibraryRecord,
    expected: DeckLibraryRecord | null,
  ): Promise<DeckLibraryResult<boolean>>
  /** Remove the entry; succeeds even when the id is already absent. */
  delete(libraryId: DeckLibraryId): Promise<DeckLibraryResult<void>>
}

/** Value comparison used by conditional-write repository implementations. */
export function deckLibraryRecordsEqual(
  left: DeckLibraryRecord | null,
  right: DeckLibraryRecord | null,
): boolean {
  if (left === null || right === null) return left === right
  if (
    left.libraryId !== right.libraryId ||
    left.projectId !== right.projectId ||
    left.projectName !== right.projectName ||
    left.createdAt !== right.createdAt ||
    left.updatedAt !== right.updatedAt ||
    left.tags.length !== right.tags.length ||
    left.cgnlpBytes.byteLength !== right.cgnlpBytes.byteLength
  ) {
    return false
  }
  for (let index = 0; index < left.tags.length; index += 1) {
    if (left.tags[index] !== right.tags[index]) return false
  }
  for (let index = 0; index < left.cgnlpBytes.byteLength; index += 1) {
    if (left.cgnlpBytes[index] !== right.cgnlpBytes[index]) return false
  }
  return true
}
