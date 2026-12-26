import { describe, expect, it } from 'vitest'
import { serializePlayableDeck } from '../../src/creator-cgnld'
import type { PlayableDeckBuild, PlayableImageAsset } from '../../src/creator-playable'
import { archiveEntries, jsonOf, makeAsset, makeCard, makeDeck, readEntry, sha256Hex, validPng } from './testHelpers'

/**
 * Runs `serializePlayableDeck` with a `sha256` that mutates the *live*
 * `PlayableDeckBuild`/Asset objects right as it resolves — i.e. while the
 * serializer's only `await` is in flight, after the synchronous snapshot has
 * already run. If Stage 6 is snapshot-first, this mutation must have no effect
 * on the produced archive.
 */
async function serializeWithMutationDuringHash(
  deck: PlayableDeckBuild,
  mutate: () => void,
) {
  return serializePlayableDeck(deck, {
    sha256: async (bytes) => {
      const hash = await sha256Hex(bytes)
      mutate()
      return hash
    },
  })
}

function asMutable<T>(value: T): { -readonly [K in keyof T]: T[K] } {
  return value as never
}

describe('Stage 6 — structural TOCTOU (Blocking 2)', () => {
  it('Case A — Card.imageAssetId mutated during the hash await does not affect the archive', async () => {
    const assetA = await makeAsset({ assetId: 'asset-a' })
    const card = makeCard({ cardContentId: 'card-a', name: 'Original', imageAssetId: 'asset-a' })
    const deck = makeDeck({
      cards: [card],
      deckOrder: ['card-a'],
      assets: new Map([['asset-a', assetA]]),
    })

    const result = await serializeWithMutationDuringHash(deck, () => {
      asMutable(card).imageAssetId = 'missing'
    })
    expect(result.ok).toBe(true)
    if (!result.ok) return

    const cards = jsonOf(await readEntry(result.bytes, 'cards.json')).cards as Array<Record<string, unknown>>
    expect(cards[0].images).toEqual(['asset-a'])
    const manifest = jsonOf(await readEntry(result.bytes, 'manifest.json'))
    expect((manifest.assets as unknown[]).length).toBe(1)
  })

  it('Case B — deckOrder mutated during the hash await does not affect the archive', async () => {
    const assetA = await makeAsset({ assetId: 'asset-a' })
    const assetB = await makeAsset({ assetId: 'asset-b' })
    const deckOrder = ['card-a', 'card-a', 'card-b']
    const deck = makeDeck({
      cards: [
        makeCard({ cardContentId: 'card-a', name: 'A', imageAssetId: 'asset-a' }),
        makeCard({ cardContentId: 'card-b', name: 'B', imageAssetId: 'asset-b' }),
      ],
      deckOrder,
      assets: new Map([
        ['asset-a', assetA],
        ['asset-b', assetB],
      ]),
    })

    const result = await serializeWithMutationDuringHash(deck, () => {
      (deckOrder as string[]).splice(0, deckOrder.length, 'unknown')
    })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(jsonOf(await readEntry(result.bytes, 'deck.json')).entries).toEqual([
      'card-a',
      'card-a',
      'card-b',
    ])
  })

  it('Case C — Card.name mutated during the hash await does not affect the archive', async () => {
    const assetA = await makeAsset({ assetId: 'asset-a' })
    const card = makeCard({ cardContentId: 'card-a', name: 'Card A', imageAssetId: 'asset-a' })
    const deck = makeDeck({
      cards: [card],
      deckOrder: ['card-a'],
      assets: new Map([['asset-a', assetA]]),
    })

    const result = await serializeWithMutationDuringHash(deck, () => {
      asMutable(card).name = ''
    })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    const cards = jsonOf(await readEntry(result.bytes, 'cards.json')).cards as Array<Record<string, unknown>>
    expect(cards[0].name).toBe('Card A')
  })

  it('Case D — Asset.assetId mutated during the hash await does not affect the archive', async () => {
    const assetA = await makeAsset({ assetId: 'asset-a' })
    const card = makeCard({ cardContentId: 'card-a', imageAssetId: 'asset-a' })
    const deck = makeDeck({
      cards: [card],
      deckOrder: ['card-a'],
      assets: new Map([['asset-a', assetA]]),
    })

    const result = await serializeWithMutationDuringHash(deck, () => {
      asMutable(assetA).assetId = 'asset-b'
    })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    const manifest = jsonOf(await readEntry(result.bytes, 'manifest.json'))
    const manifestAssets = manifest.assets as Array<Record<string, unknown>>
    expect(manifestAssets).toHaveLength(1)
    expect(manifestAssets[0].assetId).toBe('asset-a')
    expect(manifestAssets[0].path).toBe('assets/asset-a.png')
    const cards = jsonOf(await readEntry(result.bytes, 'cards.json')).cards as Array<Record<string, unknown>>
    expect(cards[0].images).toEqual(['asset-a'])
    const entries = await archiveEntries(result.bytes)
    expect(entries.some((e) => e.filename === 'assets/asset-a.png')).toBe(true)
    expect(entries.some((e) => e.filename === 'assets/asset-b.png')).toBe(false)
  })

  it('Case E — Asset.sha256 mutated during the hash await is verified against the snapshot value', async () => {
    const assetA = await makeAsset({ assetId: 'asset-a' })
    const correctHash = assetA.sha256
    const deck = makeDeck({
      cards: [makeCard({ cardContentId: 'card-a', imageAssetId: 'asset-a' })],
      deckOrder: ['card-a'],
      assets: new Map([['asset-a', assetA]]),
    })

    const result = await serializeWithMutationDuringHash(deck, () => {
      asMutable(assetA).sha256 = 'f'.repeat(64)
    })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    const manifest = jsonOf(await readEntry(result.bytes, 'manifest.json'))
    const manifestAssets = manifest.assets as Array<Record<string, unknown>>
    expect(manifestAssets[0].sha256).toBe(correctHash)
  })

  it('Case F — Asset width/height mutated during the hash await does not affect verification', async () => {
    const bytes = validPng(64, 64)
    const assetA: PlayableImageAsset = {
      assetId: 'asset-a',
      mediaType: 'image/png',
      sha256: await sha256Hex(bytes),
      fileName: 'a.png',
      width: 64,
      height: 64,
      bytes,
    }
    const deck = makeDeck({
      cards: [makeCard({ cardContentId: 'card-a', imageAssetId: 'asset-a' })],
      deckOrder: ['card-a'],
      assets: new Map([['asset-a', assetA]]),
    })

    const result = await serializeWithMutationDuringHash(deck, () => {
      asMutable(assetA).width = 9999
      asMutable(assetA).height = 9999
    })
    // The snapshot's width/height (64/64) still match the actual PNG bytes
    // (also 64x64), so verification succeeds using the pre-mutation values.
    expect(result.ok).toBe(true)
  })

  it('Case G — Asset.bytes mutated during the hash await does not affect the archive contents', async () => {
    const bytes = validPng(64, 64, [7, 7, 7, 7])
    const originalBytes = bytes.slice()
    const assetA: PlayableImageAsset = {
      assetId: 'asset-a',
      mediaType: 'image/png',
      sha256: await sha256Hex(bytes),
      fileName: 'a.png',
      width: 64,
      height: 64,
      bytes,
    }
    const deck = makeDeck({
      cards: [makeCard({ cardContentId: 'card-a', imageAssetId: 'asset-a' })],
      deckOrder: ['card-a'],
      assets: new Map([['asset-a', assetA]]),
    })

    const result = await serializeWithMutationDuringHash(deck, () => {
      bytes.fill(0xff)
    })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    const archived = await readEntry(result.bytes, 'assets/asset-a.png')
    expect([...archived]).toEqual([...originalBytes])
  })

  it('Case H — Map mutations (add/remove/set) during the hash await do not affect the archive', async () => {
    const assetA = await makeAsset({ assetId: 'asset-a' })
    const assets = new Map([['asset-a', assetA]])
    const deck = makeDeck({
      cards: [makeCard({ cardContentId: 'card-a', imageAssetId: 'asset-a' })],
      deckOrder: ['card-a'],
      assets,
    })

    const result = await serializeWithMutationDuringHash(deck, () => {
      assets.delete('asset-a')
      assets.set('asset-x', { ...assetA, assetId: 'asset-x' })
    })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    const manifest = jsonOf(await readEntry(result.bytes, 'manifest.json'))
    const manifestAssets = manifest.assets as Array<Record<string, unknown>>
    expect(manifestAssets).toHaveLength(1)
    expect(manifestAssets[0].assetId).toBe('asset-a')
    const entries = await archiveEntries(result.bytes)
    expect(entries.some((e) => e.filename === 'assets/asset-a.png')).toBe(true)
    expect(entries.some((e) => e.filename === 'assets/asset-x.png')).toBe(false)
  })

  it('snapshot failure surfaces as a Result failure, not a thrown exception', async () => {
    const throwingDeck = {
      formatVersion: 1,
      projectId: 'p1',
      projectName: null,
      deckOrder: [],
      assets: new Map(),
      get cards(): never {
        throw new Error('boom')
      },
    } as unknown as PlayableDeckBuild
    const result = await serializePlayableDeck(throwingDeck)
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(['SERIALIZE_FAILED', 'INTERNAL_EXPORT_ERROR']).toContain(result.error.code)
  })
})
