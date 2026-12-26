import { describe, expect, it } from 'vitest'
import type { CreatorRuntime } from '../../src/creator'
import {
  applySessionOperation,
  confirmSessionProjectName,
  createCreatorSession,
  type CreatorSession,
} from '../../src/ui/creator/creatorSession'
import { asDeckLibraryId } from '../../src/creator-library'
import { saveSessionToLibrary } from '../../src/ui/creator/creatorLibrary'
import { createFakeDeckLibraryRepository } from './fakeDeckLibraryRepository'

const PROJECT_ID = 'aa000000-0000-4000-8000-000000000001'
const CARD_ID = 'aa000000-0000-4000-8000-000000000002'
const LIB_ID = 'aa000000-0000-4000-8000-0000000000f1'
const NOW_1 = new Date('2026-09-06T10:00:00.000Z')
const NOW_2 = new Date('2026-09-06T11:00:00.000Z')

function runtime(...ids: string[]): Partial<CreatorRuntime> {
  let index = 0
  return {
    createUuid: () => {
      const id = ids[index]
      index += 1
      if (!id) throw new Error('UUID queue exhausted')
      return id
    },
    now: () => NOW_1,
  }
}

/** A dirty session: one Card added, name confirmed. */
function dirtySession(): CreatorSession {
  let session = createCreatorSession(runtime(PROJECT_ID))
  const added = applySessionOperation(session, { type: 'addCardContent' }, runtime(CARD_ID))
  session = added.ok ? added.session : session
  const named = confirmSessionProjectName(session, 'Aggro Deck')
  session = named.ok ? named.session : session
  return session
}

function committer(initial: CreatorSession): {
  commit: (expected: CreatorSession, next: CreatorSession) => boolean
  current: () => CreatorSession
} {
  let current = initial
  return {
    commit: (expected, next) => {
      if (current !== expected) return false
      current = next
      return true
    },
    current: () => current,
  }
}

describe('saveSessionToLibrary — success', () => {
  it('persists .cgnlp bytes, syncs metadata, then adopts the clean session via CAS', async () => {
    const session = dirtySession()
    expect(session.dirty).toBe(true)
    const repo = createFakeDeckLibraryRepository()
    const cas = committer(session)

    const result = await saveSessionToLibrary(session, repo, cas.commit, {
      now: () => NOW_1,
      createLibraryId: () => LIB_ID,
      tags: [' aggro ', 'aggro', 'wip'],
    })

    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.committed).toBe(true)
    expect(result.session.dirty).toBe(false)
    expect(result.session).toBe(cas.current())
    expect(result.session.project.updatedAt).toBe(NOW_1.toISOString())

    // The Library record: bytes generated, metadata a snapshot of the saved project.
    expect(result.record.libraryId).toBe(asDeckLibraryId(LIB_ID))
    expect(result.record.projectId).toBe(result.session.project.projectId)
    expect(result.record.projectName).toBe('Aggro Deck')
    expect(result.record.cgnlpBytes.byteLength).toBeGreaterThan(0)
    expect(result.record.createdAt).toBe(NOW_1.toISOString())
    expect(result.record.updatedAt).toBe(NOW_1.toISOString())
    expect(result.record.tags).toEqual(['aggro', 'wip'])

    const stored = await repo.get(asDeckLibraryId(LIB_ID))
    expect(stored.ok && stored.value?.projectName).toBe('Aggro Deck')
  })

  it('advances revision on a second Library save of the same project', async () => {
    let session = dirtySession()
    const repo = createFakeDeckLibraryRepository()
    let cas = committer(session)

    const first = await saveSessionToLibrary(session, repo, cas.commit, {
      now: () => NOW_1,
      createLibraryId: () => LIB_ID,
    })
    expect(first.ok).toBe(true)
    if (!first.ok) return
    expect(first.session.project.revision).toBe(1)
    expect(first.session.project.updatedAt).toBe(NOW_1.toISOString())

    // Edit again, then overwrite the same Library entry.
    session = first.session
    const edited = applySessionOperation(session, {
      type: 'setDeckEntryCount',
      cardContentId: CARD_ID as never,
      count: 1,
    })
    session = edited.ok ? edited.session : session
    expect(session.dirty).toBe(true)
    cas = committer(session)

    const second = await saveSessionToLibrary(session, repo, cas.commit, {
      now: () => NOW_2,
      libraryId: asDeckLibraryId(LIB_ID),
    })
    expect(second.ok).toBe(true)
    if (!second.ok) return
    expect(second.session.project.revision).toBe(2)
    expect(second.session.project.updatedAt).toBe(NOW_2.toISOString())
    expect(second.session.dirty).toBe(false)
    // Overwrite keeps the original createdAt, advances updatedAt.
    expect(second.record.createdAt).toBe(NOW_1.toISOString())
    expect(second.record.updatedAt).toBe(NOW_2.toISOString())
    expect(repo.count()).toBe(1)
  })
})

describe('saveSessionToLibrary — failure keeps the session dirty', () => {
  it('never treats a missing active libraryId as permission to create', async () => {
    const session = dirtySession()
    const repo = createFakeDeckLibraryRepository()
    const cas = committer(session)

    const result = await saveSessionToLibrary(session, repo, cas.commit, {
      now: () => NOW_1,
      libraryId: asDeckLibraryId(LIB_ID),
    })

    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error.code).toBe('LIBRARY_WRITE_CONFLICT')
    expect(result.session).toBe(session)
    expect(cas.current()).toBe(session)
    expect(session.dirty).toBe(true)
    expect(repo.count()).toBe(0)
  })

  it('a serialize failure returns the exact session, still dirty', async () => {
    const session = dirtySession()
    const repo = createFakeDeckLibraryRepository()

    // Force serialize to fail: an Asset whose bytes cannot be resolved.
    const withAsset = applySessionOperation(
      session,
      {
        type: 'registerAsset',
        fileName: 'x.png',
        mediaType: 'image/png',
        hash: 'a'.repeat(64),
      },
      runtime('aa000000-0000-4000-8000-0000000000c1'),
    )
    const brokenSession = withAsset.ok ? withAsset.session : session
    const brokenCas = committer(brokenSession)

    const result = await saveSessionToLibrary(brokenSession, repo, brokenCas.commit, {
      now: () => NOW_1,
      createLibraryId: () => LIB_ID,
    })

    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.session).toBe(brokenSession)
    expect(result.session.dirty).toBe(true)
    expect(brokenCas.current()).toBe(brokenSession)
    expect(repo.count()).toBe(0)
  })

  it('a repository write failure never cleans the session', async () => {
    const session = dirtySession()
    const repo = createFakeDeckLibraryRepository({ failOn: 'put', failCode: 'LIBRARY_QUOTA_EXCEEDED' })
    const cas = committer(session)
    const revisionBefore = session.project.revision
    const updatedAtBefore = session.project.updatedAt

    const result = await saveSessionToLibrary(session, repo, cas.commit, {
      now: () => NOW_1,
      createLibraryId: () => LIB_ID,
    })

    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error.code).toBe('LIBRARY_QUOTA_EXCEEDED')
    expect(result.session).toBe(session)
    expect(cas.current()).toBe(session)
    expect(session.dirty).toBe(true)
    expect(session.project.revision).toBe(revisionBefore)
    expect(session.project.updatedAt).toBe(updatedAtBefore)
  })

  it('rejects an active save when its record is deleted before the atomic write', async () => {
    let session = dirtySession()
    const repo = createFakeDeckLibraryRepository()
    let cas = committer(session)
    const first = await saveSessionToLibrary(session, repo, cas.commit, {
      now: () => NOW_1,
      createLibraryId: () => LIB_ID,
    })
    expect(first.ok).toBe(true)
    if (!first.ok) return

    const edited = applySessionOperation(first.session, {
      type: 'setDeckEntryCount',
      cardContentId: CARD_ID as never,
      count: 1,
    })
    session = edited.ok ? edited.session : first.session
    cas = committer(session)

    let releaseWrite!: () => void
    let writeReached!: () => void
    const writeReachedPromise = new Promise<void>((resolve) => {
      writeReached = resolve
    })
    const releaseWritePromise = new Promise<void>((resolve) => {
      releaseWrite = resolve
    })
    const delayedRepository = {
      ...repo,
      putIfUnchanged: async (...args: Parameters<typeof repo.putIfUnchanged>) => {
        writeReached()
        await releaseWritePromise
        return repo.putIfUnchanged(...args)
      },
    }

    const pendingSave = saveSessionToLibrary(session, delayedRepository, cas.commit, {
      now: () => NOW_2,
      libraryId: asDeckLibraryId(LIB_ID),
    })
    await writeReachedPromise
    expect((await repo.delete(asDeckLibraryId(LIB_ID))).ok).toBe(true)
    releaseWrite()

    const result = await pendingSave
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error.code).toBe('LIBRARY_WRITE_CONFLICT')
    expect(result.session).toBe(session)
    expect(cas.current()).toBe(session)
    expect(session.dirty).toBe(true)
    expect(repo.count()).toBe(0)
  })
})

describe('saveSessionToLibrary — stale save', () => {
  it('writes the Library record but does not clean a session that moved on', async () => {
    const session = dirtySession()
    const repo = createFakeDeckLibraryRepository()
    // The current session advances the moment save starts, so CAS will reject.
    const movedOn = applySessionOperation(session, {
      type: 'setDeckEntryCount',
      cardContentId: CARD_ID as never,
      count: 2,
    })
    const currentSession = movedOn.ok ? movedOn.session : session
    const cas = committer(currentSession)

    const result = await saveSessionToLibrary(session, repo, cas.commit, {
      now: () => NOW_1,
      createLibraryId: () => LIB_ID,
    })

    // Library write succeeded...
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.committed).toBe(false)
    expect(repo.count()).toBe(1)
    const stored = await repo.get(asDeckLibraryId(LIB_ID))
    expect(stored.ok && stored.value !== null).toBe(true)

    // ...but the current session is untouched and still dirty.
    expect(result.session).toBe(session)
    expect(cas.current()).toBe(currentSession)
    expect(currentSession.dirty).toBe(true)
  })
})
