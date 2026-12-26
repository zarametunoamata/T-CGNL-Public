import { describe, expect, it } from 'vitest'
import { buildPlayableDeck, resolvePlayableCardNames } from '../../src/creator-playable'
import { createCreatorAssetStore } from '../../src/ui/creator/assetStore'
import { applySuccess, fakeRuntime, newProject, withCard } from './testHelpers'

/**
 * Stage 9C-1 — a blank Creator Card name gets a `(n)` placeholder for the
 * Playable / `.cgnld` boundary only. The Creator session is never touched.
 */

const P = 'c9c10000-0000-4000-8000-000000000001'
const A = 'c9c10000-0000-4000-8000-000000000002'
const B = 'c9c10000-0000-4000-8000-000000000003'
const C = 'c9c10000-0000-4000-8000-000000000004'

describe('resolvePlayableCardNames — placeholder scheme', () => {
  it('§1 a blank name becomes "(1)"', () => {
    const map = resolvePlayableCardNames([{ cardContentId: A, name: '' }])
    expect(map.get(A)).toBe('(1)')
  })

  it('§2 whitespace-only names (space, tab, newline) are blank -> "(1)", "(2)", "(3)"', () => {
    const map = resolvePlayableCardNames([
      { cardContentId: A, name: '   ' },
      { cardContentId: B, name: '\t' },
      { cardContentId: C, name: '\n' },
    ])
    expect([map.get(A), map.get(B), map.get(C)]).toEqual(['(1)', '(2)', '(3)'])
  })

  it('§3 a real name of "(1)" reserves 1, so a blank Card gets "(2)"', () => {
    const map = resolvePlayableCardNames([
      { cardContentId: A, name: '(1)' },
      { cardContentId: B, name: '' },
    ])
    expect(map.get(A)).toBe('(1)') // real name passes through unchanged
    expect(map.get(B)).toBe('(2)')
  })

  it('§4 real names "(1)" and "(3)" leave "(2)" as the smallest free slot', () => {
    const map = resolvePlayableCardNames([
      { cardContentId: A, name: '(1)' },
      { cardContentId: B, name: '(3)' },
      { cardContentId: C, name: '' },
    ])
    expect(map.get(C)).toBe('(2)')
  })

  it('§5 several blank Cards get "(1)", "(2)", ... in the given order', () => {
    const map = resolvePlayableCardNames([
      { cardContentId: A, name: '勇者' },
      { cardContentId: B, name: '' },
      { cardContentId: C, name: '' },
    ])
    expect(map.get(A)).toBe('勇者')
    expect(map.get(B)).toBe('(1)')
    expect(map.get(C)).toBe('(2)')
  })

  it('§9 is deterministic — the same ordered input always yields the same result', () => {
    const input = [
      { cardContentId: A, name: '(2)' },
      { cardContentId: B, name: '' },
      { cardContentId: C, name: '  ' },
    ]
    const first = resolvePlayableCardNames(input)
    const second = resolvePlayableCardNames(input)
    expect([...first]).toEqual([...second])
    expect(first.get(B)).toBe('(1)')
    expect(first.get(C)).toBe('(3)') // 2 is reserved by A's real name
  })

  it('a non-blank name is passed through byte-for-byte (surrounding whitespace kept)', () => {
    const map = resolvePlayableCardNames([{ cardContentId: A, name: '  勇者  ' }])
    expect(map.get(A)).toBe('  勇者  ')
  })

  it('does not mutate its input', () => {
    const input = [{ cardContentId: A, name: '' }] as const
    resolvePlayableCardNames(input)
    expect(input[0].name).toBe('')
  })
})

describe('buildPlayableDeck — blank Card name integration', () => {
  async function build(project: Parameters<typeof buildPlayableDeck>[0]) {
    return buildPlayableDeck(project, createCreatorAssetStore(), fakeRuntime())
  }

  it('§1 a count>0 blank-name Card builds and its Playable name is "(1)"', async () => {
    let project = newProject(P)
    project = applySuccess(project, { type: 'addCardContent' }, A)
    // default name is '' — leave it blank
    project = applySuccess(project, { type: 'setDeckEntryCount', cardContentId: A as never, count: 1 })

    const result = await build(project)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.deck.cards[0]?.name).toBe('(1)')
    // (build -> real serializePlayableDeck end-to-end is covered in
    // tests/creator-cgnld/stage55-integration.test.ts)
  })

  it('§3 a real "(1)" Card plus a blank Card -> blank becomes "(2)"', async () => {
    let project = newProject(P)
    project = applySuccess(project, { type: 'addCardContent' }, A)
    project = applySuccess(project, { type: 'addCardContent' }, B)
    project = withCard(project, A, { name: '(1)' })
    // B stays blank
    project = applySuccess(project, { type: 'setDeckEntryCount', cardContentId: A as never, count: 1 })
    project = applySuccess(project, { type: 'setDeckEntryCount', cardContentId: B as never, count: 1 })

    const result = await build(project)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    const byId = new Map(result.deck.cards.map((c) => [c.cardContentId, c.name]))
    expect(byId.get(A)).toBe('(1)')
    expect(byId.get(B)).toBe('(2)')
  })

  it('§6 a count=0 blank Card is not in the Playable deck and needs no placeholder', async () => {
    let project = newProject(P)
    project = applySuccess(project, { type: 'addCardContent' }, A)
    project = applySuccess(project, { type: 'addCardContent' }, B) // stays count 0, blank
    project = withCard(project, A, { name: 'Kept' })
    project = applySuccess(project, { type: 'setDeckEntryCount', cardContentId: A as never, count: 1 })

    const result = await build(project)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.deck.cards.map((c) => c.cardContentId)).toEqual([A])
    expect(result.deck.cards.every((c) => c.name.trim().length > 0)).toBe(true)
  })

  it('§7 §8 the Creator project / Card name / revision are untouched by the build', async () => {
    let project = newProject(P)
    project = applySuccess(project, { type: 'addCardContent' }, A)
    project = applySuccess(project, { type: 'setDeckEntryCount', cardContentId: A as never, count: 2 })
    const revisionBefore = project.revision
    const snapshotBefore = JSON.stringify(project)

    await build(project)
    await build(project) // twice, to be sure

    expect(project.cardContents[A].name).toBe('')
    expect(project.revision).toBe(revisionBefore)
    expect(JSON.stringify(project)).toBe(snapshotBefore) // nothing in the project moved
  })

  it('§9 repeat build of the same project/order yields the same placeholders', async () => {
    let project = newProject(P)
    project = applySuccess(project, { type: 'addCardContent' }, A)
    project = applySuccess(project, { type: 'addCardContent' }, B)
    project = applySuccess(project, { type: 'setDeckEntryCount', cardContentId: A as never, count: 1 })
    project = applySuccess(project, { type: 'setDeckEntryCount', cardContentId: B as never, count: 1 })

    const first = await build(project)
    const second = await build(project)
    expect(first.ok && second.ok).toBe(true)
    if (!first.ok || !second.ok) return
    expect(first.deck.cards.map((c) => c.name)).toEqual(second.deck.cards.map((c) => c.name))
  })
})
