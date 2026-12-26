import { describe, expect, it, vi } from 'vitest'
import { buildPlayableDeck } from '../../src/creator-playable'
import { createCreatorAssetStore } from '../../src/ui/creator/assetStore'
import { applySuccess, fakeRuntime, newProject, template, validPng, withCard } from './testHelpers'

const PROJECT_ID = 'd0000000-0000-4000-8000-000000000001'
const CARD_A = 'd0000000-0000-4000-8000-000000000002'
const CARD_B = 'd0000000-0000-4000-8000-000000000003'
const CARD_C = 'd0000000-0000-4000-8000-000000000004'

describe('buildPlayableDeck — Case A: single Card, count 1', () => {
  it('builds a playable deck for one Card with one copy', async () => {
    let project = newProject(PROJECT_ID)
    project = applySuccess(project, { type: 'addCardContent' }, CARD_A)
    project = withCard(project, CARD_A, { name: 'Solo Card' })
    project = applySuccess(project, { type: 'setDeckEntryCount', cardContentId: CARD_A as never, count: 1 })

    const rt = fakeRuntime()
    const result = await buildPlayableDeck(project, createCreatorAssetStore(), rt)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.deck.formatVersion).toBe(1)
    expect(result.deck.projectId).toBe(project.projectId)
    expect(result.deck.deckOrder).toEqual([CARD_A])
    expect(result.deck.cards).toHaveLength(1)
    expect(result.deck.cards[0]).toMatchObject({ cardContentId: CARD_A, name: 'Solo Card' })
    expect(result.deck.assets.size).toBe(1)
    expect(result.deck.assets.has(result.deck.cards[0].imageAssetId)).toBe(true)
  })
})

describe('buildPlayableDeck — Case B: dedupe within one Card', () => {
  it('renders once for a Card with 4 copies, but keeps 4 deckOrder entries', async () => {
    let project = newProject(PROJECT_ID)
    project = applySuccess(project, { type: 'addCardContent' }, CARD_A)
    project = withCard(project, CARD_A, { name: 'Quad Card' })
    project = applySuccess(project, { type: 'setDeckEntryCount', cardContentId: CARD_A as never, count: 4 })

    const rt = fakeRuntime()
    const result = await buildPlayableDeck(project, createCreatorAssetStore(), rt)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.deck.deckOrder).toEqual([CARD_A, CARD_A, CARD_A, CARD_A])
    expect(result.deck.cards).toHaveLength(1)
    expect(result.deck.assets.size).toBe(1)
    expect(rt.renderCard).toHaveBeenCalledTimes(1)
    expect(rt.sha256).toHaveBeenCalledTimes(1)
    expect(rt.createAssetId).toHaveBeenCalledTimes(1)
  })
})

describe('buildPlayableDeck — Case C: multiple unique Cards', () => {
  it('renders exactly once per unique Card', async () => {
    let project = newProject(PROJECT_ID)
    project = applySuccess(project, { type: 'addCardContent' }, CARD_A)
    project = applySuccess(project, { type: 'addCardContent' }, CARD_B)
    project = applySuccess(project, { type: 'addCardContent' }, CARD_C)
    project = withCard(project, CARD_A, { name: 'A' })
    project = withCard(project, CARD_B, { name: 'B' })
    project = withCard(project, CARD_C, { name: 'C' })
    project = applySuccess(project, { type: 'setDeckEntryCount', cardContentId: CARD_A as never, count: 3 })
    project = applySuccess(project, { type: 'setDeckEntryCount', cardContentId: CARD_B as never, count: 1 })
    project = applySuccess(project, { type: 'setDeckEntryCount', cardContentId: CARD_C as never, count: 2 })
    // deck.order interleaves A/A/B/A/C/C after the above (see Stage 1 setDeckEntryCount insertion).

    const rt = fakeRuntime()
    const result = await buildPlayableDeck(project, createCreatorAssetStore(), rt)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.deck.deckOrder).toEqual(project.deck.order)
    expect(result.deck.deckOrder).toHaveLength(6)
    expect(result.deck.cards.map((c) => c.name).sort()).toEqual(['A', 'B', 'C'])
    expect(result.deck.assets.size).toBe(3)
    expect(rt.renderCard).toHaveBeenCalledTimes(3)
  })
})

describe('buildPlayableDeck — Case D: count 0 Cards are excluded', () => {
  it('omits a count:0 Card from cards, assets, and rendering', async () => {
    let project = newProject(PROJECT_ID)
    project = applySuccess(project, { type: 'addCardContent' }, CARD_A)
    project = applySuccess(project, { type: 'addCardContent' }, CARD_B)
    project = withCard(project, CARD_A, { name: 'Kept' })
    project = withCard(project, CARD_B, { name: 'Zeroed' })
    project = applySuccess(project, { type: 'setDeckEntryCount', cardContentId: CARD_A as never, count: 2 })
    // CARD_B stays at its default count of 0 and is never added to deck.order.

    const rt = fakeRuntime()
    const result = await buildPlayableDeck(project, createCreatorAssetStore(), rt)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.deck.cards.map((c) => c.cardContentId)).toEqual([CARD_A])
    expect(result.deck.cards.some((c) => c.name === 'Zeroed')).toBe(false)
    expect(rt.renderCard).toHaveBeenCalledTimes(1)
    // CreatorProject itself still has the count:0 Card — Playable Deck excludes it, Creator keeps it.
    expect(project.cardContents[CARD_B]).toBeDefined()
  })
})

describe('buildPlayableDeck — Case E: one Card failing fails the whole build', () => {
  it('returns total failure with no partial deck when one of several Cards cannot render', async () => {
    let project = newProject(PROJECT_ID)
    project = applySuccess(project, { type: 'addCardContent' }, CARD_A)
    project = applySuccess(project, { type: 'addCardContent' }, CARD_B)
    project = withCard(project, CARD_A, { name: 'Good' })
    project = withCard(project, CARD_B, { name: 'Bad' })
    project = applySuccess(project, { type: 'setDeckEntryCount', cardContentId: CARD_A as never, count: 1 })
    project = applySuccess(project, { type: 'setDeckEntryCount', cardContentId: CARD_B as never, count: 1 })

    let call = 0
    const rt = fakeRuntime({
      renderCard: vi.fn(async () => {
        call += 1
        if (call === 2) {
          return { ok: false as const, error: { code: 'RENDER_FAILED' as const, message: 'boom' } }
        }
        return { ok: true as const, blob: new Blob([validPng().slice().buffer as ArrayBuffer], { type: 'image/png' }) }
      }),
    })
    const result = await buildPlayableDeck(project, createCreatorAssetStore(), rt)
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error.code).toBe('CARD_RENDER_FAILED')
    expect('deck' in result).toBe(false)
  })
})

describe('buildPlayableDeck — Case L: CreatorProject / AssetStore are read-only inputs', () => {
  it('does not change the project JSON, its reference, or the Asset store', async () => {
    let project = newProject(PROJECT_ID)
    project = applySuccess(project, { type: 'addCardContent' }, CARD_A)
    project = withCard(project, CARD_A, { name: 'Untouched' })
    project = applySuccess(project, { type: 'setDeckEntryCount', cardContentId: CARD_A as never, count: 2 })
    const assets = createCreatorAssetStore()
    const beforeJson = JSON.stringify(project)
    const beforeRevision = project.revision
    const beforeUpdatedAt = project.updatedAt
    const beforeDirtyMarker = assets.size

    const result = await buildPlayableDeck(project, assets, fakeRuntime())
    expect(result.ok).toBe(true)
    expect(JSON.stringify(project)).toBe(beforeJson)
    expect(project.revision).toBe(beforeRevision)
    expect(project.updatedAt).toBe(beforeUpdatedAt)
    expect(assets.size).toBe(beforeDirtyMarker)
  })
})

describe('buildPlayableDeck — deck.order/count consistency (Case P)', () => {
  it('fails when deck.order and DeckEntry counts disagree', async () => {
    let project = newProject(PROJECT_ID)
    project = applySuccess(project, { type: 'addCardContent' }, CARD_A)
    project = applySuccess(project, { type: 'setDeckEntryCount', cardContentId: CARD_A as never, count: 2 })
    // Forge an inconsistent deck.order directly (bypassing every Stage 1 operation).
    const forgedOrder = [CARD_A, CARD_A, CARD_A] as unknown as typeof project.deck.order
    const forged = { ...project, deck: { ...project.deck, order: forgedOrder } }

    const result = await buildPlayableDeck(forged, createCreatorAssetStore(), fakeRuntime())
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error.code).toBe('INVALID_PROJECT')
  })
})

describe('buildPlayableDeck — Playable Asset ID collision (QA Blocking fix)', () => {
  function twoCardProject() {
    let project = newProject(PROJECT_ID)
    project = applySuccess(project, { type: 'addCardContent' }, CARD_A)
    project = applySuccess(project, { type: 'addCardContent' }, CARD_B)
    project = withCard(project, CARD_A, { name: 'A' })
    project = withCard(project, CARD_B, { name: 'B' })
    project = applySuccess(project, { type: 'setDeckEntryCount', cardContentId: CARD_A as never, count: 1 })
    project = applySuccess(project, { type: 'setDeckEntryCount', cardContentId: CARD_B as never, count: 1 })
    return project
  }

  it('Case 1 — a colliding generated Asset id fails the whole build, not a silent overwrite', async () => {
    const project = twoCardProject()
    const rt = fakeRuntime({ createAssetId: vi.fn(() => 'same') })

    const result = await buildPlayableDeck(project, createCreatorAssetStore(), rt)
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error.code).toBe('ASSET_ID_COLLISION')
    expect('deck' in result).toBe(false)
  })

  it('Case 2 — a collision after Card A already succeeded returns no partial deck and leaves Creator input unchanged', async () => {
    const project = twoCardProject()
    const assets = createCreatorAssetStore()
    const beforeProjectJson = JSON.stringify(project)
    const beforeAssetsSize = assets.size
    const rt = fakeRuntime({ createAssetId: vi.fn(() => 'same') })

    const result = await buildPlayableDeck(project, assets, rt)
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error.code).toBe('ASSET_ID_COLLISION')
    expect(Object.keys(result)).not.toContain('deck')
    expect(JSON.stringify(project)).toBe(beforeProjectJson)
    expect(assets.size).toBe(beforeAssetsSize)
  })

  it('Case 3 — both Cards’ decoded ImageBitmaps are closed even though the build fails on collision', async () => {
    const project = twoCardProject()
    const bitmaps: ImageBitmap[] = []
    const rt = fakeRuntime({
      createAssetId: vi.fn(() => 'same'),
      decodeImage: vi.fn(async () => {
        const bitmap = { width: 1, height: 1, close: vi.fn() } as unknown as ImageBitmap
        bitmaps.push(bitmap)
        return bitmap
      }),
    })

    // Give both Cards an image so decodeImage actually runs for each.
    const TEMPLATE_ID = 'd0000000-0000-4000-8000-0000000000a1'
    const FIELD_ID = 'd0000000-0000-4000-8000-0000000000a2'
    const ASSET_A = 'd0000000-0000-4000-8000-0000000000a3'
    const ASSET_B = 'd0000000-0000-4000-8000-0000000000a4'
    let withImages = applySuccess(
      project,
      { type: 'addTemplate', template: template() },
      TEMPLATE_ID,
      FIELD_ID,
    )
    withImages = applySuccess(withImages, {
      type: 'setCardTemplate',
      cardContentId: CARD_A as never,
      templateId: TEMPLATE_ID as never,
    })
    withImages = applySuccess(withImages, {
      type: 'setCardTemplate',
      cardContentId: CARD_B as never,
      templateId: TEMPLATE_ID as never,
    })
    withImages = applySuccess(
      withImages,
      { type: 'registerAsset', fileName: 'a.png', mediaType: 'image/png', hash: 'a'.repeat(64) },
      ASSET_A,
    )
    withImages = applySuccess(
      withImages,
      { type: 'registerAsset', fileName: 'b.png', mediaType: 'image/png', hash: 'b'.repeat(64) },
      ASSET_B,
    )
    withImages = applySuccess(withImages, {
      type: 'setCardImageAsset',
      cardContentId: CARD_A as never,
      imageAssetId: ASSET_A as never,
    })
    withImages = applySuccess(withImages, {
      type: 'setCardImageAsset',
      cardContentId: CARD_B as never,
      imageAssetId: ASSET_B as never,
    })

    const assets = createCreatorAssetStore([
      [ASSET_A, validPng(64, 64, [1])],
      [ASSET_B, validPng(64, 64, [2])],
    ])
    const result = await buildPlayableDeck(withImages, assets, rt)

    expect(result.ok).toBe(false)
    expect(bitmaps).toHaveLength(2)
    for (const bitmap of bitmaps) {
      expect(bitmap.close).toHaveBeenCalledTimes(1)
    }
  })

  it('Case 4 — unique generated Asset ids build successfully with one Asset per Card', async () => {
    const project = twoCardProject()
    let call = 0
    const rt = fakeRuntime({ createAssetId: vi.fn(() => (call++ === 0 ? 'asset-A' : 'asset-B')) })

    const result = await buildPlayableDeck(project, createCreatorAssetStore(), rt)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    const byId = new Map(result.deck.cards.map((c) => [c.name, c.imageAssetId]))
    expect(byId.get('A')).toBe('asset-A')
    expect(byId.get('B')).toBe('asset-B')
    expect(result.deck.assets.size).toBe(2)
  })

  it('Case 5 — identical final PNG bytes/hash under different Asset ids still succeeds (hash dedupe is not in scope)', async () => {
    const project = twoCardProject()
    const identicalBlob = () =>
      new Blob([validPng(64, 64, [7, 7, 7, 7]).slice().buffer as ArrayBuffer], { type: 'image/png' })
    let call = 0
    const rt = fakeRuntime({
      renderCard: vi.fn(async () => ({ ok: true as const, blob: identicalBlob() })),
      sha256: vi.fn(async () => 'identical-hash'),
      createAssetId: vi.fn(() => (call++ === 0 ? 'asset-A' : 'asset-B')),
    })

    const result = await buildPlayableDeck(project, createCreatorAssetStore(), rt)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.deck.assets.size).toBe(2)
    expect([...result.deck.assets.values()].every((a) => a.sha256 === 'identical-hash')).toBe(true)
    const ids = result.deck.cards.map((c) => c.imageAssetId).sort()
    expect(ids).toEqual(['asset-A', 'asset-B'])
  })
})

describe('buildPlayableDeck — empty deck', () => {
  it('succeeds with empty cards/assets/deckOrder when deck.order is empty (matches Main registerDeck, which allows an empty deck)', async () => {
    const project = newProject(PROJECT_ID)
    expect(project.deck.order).toEqual([])

    const rt = fakeRuntime()
    const result = await buildPlayableDeck(project, createCreatorAssetStore(), rt)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.deck.cards).toEqual([])
    expect(result.deck.deckOrder).toEqual([])
    expect(result.deck.assets.size).toBe(0)
    expect(rt.renderCard).not.toHaveBeenCalled()
  })
})
