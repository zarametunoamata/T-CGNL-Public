import { describe, expect, it } from 'vitest'
import {
  asCardContentId,
  inspectCreatorProject,
  type CreatorRuntime,
} from '../../../src/creator'
import { importCgnlp } from '../../../src/creator-import'
import { createCreatorAssetStore } from '../../../src/ui/creator/assetStore'
import { pngBytes as validPngBytes } from './imageFixtures'
import {
  applySessionOperation,
  confirmSessionProjectName,
  createCreatorSession,
  importSession,
  saveSession,
  setSessionCardName,
  type CreatorSession,
  type CreatorSessionEditResult,
} from '../../../src/ui/creator/creatorSession'

const PROJECT_ID = '00000000-0000-4000-8000-000000000001'
const CARD_A = '00000000-0000-4000-8000-000000000002'
const CARD_B = '00000000-0000-4000-8000-000000000003'
const ASSET_ID = '00000000-0000-4000-8000-0000000000a1'
const NOW = new Date('2026-09-04T10:00:00.000Z')

function runtime(...ids: string[]): Partial<CreatorRuntime> {
  let index = 0
  return {
    createUuid: () => {
      const id = ids[index]
      index += 1
      if (!id) throw new Error('Test UUID queue exhausted')
      return id
    },
    now: () => NOW,
  }
}

function newSession(): CreatorSession {
  return createCreatorSession(runtime(PROJECT_ID))
}

function expectOk(result: CreatorSessionEditResult): CreatorSession {
  expect(result.ok).toBe(true)
  if (!result.ok) throw new Error(`unexpected failure: ${result.error.code}`)
  return result.session
}

function addCard(session: CreatorSession, id: string): CreatorSession {
  return expectOk(applySessionOperation(session, { type: 'addCardContent' }, runtime(id)))
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes.slice().buffer)
  return [...new Uint8Array(digest)].map((v) => v.toString(16).padStart(2, '0')).join('')
}

describe('Creator session — creation and edits', () => {
  it('creates a session seeded with one default Template, dirty false', () => {
    const session = newSession()
    expect(session.dirty).toBe(false)
    expect(session.project).toMatchObject({
      projectId: PROJECT_ID,
      projectName: null,
      revision: 1,
      updatedAt: null,
    })
    expect(session.project.cardOrder).toEqual([])
    expect(Object.keys(session.project.assets)).toEqual([])
    expect(session.assets.size).toBe(0)
    expect(inspectCreatorProject(session.project)).toEqual([])

    // A brand-new Project starts with exactly one Template, and it is the default.
    const templateIds = Object.keys(session.project.templates)
    expect(templateIds).toHaveLength(1)
    expect(session.project.defaultTemplateId).toBe(templateIds[0])
    const seeded = session.project.templates[templateIds[0]]
    expect(seeded.name).toBe('Standard Card')
    expect(seeded.canvas).toMatchObject({ width: 744, height: 1039 })
    // The seed image slot is near-full-bleed, not a top strip.
    expect(seeded.imageSlot).not.toBeNull()
    expect(seeded.imageSlot!.bounds.height).toBeGreaterThan(seeded.canvas.height * 0.6)
    // The seed is initial state, not a recorded edit: no fields promoted, revision still 1.
    expect(session.project.fieldDefinitions).toEqual([])
  })

  it('adds a card through applyCreatorOperation and marks the session dirty', () => {
    const session = addCard(newSession(), CARD_A)
    expect(session.dirty).toBe(true)
    expect(session.project.cardOrder).toEqual([CARD_A])
    expect(session.project.deck.entries[CARD_A]).toEqual({ cardContentId: CARD_A, count: 0 })
    expect(session.project.deck.order).toEqual([])
    expect(inspectCreatorProject(session.project)).toEqual([])
  })

  it('edits a card name, allowing an empty draft', () => {
    let session = addCard(newSession(), CARD_A)
    session = expectOk(setSessionCardName(session, asCardContentId(CARD_A), 'Goblin'))
    expect(session.project.cardContents[CARD_A].name).toBe('Goblin')
    session = expectOk(setSessionCardName(session, asCardContentId(CARD_A), ''))
    expect(session.project.cardContents[CARD_A].name).toBe('')
    expect(inspectCreatorProject(session.project)).toEqual([])
    expect(session.dirty).toBe(true)
  })

  it('changes deck count via the operation and keeps deck.order in sync', () => {
    let session = addCard(addCard(newSession(), CARD_A), CARD_B)

    session = expectOk(
      applySessionOperation(session, {
        type: 'setDeckEntryCount',
        cardContentId: asCardContentId(CARD_A),
        count: 3,
      }),
    )
    expect(session.project.deck.entries[CARD_A].count).toBe(3)
    expect(session.project.deck.order).toEqual([CARD_A, CARD_A, CARD_A])

    session = expectOk(
      applySessionOperation(session, {
        type: 'setDeckEntryCount',
        cardContentId: asCardContentId(CARD_A),
        count: 1,
      }),
    )
    expect(session.project.deck.entries[CARD_A].count).toBe(1)
    expect(session.project.deck.order).toEqual([CARD_A])
  })

  it('reports NO_STATE_CHANGE as changed:false without touching dirty', () => {
    const cardSession = addCard(newSession(), CARD_A)
    const notDirty: CreatorSession = { ...cardSession, dirty: false }
    const result = applySessionOperation(notDirty, {
      type: 'setDeckEntryCount',
      cardContentId: asCardContentId(CARD_A),
      count: 0,
    })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.changed).toBe(false)
    expect(result.session).toBe(notDirty)
    expect(result.session.dirty).toBe(false)
  })

  it('rejects a real operation failure and leaves the session untouched', () => {
    const session = newSession()
    const result = applySessionOperation(session, {
      type: 'setDeckEntryCount',
      cardContentId: asCardContentId(CARD_A),
      count: 1,
    })
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error.code).toBe('CARD_CONTENT_NOT_FOUND')
    expect(result.session).toBe(session)
  })
})

describe('Creator session — projectName contract', () => {
  it('keeps a new project name null and rejects a blank confirmation', () => {
    const session = newSession()
    expect(session.project.projectName).toBeNull()
    for (const blank of ['', '   ', '\t\n ']) {
      const result = confirmSessionProjectName(session, blank)
      expect(result.ok).toBe(false)
      if (result.ok) continue
      expect(result.error.code).toBe('INVALID_PROJECT_NAME')
      expect(result.session).toBe(session)
    }
  })

  it('confirms a trimmed non-empty project name', () => {
    const session = expectOk(confirmSessionProjectName(newSession(), '  My Deck  '))
    expect(session.project.projectName).toBe('My Deck')
    expect(session.dirty).toBe(true)
    expect(inspectCreatorProject(session.project)).toEqual([])
  })
})

describe('Creator session — save', () => {
  it('adopts the saved project and clears dirty on success', async () => {
    let session = addCard(newSession(), CARD_A)
    session = expectOk(setSessionCardName(session, asCardContentId(CARD_A), 'Card A'))

    const result = await saveSession(session, { now: () => NOW, requestedProjectName: 'Saved Deck' })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.session.dirty).toBe(false)
    expect(result.session.project.projectName).toBe('Saved Deck')
    expect(result.session.project.updatedAt).toBe(NOW.toISOString())
    expect(result.session.project.revision).toBe(1)
    expect(result.session.project.creatorVersion).toBe('0.4.0')
    expect(result.bytes.byteLength).toBeGreaterThan(0)
    expect(result.downloadUrl).toMatch(/^blob:/)
    expect(result.fileName).toBe('Saved_Deck.cgnlp')

    expect((await importCgnlp(result.bytes)).ok).toBe(true)
    URL.revokeObjectURL(result.downloadUrl)
  })

  it('does not advance metadata or clear dirty when the export fails', async () => {
    let session = addCard(newSession(), CARD_A)
    session = expectOk(
      applySessionOperation(
        session,
        {
          type: 'registerAsset',
          fileName: 'a.png',
          mediaType: 'image/png',
          hash: 'a'.repeat(64),
        },
        runtime(ASSET_ID),
      ),
    )
    // The asset was registered but its bytes were never put into the session store.
    const before = JSON.stringify(session.project)

    const result = await saveSession(session, { now: () => NOW, requestedProjectName: 'Broken' })
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error.code).toBe('ASSET_BYTES_UNAVAILABLE')
    expect(result.session).toBe(session)
    expect(JSON.stringify(session.project)).toBe(before)
    expect(session.dirty).toBe(true)
  })

  it('resolves Asset bytes from the session store for the export', async () => {
    const pngBytes = validPngBytes(8, 8, [5, 5, 5, 5])
    let session = addCard(newSession(), CARD_A)
    session = expectOk(
      applySessionOperation(
        session,
        {
          type: 'registerAsset',
          fileName: 'a.png',
          mediaType: 'image/png',
          hash: await sha256Hex(pngBytes),
        },
        runtime(ASSET_ID),
      ),
    )
    session = { ...session, assets: session.assets.withAsset(ASSET_ID, pngBytes) }

    const result = await saveSession(session, { now: () => NOW, requestedProjectName: 'With Asset' })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    const reimported = await importCgnlp(result.bytes)
    expect(reimported.ok).toBe(true)
    if (!reimported.ok) return
    const assetId = reimported.project.assets[ASSET_ID].assetId
    expect(reimported.assets.get(assetId)).toEqual(pngBytes)
    URL.revokeObjectURL(result.downloadUrl)
  })
})

describe('Creator session — import', () => {
  async function savedArchive(): Promise<Uint8Array> {
    let session = addCard(newSession(), CARD_A)
    session = expectOk(setSessionCardName(session, asCardContentId(CARD_A), 'Imported card'))
    session = expectOk(
      applySessionOperation(session, {
        type: 'setDeckEntryCount',
        cardContentId: asCardContentId(CARD_A),
        count: 2,
      }),
    )
    const result = await saveSession(session, {
      now: () => NOW,
      requestedProjectName: 'Deck to import',
    })
    if (!result.ok) throw new Error('save failed')
    URL.revokeObjectURL(result.downloadUrl)
    return result.bytes
  }

  it('replaces the whole session on a valid import with dirty false', async () => {
    const bytes = await savedArchive()
    const start = addCard(newSession(), CARD_B)
    expect(start.dirty).toBe(true)

    const result = await importSession(start, new Blob([bytes.slice()]))
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.session.dirty).toBe(false)
    expect(result.session.project.projectName).toBe('Deck to import')
    expect(result.session.project.cardOrder).toHaveLength(1)
    const [only] = result.session.project.cardOrder
    expect(result.session.project.cardContents[only].name).toBe('Imported card')
    expect(result.session.project.deck.entries[only].count).toBe(2)
    expect(inspectCreatorProject(result.session.project)).toEqual([])
  })

  it('leaves the session completely unchanged on an invalid import', async () => {
    const start = addCard(newSession(), CARD_A)
    const before = JSON.stringify(start.project)

    const result = await importSession(start, new Blob([new Uint8Array([1, 2, 3, 4])]))
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error.code).toBe('MALFORMED_ARCHIVE')
    expect(result.session).toBe(start)
    expect(JSON.stringify(start.project)).toBe(before)
    expect(start.dirty).toBe(true)
  })
})

describe('Creator session — new-Project default Template seed (§33–§42)', () => {
  const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

  function seededTemplate(session: CreatorSession) {
    const ids = Object.keys(session.project.templates)
    expect(ids).toHaveLength(1)
    return session.project.templates[ids[0]]
  }

  it('starts a new Project with exactly one Template, set as the default', () => {
    const session = newSession()
    const template = seededTemplate(session)
    expect(session.project.defaultTemplateId).toBe(template.templateId)
    expect(session.project.defaultTemplateId).not.toBeNull()
  })

  it('gives the seed a fresh v4 UUID — no hard-coded id, distinct per Project', () => {
    const a = seededTemplate(newSession())
    const b = seededTemplate(newSession())
    expect(a.templateId).toMatch(UUID_V4)
    expect(b.templateId).toMatch(UUID_V4)
    expect(a.templateId).not.toBe(b.templateId)
  })

  it('seeds the canonical name, a 744×1039 canvas and a near-full-bleed image slot', () => {
    const template = seededTemplate(newSession())
    expect(template.name).toBe('Standard Card')
    expect(template.canvas.width).toBe(744)
    expect(template.canvas.height).toBe(1039)
    expect(template.imageSlot).not.toBeNull()
    // Not the unnatural "top strip" — the slot covers most of the canvas height.
    expect(template.imageSlot!.bounds.y).toBeLessThan(template.canvas.height * 0.1)
    expect(template.imageSlot!.bounds.height).toBeGreaterThan(template.canvas.height * 0.8)
  })

  it('keeps the seed as initial state — revision 1, updatedAt null, dirty false, no Fields', () => {
    const session = newSession()
    expect(session.project.revision).toBe(1)
    expect(session.project.updatedAt).toBeNull()
    expect(session.dirty).toBe(false)
    expect(session.project.fieldDefinitions).toEqual([])
  })

  it('binds a freshly added Card to the seeded default Template (existing contract)', () => {
    const session = addCard(newSession(), CARD_A)
    const card = session.project.cardContents[CARD_A]
    expect(card.templateId).toBe(session.project.defaultTemplateId)
  })

  it('allows deleting the seeded default — 0 templates, defaultTemplateId null, no re-point', () => {
    const session = newSession()
    const cleared = expectOk(
      applySessionOperation(session, {
        type: 'deleteTemplate',
        templateId: session.project.defaultTemplateId!,
      }),
    )
    expect(Object.keys(cleared.project.templates)).toEqual([])
    expect(cleared.project.defaultTemplateId).toBeNull()
  })

  it('does not inject the seed on Load — an imported archive keeps its own Templates', async () => {
    // Start from a new Project, remove the seed, save, then re-import.
    const session = newSession()
    const emptied = expectOk(
      applySessionOperation(session, {
        type: 'deleteTemplate',
        templateId: session.project.defaultTemplateId!,
      }),
    )
    const saved = await saveSession(emptied, { now: () => NOW, requestedProjectName: 'No templates' })
    expect(saved.ok).toBe(true)
    if (!saved.ok) return
    URL.revokeObjectURL(saved.downloadUrl)

    const result = await importSession(newSession(), new Blob([saved.bytes.slice()]))
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(Object.keys(result.session.project.templates)).toEqual([])
    expect(result.session.project.defaultTemplateId).toBeNull()
  })
})

describe('Creator Asset store — isolation', () => {
  it('copies bytes on write and on read', () => {
    const source = new Uint8Array([1, 2, 3, 4])
    const store = createCreatorAssetStore([['x', source]])
    source.fill(0)
    const readBack = store.get('x')
    expect(readBack).toEqual(new Uint8Array([1, 2, 3, 4]))
    readBack?.fill(9)
    expect(store.get('x')).toEqual(new Uint8Array([1, 2, 3, 4]))
  })

  it('does not share bytes between a store and one derived from it', () => {
    const base = createCreatorAssetStore([['x', new Uint8Array([1, 1])]])
    const next = base.withAsset('y', new Uint8Array([2, 2]))
    next.get('x')?.fill(0)
    expect(base.get('x')).toEqual(new Uint8Array([1, 1]))
    expect([...next.ids()].sort()).toEqual(['x', 'y'])
  })

  it('hands out copies through the serializeCgnlp resolver', () => {
    const store = createCreatorAssetStore([['x', new Uint8Array([7, 7, 7])]])
    const resolver = store.toResolver()
    const first = resolver('x' as never) as Uint8Array
    first.fill(0)
    expect(resolver('x' as never)).toEqual(new Uint8Array([7, 7, 7]))
  })
})
