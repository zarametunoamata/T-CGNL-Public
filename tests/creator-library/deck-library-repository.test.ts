import { describe, expect, it } from 'vitest'
import {
  asDeckLibraryId,
  summarizeDeckLibraryRecord,
  type DeckLibraryId,
  type DeckLibraryRecord,
} from '../../src/creator-library'
import { createFakeDeckLibraryRepository } from './fakeDeckLibraryRepository'

const ID_A = asDeckLibraryId('11111111-1111-4111-8111-111111111111')
const ID_B = asDeckLibraryId('22222222-2222-4222-8222-222222222222')
const MISSING = asDeckLibraryId('99999999-9999-4999-8999-999999999999')

function record(
  libraryId: DeckLibraryId,
  over: Partial<DeckLibraryRecord> = {},
): DeckLibraryRecord {
  return {
    libraryId,
    projectId: '00000000-0000-4000-8000-0000000000aa',
    projectName: 'Deck',
    cgnlpBytes: new Uint8Array([1, 2, 3, 4]),
    createdAt: '2026-09-06T00:00:00.000Z',
    updatedAt: '2026-09-06T00:00:00.000Z',
    tags: [],
    ...over,
  }
}

describe('DeckLibraryRepository contract (via the in-memory fake)', () => {
  it('put then get returns an equal, independent record', async () => {
    const repo = createFakeDeckLibraryRepository()
    const written = record(ID_A, { cgnlpBytes: new Uint8Array([9, 8, 7]) })
    expect((await repo.put(written)).ok).toBe(true)

    const read = await repo.get(ID_A)
    expect(read.ok).toBe(true)
    if (!read.ok || read.value === null) throw new Error('expected a record')
    expect(read.value).toEqual(written)
    // Mutating the returned bytes must not affect the store.
    read.value.cgnlpBytes[0] = 0
    const readAgain = await repo.get(ID_A)
    if (!readAgain.ok || readAgain.value === null) throw new Error('expected a record')
    expect([...readAgain.value.cgnlpBytes]).toEqual([9, 8, 7])
  })

  it('put with an existing libraryId overwrites in place', async () => {
    const repo = createFakeDeckLibraryRepository()
    await repo.put(record(ID_A, { projectName: 'First', updatedAt: '2026-09-06T00:00:00.000Z' }))
    await repo.put(record(ID_A, { projectName: 'Second', updatedAt: '2026-09-06T01:00:00.000Z' }))

    expect(repo.count()).toBe(1)
    const read = await repo.get(ID_A)
    if (!read.ok || read.value === null) throw new Error('expected a record')
    expect(read.value.projectName).toBe('Second')
  })

  it('putIfUnchanged atomically distinguishes create, update, conflict, and deleted records', async () => {
    const repo = createFakeDeckLibraryRepository()
    const first = record(ID_A, { projectName: 'First' })
    const second = record(ID_A, {
      projectName: 'Second',
      updatedAt: '2026-09-06T01:00:00.000Z',
    })

    expect(await repo.putIfUnchanged(first, null)).toEqual({ ok: true, value: true })
    // `null` is create-only; it cannot overwrite an existing id.
    expect(await repo.putIfUnchanged(second, null)).toEqual({ ok: true, value: false })
    expect(await repo.putIfUnchanged(second, first)).toEqual({ ok: true, value: true })
    // A stale snapshot cannot overwrite the newer record.
    expect(await repo.putIfUnchanged(first, first)).toEqual({ ok: true, value: false })

    expect((await repo.delete(ID_A)).ok).toBe(true)
    // An existing-record update never interprets absence as permission to create.
    expect(await repo.putIfUnchanged(second, second)).toEqual({ ok: true, value: false })
    expect(repo.count()).toBe(0)
  })

  it('list returns every record as a summary without bytes, newest updatedAt first', async () => {
    const repo = createFakeDeckLibraryRepository()
    await repo.put(record(ID_A, { updatedAt: '2026-09-06T00:00:00.000Z' }))
    await repo.put(record(ID_B, { updatedAt: '2026-09-06T05:00:00.000Z' }))

    const list = await repo.list()
    expect(list.ok).toBe(true)
    if (!list.ok) throw new Error('expected a list')
    expect(list.value.map((row) => row.libraryId)).toEqual([ID_B, ID_A])
    expect(list.value[0]).not.toHaveProperty('cgnlpBytes')
    expect(list.value[0]).toEqual(
      summarizeDeckLibraryRecord(record(ID_B, { updatedAt: '2026-09-06T05:00:00.000Z' })),
    )
  })

  it('delete removes the record; a later get returns null', async () => {
    const repo = createFakeDeckLibraryRepository()
    await repo.put(record(ID_A))
    expect((await repo.delete(ID_A)).ok).toBe(true)

    const read = await repo.get(ID_A)
    expect(read.ok).toBe(true)
    if (!read.ok) throw new Error('expected ok')
    expect(read.value).toBeNull()
  })

  it('get and delete are safe for an unknown libraryId', async () => {
    const repo = createFakeDeckLibraryRepository()
    const read = await repo.get(MISSING)
    expect(read.ok).toBe(true)
    if (!read.ok) throw new Error('expected ok')
    expect(read.value).toBeNull()
    expect((await repo.delete(MISSING)).ok).toBe(true)
  })

  it('surfaces a forced storage failure as a Result, never a rejection', async () => {
    const repo = createFakeDeckLibraryRepository({ failOn: 'put', failCode: 'LIBRARY_QUOTA_EXCEEDED' })
    const written = await repo.put(record(ID_A))
    expect(written.ok).toBe(false)
    if (written.ok) throw new Error('expected failure')
    expect(written.error.code).toBe('LIBRARY_QUOTA_EXCEEDED')
    expect(repo.count()).toBe(0)
  })
})

describe('DeckLibraryRecord — metadata lives beside the bytes', () => {
  it('keeps projectId, projectName, timestamps and tags independent of cgnlpBytes', async () => {
    const repo = createFakeDeckLibraryRepository()
    const written = record(ID_A, {
      projectId: '00000000-0000-4000-8000-00000000abcd',
      projectName: 'Named Deck',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-02-02T00:00:00.000Z',
      tags: ['aggro', 'wip'],
      cgnlpBytes: new Uint8Array([1]),
    })
    await repo.put(written)

    const read = await repo.get(ID_A)
    if (!read.ok || read.value === null) throw new Error('expected a record')
    expect(read.value.projectId).toBe('00000000-0000-4000-8000-00000000abcd')
    expect(read.value.projectName).toBe('Named Deck')
    expect(read.value.createdAt).toBe('2026-01-01T00:00:00.000Z')
    expect(read.value.updatedAt).toBe('2026-02-02T00:00:00.000Z')
    expect(read.value.tags).toEqual(['aggro', 'wip'])
    expect([...read.value.cgnlpBytes]).toEqual([1])
  })
})
