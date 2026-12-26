import { describe, expect, it, vi } from 'vitest'
import { MAX_ASSET_BYTES } from '../../../src/creator'
import { prepareImageAsset } from '../../../src/ui/creator/assetImport'
import { createSessionImageCards } from '../../../src/ui/creator/bulkImageCards'
import {
  createCreatorSession,
  saveSession,
  type CreatorSession,
} from '../../../src/ui/creator/creatorSession'
import { importCgnlp } from '../../../src/creator-import'
import { pngBytes } from './imageFixtures'

/**
 * Stage 9C-9 (Codex B-1) — Bulk Image import must not slip a binary past the
 * 16 MiB single-Asset ceiling. The gate lives in `prepareImageAsset`, checked
 * from `file.size` BEFORE any read, so an oversized image is never buffered,
 * decoded, hashed or registered — and a Project the normal UI builds can always
 * still be written as `.cgnlp`.
 */

/** An oversized image candidate whose bytes must never be read. */
function oversize(name = 'huge.png') {
  const arrayBuffer = vi.fn(async () => new ArrayBuffer(0))
  const file = {
    type: 'image/png',
    name,
    size: MAX_ASSET_BYTES + 1,
    arrayBuffer,
  } as unknown as File
  return { file, arrayBuffer }
}

/** A small valid PNG File. */
function pngFile(name: string, w = 120, h = 160): File {
  const tail = [...name].map((c) => c.charCodeAt(0) & 0xff)
  return new File([pngBytes(w, h, tail).slice().buffer as ArrayBuffer], name, { type: 'image/png' })
}

/** A valid PNG File padded to exactly `MAX_ASSET_BYTES` (transient allocation, no repo file). */
function pngFileExactLimit(name: string): File {
  const bytes = new Uint8Array(MAX_ASSET_BYTES)
  bytes.set(pngBytes(64, 64, []))
  return new File([bytes.slice().buffer as ArrayBuffer], name, { type: 'image/png' })
}

function cardsOf(session: CreatorSession) {
  return session.project.cardOrder.map((id) => session.project.cardContents[id])
}

describe('9C-9 — single-Asset size gate', () => {
  it('§A prepareImageAsset rejects an oversized file before reading its bytes', async () => {
    const { file, arrayBuffer } = oversize()
    const result = await prepareImageAsset(file)
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error.code).toBe('ASSET_TOO_LARGE')
    expect(arrayBuffer).not.toHaveBeenCalled()
  })

  it('§A createSessionImageCards drops an oversized file with no read', async () => {
    const base = createCreatorSession()
    const { file, arrayBuffer } = oversize()
    const result = await createSessionImageCards(base, [file], { fitToAspectRatio: true })
    expect(result).toMatchObject({ added: 0, failed: 1 })
    expect(arrayBuffer).not.toHaveBeenCalled()
  })

  it('§C a lone oversized import leaves the session identical (===) — project, assets, cards, deck', async () => {
    const base = createCreatorSession()
    const { file } = oversize()
    const result = await createSessionImageCards(base, [file], { fitToAspectRatio: false })
    expect(result.session).toBe(base)
    expect(result.session.project).toBe(base.project)
    expect(result.session.assets).toBe(base.assets)
    expect(Object.keys(result.session.project.assets)).toHaveLength(0)
    expect(result.session.project.cardOrder).toEqual([])
    expect(Object.keys(result.session.project.deck.entries)).toHaveLength(0)
  })

  it('§B a file at exactly MAX_ASSET_BYTES passes the size gate and imports (count 0)', async () => {
    const prepared = await prepareImageAsset(pngFileExactLimit('exact.png'))
    expect(prepared.ok).toBe(true)

    const bulk = await createSessionImageCards(
      createCreatorSession(),
      [pngFileExactLimit('exact.png')],
      { fitToAspectRatio: true },
    )
    expect(bulk.added).toBe(1)
    const card = cardsOf(bulk.session)[0]
    expect(bulk.session.project.deck.entries[card.cardContentId].count).toBe(0)
    expect(card.imageAssetId).not.toBeNull()
  })

  it('§D mixed batch A / oversize B / C → only A and C, order kept, count 0, no B state', async () => {
    const { file: big, arrayBuffer } = oversize('B.png')
    const result = await createSessionImageCards(
      createCreatorSession(),
      [pngFile('A.png', 300, 420), big, pngFile('C.png', 420, 300)],
      { fitToAspectRatio: true },
    )
    expect(result).toMatchObject({ added: 2, failed: 1 })
    const cards = cardsOf(result.session)
    expect(cards.map((c) => c.name)).toEqual(['A', 'C'])
    for (const c of cards) {
      expect(result.session.project.deck.entries[c.cardContentId].count).toBe(0)
    }
    // Only A and C produced an Asset; nothing from B.
    expect(Object.keys(result.session.project.assets)).toHaveLength(2)
    expect(arrayBuffer).not.toHaveBeenCalled()
  })

  it('§G a normal Bulk import round-trips through .cgnlp export → import', async () => {
    const bulk = await createSessionImageCards(
      createCreatorSession(),
      [pngFile('r1.png', 200, 280), pngFile('r2.jpeg', 260, 200)],
      { fitToAspectRatio: true },
    )
    expect(bulk.added).toBe(2)

    const saved = await saveSession(bulk.session, { requestedProjectName: 'RoundTrip' })
    expect(saved.ok).toBe(true)
    if (!saved.ok) return

    const reimported = await importCgnlp(saved.bytes)
    expect(reimported.ok).toBe(true)
    if (!reimported.ok) return
    expect(reimported.project.cardOrder).toHaveLength(2)
    expect(Object.keys(reimported.project.assets)).toHaveLength(2)
    // Bulk Cards carry no deck copies through the round trip.
    for (const id of reimported.project.cardOrder) {
      expect(reimported.project.deck.entries[id].count).toBe(0)
    }
    URL.revokeObjectURL(saved.downloadUrl)
  })

  it('§H the pre-existing per-file validations still reject (MIME, empty)', async () => {
    expect((await prepareImageAsset(new Blob([new Uint8Array([1, 2, 3, 4])]))).ok).toBe(false)
    expect((await prepareImageAsset(new Blob([]))).ok).toBe(false)
  })

  it('§H hash dedupe still collapses identical files, all at count 0', async () => {
    const dup = pngFile('same.png', 220, 220)
    const result = await createSessionImageCards(createCreatorSession(), [dup, dup], {
      fitToAspectRatio: true,
    })
    expect(result.added).toBe(2)
    expect(Object.keys(result.session.project.assets)).toHaveLength(1)
    for (const c of cardsOf(result.session)) {
      expect(result.session.project.deck.entries[c.cardContentId].count).toBe(0)
    }
  })
})
