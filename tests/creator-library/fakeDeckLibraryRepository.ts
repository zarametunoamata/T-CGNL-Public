import {
  deckLibraryRecordsEqual,
  libraryFail,
  libraryOk,
  summarizeDeckLibraryRecord,
  type DeckLibraryErrorCode,
  type DeckLibraryId,
  type DeckLibraryRecord,
  type DeckLibraryRepository,
  type DeckLibraryResult,
} from '../../src/creator-library'

type FailPoint = 'list' | 'get' | 'put' | 'delete'

export interface FakeDeckLibraryRepositoryOptions {
  /** Force this operation to fail. */
  readonly failOn?: FailPoint
  readonly failCode?: DeckLibraryErrorCode
}

export interface FakeDeckLibraryRepository extends DeckLibraryRepository {
  /** Direct view of stored records (deep copies), for assertions. */
  readonly snapshot: () => DeckLibraryRecord[]
  readonly count: () => number
}

function clone(record: DeckLibraryRecord): DeckLibraryRecord {
  return {
    ...record,
    cgnlpBytes: record.cgnlpBytes.slice(),
    tags: [...record.tags],
  }
}

/**
 * In-memory {@link DeckLibraryRepository} for application-logic tests: no
 * IndexedDB, records copied on write and read exactly as the real adapter
 * isolates them, and an optional forced failure per operation.
 */
export function createFakeDeckLibraryRepository(
  options: FakeDeckLibraryRepositoryOptions = {},
): FakeDeckLibraryRepository {
  const store = new Map<string, DeckLibraryRecord>()
  const failCode = options.failCode ?? 'LIBRARY_WRITE_FAILED'

  function maybeFail<T>(point: FailPoint): DeckLibraryResult<T> | null {
    return options.failOn === point
      ? libraryFail<T>(failCode, `forced ${point} failure`)
      : null
  }

  return {
    list: () =>
      Promise.resolve(
        maybeFail<readonly ReturnType<typeof summarizeDeckLibraryRecord>[]>('list') ??
          libraryOk(
            [...store.values()]
              .map(summarizeDeckLibraryRecord)
              .sort((a, b) =>
                a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0,
              ),
          ),
      ),
    get: (libraryId: DeckLibraryId) =>
      Promise.resolve(
        maybeFail<DeckLibraryRecord | null>('get') ??
          libraryOk(store.has(libraryId) ? clone(store.get(libraryId)!) : null),
      ),
    put: (record: DeckLibraryRecord) => {
      const failure = maybeFail<void>('put')
      if (failure) return Promise.resolve(failure)
      store.set(record.libraryId, clone(record))
      return Promise.resolve(libraryOk<void>(undefined))
    },
    putIfUnchanged: (record: DeckLibraryRecord, expected: DeckLibraryRecord | null) => {
      const failure = maybeFail<boolean>('put')
      if (failure) return Promise.resolve(failure)
      const current = store.has(record.libraryId) ? store.get(record.libraryId)! : null
      if (!deckLibraryRecordsEqual(current, expected)) {
        return Promise.resolve(libraryOk(false))
      }
      store.set(record.libraryId, clone(record))
      return Promise.resolve(libraryOk(true))
    },
    delete: (libraryId: DeckLibraryId) => {
      const failure = maybeFail<void>('delete')
      if (failure) return Promise.resolve(failure)
      store.delete(libraryId)
      return Promise.resolve(libraryOk<void>(undefined))
    },
    snapshot: () => [...store.values()].map(clone),
    count: () => store.size,
  }
}
