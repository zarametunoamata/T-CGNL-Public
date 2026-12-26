import {
  DECK_LIBRARY_DB_NAME,
  DECK_LIBRARY_DB_VERSION,
  DECK_LIBRARY_PROJECT_NAME_INDEX,
  DECK_LIBRARY_STORE,
  libraryFail,
  libraryOk,
  type DeckLibraryErrorCode,
  type DeckLibraryId,
  type DeckLibraryRecord,
  type DeckLibraryRecordSummary,
  type DeckLibraryResult,
  summarizeDeckLibraryRecord,
} from './model'
import type { DeckLibraryRepository } from './repository'
import { deckLibraryRecordsEqual } from './repository'

export interface IndexedDbDeckLibraryOptions {
  /** Injectable IndexedDB factory (defaults to `globalThis.indexedDB`). */
  readonly indexedDB?: IDBFactory
}

/** Turns a DOMException / unknown into a stable Library error code + message. */
function classifyDbError(
  error: unknown,
  fallback: DeckLibraryErrorCode,
): DeckLibraryResult<never> {
  const name = error instanceof DOMException ? error.name : ''
  if (name === 'QuotaExceededError') {
    return libraryFail('LIBRARY_QUOTA_EXCEEDED', 'The browser storage quota is exhausted')
  }
  const message =
    error instanceof Error && error.message.length > 0
      ? error.message
      : 'IndexedDB reported an unspecified failure'
  return libraryFail(fallback, message)
}

/**
 * IndexedDB-backed {@link DeckLibraryRepository}. Uses only the browser's
 * standard IndexedDB API (no wrapper dependency). Every method opens a fresh
 * connection, runs one transaction, resolves the result on
 * `transaction.complete` (not merely on the request), and always resolves — an
 * open failure, an abort, a request error, or a `QuotaExceededError` all come
 * back as a `DeckLibraryResult` failure.
 */
export function createIndexedDbDeckLibraryRepository(
  options: IndexedDbDeckLibraryOptions = {},
): DeckLibraryRepository {
  const factory = options.indexedDB ?? globalThisIndexedDB()

  function openDb(): Promise<DeckLibraryResult<IDBDatabase>> {
    if (!factory) {
      return Promise.resolve(
        libraryFail('LIBRARY_UNAVAILABLE', 'IndexedDB is not available in this environment'),
      )
    }
    return new Promise((resolve) => {
      let settled = false
      const settle = (result: DeckLibraryResult<IDBDatabase>): void => {
        if (settled) return
        settled = true
        resolve(result)
      }
      let request: IDBOpenDBRequest
      try {
        request = factory.open(DECK_LIBRARY_DB_NAME, DECK_LIBRARY_DB_VERSION)
      } catch (error) {
        settle(classifyDbError(error, 'LIBRARY_OPEN_FAILED'))
        return
      }
      request.onupgradeneeded = () => {
        const db = request.result
        if (!db.objectStoreNames.contains(DECK_LIBRARY_STORE)) {
          const store = db.createObjectStore(DECK_LIBRARY_STORE, { keyPath: 'libraryId' })
          store.createIndex(DECK_LIBRARY_PROJECT_NAME_INDEX, 'projectName', { unique: false })
        }
      }
      request.onsuccess = () => settle(libraryOk(request.result))
      request.onerror = () =>
        settle(classifyDbError(request.error, 'LIBRARY_OPEN_FAILED'))
      request.onblocked = () =>
        settle(libraryFail('LIBRARY_OPEN_FAILED', 'The Deck Library database is blocked by another tab'))
    })
  }

  /**
   * Runs `work` inside one transaction and resolves after the transaction
   * completes. `work` fills `captured.value` synchronously via request
   * callbacks; the resolved value is that capture once `oncomplete` fires.
   */
  function runTransaction<T>(
    mode: IDBTransactionMode,
    failureCode: DeckLibraryErrorCode,
    work: (store: IDBObjectStore, capture: (value: T) => void) => void,
  ): Promise<DeckLibraryResult<T>> {
    return openDb().then((opened) => {
      if (!opened.ok) return opened
      const db = opened.value
      return new Promise<DeckLibraryResult<T>>((resolve) => {
        let settled = false
        let captured: { value: T } | null = null
        const settle = (result: DeckLibraryResult<T>): void => {
          if (settled) return
          settled = true
          try {
            db.close()
          } catch {
            /* best effort */
          }
          resolve(result)
        }
        let transaction: IDBTransaction
        try {
          transaction = db.transaction(DECK_LIBRARY_STORE, mode)
        } catch (error) {
          settle(classifyDbError(error, failureCode))
          return
        }
        transaction.oncomplete = () => {
          settle(libraryOk((captured ? captured.value : undefined) as T))
        }
        transaction.onabort = () => settle(classifyDbError(transaction.error, failureCode))
        transaction.onerror = () => settle(classifyDbError(transaction.error, failureCode))
        try {
          work(transaction.objectStore(DECK_LIBRARY_STORE), (value) => {
            captured = { value }
          })
        } catch (error) {
          try {
            transaction.abort()
          } catch {
            /* the abort handler still settles */
          }
          settle(classifyDbError(error, failureCode))
        }
      })
    })
  }

  return {
    async list(): Promise<DeckLibraryResult<readonly DeckLibraryRecordSummary[]>> {
      const result = await runTransaction<DeckLibraryRecord[]>(
        'readonly',
        'LIBRARY_READ_FAILED',
        (store, capture) => {
          const request = store.getAll()
          request.onsuccess = () => capture((request.result as DeckLibraryRecord[]) ?? [])
          request.onerror = () => {
            throw request.error ?? new Error('getAll failed')
          }
        },
      )
      if (!result.ok) return result
      const summaries = result.value
        .map(summarizeDeckLibraryRecord)
        .sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0))
      return libraryOk(summaries)
    },

    get(libraryId: DeckLibraryId): Promise<DeckLibraryResult<DeckLibraryRecord | null>> {
      return runTransaction<DeckLibraryRecord | null>(
        'readonly',
        'LIBRARY_READ_FAILED',
        (store, capture) => {
          const request = store.get(libraryId)
          request.onsuccess = () =>
            capture((request.result as DeckLibraryRecord | undefined) ?? null)
          request.onerror = () => {
            throw request.error ?? new Error('get failed')
          }
        },
      )
    },

    put(record: DeckLibraryRecord): Promise<DeckLibraryResult<void>> {
      return runTransaction<void>('readwrite', 'LIBRARY_WRITE_FAILED', (store) => {
        const request = store.put(record)
        request.onerror = () => {
          throw request.error ?? new Error('put failed')
        }
      })
    },

    putIfUnchanged(
      record: DeckLibraryRecord,
      expected: DeckLibraryRecord | null,
    ): Promise<DeckLibraryResult<boolean>> {
      return runTransaction<boolean>('readwrite', 'LIBRARY_WRITE_FAILED', (store, capture) => {
        const readRequest = store.get(record.libraryId)
        readRequest.onsuccess = () => {
          const current = (readRequest.result as DeckLibraryRecord | undefined) ?? null
          if (!deckLibraryRecordsEqual(current, expected)) {
            capture(false)
            return
          }
          const writeRequest = store.put(record)
          // Capturing synchronously after queueing the request is safe: the
          // transaction only resolves on `complete`; a request error aborts it.
          capture(true)
          writeRequest.onerror = () => {
            throw writeRequest.error ?? new Error('conditional put failed')
          }
        }
        readRequest.onerror = () => {
          throw readRequest.error ?? new Error('conditional read failed')
        }
      })
    },

    delete(libraryId: DeckLibraryId): Promise<DeckLibraryResult<void>> {
      return runTransaction<void>('readwrite', 'LIBRARY_DELETE_FAILED', (store) => {
        const request = store.delete(libraryId)
        request.onerror = () => {
          throw request.error ?? new Error('delete failed')
        }
      })
    },
  }
}

function globalThisIndexedDB(): IDBFactory | undefined {
  return (globalThis as { indexedDB?: IDBFactory }).indexedDB
}
