import { describe, expect, it } from 'vitest'
import { applyCreatorOperation, type CreatorProject, type CreatorRuntime } from '../../src/creator'
import {
  applySessionOperation,
  confirmSessionProjectName,
  createCreatorSession,
  type CreatorSession,
} from '../../src/ui/creator/creatorSession'
import { createCreatorAssetStore } from '../../src/ui/creator/assetStore'
import {
  loadSessionFromLibrary,
  loadSessionFromLibraryRecord,
  saveSessionToLibrary,
} from '../../src/ui/creator/creatorLibrary'
import { asDeckLibraryId } from '../../src/creator-library'
import { createFakeDeckLibraryRepository } from './fakeDeckLibraryRepository'

const PROJECT_ID = 'bb000000-0000-4000-8000-000000000001'
const CARD_ID = 'bb000000-0000-4000-8000-000000000002'
const ASSET_ID = 'bb000000-0000-4000-8000-000000000003'
const LIB_ID = 'bb000000-0000-4000-8000-0000000000f1'
const NOW = new Date('2026-09-06T12:00:00.000Z')

/** Minimal but structurally valid PNG (8-byte signature + IHDR). */
function png(width: number, height: number, tail: readonly number[] = [7, 7, 7, 7]): Uint8Array {
  const be = (n: number) => [(n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff]
  return new Uint8Array([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
    ...be(width), ...be(height), 0x08, 0x02, 0x00, 0x00, 0x00,
    ...tail,
  ])
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes.slice().buffer)
  return [...new Uint8Array(digest)].map((v) => v.toString(16).padStart(2, '0')).join('')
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

const PNG_BYTES = png(4, 4)

async function sessionWithImageAsset(): Promise<CreatorSession> {
  const hash = await sha256Hex(PNG_BYTES)
  let session = createCreatorSession(runtime(PROJECT_ID))
  const added = applySessionOperation(session, { type: 'addCardContent' }, runtime(CARD_ID))
  session = added.ok ? added.session : session

  // Register the Asset on the project and drop its bytes into the store (the
  // registerSessionImageAsset flow does both, but we can compose it directly).
  const registered = applyCreatorOperation(
    session.project,
    { type: 'registerAsset', fileName: 'art.png', mediaType: 'image/png', hash },
    runtime(ASSET_ID),
  )
  if (!registered.ok) throw new Error(registered.error.code)
  const linked = applyCreatorOperation(registered.state, {
    type: 'setCardImageAsset',
    cardContentId: CARD_ID as never,
    imageAssetId: ASSET_ID as never,
  })
  const project: CreatorProject = linked.ok ? linked.state : registered.state
  session = Object.freeze({
    project,
    assets: createCreatorAssetStore([[ASSET_ID, PNG_BYTES]]),
    dirty: true,
  })

  const named = confirmSessionProjectName(session, 'Round Trip Deck')
  return named.ok ? named.session : session
}

function committer(initial: CreatorSession) {
  let current = initial
  return {
    commit: (expected: CreatorSession, next: CreatorSession) => {
      if (current !== expected) return false
      current = next
      return true
    },
  }
}

describe('Deck Library round-trip through the existing .cgnlp path', () => {
  it('save then load restores an equivalent session (via importCgnlp validation)', async () => {
    const session = await sessionWithImageAsset()
    const repo = createFakeDeckLibraryRepository()
    const cas = committer(session)

    const saved = await saveSessionToLibrary(session, repo, cas.commit, {
      now: () => NOW,
      createLibraryId: () => LIB_ID,
      tags: ['keep'],
    })
    expect(saved.ok).toBe(true)
    if (!saved.ok) return

    const loaded = await loadSessionFromLibraryRecord(saved.record)
    expect(loaded.ok).toBe(true)
    if (!loaded.ok) return

    expect(loaded.session.dirty).toBe(false)
    expect(loaded.session.project.projectName).toBe('Round Trip Deck')
    expect(loaded.session.project.projectId).toBe(session.project.projectId)
    expect(Object.keys(loaded.session.project.cardContents)).toEqual([CARD_ID])
    expect(loaded.session.project.formatVersion).toBe(2)
  })

  it('preserves Asset bytes across a Library round-trip', async () => {
    const session = await sessionWithImageAsset()
    const repo = createFakeDeckLibraryRepository()
    const cas = committer(session)

    const saved = await saveSessionToLibrary(session, repo, cas.commit, {
      now: () => NOW,
      createLibraryId: () => LIB_ID,
    })
    expect(saved.ok).toBe(true)
    if (!saved.ok) return

    const loaded = await loadSessionFromLibrary(repo, asDeckLibraryId(LIB_ID))
    expect(loaded.ok).toBe(true)
    if (!loaded.ok) return

    const restoredBytes = loaded.session.assets.get(ASSET_ID)
    expect(restoredBytes).toBeDefined()
    expect([...(restoredBytes ?? [])]).toEqual([...PNG_BYTES])
    expect(loaded.session.project.assets[ASSET_ID]?.hash).toBe(await sha256Hex(PNG_BYTES))
  })

  it('a corrupt archive fails load via the real import path', async () => {
    const loaded = await loadSessionFromLibraryRecord({
      libraryId: asDeckLibraryId(LIB_ID),
      projectId: PROJECT_ID,
      projectName: 'broken',
      cgnlpBytes: new Uint8Array([1, 2, 3, 4, 5]),
      createdAt: NOW.toISOString(),
      updatedAt: NOW.toISOString(),
      tags: [],
    })
    expect(loaded.ok).toBe(false)
    if (loaded.ok) return
    expect(typeof loaded.error.code).toBe('string')
  })
})
