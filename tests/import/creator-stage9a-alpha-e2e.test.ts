import { describe, expect, it } from 'vitest'
import { applyOperation, createInitialTableState, type TableState } from '../../src/core'
import { inspectCreatorProject } from '../../src/creator'
import { serializeCgnlp } from '../../src/creator-export'
import { importCgnlp } from '../../src/creator-import'
import { buildPlayableDeck, type PlayableCardRuntime } from '../../src/creator-playable'
import { serializePlayableDeck } from '../../src/creator-cgnld'
import { createCreatorAssetStore } from '../../src/ui/creator/assetStore'
import {
  addSessionFieldDefinition,
  applySessionOperation,
  confirmSessionProjectName,
  createCreatorSession,
  createSessionCardFromTemplate,
  createSessionTemplateFromCard,
  registerSessionImageAsset,
  setSessionCardFieldValue,
  setSessionCardName,
  setSessionCardTemplate,
  setSessionDeckEntryCount,
  type CreatorSession,
} from '../../src/ui/creator/creatorSession'
import {
  prepareCgnldImport,
  commitPreparedCgnldImport,
  readCgnldImageDimensions,
  type CgnldImageDecoder,
  type CgnldImportOptions,
} from '../../src/import'

/**
 * Stage 9A — one longitudinal pass over the α export/import boundary, plus the
 * headline abnormal paths. Every step is the real operation / serializer /
 * importer — no Creator-only shortcut into Core.
 *
 *   new Project (session ops) → Field → Template → Cards → image → counts
 *     → serializeCgnlp (.cgnlp v2) → importCgnlp (reload)
 *     → buildPlayableDeck → serializePlayableDeck (.cgnld v1)
 *     → prepareCgnldImport → commitPreparedCgnldImport → Core TableState
 */

// --- deterministic runtimes -------------------------------------------------

function seqRuntime() {
  let i = 0
  return {
    createUuid: () => `a9e0a9e0-0000-4000-8000-${(i++).toString(16).padStart(12, '0')}`,
    now: () => new Date('2026-09-08T00:00:00.000Z'),
  }
}

function instanceIdFactory() {
  let n = 0
  return () => `main-instance-${(n += 1)}` as never
}

// --- jsdom-free pieces of the real pipeline --------------------------------

/** 8×8 PNG header — enough for the header-only decoder and PNG re-verification. */
const TINY_PNG = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x08, 0x00, 0x00, 0x00, 0x08, 0x08, 0x02, 0x00, 0x00, 0x00, 1, 2, 3, 4,
])

function be32(v: number): number[] {
  return [(v >>> 24) & 0xff, (v >>> 16) & 0xff, (v >>> 8) & 0xff, v & 0xff]
}
/** A real-enough source PNG whose bytes hash distinctly per `tag`. */
function sourcePng(tag: number): Uint8Array {
  return new Uint8Array([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
    ...be32(16), ...be32(16), 0x08, 0x02, 0x00, 0x00, 0x00, tag,
  ])
}

let playAssetSeq = 0
function fakePlayableRuntime(renderCard?: PlayableCardRuntime['renderCard']): Partial<PlayableCardRuntime> {
  return {
    decodeImage: async () => ({ width: 16, height: 16, close: () => {} }) as unknown as ImageBitmap,
    renderCard:
      renderCard ??
      (async () => ({
        ok: true,
        blob: new Blob([TINY_PNG.slice().buffer as ArrayBuffer], { type: 'image/png' }),
      })),
    createAssetId: () => `play-asset-${(playAssetSeq += 1)}`,
  }
}

const headerDecoder: CgnldImageDecoder = async (bytes, mimeType) => {
  const dimensions = readCgnldImageDimensions(bytes, mimeType)
  if (!dimensions) throw new Error('fixture cannot decode')
  return dimensions
}

function mainImportOptions(): CgnldImportOptions {
  return {
    deckPosition: { x: 104, y: 260 },
    cardSize: { width: 112, height: 156 },
    createInstanceId: instanceIdFactory(),
    decodeImage: headerDecoder,
  }
}

function cgnlpOptions(session: CreatorSession, name: string) {
  return {
    creatorVersion: '0.9.0',
    resolveAssetBytes: session.assets.toResolver(),
    requestedProjectName: name,
    now: () => new Date('2026-09-08T00:00:00.000Z'),
  }
}

// --- the α project a designer would build --------------------------------

interface BuiltProject {
  session: CreatorSession
  templateBoundCardId: string
  noTemplateCardId: string
  countZeroCardId: string
  derivedTemplateId: string
  fromTemplateCardId: string
}

function unwrap(result: { ok: boolean; session: CreatorSession; error?: { code: string } }): CreatorSession {
  if (!result.ok) throw new Error(`session op failed: ${result.error?.code}`)
  return result.session
}

async function buildAlphaProject(): Promise<BuiltProject> {
  const rt = seqRuntime()
  let session = createCreatorSession(rt) // seeds one Template + makes it default

  // A Project Field, drawn nowhere yet but carried through every boundary.
  session = unwrap(addSessionFieldDefinition(session, 'コスト', rt))
  const fieldId = session.project.fieldDefinitions[0].fieldId

  // Card 1 — adopts the default Template, has an image + a Field value, count 2.
  session = unwrap(applySessionOperation(session, { type: 'addCardContent' }, rt))
  const templateBoundCardId = session.project.cardOrder[0]
  session = unwrap(setSessionCardName(session, templateBoundCardId as never, 'テンプレ英雄'))
  session = unwrap(setSessionCardFieldValue(session, templateBoundCardId as never, fieldId, '3'))
  session = unwrap(
    await registerSessionImageAsset(
      session,
      templateBoundCardId as never,
      new Blob([sourcePng(0x41).slice().buffer as ArrayBuffer], { type: 'image/png' }),
      rt,
    ),
  )
  session = unwrap(setSessionDeckEntryCount(session, templateBoundCardId as never, 2))

  // Card 2 — no Template (whole-image), its own image, count 1.
  session = unwrap(applySessionOperation(session, { type: 'addCardContent' }, rt))
  const noTemplateCardId = session.project.cardOrder[1]
  session = unwrap(setSessionCardName(session, noTemplateCardId as never, '画像だけ'))
  session = unwrap(setSessionCardTemplate(session, noTemplateCardId as never, null))
  session = unwrap(
    await registerSessionImageAsset(
      session,
      noTemplateCardId as never,
      new Blob([sourcePng(0x42).slice().buffer as ArrayBuffer], { type: 'image/png' }),
      rt,
    ),
  )
  session = unwrap(setSessionDeckEntryCount(session, noTemplateCardId as never, 1))

  // Card 3 — left at count 0, must never cross the .cgnld boundary.
  session = unwrap(applySessionOperation(session, { type: 'addCardContent' }, rt))
  const countZeroCardId = session.project.cardOrder[2]
  session = unwrap(setSessionCardName(session, countZeroCardId as never, '未採用'))

  // Card → Template, then Template → Card (the reuse loop).
  const madeTemplate = createSessionTemplateFromCard(
    session,
    templateBoundCardId as never,
    'テンプレ英雄フレーム',
    rt,
  )
  session = unwrap(madeTemplate)
  const derivedTemplateId = Object.keys(session.project.templates).find(
    (id) => session.project.templates[id].name === 'テンプレ英雄フレーム',
  ) as string
  session = unwrap(createSessionCardFromTemplate(session, derivedTemplateId as never, rt))
  const fromTemplateCardId = session.project.cardOrder[session.project.cardOrder.length - 1]
  session = unwrap(setSessionCardName(session, fromTemplateCardId as never, 'コピー英雄'))
  session = unwrap(setSessionDeckEntryCount(session, fromTemplateCardId as never, 1))

  session = unwrap(confirmSessionProjectName(session, 'Stage 9A Deck'))

  expect(inspectCreatorProject(session.project)).toEqual([])
  return {
    session,
    templateBoundCardId,
    noTemplateCardId,
    countZeroCardId,
    derivedTemplateId,
    fromTemplateCardId,
  }
}

// --- tests ---------------------------------------------------------------

describe('Stage 9A — α longitudinal E2E (Creator → .cgnlp → reload → .cgnld → Main)', () => {
  it('carries the whole deck through every real boundary and never touches Creator state', async () => {
    const built = await buildAlphaProject()
    const liveSession = built.session
    const projectBefore = JSON.stringify(liveSession.project)

    // --- .cgnlp v2 save --------------------------------------------------
    const saved = await serializeCgnlp(liveSession.project, cgnlpOptions(liveSession, 'Stage 9A Deck'))
    expect(saved.ok).toBe(true)
    if (!saved.ok) return
    expect(saved.project.formatVersion).toBe(2)

    // --- reload --------------------------------------------------------
    const reloaded = await importCgnlp(saved.bytes)
    expect(reloaded.ok).toBe(true)
    if (!reloaded.ok) return
    const rp = reloaded.project

    // Template / Card / Field / Asset all survived the round-trip.
    expect(Object.keys(rp.templates).length).toBe(Object.keys(liveSession.project.templates).length)
    expect(rp.templates[built.derivedTemplateId].name).toBe('テンプレ英雄フレーム')
    expect(rp.fieldDefinitions.map((f) => f.label)).toEqual(['コスト'])
    expect(rp.cardContents[built.templateBoundCardId as never].fields).toEqual({
      [rp.fieldDefinitions[0].fieldId]: '3',
    })
    expect(rp.cardContents[built.noTemplateCardId as never].useTemplate).toBe(false)
    expect(rp.cardContents[built.fromTemplateCardId as never].templateId).toBe(built.derivedTemplateId)
    expect(Object.keys(rp.assets).length).toBe(2)
    expect(reloaded.assets.size).toBe(2)

    // deck.order preserved: [c1, c1, c2, c4], count-0 c3 absent.
    const order = rp.deck.order
    expect(order).toHaveLength(4)
    expect(order.filter((id) => id === built.templateBoundCardId)).toHaveLength(2)
    expect(order.filter((id) => id === built.noTemplateCardId)).toHaveLength(1)
    expect(order.filter((id) => id === built.fromTemplateCardId)).toHaveLength(1)
    expect(order).not.toContain(built.countZeroCardId)

    // --- buildPlayableDeck (from the RELOADED project) ------------------
    const store = createCreatorAssetStore(reloaded.assets)
    const built2 = await buildPlayableDeck(rp, store, fakePlayableRuntime())
    expect(built2.ok).toBe(true)
    if (!built2.ok) return
    expect(built2.deck.deckOrder).toEqual([...order])
    // one PlayableCard per unique adopted contentId; count-0 excluded.
    expect(built2.deck.cards.map((c) => c.cardContentId).sort()).toEqual(
      [built.templateBoundCardId, built.noTemplateCardId, built.fromTemplateCardId].sort(),
    )
    expect(built2.deck.cards.some((c) => c.cardContentId === built.countZeroCardId)).toBe(false)
    expect(built2.deck.assets.size).toBe(3)
    // finished-PNG asset ids are freshly minted, never a source assetId.
    for (const card of built2.deck.cards) {
      expect(card.imageAssetId.startsWith('play-asset-')).toBe(true)
    }

    // --- serializePlayableDeck (.cgnld v1) ----------------------------
    const cgnld = await serializePlayableDeck(built2.deck)
    expect(cgnld.ok).toBe(true)
    if (!cgnld.ok) return
    expect(cgnld.fileName).toBe('Stage_9A_Deck.cgnld')
    expect(cgnld.bytes.byteLength).toBeGreaterThan(0)

    // --- Main boundary: prepare THEN commit (two-phase, no shortcut) ----
    const emptyTable = createInitialTableState()
    const prepared = await prepareCgnldImport(emptyTable, cgnld.bytes, mainImportOptions())
    expect(prepared.ok).toBe(true)
    if (!prepared.ok) return
    expect(prepared.warnings).toEqual([]) // clean assets — no confirmation needed
    expect(Object.keys(prepared.runtimeAssets)).toHaveLength(3)
    expect(prepared.state).toBe(emptyTable) // prepare never mutates the Table

    const committed = commitPreparedCgnldImport(emptyTable, prepared.candidate)
    expect(committed.ok).toBe(true)
    if (!committed.ok) return
    const table = committed.state

    // Core content: one CardContent per unique adopted Card, Main-shaped only.
    expect(Object.keys(table.cardContents).sort()).toEqual(
      [built.templateBoundCardId, built.noTemplateCardId, built.fromTemplateCardId].sort(),
    )
    const someContent = table.cardContents[built.noTemplateCardId as never]
    expect(Object.keys(someContent).sort()).toEqual(['contentId', 'imageAssetId', 'name', 'notes'])

    // Runtime: 4 fresh, unique, Main-generated instance ids in deck.order.
    const instanceIds = table.deck?.instanceIds ?? []
    expect(instanceIds).toHaveLength(4)
    expect(new Set(instanceIds).size).toBe(4)
    for (const id of instanceIds) expect(String(id).startsWith('main-instance-')).toBe(true)
    const orderedContentIds = instanceIds.map((id) => table.cardInstances[id].contentId)
    expect(orderedContentIds).toEqual([...order])

    // A first draw takes the deck top and leaves the rest in order.
    const drawn = applyOperation(table, { type: 'drawTopCard', boardPosition: { x: 0, y: 0 } })
    expect(drawn.ok).toBe(true)
    if (!drawn.ok) return
    const [boardInstanceId] = Object.keys(drawn.state.boardCards)
    expect(drawn.state.cardInstances[boardInstanceId as never].contentId).toBe(order[0])

    // --- Creator state ≠ Main runtime state --------------------------
    expect(JSON.stringify(liveSession.project)).toBe(projectBefore) // untouched by export/import
    expect(liveSession.dirty).toBe(true) // still an unsaved working session
    // "Back to Creator": the session keeps working.
    const backInCreator = setSessionCardName(liveSession, built.noTemplateCardId as never, '画像だけ・改')
    expect(backInCreator.ok).toBe(true)
    if (backInCreator.ok) {
      expect(backInCreator.session.project.cardContents[built.noTemplateCardId as never].name).toBe(
        '画像だけ・改',
      )
    }
  })

  it('a customLayout Card renders through the same pipeline into Core', async () => {
    const rt = seqRuntime()
    let session = createCreatorSession(rt)
    session = unwrap(applySessionOperation(session, { type: 'addCardContent' }, rt))
    const cardId = session.project.cardOrder[0]
    session = unwrap(setSessionCardName(session, cardId as never, '個別レイアウト'))
    session = unwrap(setSessionDeckEntryCount(session, cardId as never, 1))

    // No UI path creates a customLayout in α, so patch one that passes validation.
    const patched = {
      ...session.project,
      cardContents: {
        ...session.project.cardContents,
        [cardId]: {
          ...session.project.cardContents[cardId as never],
          useTemplate: false,
          templateId: null,
          customLayout: {
            canvas: { width: 320, height: 440, backgroundColor: '#eeeeee' },
            imageSlot: { bounds: { x: 4, y: 4, width: 312, height: 240 }, fit: 'cover' as const },
            nameField: null,
            textFields: [],
          },
        },
      },
    }
    expect(inspectCreatorProject(patched)).toEqual([])

    const built = await buildPlayableDeck(patched, createCreatorAssetStore(), fakePlayableRuntime())
    expect(built.ok).toBe(true)
    if (!built.ok) return
    const cgnld = await serializePlayableDeck(built.deck)
    expect(cgnld.ok).toBe(true)
    if (!cgnld.ok) return

    const empty = createInitialTableState()
    const prepared = await prepareCgnldImport(empty, cgnld.bytes, mainImportOptions())
    expect(prepared.ok).toBe(true)
    if (!prepared.ok) return
    const committed = commitPreparedCgnldImport(empty, prepared.candidate)
    expect(committed.ok).toBe(true)
    if (!committed.ok) return
    expect(Object.keys(committed.state.cardContents)).toEqual([cardId])
  })
})

describe('Stage 9A — abnormal paths never leave partial state', () => {
  it('a malformed .cgnlp fails to import and never yields a project', async () => {
    const garbage = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 9, 9, 9, 9])
    const result = await importCgnlp(garbage)
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result).not.toHaveProperty('project')
  })

  it('a malformed .cgnld fails prepareCgnldImport with the Table state unchanged', async () => {
    const empty = createInitialTableState()
    const prepared = await prepareCgnldImport(empty, new Uint8Array([1, 2, 3, 4, 5]), mainImportOptions())
    expect(prepared.ok).toBe(false)
    if (prepared.ok) return
    expect(prepared.error.code).toBe('INVALID_ARCHIVE')
    expect(prepared.state).toBe(empty) // no partial mutation
    expect(Object.keys(empty.cardContents)).toHaveLength(0)
  })

  it('a card render failure fails the whole build — no partial deck, Project untouched', async () => {
    const built = await buildAlphaProject()
    const before = JSON.stringify(built.session.project)
    // Real asset bytes so decode is reached; the renderer itself then fails.
    const result = await buildPlayableDeck(
      built.session.project,
      built.session.assets,
      fakePlayableRuntime(async () => ({
        ok: false,
        error: { code: 'RENDER_FAILED', message: 'no canvas in this environment' },
      })),
    )
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error.code).toBe('CARD_RENDER_FAILED')
    expect(result).not.toHaveProperty('deck')
    expect(JSON.stringify(built.session.project)).toBe(before)
  })

  it('a build against an empty asset store fails ASSET_MISSING before any partial deck', async () => {
    const built = await buildAlphaProject()
    const result = await buildPlayableDeck(
      built.session.project,
      createCreatorAssetStore(), // no bytes at all
      fakePlayableRuntime(),
    )
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error.code).toBe('ASSET_MISSING')
    expect(result).not.toHaveProperty('deck')
  })

  it('prepareCgnldImport refuses a non-empty Table without touching it', async () => {
    const emptyProjectSession = createCreatorSession(seqRuntime())
    const emptyBuild = await buildPlayableDeck(
      emptyProjectSession.project,
      createCreatorAssetStore(),
      fakePlayableRuntime(),
    )
    if (!emptyBuild.ok) throw new Error('empty build failed')
    const cgnld = await serializePlayableDeck(emptyBuild.deck)
    if (!cgnld.ok) throw new Error('empty serialize failed')

    const empty = createInitialTableState()
    const first = await prepareCgnldImport(empty, cgnld.bytes, mainImportOptions())
    if (!first.ok) throw new Error('first prepare failed')
    const committed = commitPreparedCgnldImport(empty, first.candidate)
    if (!committed.ok) throw new Error('commit failed')

    // A second import against the now-non-empty Table is refused, untouched.
    const second = await prepareCgnldImport(committed.state, cgnld.bytes, mainImportOptions())
    expect(second.ok).toBe(false)
    if (second.ok) return
    expect(second.error.code).toBe('TABLE_NOT_EMPTY')
    expect(second.state).toBe(committed.state)
  })

  it('commitPreparedCgnldImport rejects a candidate prepared against a different Table state', async () => {
    const emptyProjectSession = createCreatorSession(seqRuntime())
    const emptyBuild = await buildPlayableDeck(
      emptyProjectSession.project,
      createCreatorAssetStore(),
      fakePlayableRuntime(),
    )
    if (!emptyBuild.ok) throw new Error('build failed')
    const cgnld = await serializePlayableDeck(emptyBuild.deck)
    if (!cgnld.ok) throw new Error('serialize failed')

    const tableA = createInitialTableState()
    const prepared = await prepareCgnldImport(tableA, cgnld.bytes, mainImportOptions())
    if (!prepared.ok) throw new Error('prepare failed')

    const tableB: TableState = createInitialTableState()
    const committed = commitPreparedCgnldImport(tableB, prepared.candidate)
    expect(committed.ok).toBe(false)
    if (committed.ok) return
    expect(committed.error.code).toBe('INVALID_PREPARED_IMPORT')
    expect(committed.state).toBe(tableB)
  })
})
