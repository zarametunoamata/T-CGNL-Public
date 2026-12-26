import { Uint8ArrayReader, Uint8ArrayWriter, ZipReader } from '@zip.js/zip.js'
import { describe, expect, it } from 'vitest'
import { CGNLD_IMPORT_LIMITS } from '../../src/import/model'
import { serializePlayableDeck } from '../../src/creator-cgnld'
import { makeAsset, makeCard, makeDeck, sha256Hex, validPng } from './testHelpers'

async function archiveEntries(bytes: Uint8Array) {
  const reader = new ZipReader(new Uint8ArrayReader(bytes), { useWebWorkers: false })
  const entries = await reader.getEntries()
  await reader.close()
  return entries
}

function jsonOf(text: Uint8Array | undefined): Record<string, unknown> {
  return JSON.parse(new TextDecoder().decode(text)) as Record<string, unknown>
}

async function readEntry(bytes: Uint8Array, name: string) {
  const entries = await archiveEntries(bytes)
  const entry = entries.find((e) => e.filename === name)
  if (!entry || entry.directory || !entry.getData) throw new Error(`missing entry ${name}`)
  return entry.getData(new Uint8ArrayWriter(), { useWebWorkers: false })
}

describe('serializePlayableDeck — Case A: empty deck', () => {
  it('exports a valid, empty .cgnld', async () => {
    const deck = makeDeck({ projectName: 'Empty Deck' })
    const result = await serializePlayableDeck(deck)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.fileName).toBe('Empty_Deck.cgnld')

    const entries = await archiveEntries(result.bytes)
    expect(entries.map((e) => e.filename).sort()).toEqual(['cards.json', 'deck.json', 'manifest.json'])
    const manifest = jsonOf(await readEntry(result.bytes, 'manifest.json'))
    expect(manifest.formatId).toBe('cgnl-deck')
    expect(manifest.formatVersion).toBe(1)
    expect(manifest.assets).toEqual([])
    expect(jsonOf(await readEntry(result.bytes, 'cards.json')).cards).toEqual([])
    expect(jsonOf(await readEntry(result.bytes, 'deck.json')).entries).toEqual([])
  })
})

describe('serializePlayableDeck — Case B: one Card', () => {
  it('exports a manifest/cards/deck/asset that agree with each other', async () => {
    const asset = await makeAsset({ assetId: 'asset-a' })
    const deck = makeDeck({
      cards: [makeCard({ cardContentId: 'card-a', name: 'Solo', imageAssetId: 'asset-a' })],
      deckOrder: ['card-a'],
      assets: new Map([['asset-a', asset]]),
    })
    const result = await serializePlayableDeck(deck)
    expect(result.ok).toBe(true)
    if (!result.ok) return

    const manifest = jsonOf(await readEntry(result.bytes, 'manifest.json'))
    const manifestAssets = manifest.assets as Array<Record<string, unknown>>
    expect(manifestAssets).toHaveLength(1)
    expect(manifestAssets[0]).toMatchObject({
      assetId: 'asset-a',
      kind: 'image',
      path: 'assets/asset-a.png',
      mimeType: 'image/png',
      sha256: asset.sha256,
    })

    const cards = jsonOf(await readEntry(result.bytes, 'cards.json')).cards as Array<Record<string, unknown>>
    expect(cards).toEqual([{ contentId: 'card-a', name: 'Solo', images: ['asset-a'], primaryImageIndex: 0 }])
    expect(jsonOf(await readEntry(result.bytes, 'deck.json')).entries).toEqual(['card-a'])

    const entries = await archiveEntries(result.bytes)
    const assetEntry = entries.find((e) => e.filename === 'assets/asset-a.png')
    expect(assetEntry).toBeDefined()
  })
})

describe('serializePlayableDeck — Case C: deckOrder repeats for count', () => {
  it('keeps 4 deck.json entries for a Card with 4 copies', async () => {
    const asset = await makeAsset({ assetId: 'asset-a' })
    const deck = makeDeck({
      cards: [makeCard({ cardContentId: 'card-a', imageAssetId: 'asset-a' })],
      deckOrder: ['card-a', 'card-a', 'card-a', 'card-a'],
      assets: new Map([['asset-a', asset]]),
    })
    const result = await serializePlayableDeck(deck)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(jsonOf(await readEntry(result.bytes, 'deck.json')).entries).toEqual([
      'card-a',
      'card-a',
      'card-a',
      'card-a',
    ])
  })
})

describe('serializePlayableDeck — Case D: multiple Cards', () => {
  it('keeps each Card mapped to its own Asset', async () => {
    const assetA = await makeAsset({ assetId: 'asset-a' })
    const assetB = await makeAsset({ assetId: 'asset-b' })
    const deck = makeDeck({
      cards: [
        makeCard({ cardContentId: 'card-a', name: 'A', imageAssetId: 'asset-a' }),
        makeCard({ cardContentId: 'card-b', name: 'B', imageAssetId: 'asset-b' }),
      ],
      deckOrder: ['card-a', 'card-b', 'card-b'],
      assets: new Map([
        ['asset-a', assetA],
        ['asset-b', assetB],
      ]),
    })
    const result = await serializePlayableDeck(deck)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    const cards = jsonOf(await readEntry(result.bytes, 'cards.json')).cards as Array<Record<string, unknown>>
    expect(cards.find((c) => c.contentId === 'card-a')).toMatchObject({ images: ['asset-a'] })
    expect(cards.find((c) => c.contentId === 'card-b')).toMatchObject({ images: ['asset-b'] })
    const manifest = jsonOf(await readEntry(result.bytes, 'manifest.json'))
    expect((manifest.assets as unknown[]).length).toBe(2)
  })
})

describe('serializePlayableDeck — Case Q: archive path collision', () => {
  it('fails when two Playable Assets (different Map keys, equal assetId field) resolve to the same path', async () => {
    const shared = await makeAsset({ assetId: 'same-id' })
    const deck = makeDeck({
      cards: [
        makeCard({ cardContentId: 'card-a', imageAssetId: 'same-id' }),
        makeCard({ cardContentId: 'card-b', imageAssetId: 'same-id' }),
      ],
      deckOrder: ['card-a', 'card-b'],
      assets: new Map([
        ['key-1', shared],
        ['key-2', { ...shared }],
      ]),
    })
    const result = await serializePlayableDeck(deck)
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error.code).toBe('ARCHIVE_PATH_COLLISION')
  })
})

describe('serializePlayableDeck — archive limits', () => {
  it('Case R — succeeds at the entry-count boundary, fails one entry over', async () => {
    async function deckWithAssets(count: number) {
      const cards = []
      const assetMap = new Map()
      for (let i = 0; i < count; i += 1) {
        const assetId = `asset-${i}`
        const bytes = validPng(8, 8, [i & 0xff, (i >> 8) & 0xff])
        assetMap.set(
          assetId,
          await makeAsset({ assetId, bytes, width: 8, height: 8, sha256: await sha256Hex(bytes) }),
        )
        cards.push(makeCard({ cardContentId: `card-${i}`, imageAssetId: assetId }))
      }
      return makeDeck({
        cards,
        deckOrder: cards.map((c) => c.cardContentId),
        assets: assetMap,
      })
    }

    const atLimit = await serializePlayableDeck(await deckWithAssets(CGNLD_IMPORT_LIMITS.maxEntries - 3))
    expect(atLimit.ok).toBe(true)

    const overLimit = await serializePlayableDeck(await deckWithAssets(CGNLD_IMPORT_LIMITS.maxEntries - 2))
    expect(overLimit.ok).toBe(false)
    if (overLimit.ok) return
    expect(overLimit.error.code).toBe('ARCHIVE_LIMIT_EXCEEDED')
  }, 20000)

  it('Case T — fails when the total expanded size exceeds the limit even though every Asset is individually small', async () => {
    const per = 13 * 1024 * 1024
    const cards = []
    const assetMap = new Map()
    for (let i = 0; i < 5; i += 1) {
      const assetId = `asset-${i}`
      const bytes = validPng(8, 8, [i], per)
      assetMap.set(
        assetId,
        await makeAsset({ assetId, bytes, width: 8, height: 8, sha256: await sha256Hex(bytes) }),
      )
      cards.push(makeCard({ cardContentId: `card-${i}`, imageAssetId: assetId }))
    }
    const deck = makeDeck({ cards, deckOrder: cards.map((c) => c.cardContentId), assets: assetMap })
    const result = await serializePlayableDeck(deck)
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error.code).toBe('ARCHIVE_LIMIT_EXCEEDED')
  })

  it('Case U — the actual raw archive stays well within Main’s raw-size limit (STORE keeps raw ≈ expanded)', async () => {
    const bytes = validPng(64, 64, [1, 2, 3, 4])
    const asset = await makeAsset({ assetId: 'asset-a', bytes, sha256: await sha256Hex(bytes) })
    const deck = makeDeck({
      cards: [makeCard({ cardContentId: 'card-a', imageAssetId: 'asset-a' })],
      deckOrder: ['card-a'],
      assets: new Map([['asset-a', asset]]),
    })
    const result = await serializePlayableDeck(deck)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.bytes.byteLength).toBeLessThan(CGNLD_IMPORT_LIMITS.maxSourceBytes)
    // STORE => compressed size == expanded size for every entry, so raw archive
    // size is bounded by (total expanded) + a small fixed ZIP directory
    // overhead per entry — never anywhere near the 80 MiB raw-size ceiling for
    // decks that already pass the 64 MiB total-expanded preflight.
    expect(result.bytes.byteLength).toBeLessThan(bytes.byteLength + 4096)
  })

  it('Case V — highly repetitive JSON stays STORE (ratio ≈ 1), not just individually small', async () => {
    const asset = await makeAsset({ assetId: 'asset-a' })
    const repetitiveName = 'REPEAT '.repeat(50_000)
    const deck = makeDeck({
      cards: [makeCard({ cardContentId: 'card-a', name: repetitiveName, imageAssetId: 'asset-a' })],
      deckOrder: ['card-a'],
      assets: new Map([['asset-a', asset]]),
    })
    const result = await serializePlayableDeck(deck)
    expect(result.ok).toBe(true)
    if (!result.ok) return

    const entries = await archiveEntries(result.bytes)
    for (const entry of entries) {
      if (entry.directory) continue
      expect(entry.compressionMethod).toBe(0)
      const ratio = entry.uncompressedSize / Math.max(entry.compressedSize, 1)
      expect(ratio).toBeLessThanOrEqual(CGNLD_IMPORT_LIMITS.maxCompressionRatio)
      expect(ratio).toBeCloseTo(1, 5)
    }
  })
})

describe('serializePlayableDeck — atomicity', () => {
  it('returns no bytes/fileName when one Asset fails re-verification', async () => {
    const goodAsset = await makeAsset({ assetId: 'good' })
    const badAsset = await makeAsset({ assetId: 'bad', sha256: 'f'.repeat(64) })
    const deck = makeDeck({
      cards: [
        makeCard({ cardContentId: 'card-good', imageAssetId: 'good' }),
        makeCard({ cardContentId: 'card-bad', imageAssetId: 'bad' }),
      ],
      deckOrder: ['card-good', 'card-bad'],
      assets: new Map([
        ['good', goodAsset],
        ['bad', badAsset],
      ]),
    })
    const result = await serializePlayableDeck(deck)
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error.code).toBe('ASSET_HASH_MISMATCH')
    expect(Object.keys(result)).not.toContain('bytes')
  })
})
