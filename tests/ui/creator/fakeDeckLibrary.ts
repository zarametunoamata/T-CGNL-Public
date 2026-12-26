import {
  asDeckLibraryId,
  deckLibraryRecordsEqual,
  libraryFail,
  libraryOk,
  summarizeDeckLibraryRecord,
  type DeckLibraryErrorCode,
  type DeckLibraryId,
  type DeckLibraryRecord,
  type DeckLibraryRepository,
  type DeckLibraryResult,
} from '../../../src/creator-library'
import { serializeCgnlp } from '../../../src/creator-export'
import {
  applySessionOperation,
  confirmSessionProjectName,
  createCreatorSession,
} from '../../../src/ui/creator/creatorSession'

type FailPoint = 'list' | 'get' | 'put' | 'delete'

export interface FakeDeckLibrary extends DeckLibraryRepository {
  readonly records: () => DeckLibraryRecord[]
  readonly setFail: (point: FailPoint | null, code?: DeckLibraryErrorCode) => void
  readonly seed: (record: DeckLibraryRecord) => void
  /**
   * Make the next write hang before its storage transaction/atomic section
   * until `releasePut()` — for reproducing a pre-put async race.
   */
  readonly holdNextPut: () => void
  readonly isPutHeld: () => boolean
  readonly releasePut: () => void
  /** Make the next `delete` hang until `releaseDelete()` — same, for delete races. */
  readonly holdNextDelete: () => void
  readonly isDeleteHeld: () => boolean
  readonly releaseDelete: () => void
}

function clone(record: DeckLibraryRecord): DeckLibraryRecord {
  return { ...record, cgnlpBytes: record.cgnlpBytes.slice(), tags: [...record.tags] }
}

export function createFakeDeckLibrary(): FakeDeckLibrary {
  const store = new Map<string, DeckLibraryRecord>()
  let failPoint: FailPoint | null = null
  let failCode: DeckLibraryErrorCode = 'LIBRARY_WRITE_FAILED'
  let holdNext = false
  let heldRelease: (() => void) | null = null
  let holdNextDeleteFlag = false
  let heldDeleteRelease: (() => void) | null = null

  function guard<T>(point: FailPoint): DeckLibraryResult<T> | null {
    return failPoint === point ? libraryFail<T>(failCode, `forced ${point} failure`) : null
  }

  return {
    list: () =>
      Promise.resolve(
        guard<readonly ReturnType<typeof summarizeDeckLibraryRecord>[]>('list') ??
          libraryOk(
            [...store.values()]
              .map(summarizeDeckLibraryRecord)
              .sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0)),
          ),
      ),
    get: (id: DeckLibraryId) =>
      Promise.resolve(
        guard<DeckLibraryRecord | null>('get') ??
          libraryOk(store.has(id) ? clone(store.get(id)!) : null),
      ),
    put: (record: DeckLibraryRecord) => {
      const failure = guard<void>('put')
      if (failure) return Promise.resolve(failure)
      const commit = (): void => {
        store.set(record.libraryId, clone(record))
      }
      if (holdNext) {
        holdNext = false
        return new Promise<DeckLibraryResult<void>>((resolve) => {
          heldRelease = () => {
            heldRelease = null
            commit()
            resolve(libraryOk<void>(undefined))
          }
        })
      }
      commit()
      return Promise.resolve(libraryOk<void>(undefined))
    },
    putIfUnchanged: (record: DeckLibraryRecord, expected: DeckLibraryRecord | null) => {
      const failure = guard<boolean>('put')
      if (failure) return Promise.resolve(failure)
      const commit = (): boolean => {
        const current = store.has(record.libraryId) ? store.get(record.libraryId)! : null
        if (!deckLibraryRecordsEqual(current, expected)) return false
        store.set(record.libraryId, clone(record))
        return true
      }
      if (holdNext) {
        holdNext = false
        return new Promise<DeckLibraryResult<boolean>>((resolve) => {
          heldRelease = () => {
            heldRelease = null
            resolve(libraryOk(commit()))
          }
        })
      }
      return Promise.resolve(libraryOk(commit()))
    },
    delete: (id: DeckLibraryId) => {
      const failure = guard<void>('delete')
      if (failure) return Promise.resolve(failure)
      const commit = (): void => {
        store.delete(id)
      }
      if (holdNextDeleteFlag) {
        holdNextDeleteFlag = false
        return new Promise<DeckLibraryResult<void>>((resolve) => {
          heldDeleteRelease = () => {
            heldDeleteRelease = null
            commit()
            resolve(libraryOk<void>(undefined))
          }
        })
      }
      commit()
      return Promise.resolve(libraryOk<void>(undefined))
    },
    records: () => [...store.values()].map(clone),
    setFail: (point, code) => {
      failPoint = point
      if (code) failCode = code
    },
    seed: (record) => store.set(record.libraryId, clone(record)),
    holdNextPut: () => {
      holdNext = true
    },
    isPutHeld: () => heldRelease !== null,
    releasePut: () => heldRelease?.(),
    holdNextDelete: () => {
      holdNextDeleteFlag = true
    },
    isDeleteHeld: () => heldDeleteRelease !== null,
    releaseDelete: () => heldDeleteRelease?.(),
  }
}

let seedIndex = 0

/** Builds a valid stored deck record (real `.cgnlp v2` bytes) for seeding. */
export async function makeLibraryRecord(options: {
  libraryId?: string
  name: string
  tags?: readonly string[]
  updatedAt?: string
}): Promise<DeckLibraryRecord> {
  const batch = seedIndex++
  const suffix = batch.toString(16).padStart(12, '0')
  let seq = 0
  const runtime = {
    createUuid: () =>
      `5eed0000-0000-4000-8000-${(batch * 1000 + seq++).toString(16).padStart(12, '0')}`,
    now: () => new Date('2026-09-06T00:00:00.000Z'),
  }
  let session = createCreatorSession(runtime)
  const added = applySessionOperation(session, { type: 'addCardContent' })
  session = added.ok ? added.session : session
  const named = confirmSessionProjectName(session, options.name)
  session = named.ok ? named.session : session

  const serialized = await serializeCgnlp(session.project, {
    creatorVersion: '0.4.0',
    resolveAssetBytes: session.assets.toResolver(),
    requestedProjectName: options.name,
    now: () => new Date('2026-09-06T00:00:00.000Z'),
  })
  if (!serialized.ok) throw new Error(`seed serialize failed: ${serialized.error.code}`)

  return {
    libraryId: asDeckLibraryId(
      options.libraryId ?? `1eeb0000-0000-4000-8000-${suffix}`,
    ),
    projectId: serialized.project.projectId,
    projectName: serialized.project.projectName ?? options.name,
    cgnlpBytes: serialized.bytes,
    createdAt: '2026-09-06T00:00:00.000Z',
    updatedAt: options.updatedAt ?? '2026-09-06T00:00:00.000Z',
    tags: options.tags ? [...options.tags] : [],
  }
}
