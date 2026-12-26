import { describe, expect, it } from 'vitest'
import {
  asDeckLibraryId,
  createIndexedDbDeckLibraryRepository,
  DECK_LIBRARY_DB_NAME,
  DECK_LIBRARY_DB_VERSION,
  DECK_LIBRARY_STORE,
  type DeckLibraryRecord,
} from '../../src/creator-library'

const LIB_ID = asDeckLibraryId('cc000000-0000-4000-8000-000000000001')

function record(over: Partial<DeckLibraryRecord> = {}): DeckLibraryRecord {
  return {
    libraryId: LIB_ID,
    projectId: '00000000-0000-4000-8000-0000000000aa',
    projectName: 'Deck',
    cgnlpBytes: new Uint8Array([1, 2, 3]),
    createdAt: '2026-09-06T00:00:00.000Z',
    updatedAt: '2026-09-06T00:00:00.000Z',
    tags: [],
    ...over,
  }
}

/* ------------------------------------------------------------------ *
 * A tiny hand-rolled IndexedDB stand-in built from plain objects — just
 * enough surface for the adapter (open + onupgradeneeded, one object
 * store, put/get/getAll/delete requests, transaction oncomplete/onabort).
 * No dependency, no classes (erasableSyntaxOnly-safe).
 * ------------------------------------------------------------------ */

type Listener = (() => void) | null

function fire(fn: Listener): void {
  if (fn) queueMicrotask(fn)
}

interface FakeReq {
  onsuccess: Listener
  onerror: Listener
  result: unknown
  error: DOMException | null
}

function makeReq(): FakeReq {
  return { onsuccess: null, onerror: null, result: undefined, error: null }
}

interface FakeTxn {
  oncomplete: Listener
  onabort: Listener
  onerror: Listener
  error: DOMException | null
  objectStore: () => FakeStore
  abort: () => void
}

interface FakeStore {
  createIndex: () => void
  put: (value: DeckLibraryRecord) => FakeReq
  get: (key: string) => FakeReq
  getAll: () => FakeReq
  delete: (key: string) => FakeReq
}

function makeStore(data: Map<string, unknown>, txn: { aborted: boolean; abort: (n: string) => void }, mode: IDBTransactionMode): FakeStore {
  return {
    createIndex: () => undefined,
    put: (value) => {
      const req = makeReq()
      if (mode === 'readonly') {
        req.error = new DOMException('read only', 'ReadOnlyError')
        txn.abort('ReadOnlyError')
        fire(() => req.onerror?.())
        return req
      }
      data.set(value.libraryId, structuredClone(value))
      fire(() => req.onsuccess?.())
      return req
    },
    get: (key) => {
      const req = makeReq()
      req.result = data.has(key) ? structuredClone(data.get(key)) : undefined
      fire(() => req.onsuccess?.())
      return req
    },
    getAll: () => {
      const req = makeReq()
      req.result = [...data.values()].map((v) => structuredClone(v))
      fire(() => req.onsuccess?.())
      return req
    },
    delete: (key) => {
      const req = makeReq()
      data.delete(key)
      fire(() => req.onsuccess?.())
      return req
    },
  }
}

function makeTxn(data: Map<string, unknown>, mode: IDBTransactionMode): FakeTxn {
  const state = { aborted: false, abort: (() => undefined) as (name: string) => void }
  const txn: FakeTxn = {
    oncomplete: null,
    onabort: null,
    onerror: null,
    error: null,
    objectStore: () => makeStore(data, state, mode),
    abort: () => state.abort('AbortError'),
  }
  state.abort = (name: string) => {
    if (state.aborted) return
    state.aborted = true
    txn.error = new DOMException(name, name)
    fire(() => txn.onabort?.())
  }
  queueMicrotask(() => {
    queueMicrotask(() => {
      if (!state.aborted) txn.oncomplete?.()
    })
  })
  return txn
}

function makeDb(data: Map<string, unknown>): IDBDatabase {
  const names = new Set<string>()
  return {
    objectStoreNames: { contains: (n: string) => names.has(n) },
    createObjectStore: (n: string) => {
      names.add(n)
      return makeStore(data, { aborted: false, abort: () => undefined }, 'versionchange')
    },
    transaction: (_store: string, mode: IDBTransactionMode) => makeTxn(data, mode),
    close: () => undefined,
  } as unknown as IDBDatabase
}

function fakeIndexedDB(opts: { openFails?: boolean } = {}): IDBFactory {
  const data = new Map<string, unknown>()
  return {
    open: (name: string, version?: number) => {
      expect(name).toBe(DECK_LIBRARY_DB_NAME)
      expect(version).toBe(DECK_LIBRARY_DB_VERSION)
      const req = {
        onupgradeneeded: null as Listener,
        onsuccess: null as Listener,
        onerror: null as Listener,
        onblocked: null as Listener,
        result: undefined as unknown,
        error: null as DOMException | null,
      }
      queueMicrotask(() => {
        if (opts.openFails) {
          req.error = new DOMException('open blew up', 'UnknownError')
          req.onerror?.()
          return
        }
        req.result = makeDb(data)
        req.onupgradeneeded?.()
        req.onsuccess?.()
      })
      return req as unknown as IDBOpenDBRequest
    },
  } as unknown as IDBFactory
}

describe('createIndexedDbDeckLibraryRepository — environment guard', () => {
  it('returns LIBRARY_UNAVAILABLE when no IndexedDB factory exists', async () => {
    const repo = createIndexedDbDeckLibraryRepository({ indexedDB: undefined })
    const result = await repo.list()
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error.code).toBe('LIBRARY_UNAVAILABLE')
  })
})

describe('createIndexedDbDeckLibraryRepository — open failure', () => {
  it('maps an open error to LIBRARY_OPEN_FAILED without hanging', async () => {
    const repo = createIndexedDbDeckLibraryRepository({ indexedDB: fakeIndexedDB({ openFails: true }) })
    const result = await repo.put(record())
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error.code).toBe('LIBRARY_OPEN_FAILED')
  })
})

describe('createIndexedDbDeckLibraryRepository — happy path against a fake IDB', () => {
  it('creates the store on upgrade, then put / get / list / delete round-trip', async () => {
    const repo = createIndexedDbDeckLibraryRepository({ indexedDB: fakeIndexedDB() })

    expect((await repo.put(record({ projectName: 'Stored' }))).ok).toBe(true)

    const got = await repo.get(LIB_ID)
    expect(got.ok).toBe(true)
    if (!got.ok || got.value === null) throw new Error('expected a record')
    expect(got.value.projectName).toBe('Stored')
    expect([...got.value.cgnlpBytes]).toEqual([1, 2, 3])

    const list = await repo.list()
    expect(list.ok && list.value.length).toBe(1)

    expect((await repo.delete(LIB_ID)).ok).toBe(true)
    const gone = await repo.get(LIB_ID)
    expect(gone.ok && gone.value).toBeNull()
  })

  it('checks the expected record and writes within one readwrite transaction', async () => {
    const repo = createIndexedDbDeckLibraryRepository({ indexedDB: fakeIndexedDB() })
    const first = record({ projectName: 'First' })
    const second = record({
      projectName: 'Second',
      updatedAt: '2026-09-06T01:00:00.000Z',
    })

    expect(await repo.putIfUnchanged(first, null)).toEqual({ ok: true, value: true })
    expect(await repo.putIfUnchanged(second, null)).toEqual({ ok: true, value: false })
    expect(await repo.putIfUnchanged(second, first)).toEqual({ ok: true, value: true })
    expect(await repo.putIfUnchanged(first, first)).toEqual({ ok: true, value: false })

    expect((await repo.delete(LIB_ID)).ok).toBe(true)
    expect(await repo.putIfUnchanged(second, second)).toEqual({ ok: true, value: false })
    const gone = await repo.get(LIB_ID)
    expect(gone.ok && gone.value).toBeNull()
  })
})

it('declares a stable object store name', () => {
  expect(DECK_LIBRARY_STORE).toBe('decks')
})
