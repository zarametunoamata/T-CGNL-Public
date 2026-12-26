import { describe, expect, it } from 'vitest'
import { applyOperation } from '../../src/core'
import { applyCreatorOperation, createCreatorProject, type CreatorRuntime } from '../../src/creator'
import { buildPlayableDeck, type PlayableCardRuntime } from '../../src/creator-playable'
import { serializePlayableDeck } from '../../src/creator-cgnld'
import { createCreatorAssetStore } from '../../src/ui/creator/assetStore'
import { readCgnldImageDimensions, type CgnldImageDecoder } from '../../src/import'
import { importCgnldIntoFreshTable } from '../../src/ui/mainImportCgnld'

const PROJECT_ID = 'e0000000-0000-4000-8000-000000000001'
const CARD_A_ID = 'e0000000-0000-4000-8000-0000000000a0'
const CARD_B_ID = 'e0000000-0000-4000-8000-0000000000b0'
const CARD_C_ID = 'e0000000-0000-4000-8000-0000000000c0'
const NOW = new Date('2026-09-05T00:00:00.000Z')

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

/** Same fake finished-PNG render/decode the Stage 6 <-> Stage 5.5 integration test uses — no real Canvas/DOM needed. */
function fakePlayableRuntime(): Partial<PlayableCardRuntime> {
  const png = new Uint8Array([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
    0x00, 0x00, 0x00, 0x08, 0x00, 0x00, 0x00, 0x08, 0x08, 0x02, 0x00, 0x00, 0x00,
    1, 2, 3, 4,
  ])
  let nextAssetId = 0
  return {
    renderCard: async () => ({ ok: true, blob: new Blob([png.slice().buffer as ArrayBuffer], { type: 'image/png' }) }),
    createAssetId: () => `playable-asset-${(nextAssetId += 1)}`,
  }
}

/** A header-only decoder — the real browser decoder needs createImageBitmap, unavailable in jsdom. */
const headerDecoder: CgnldImageDecoder = async (bytes, mimeType) => {
  const dimensions = readCgnldImageDimensions(bytes, mimeType)
  if (!dimensions) throw new Error('fixture cannot decode')
  return dimensions
}

function deterministicInstanceIds() {
  let next = 0
  return () => `stage7-instance-${(next += 1)}` as never
}

/** Card A x2, Card B x1, deck order [A, B, A] — count-0 Card C is never in deck.order. */
async function buildFixtureProject() {
  let project = createCreatorProject({ creatorVersion: '0.7.0' }, runtime(PROJECT_ID))

  const addedA = applyCreatorOperation(project, { type: 'addCardContent' }, runtime(CARD_A_ID))
  if (!addedA.ok) throw new Error(addedA.error.code)
  project = addedA.state
  project = {
    ...project,
    cardContents: {
      ...project.cardContents,
      [CARD_A_ID]: { ...project.cardContents[CARD_A_ID as never], name: 'Card A' },
    },
  }

  const addedB = applyCreatorOperation(project, { type: 'addCardContent' }, runtime(CARD_B_ID))
  if (!addedB.ok) throw new Error(addedB.error.code)
  project = addedB.state
  project = {
    ...project,
    cardContents: {
      ...project.cardContents,
      [CARD_B_ID]: { ...project.cardContents[CARD_B_ID as never], name: 'Card B' },
    },
  }

  const addedC = applyCreatorOperation(project, { type: 'addCardContent' }, runtime(CARD_C_ID))
  if (!addedC.ok) throw new Error(addedC.error.code)
  project = addedC.state
  project = {
    ...project,
    cardContents: {
      ...project.cardContents,
      [CARD_C_ID]: { ...project.cardContents[CARD_C_ID as never], name: 'Card C (count 0)' },
    },
  }

  const countedA = applyCreatorOperation(project, {
    type: 'setDeckEntryCount',
    cardContentId: CARD_A_ID as never,
    count: 2,
  })
  if (!countedA.ok) throw new Error(countedA.error.code)
  project = countedA.state

  const countedB = applyCreatorOperation(project, {
    type: 'setDeckEntryCount',
    cardContentId: CARD_B_ID as never,
    count: 1,
  })
  if (!countedB.ok) throw new Error(countedB.error.code)
  project = countedB.state
  // Card C is left at count 0 — it must never reach deck.order.

  const reordered = applyCreatorOperation(project, {
    type: 'reorderDeck',
    cardContentIds: [CARD_A_ID, CARD_B_ID, CARD_A_ID] as never,
  })
  if (!reordered.ok) throw new Error(reordered.error.code)
  project = reordered.state
  expect(project.deck.order).toEqual([CARD_A_ID, CARD_B_ID, CARD_A_ID])

  return project
}

describe('Stage 7 — CreatorProject -> Stage 5.5 -> Stage 6 -> Main Import E2E', () => {
  it('Case 1/2/3 — multi-card, duplicate-count deck imports through Main and registers exactly the playable Cards', async () => {
    const project = await buildFixtureProject()
    const built = await buildPlayableDeck(project, createCreatorAssetStore(), fakePlayableRuntime())
    expect(built.ok).toBe(true)
    if (!built.ok) return

    // Case 24 — count-0 Card C never becomes Playable.
    expect(built.deck.cards.some((card) => card.cardContentId === CARD_C_ID)).toBe(false)
    expect(built.deck.cards).toHaveLength(2)
    expect(built.deck.deckOrder).toEqual([CARD_A_ID, CARD_B_ID, CARD_A_ID])

    const serialized = await serializePlayableDeck(built.deck)
    expect(serialized.ok).toBe(true)
    if (!serialized.ok) return

    const imported = await importCgnldIntoFreshTable(serialized.bytes, {
      createInstanceId: deterministicInstanceIds(),
      decodeImage: headerDecoder,
    })
    expect(imported.ok).toBe(true)
    if (!imported.ok) return

    // Content: CardContent is one per unique contentId; count-0 Card C absent (Case 24, 25).
    expect(Object.keys(imported.state.cardContents).sort()).toEqual([CARD_A_ID, CARD_B_ID].sort())
    expect(imported.state.cardContents[CARD_A_ID as never].name).toBe('Card A')
    expect(imported.state.cardContents[CARD_B_ID as never].name).toBe('Card B')

    // Runtime: 3 instances (Case 5/E), all unique (Case F), Main generated them (Case G/9).
    const instanceIds = imported.state.deck?.instanceIds ?? []
    expect(instanceIds).toHaveLength(3)
    expect(new Set(instanceIds).size).toBe(3)
    for (const instanceId of instanceIds) {
      expect(String(instanceId).startsWith('stage7-instance-')).toBe(true)
    }

    // Deck order preserved: [A, B, A] (Case H/10).
    const orderedContentIds = instanceIds.map(
      (instanceId) => imported.state.cardInstances[instanceId].contentId,
    )
    expect(orderedContentIds).toEqual([CARD_A_ID, CARD_B_ID, CARD_A_ID])

    // Asset boundary: completed PNG registered per unique Card, image ref correct (Case J/K/11/12).
    expect(Object.keys(imported.runtimeAssets)).toHaveLength(2)
    const contentA = imported.state.cardContents[CARD_A_ID as never]
    expect(contentA.imageAssetId).toBeDefined()
    expect(imported.runtimeAssets[contentA.imageAssetId as never]).toBeDefined()
    expect(imported.runtimeAssets[contentA.imageAssetId as never].mimeType).toBe('image/png')

    // Case L/13 — no Creator-only field (Template id, source Asset id, customLayout) exists on
    // the Main CardContent at all; the type has exactly contentId/name/imageAssetId/notes.
    expect(Object.keys(contentA).sort()).toEqual(['contentId', 'imageAssetId', 'name', 'notes'])
  })

  it('Case I — first draw takes the correct top Card and leaves the correct remaining order', async () => {
    const project = await buildFixtureProject()
    const built = await buildPlayableDeck(project, createCreatorAssetStore(), fakePlayableRuntime())
    if (!built.ok) throw new Error(built.error.code)
    const serialized = await serializePlayableDeck(built.deck)
    if (!serialized.ok) throw new Error(serialized.error.code)
    const imported = await importCgnldIntoFreshTable(serialized.bytes, {
      createInstanceId: deterministicInstanceIds(),
      decodeImage: headerDecoder,
    })
    if (!imported.ok) throw new Error(imported.error.code)

    const drawn = applyOperation(imported.state, {
      type: 'drawTopCard',
      boardPosition: { x: 0, y: 0 },
    })
    expect(drawn.ok).toBe(true)
    if (!drawn.ok) return

    const remainingContentIds = (drawn.state.deck?.instanceIds ?? []).map(
      (instanceId) => drawn.state.cardInstances[instanceId].contentId,
    )
    expect(remainingContentIds).toEqual([CARD_B_ID, CARD_A_ID])

    const [drawnInstanceId] = Object.keys(drawn.state.boardCards)
    expect(drawn.state.cardInstances[drawnInstanceId as never].contentId).toBe(CARD_A_ID)
  })

  it('Case D/23 — an empty Playable Deck imports through Main, then draws EMPTY_DECK', async () => {
    const project = createCreatorProject({ creatorVersion: '0.7.0' }, runtime(PROJECT_ID))
    expect(project.deck.order).toEqual([])

    const built = await buildPlayableDeck(project, createCreatorAssetStore(), fakePlayableRuntime())
    expect(built.ok).toBe(true)
    if (!built.ok) return
    expect(built.deck.cards).toHaveLength(0)

    const serialized = await serializePlayableDeck(built.deck)
    expect(serialized.ok).toBe(true)
    if (!serialized.ok) return

    const imported = await importCgnldIntoFreshTable(serialized.bytes, {
      createInstanceId: deterministicInstanceIds(),
      decodeImage: headerDecoder,
    })
    expect(imported.ok).toBe(true)
    if (!imported.ok) return
    expect(imported.state.deck?.instanceIds).toEqual([])

    const drawn = applyOperation(imported.state, {
      type: 'drawTopCard',
      boardPosition: { x: 0, y: 0 },
    })
    expect(drawn.ok).toBe(false)
    if (drawn.ok) return
    expect(drawn.error.code).toBe('EMPTY_DECK')
  })

  it('a corrupted .cgnld fails Main Import through the existing security validation, not a Creator shortcut', async () => {
    const garbage = new Uint8Array([1, 2, 3, 4, 5])
    const imported = await importCgnldIntoFreshTable(garbage, { decodeImage: headerDecoder })
    expect(imported.ok).toBe(false)
    if (imported.ok) return
    expect(imported.error.code).toBe('INVALID_ARCHIVE')
  })
})
