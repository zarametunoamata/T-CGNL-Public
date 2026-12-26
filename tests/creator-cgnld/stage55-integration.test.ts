import { describe, expect, it } from 'vitest'
import { applyCreatorOperation, createCreatorProject, type CreatorRuntime } from '../../src/creator'
import { buildPlayableDeck, type PlayableCardRuntime } from '../../src/creator-playable'
import { serializePlayableDeck } from '../../src/creator-cgnld'
import { createCreatorAssetStore } from '../../src/ui/creator/assetStore'

const PROJECT_ID = 'e0000000-0000-4000-8000-000000000001'
const CARD_ID = 'e0000000-0000-4000-8000-000000000002'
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

/** A fake finished-PNG render/decode runtime, so this test needs no real Canvas/DOM. */
function fakePlayableRuntime(): Partial<PlayableCardRuntime> {
  const png = new Uint8Array([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
    0x00, 0x00, 0x00, 0x08, 0x00, 0x00, 0x00, 0x08, 0x08, 0x02, 0x00, 0x00, 0x00,
    1, 2, 3, 4,
  ])
  return {
    renderCard: async () => ({ ok: true, blob: new Blob([png.slice().buffer as ArrayBuffer], { type: 'image/png' }) }),
    createAssetId: () => 'playable-asset-1',
  }
}

describe('Case 8 — a blank Creator Card gets a Playable placeholder name (Stage 9C-1)', () => {
  it('Creator new-card default blank name -> Stage 5.5 build assigns "(1)" -> Stage 6 export succeeds', async () => {
    let project = createCreatorProject({ creatorVersion: '0.6.0' }, runtime(PROJECT_ID))
    const added = applyCreatorOperation(project, { type: 'addCardContent' }, runtime(CARD_ID))
    if (!added.ok) throw new Error(added.error.code)
    project = added.state
    // Stage 1's addCardContent leaves name: '' by default — untouched here.
    expect(project.cardContents[CARD_ID].name).toBe('')

    const counted = applyCreatorOperation(project, {
      type: 'setDeckEntryCount',
      cardContentId: CARD_ID as never,
      count: 1,
    })
    if (!counted.ok) throw new Error(counted.error.code)
    project = counted.state
    expect(project.deck.order).toEqual([CARD_ID])

    const built = await buildPlayableDeck(project, createCreatorAssetStore(), fakePlayableRuntime())
    expect(built.ok).toBe(true)
    if (!built.ok) return
    // Stage 9C-1: the blank name is replaced with a placeholder for the Playable
    // Deck only. The Creator Card itself is untouched.
    expect(built.deck.cards[0]?.name).toBe('(1)')
    expect(project.cardContents[CARD_ID].name).toBe('')

    const serialized = await serializePlayableDeck(built.deck)
    expect(serialized.ok).toBe(true)

    // A build re-run on the same project/order yields the same placeholder.
    const rebuilt = await buildPlayableDeck(project, createCreatorAssetStore(), fakePlayableRuntime())
    expect(rebuilt.ok && rebuilt.deck.cards[0]?.name).toBe('(1)')
  })
})
