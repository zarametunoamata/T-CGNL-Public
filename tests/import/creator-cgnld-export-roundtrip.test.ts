import { describe, expect, it } from 'vitest'
import { asInstanceId, createInitialTableState } from '../../src/core'
import { serializePlayableDeck } from '../../src/creator-cgnld'
import type { PlayableDeckBuild, PlayableImageAsset } from '../../src/creator-playable'
import {
  importCgnld,
  readCgnldImageDimensions,
  type CgnldImageDecoder,
  type CgnldImportOptions,
} from '../../src/import'

function be32(value: number): number[] {
  return [(value >>> 24) & 0xff, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff]
}

function validPng(width: number, height: number, tail: readonly number[] = [1, 2, 3, 4]): Uint8Array {
  return new Uint8Array([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
    ...be32(width), ...be32(height), 0x08, 0x02, 0x00, 0x00, 0x00,
    ...tail,
  ])
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes.slice().buffer)
  return [...new Uint8Array(digest)].map((value) => value.toString(16).padStart(2, '0')).join('')
}

/** A fake header-only decoder — the same shape the existing Main import tests use in Node. */
const headerDecoder: CgnldImageDecoder = async (bytes, mimeType) => {
  const dimensions = readCgnldImageDimensions(bytes, mimeType)
  if (!dimensions) throw new Error('fixture cannot decode')
  return dimensions
}

function importOptions(): CgnldImportOptions {
  let nextId = 0
  return {
    deckPosition: { x: 10, y: 20 },
    cardSize: { width: 100, height: 140 },
    createInstanceId: () => asInstanceId(`main-instance-${(nextId += 1)}`),
    decodeImage: headerDecoder,
  }
}

async function makeAsset(assetId: string, width: number, height: number, tail: number[]): Promise<PlayableImageAsset> {
  const bytes = validPng(width, height, tail)
  return {
    assetId,
    mediaType: 'image/png',
    sha256: await sha256Hex(bytes),
    fileName: `${assetId}.png`,
    width,
    height,
    bytes,
  }
}

describe('Stage 6 -> Main Import round-trip', () => {
  it('a Stage 6-serialized .cgnld imports through the real Main pipeline', async () => {
    const assetA = await makeAsset('asset-a', 64, 64, [1])
    const assetB = await makeAsset('asset-b', 32, 48, [2])
    const deck: PlayableDeckBuild = {
      formatVersion: 1,
      projectId: 'project-1',
      projectName: 'Round Trip Deck',
      cards: [
        { cardContentId: 'card-a', name: 'Goblin', imageAssetId: 'asset-a' },
        { cardContentId: 'card-b', name: 'Dragon', imageAssetId: 'asset-b' },
      ],
      deckOrder: ['card-a', 'card-a', 'card-b'],
      assets: new Map([
        ['asset-a', assetA],
        ['asset-b', assetB],
      ]),
    }

    const serialized = await serializePlayableDeck(deck)
    expect(serialized.ok).toBe(true)
    if (!serialized.ok) return
    expect(serialized.fileName).toBe('Round_Trip_Deck.cgnld')

    const imported = await importCgnld(createInitialTableState(), serialized.bytes, importOptions())
    expect(imported.ok).toBe(true)
    if (!imported.ok) return

    // Content count and names.
    expect(Object.keys(imported.state.cardContents)).toHaveLength(2)
    expect(imported.state.cardContents['card-a' as never].name).toBe('Goblin')
    expect(imported.state.cardContents['card-b' as never].name).toBe('Dragon')

    // Image asset + hash + MIME survive into Main's runtime-independent model.
    expect(imported.model.assets.find((a) => a.assetId === 'asset-a')?.sha256).toBe(assetA.sha256)
    expect(imported.model.assets.find((a) => a.assetId === 'asset-a')?.mimeType).toBe('image/png')
    expect(imported.model.cardContents.find((c) => c.contentId === 'card-a')?.imageAssetId).toBe('asset-a')

    // Deck order: same 3-entry sequence (A, A, B) Stage 6 was given.
    expect(imported.model.deckEntries).toEqual(['card-a', 'card-a', 'card-b'])
    expect(imported.state.deck?.instanceIds).toHaveLength(3)

    // Main generated the runtime instanceIds — Stage 5.5/6 never did.
    const instanceIds = imported.state.deck?.instanceIds ?? []
    expect(new Set(instanceIds).size).toBe(3)
    for (const instanceId of instanceIds) {
      expect(String(instanceId).startsWith('main-instance-')).toBe(true)
      const instance = imported.state.cardInstances[instanceId]
      expect(['card-a', 'card-b']).toContain(instance.contentId)
    }
  })

  it('an empty Playable Deck imports through Main as an empty (but registered) deck', async () => {
    const deck: PlayableDeckBuild = {
      formatVersion: 1,
      projectId: 'project-empty',
      projectName: null,
      cards: [],
      deckOrder: [],
      assets: new Map(),
    }
    const serialized = await serializePlayableDeck(deck)
    expect(serialized.ok).toBe(true)
    if (!serialized.ok) return

    const imported = await importCgnld(createInitialTableState(), serialized.bytes, importOptions())
    expect(imported.ok).toBe(true)
    if (!imported.ok) return
    expect(Object.keys(imported.state.cardContents)).toHaveLength(0)
    expect(imported.state.deck?.instanceIds).toEqual([])
  })

  it('a blank Card name fails at Stage 6 — Main is never asked to import it', async () => {
    const assetA = await makeAsset('asset-a', 64, 64, [3])
    const deck: PlayableDeckBuild = {
      formatVersion: 1,
      projectId: 'project-blank',
      projectName: 'Blank Name Deck',
      cards: [{ cardContentId: 'card-a', name: '', imageAssetId: 'asset-a' }],
      deckOrder: ['card-a'],
      assets: new Map([['asset-a', assetA]]),
    }
    const serialized = await serializePlayableDeck(deck)
    expect(serialized.ok).toBe(false)
    if (serialized.ok) return
    expect(serialized.error.code).toBe('INVALID_CARD_NAME')
    // No bytes were ever produced to hand to Main.
    expect('bytes' in serialized).toBe(false)
  })

  it('a Card mutated mid-export (async hash) still imports the pre-mutation snapshot through Main', async () => {
    const assetA = await makeAsset('asset-a', 64, 64, [4])
    const card = { cardContentId: 'card-a', name: 'Original Name', imageAssetId: 'asset-a' }
    const deck: PlayableDeckBuild = {
      formatVersion: 1,
      projectId: 'project-toctou',
      projectName: 'TOCTOU Deck',
      cards: [card],
      deckOrder: ['card-a'],
      assets: new Map([['asset-a', assetA]]),
    }

    const serialized = await serializePlayableDeck(deck, {
      sha256: async (bytes) => {
        const hash = await sha256Hex(bytes)
        // Mutate the live Card while the serializer's only await is settling.
        ;(card as { name: string }).name = 'Mutated Name'
        return hash
      },
    })
    expect(serialized.ok).toBe(true)
    if (!serialized.ok) return

    const imported = await importCgnld(createInitialTableState(), serialized.bytes, importOptions())
    expect(imported.ok).toBe(true)
    if (!imported.ok) return
    expect(imported.state.cardContents['card-a' as never].name).toBe('Original Name')
  })
})
