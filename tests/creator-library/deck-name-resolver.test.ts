import { describe, expect, it } from 'vitest'
import type { CreatorRuntime } from '../../src/creator'
import {
  applySessionOperation,
  confirmSessionProjectName,
  createCreatorSession,
  type CreatorSession,
} from '../../src/ui/creator/creatorSession'
import { asDeckLibraryId, type DeckLibraryRecord } from '../../src/creator-library'
import {
  duplicateLibraryRecord,
  renameLibraryRecord,
  saveSessionToLibrary,
} from '../../src/ui/creator/creatorLibrary'
import {
  canonicalDeckName,
  resolveUniqueDeckName,
} from '../../src/ui/creator/deckNameResolver'
import {
  createFakeDeckLibraryRepository,
  type FakeDeckLibraryRepository,
} from './fakeDeckLibraryRepository'

const NOW = new Date('2026-09-08T10:00:00.000Z')

let uuidSeq = 0
function uuid(): string {
  uuidSeq += 1
  return `a0000000-0000-4000-8000-${uuidSeq.toString(16).padStart(12, '0')}`
}

function runtime(...ids: string[]): Partial<CreatorRuntime> {
  let index = 0
  return {
    createUuid: () => {
      const id = ids[index]
      index += 1
      if (!id) throw new Error('UUID queue exhausted')
      return id
    },
    now: () => NOW,
  }
}

/** A dirty session with one Card and a confirmed name. */
function namedSession(name: string): CreatorSession {
  let session = createCreatorSession(runtime(uuid()))
  const added = applySessionOperation(session, { type: 'addCardContent' }, runtime(uuid()))
  session = added.ok ? added.session : session
  const named = confirmSessionProjectName(session, name)
  return named.ok ? named.session : session
}

/** A dirty session whose Project name was never confirmed (stays blank). */
function unnamedSession(): CreatorSession {
  const session = createCreatorSession(runtime(uuid()))
  const added = applySessionOperation(session, { type: 'addCardContent' }, runtime(uuid()))
  return added.ok ? added.session : session
}

/** CAS commit that always adopts the clean session. */
const acceptCommit = (): true => true

/** Sorted display names currently stored in the fake repo. */
async function storedNames(repo: FakeDeckLibraryRepository): Promise<string[]> {
  const listed = await repo.list()
  return listed.ok ? listed.value.map((row) => row.projectName).sort() : []
}

/** A listing-only seed record: only `projectName` / ids / timestamps matter here. */
function seedRecord(name: string): DeckLibraryRecord {
  return {
    libraryId: asDeckLibraryId(uuid()),
    projectId: uuid(),
    projectName: name,
    cgnlpBytes: new Uint8Array([1, 2, 3]),
    createdAt: NOW.toISOString(),
    updatedAt: NOW.toISOString(),
    tags: [],
  }
}

// ── pure resolver ─────────────────────────────────────────────────────

describe('canonicalDeckName', () => {
  it('trims, and blank / whitespace / tab all fall back to 新規', () => {
    expect(canonicalDeckName('  My Deck  ')).toBe('My Deck')
    for (const blank of ['', ' ', '   ', '\t', '\t\n ']) {
      expect(canonicalDeckName(blank)).toBe('新規')
    }
    expect(canonicalDeckName(null)).toBe('新規')
    expect(canonicalDeckName(undefined)).toBe('新規')
  })
})

describe('resolveUniqueDeckName', () => {
  it('returns the desired name untouched when it is free', () => {
    expect(resolveUniqueDeckName('新規', [])).toBe('新規')
    expect(resolveUniqueDeckName('新規', ['Other'])).toBe('新規')
  })

  it('appends (1) — no space before the paren — on the first collision', () => {
    expect(resolveUniqueDeckName('新規', ['新規'])).toBe('新規(1)')
  })

  it('walks the series to the next free number', () => {
    expect(resolveUniqueDeckName('新規', ['新規', '新規(1)', '新規(2)'])).toBe('新規(3)')
  })

  it('picks the smallest free number, filling gaps', () => {
    expect(resolveUniqueDeckName('新規', ['新規', '新規(1)', '新規(3)'])).toBe('新規(2)')
  })

  it('treats a desired "Base(n)" as the same series, never Base(n)(1)', () => {
    expect(resolveUniqueDeckName('新規(1)', ['新規', '新規(1)'])).toBe('新規(2)')
    expect(resolveUniqueDeckName('Deck(1)', ['Deck', 'Deck(1)'])).toBe('Deck(2)')
  })

  it('blank desired resolves against the 新規 series', () => {
    expect(resolveUniqueDeckName('   ', [])).toBe('新規')
    expect(resolveUniqueDeckName('', ['新規'])).toBe('新規(1)')
  })

  it('a name absent from the exclusion-trimmed set is kept (self-rename noop)', () => {
    expect(resolveUniqueDeckName('Deck A', ['Deck B'])).toBe('Deck A')
  })

  it('leaves parentheses that are not a trailing "(digits)" alone', () => {
    expect(resolveUniqueDeckName('赤(速攻)デッキ', [])).toBe('赤(速攻)デッキ')
    expect(resolveUniqueDeckName('赤(速攻)デッキ', ['赤(速攻)デッキ'])).toBe('赤(速攻)デッキ(1)')
  })

  it('compares on the trimmed string', () => {
    expect(resolveUniqueDeckName('  新規  ', ['新規'])).toBe('新規(1)')
    expect(resolveUniqueDeckName('新規', ['  新規  '])).toBe('新規(1)')
  })
})

// ── create path (saveSessionToLibrary) ────────────────────────────────

describe('saveSessionToLibrary — deck-name collisions on first save', () => {
  it('"新規" already stored → the workspace saves as 新規(1), and its own name is synced', async () => {
    const repo = createFakeDeckLibraryRepository()
    await repo.put(seedRecord('新規'))

    const result = await saveSessionToLibrary(namedSession('新規'), repo, acceptCommit, {
      now: () => NOW,
      createLibraryId: uuid,
    })

    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.record.projectName).toBe('新規(1)')
    expect(result.session.project.projectName).toBe('新規(1)')
  })

  it('fills the gap: stored 新規 / 新規(1) / 新規(3) → new save becomes 新規(2)', async () => {
    const repo = createFakeDeckLibraryRepository()
    await repo.put(seedRecord('新規'))
    await repo.put(seedRecord('新規(1)'))
    await repo.put(seedRecord('新規(3)'))

    const result = await saveSessionToLibrary(namedSession('新規'), repo, acceptCommit, {
      now: () => NOW,
      createLibraryId: uuid,
    })
    expect(result.ok && result.record.projectName).toBe('新規(2)')
  })

  it('an un-named workspace saves as 新規, then 新規(1) the second time', async () => {
    const repo = createFakeDeckLibraryRepository()
    const session = unnamedSession()

    const first = await saveSessionToLibrary(session, repo, acceptCommit, {
      now: () => NOW,
      createLibraryId: uuid,
    })
    expect(first.ok && first.record.projectName).toBe('新規')

    const second = await saveSessionToLibrary(session, repo, acceptCommit, {
      now: () => NOW,
      createLibraryId: uuid,
    })
    expect(second.ok && second.record.projectName).toBe('新規(1)')
  })

  it('a same-record update keeps its own name — self is never a collision', async () => {
    const repo = createFakeDeckLibraryRepository()
    const created = await saveSessionToLibrary(namedSession('Deck'), repo, acceptCommit, {
      now: () => NOW,
      createLibraryId: uuid,
    })
    expect(created.ok).toBe(true)
    if (!created.ok) return

    const updated = await saveSessionToLibrary(created.session, repo, acceptCommit, {
      now: () => NOW,
      libraryId: created.record.libraryId,
      requestedProjectName: 'Deck',
    })
    expect(updated.ok && updated.record.projectName).toBe('Deck')
    expect(repo.count()).toBe(1)
  })

  it('imported .cgnlp whose name collides with a stored deck is suffixed at first 保存', async () => {
    const repo = createFakeDeckLibraryRepository()
    await repo.put(seedRecord('Demo'))

    const result = await saveSessionToLibrary(namedSession('Demo'), repo, acceptCommit, {
      now: () => NOW,
      createLibraryId: uuid,
    })
    expect(result.ok && result.record.projectName).toBe('Demo(1)')
    expect(result.ok && result.session.project.projectName).toBe('Demo(1)')
  })
})

// ── rename path (renameLibraryRecord) ─────────────────────────────────

describe('renameLibraryRecord — deck-name collisions', () => {
  it('renaming B onto an existing A auto-suffixes to A(1); A untouched; no error', async () => {
    const repo = createFakeDeckLibraryRepository()
    const a = await saveSessionToLibrary(namedSession('Deck A'), repo, acceptCommit, {
      now: () => NOW,
      createLibraryId: uuid,
    })
    const b = await saveSessionToLibrary(namedSession('Deck B'), repo, acceptCommit, {
      now: () => NOW,
      createLibraryId: uuid,
    })
    expect(a.ok && b.ok).toBe(true)
    if (!a.ok || !b.ok) return

    const renamed = await renameLibraryRecord(repo, b.record.libraryId, 'Deck A', { now: () => NOW })
    expect(renamed.ok).toBe(true)
    expect(renamed.record?.projectName).toBe('Deck A(1)')
    expect(await storedNames(repo)).toEqual(['Deck A', 'Deck A(1)'])
  })

  it('renaming a deck to its own current name is a no-op (no suffix)', async () => {
    const repo = createFakeDeckLibraryRepository()
    const a = await saveSessionToLibrary(namedSession('Deck A'), repo, acceptCommit, {
      now: () => NOW,
      createLibraryId: uuid,
    })
    expect(a.ok).toBe(true)
    if (!a.ok) return
    const renamed = await renameLibraryRecord(repo, a.record.libraryId, 'Deck A', { now: () => NOW })
    expect(renamed.ok && renamed.record?.projectName).toBe('Deck A')
  })

  it('renaming to blank falls back to 新規 (suffixed when 新規 is taken)', async () => {
    const repo = createFakeDeckLibraryRepository()
    await repo.put(seedRecord('新規'))
    const a = await saveSessionToLibrary(namedSession('Deck A'), repo, acceptCommit, {
      now: () => NOW,
      createLibraryId: uuid,
    })
    expect(a.ok).toBe(true)
    if (!a.ok) return
    const renamed = await renameLibraryRecord(repo, a.record.libraryId, '   ', { now: () => NOW })
    expect(renamed.ok && renamed.record?.projectName).toBe('新規(1)')
  })
})

// ── duplicate path (duplicateLibraryRecord) ──────────────────────────

describe('duplicateLibraryRecord — deck-name series', () => {
  it('duplicating "Deck" yields Deck(1), Deck(2); a further copy of Deck(1) → Deck(3)', async () => {
    const repo = createFakeDeckLibraryRepository()
    const src = await saveSessionToLibrary(namedSession('Deck'), repo, acceptCommit, {
      now: () => NOW,
      createLibraryId: uuid,
    })
    expect(src.ok).toBe(true)
    if (!src.ok) return

    const d1 = await duplicateLibraryRecord(repo, src.record.libraryId, { createId: uuid, now: () => NOW })
    expect(d1.ok && d1.record?.projectName).toBe('Deck(1)')

    const d2 = await duplicateLibraryRecord(repo, src.record.libraryId, { createId: uuid, now: () => NOW })
    expect(d2.ok && d2.record?.projectName).toBe('Deck(2)')

    if (!d1.ok || !d1.record) return
    const d3 = await duplicateLibraryRecord(repo, d1.record.libraryId, { createId: uuid, now: () => NOW })
    expect(d3.ok && d3.record?.projectName).toBe('Deck(3)')

    // Resolution never merges records: every entry keeps its own libraryId.
    const snapshot = repo.snapshot()
    expect(new Set(snapshot.map((r) => r.libraryId)).size).toBe(snapshot.length)
    expect(snapshot).toHaveLength(4)
  })
})
