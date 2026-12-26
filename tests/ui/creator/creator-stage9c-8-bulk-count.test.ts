import { describe, expect, it } from 'vitest'
import {
  addSessionCardContent,
  createCreatorSession,
  createSessionCardFromTemplate,
  type CreatorSession,
} from '../../../src/ui/creator/creatorSession'
import { createSessionImageCards } from '../../../src/ui/creator/bulkImageCards'
import { pngBytes } from './imageFixtures'

/**
 * Stage 9C-8 Fix B — every Bulk Image import Card is created at deck count 0
 * (a card *candidate*, not a deck-building decision). Applies identically to
 * D&D and the "画像を一括追加" picker (one `createSessionImageCards` pipeline).
 * The ordinary "カードを追加" and template-to-Card count contracts are unchanged.
 */

function pngFile(name: string, width = 400, height = 400): File {
  const tail = [...name].map((ch) => ch.charCodeAt(0) & 0xff)
  return new File([pngBytes(width, height, tail).slice().buffer as ArrayBuffer], name, {
    type: 'image/png',
  })
}
function brokenPng(name: string): File {
  return new File([new Uint8Array([1, 2, 3, 4])], name, { type: 'image/png' })
}
function cardsOf(session: CreatorSession) {
  return session.project.cardOrder.map((id) => session.project.cardContents[id])
}
function counts(session: CreatorSession): number[] {
  return cardsOf(session).map((c) => session.project.deck.entries[c.cardContentId]?.count ?? -1)
}

describe('9C-8 Fix B — Bulk Image import Cards start at deck count 0', () => {
  it('§10 §12 a single image (drop or picker feed the same pipeline) → count 0', async () => {
    const result = await createSessionImageCards(createCreatorSession(), [pngFile('solo.png')], {
      fitToAspectRatio: true,
    })
    expect(result.added).toBe(1)
    expect(counts(result.session)).toEqual([0])
    expect(result.session.project.deck.order).toEqual([])
    expect(cardsOf(result.session)[0].imageAssetId).not.toBeNull()
  })

  it('§11 §13 many images → every Card is count 0, deck total unchanged', async () => {
    const base = createCreatorSession()
    const result = await createSessionImageCards(
      base,
      [pngFile('a.png'), pngFile('b.png'), pngFile('c.png', 600, 900)],
      { fitToAspectRatio: true },
    )
    expect(result.added).toBe(3)
    expect(counts(result.session)).toEqual([0, 0, 0])
    const total = Object.values(result.session.project.deck.entries).reduce((s, e) => s + e.count, 0)
    expect(total).toBe(0)
  })

  it('§14 partial success — only the good images become Cards, all at count 0', async () => {
    const result = await createSessionImageCards(
      createCreatorSession(),
      [pngFile('good1.png'), brokenPng('bad.png'), pngFile('good2.png')],
      { fitToAspectRatio: true },
    )
    expect(result).toMatchObject({ added: 2, failed: 1 })
    expect(cardsOf(result.session).map((c) => c.name)).toEqual(['good1', 'good2'])
    expect(counts(result.session)).toEqual([0, 0])
  })

  it('§15 a Project default Template is still ignored — customLayout + count 0', async () => {
    const base = createCreatorSession()
    expect(base.project.defaultTemplateId).not.toBeNull()
    const result = await createSessionImageCards(base, [pngFile('x.png', 900, 600)], {
      fitToAspectRatio: true,
    })
    const card = cardsOf(result.session)[0]
    expect(card.useTemplate).toBe(false)
    expect(card.templateId).toBeNull()
    expect(card.customLayout).not.toBeNull()
    expect(result.session.project.deck.entries[card.cardContentId].count).toBe(0)
  })

  it('§16 the "縦横比に合わせる" checkbox does not affect the count (0 either way)', async () => {
    for (const fitToAspectRatio of [true, false]) {
      const result = await createSessionImageCards(
        createCreatorSession(),
        [pngFile('y.png', 1200, 800)],
        { fitToAspectRatio },
      )
      expect(counts(result.session)).toEqual([0])
    }
  })

  it('§17 filename stem → name, drop order, and hash dedupe are all preserved', async () => {
    const dup = pngFile('same.png', 300, 300)
    const result = await createSessionImageCards(
      createCreatorSession(),
      [pngFile('first.png'), dup, pngFile('third.jpeg', 500, 700), dup],
      { fitToAspectRatio: true },
    )
    expect(result.added).toBe(4)
    expect(cardsOf(result.session).map((c) => c.name)).toEqual(['first', 'same', 'third', 'same'])
    expect(counts(result.session)).toEqual([0, 0, 0, 0])
    // The two identical files reuse one Asset.
    expect(Object.keys(result.session.project.assets)).toHaveLength(3)
  })

  it('§19 "カードを追加" is unchanged — a plain new Card is still deck count 0 by default', () => {
    const added = addSessionCardContent(createCreatorSession())
    expect(added.ok).toBe(true)
    if (!added.ok) return
    const card = cardsOf(added.session)[0]
    expect(added.session.project.deck.entries[card.cardContentId].count).toBe(0)
  })

  it('§20 template-to-Card creation is unchanged — count 0, uses the Template', () => {
    const base = createCreatorSession()
    const templateId = base.project.defaultTemplateId
    expect(templateId).not.toBeNull()
    const made = createSessionCardFromTemplate(base, templateId as NonNullable<typeof templateId>)
    expect(made.ok).toBe(true)
    if (!made.ok) return
    const card = cardsOf(made.session).at(-1)!
    expect(made.session.project.deck.entries[card.cardContentId].count).toBe(0)
    expect(card.useTemplate).toBe(true)
    expect(card.templateId).toBe(templateId)
  })
})
