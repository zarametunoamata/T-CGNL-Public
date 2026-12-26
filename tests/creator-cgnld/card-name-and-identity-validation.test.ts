import { describe, expect, it } from 'vitest'
import { serializePlayableDeck, validatePlayableDeckForExport } from '../../src/creator-cgnld'
import { makeAsset, makeCard, makeDeck } from './testHelpers'

describe('Stage 6 — blank Card name (Blocking 1)', () => {
  it('Case 1 — a blank Card name fails export, no fallback name is substituted', async () => {
    const asset = await makeAsset({ assetId: 'asset-a' })
    const deck = makeDeck({
      cards: [makeCard({ cardContentId: 'card-a', name: '', imageAssetId: 'asset-a' })],
      deckOrder: ['card-a'],
      assets: new Map([['asset-a', asset]]),
    })
    const result = await serializePlayableDeck(deck)
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error.code).toBe('INVALID_CARD_NAME')
    expect(Object.keys(result)).not.toContain('bytes')
  })

  it('Case 2 — a whitespace-only Card name fails export', async () => {
    const asset = await makeAsset({ assetId: 'asset-a' })
    const deck = makeDeck({
      cards: [makeCard({ cardContentId: 'card-a', name: '   ', imageAssetId: 'asset-a' })],
      deckOrder: ['card-a'],
      assets: new Map([['asset-a', asset]]),
    })
    const result = await serializePlayableDeck(deck)
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error.code).toBe('INVALID_CARD_NAME')
  })

  it('Case 3 — a normal Card name succeeds', async () => {
    const asset = await makeAsset({ assetId: 'asset-a' })
    const deck = makeDeck({
      cards: [makeCard({ cardContentId: 'card-a', name: 'Goblin', imageAssetId: 'asset-a' })],
      deckOrder: ['card-a'],
      assets: new Map([['asset-a', asset]]),
    })
    const result = await serializePlayableDeck(deck)
    expect(result.ok).toBe(true)
  })
})

describe('Stage 6 — Main identity-string contract (Blocking 1)', () => {
  it('Case 4 — a whitespace cardContentId fails with INVALID_CONTENT_ID', async () => {
    const asset = await makeAsset({ assetId: 'asset-a' })
    const deck = makeDeck({
      cards: [makeCard({ cardContentId: '   ', name: 'Goblin', imageAssetId: 'asset-a' })],
      deckOrder: ['card-a'],
      assets: new Map([['asset-a', asset]]),
    })
    const error = validatePlayableDeckForExport(deck)
    expect(error?.code).toBe('INVALID_CONTENT_ID')
  })

  it('Case 5 — a whitespace imageAssetId fails with INVALID_ASSET_ID', async () => {
    const asset = await makeAsset({ assetId: 'asset-a' })
    const deck = makeDeck({
      cards: [makeCard({ cardContentId: 'card-a', name: 'Goblin', imageAssetId: '   ' })],
      deckOrder: ['card-a'],
      assets: new Map([['asset-a', asset]]),
    })
    const error = validatePlayableDeckForExport(deck)
    expect(error?.code).toBe('INVALID_ASSET_ID')
  })

  it('Case 6 — a whitespace Asset assetId fails with INVALID_ASSET_ID', async () => {
    const asset = await makeAsset({ assetId: '   ' })
    const deck = makeDeck({
      cards: [],
      deckOrder: [],
      assets: new Map([['   ', asset]]),
    })
    const error = validatePlayableDeckForExport(deck)
    expect(error?.code).toBe('INVALID_ASSET_ID')
  })

  it('a whitespace deckOrder entry fails with INVALID_CONTENT_ID', async () => {
    const asset = await makeAsset({ assetId: 'asset-a' })
    const deck = makeDeck({
      cards: [makeCard({ cardContentId: 'card-a', name: 'Goblin', imageAssetId: 'asset-a' })],
      deckOrder: ['card-a', '   '],
      assets: new Map([['asset-a', asset]]),
    })
    const error = validatePlayableDeckForExport(deck)
    expect(error?.code).toBe('INVALID_CONTENT_ID')
  })
})
