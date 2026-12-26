import { describe, expect, it } from 'vitest'
import { resolveCardLayout } from '../../../src/ui/creator/renderer'
import { createCreatorSession, type CreatorSession } from '../../../src/ui/creator/creatorSession'
import { createSessionImageCards, fileNameStem, imageDndCardLayout } from '../../../src/ui/creator/bulkImageCards'
import { pngBytes } from './imageFixtures'

/**
 * Stage 9C-6 — `createSessionImageCards`: one Card per image, appended in drop
 * order, each atomic and always an individual layout (never the Project default
 * Template). The batch is best-effort — a bad file fails alone.
 */

function pngFile(name: string, width: number, height: number): File {
  const tail = [...name].map((ch) => ch.charCodeAt(0) & 0xff)
  const bytes = pngBytes(width, height, tail)
  return new File([bytes.slice().buffer as ArrayBuffer], name, { type: 'image/png' })
}
function brokenPng(name: string): File {
  return new File([new Uint8Array([1, 2, 3, 4])], name, { type: 'image/png' })
}
function cardsOf(session: CreatorSession) {
  return session.project.cardOrder.map((id) => session.project.cardContents[id])
}

describe('createSessionImageCards', () => {
  it('§15 §16 §17 one Card per image: name = filename stem, deck count 0, appended', async () => {
    const base = createCreatorSession()
    const result = await createSessionImageCards(
      base,
      [pngFile('image1.png', 800, 1000), pngFile('Blue-Eyes.jpeg', 600, 600)],
      { fitToAspectRatio: true },
    )
    expect(result).toMatchObject({ added: 2, failed: 0 })
    const cards = cardsOf(result.session)
    expect(cards.map((c) => c.name)).toEqual(['image1', 'Blue-Eyes'])
    for (const card of cards) {
      // Stage 9C-8 — Bulk Image import registers card candidates at deck count 0;
      // the user sets copies in the Card list.
      expect(result.session.project.deck.entries[card.cardContentId].count).toBe(0)
      expect(card.imageAssetId).not.toBeNull()
    }
    expect(result.session.project.deck.order).toEqual([])
  })

  it('§10 §11 §14 every Card is a customLayout — default Template is ignored, on and off', async () => {
    const base = createCreatorSession()
    expect(base.project.defaultTemplateId).not.toBeNull() // a fresh Project has one

    for (const fit of [true, false]) {
      const result = await createSessionImageCards(base, [pngFile('x.png', 900, 600)], {
        fitToAspectRatio: fit,
      })
      const card = cardsOf(result.session)[0]
      expect(card.useTemplate).toBe(false)
      expect(card.templateId).toBeNull()
      expect(card.customLayout).not.toBeNull()
      expect(resolveCardLayout(result.session.project, card)).toBe(card.customLayout)
    }
  })

  it('§5 §6 §7 §8 §9 ON: canvas takes the image ratio (long edge 1039), slot fills it', async () => {
    const base = createCreatorSession()
    const result = await createSessionImageCards(
      base,
      [pngFile('sq.png', 500, 500), pngFile('wide.png', 1200, 800), pngFile('std.png', 744, 1039)],
      { fitToAspectRatio: true },
    )
    const [sq, wide, std] = cardsOf(result.session).map((c) => c.customLayout!)
    expect(sq.canvas).toEqual({ width: 1039, height: 1039, backgroundColor: '#ffffff' })
    expect(wide.canvas.width).toBe(1039)
    expect(wide.canvas.height).toBe(693) // round(800/1200*1039)
    expect(std.canvas).toEqual({ width: 744, height: 1039, backgroundColor: '#ffffff' })
    // slot fills the whole canvas, contain (never cropped)
    expect(wide.imageSlot).toEqual({
      bounds: { x: 0, y: 0, width: 1039, height: 693 },
      fit: 'contain',
    })
    expect(wide.nameField).toBeNull()
    expect(wide.textFields).toEqual([])
  })

  it('§12 §13 OFF: canvas is fixed 744×1039, slot fills it, contain', async () => {
    const base = createCreatorSession()
    const result = await createSessionImageCards(base, [pngFile('a.png', 1200, 400)], {
      fitToAspectRatio: false,
    })
    const layout = cardsOf(result.session)[0].customLayout!
    expect(layout.canvas).toEqual({ width: 744, height: 1039, backgroundColor: '#ffffff' })
    expect(layout.imageSlot).toEqual({
      bounds: { x: 0, y: 0, width: 744, height: 1039 },
      fit: 'contain',
    })
  })

  it('§18 §19 §22 partial success keeps drop order; a bad file fails alone', async () => {
    const base = createCreatorSession()
    const result = await createSessionImageCards(
      base,
      [pngFile('A.png', 400, 400), brokenPng('B.png'), pngFile('C.png', 400, 400)],
      { fitToAspectRatio: true },
    )
    expect(result).toMatchObject({ added: 2, failed: 1 })
    expect(cardsOf(result.session).map((c) => c.name)).toEqual(['A', 'C'])
  })

  it('§20 §21 no orphan Asset — the Asset store holds exactly the created Cards', async () => {
    const base = createCreatorSession()
    const result = await createSessionImageCards(
      base,
      [pngFile('ok1.png', 300, 300), brokenPng('bad.png'), pngFile('ok2.png', 300, 300)],
      { fitToAspectRatio: true },
    )
    expect(result.added).toBe(2)
    // 2 registered Project Assets, 2 stored binaries, 2 Cards — nothing stranded
    expect(Object.keys(result.session.project.assets)).toHaveLength(2)
    expect(result.session.assets.size).toBe(2)
    expect(result.session.project.cardOrder).toHaveLength(2)
    for (const id of result.session.project.cardOrder) {
      const assetId = result.session.project.cardContents[id].imageAssetId!
      expect(result.session.assets.has(String(assetId))).toBe(true)
    }
  })

  it('§23 with no valid images nothing changes and the original session is returned', async () => {
    const base = createCreatorSession()
    const result = await createSessionImageCards(base, [brokenPng('x.png')], {
      fitToAspectRatio: true,
    })
    expect(result).toMatchObject({ added: 0, failed: 1 })
    expect(result.session).toBe(base)
  })

  it('an empty file list is a no-op', async () => {
    const base = createCreatorSession()
    const result = await createSessionImageCards(base, [], { fitToAspectRatio: true })
    expect(result).toEqual({ session: base, added: 0, failed: 0 })
  })

  it('fileNameStem strips the final extension and trims', () => {
    expect(fileNameStem('Blue-Eyes.png')).toBe('Blue-Eyes')
    expect(fileNameStem('card_001')).toBe('card_001')
    expect(fileNameStem('  spaced .jpg  ')).toBe('spaced')
    expect(fileNameStem('image.PNG')).toBe('image')
  })

  it('imageDndCardLayout is the single geometry source (matches created Cards)', async () => {
    const base = createCreatorSession()
    const result = await createSessionImageCards(base, [pngFile('m.png', 1000, 1400)], {
      fitToAspectRatio: true,
    })
    expect(cardsOf(result.session)[0].customLayout).toEqual(
      imageDndCardLayout({ width: 1000, height: 1400 }, true),
    )
  })
})
