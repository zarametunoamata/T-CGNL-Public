import { describe, expect, it } from 'vitest'
import { validatePlayableDeckForExport } from '../../src/creator-cgnld'
import { makeAsset, makeCard, makeDeck } from './testHelpers'

describe('validatePlayableDeckForExport', () => {
  it('accepts a well-formed deck', async () => {
    const asset = await makeAsset({ assetId: 'a1' })
    const deck = makeDeck({
      cards: [makeCard({ cardContentId: 'c1', imageAssetId: 'a1' })],
      deckOrder: ['c1', 'c1'],
      assets: new Map([['a1', asset]]),
    })
    expect(validatePlayableDeckForExport(deck)).toBeNull()
  })

  it('accepts an empty deck', () => {
    expect(validatePlayableDeckForExport(makeDeck())).toBeNull()
  })

  it('Case P — rejects a duplicate cardContentId', async () => {
    const asset = await makeAsset({ assetId: 'a1' })
    const deck = makeDeck({
      cards: [
        makeCard({ cardContentId: 'c1', imageAssetId: 'a1' }),
        makeCard({ cardContentId: 'c1', imageAssetId: 'a1' }),
      ],
      deckOrder: ['c1'],
      assets: new Map([['a1', asset]]),
    })
    const error = validatePlayableDeckForExport(deck)
    expect(error?.code).toBe('INVALID_PLAYABLE_DECK')
  })

  it('Case N — rejects a Card referencing an unknown Asset', () => {
    const deck = makeDeck({
      cards: [makeCard({ cardContentId: 'c1', imageAssetId: 'missing' })],
      deckOrder: ['c1'],
      assets: new Map(),
    })
    const error = validatePlayableDeckForExport(deck)
    expect(error?.code).toBe('ASSET_MISSING')
    expect(error?.cardContentId).toBe('c1')
  })

  it('Case O — rejects a deckOrder entry referencing an unknown CardContent', async () => {
    const asset = await makeAsset({ assetId: 'a1' })
    const deck = makeDeck({
      cards: [makeCard({ cardContentId: 'c1', imageAssetId: 'a1' })],
      deckOrder: ['c1', 'ghost'],
      assets: new Map([['a1', asset]]),
    })
    const error = validatePlayableDeckForExport(deck)
    expect(error?.code).toBe('INVALID_PLAYABLE_DECK')
    expect(error?.cardContentId).toBe('ghost')
  })

  it('resolves Asset identity by the assetId field, not the Map key', async () => {
    // Stage 6 treats `asset.assetId` as authoritative; a Map key that differs
    // from it is not itself a structural violation (archive path collision,
    // not this validator, is what actually protects Asset identity — see
    // serialize-playable-deck.test.ts Case Q).
    const asset = await makeAsset({ assetId: 'a1' })
    const deck = makeDeck({
      cards: [makeCard({ cardContentId: 'c1', imageAssetId: 'a1' })],
      deckOrder: ['c1'],
      assets: new Map([['different-key', asset]]),
    })
    expect(validatePlayableDeckForExport(deck)).toBeNull()
  })
})
