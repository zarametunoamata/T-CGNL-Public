import { describe, expect, it, vi } from 'vitest'
import {
  buildPlayableDeck,
  PLAYABLE_RENDER_CONCURRENCY,
  type PlayableCardRuntime,
} from '../../src/creator-playable'
import { createCreatorAssetStore } from '../../src/ui/creator/assetStore'
import { applySuccess, fakeRuntime, newProject, validPng, withCard } from './testHelpers'

/**
 * Stage 9C-1A — unique Cards render with bounded parallelism, but the deck is
 * still assembled strictly in canonical card order: Promise-completion order
 * never decides output order, the first ordered error, or the id collision.
 *
 * `buildPlayableDeck` claims card indices in order and calls `renderCard`
 * synchronously per claim (before its first await), so the Nth `renderCard`
 * call corresponds to the Nth unique Card for at least the first
 * `PLAYABLE_RENDER_CONCURRENCY` cards — which is enough to key these tests by
 * call index.
 */

const PROJECT = 'd9c1a000-0000-4000-8000-000000000001'
const id = (n: number) => `d9c1a000-0000-4000-8000-0000000000${(n + 16).toString(16)}`
const okBlob = () =>
  new Blob([validPng().slice().buffer as ArrayBuffer], { type: 'image/png' })

/** A project with `count` unique count-1 Cards named c0..c{n-1}, in order. */
function deckOf(count: number, opts: { blankAt?: number } = {}) {
  let project = newProject(PROJECT)
  for (let i = 0; i < count; i += 1) {
    project = applySuccess(project, { type: 'addCardContent' }, id(i))
    if (opts.blankAt !== i) project = withCard(project, id(i), { name: `c${i}` })
    project = applySuccess(project, {
      type: 'setDeckEntryCount',
      cardContentId: id(i) as never,
      count: 1,
    })
  }
  return project
}

/** A render runtime whose calls the test resolves by index, while observing concurrency. */
function controlledRuntime() {
  const gates: Array<() => void> = []
  let callCount = 0
  let inFlight = 0
  let maxInFlight = 0
  let auto = false
  const base = fakeRuntime()
  const renderCard: PlayableCardRuntime['renderCard'] = vi.fn(() => {
    callCount += 1
    inFlight += 1
    maxInFlight = Math.max(maxInFlight, inFlight)
    return new Promise<{ ok: true; blob: Blob }>((res) => {
      const done = (): void => {
        inFlight -= 1
        res({ ok: true, blob: okBlob() })
      }
      if (auto) done()
      else gates.push(done)
    })
  })
  const runtime: PlayableCardRuntime = { ...base, renderCard }
  return {
    runtime,
    calls: () => callCount,
    resolve: (i: number) => gates[i]?.(),
    /** Resolve everything now and auto-resolve any later renders (drains the build). */
    openAll: () => {
      auto = true
      gates.splice(0).forEach((g) => g())
    },
    maxInFlight: () => maxInFlight,
  }
}

describe('buildPlayableDeck — bounded parallel render', () => {
  it('§1 renders more than one Card at a time', async () => {
    const c = controlledRuntime()
    const build = buildPlayableDeck(deckOf(3), createCreatorAssetStore(), c.runtime)
    await vi.waitFor(() => expect(c.maxInFlight()).toBeGreaterThan(1))
    c.openAll()
    expect((await build).ok).toBe(true)
  })

  it('§2 never exceeds the concurrency cap', async () => {
    const c = controlledRuntime()
    const build = buildPlayableDeck(
      deckOf(PLAYABLE_RENDER_CONCURRENCY + 3),
      createCreatorAssetStore(),
      c.runtime,
    )
    await vi.waitFor(() => expect(c.calls()).toBe(PLAYABLE_RENDER_CONCURRENCY))
    expect(c.maxInFlight()).toBe(PLAYABLE_RENDER_CONCURRENCY)
    // finishing two lets exactly two more start — never more than the cap
    c.resolve(0)
    c.resolve(1)
    await vi.waitFor(() => expect(c.calls()).toBe(PLAYABLE_RENDER_CONCURRENCY + 2))
    expect(c.maxInFlight()).toBe(PLAYABLE_RENDER_CONCURRENCY)
    c.openAll()
    await build
    expect(c.maxInFlight()).toBe(PLAYABLE_RENDER_CONCURRENCY)
  })

  it('§3 §4 output order follows canonical card order even when renders finish in reverse', async () => {
    const c = controlledRuntime()
    const build = buildPlayableDeck(deckOf(4), createCreatorAssetStore(), c.runtime)
    await vi.waitFor(() => expect(c.calls()).toBe(4))
    c.resolve(3)
    c.resolve(2)
    c.resolve(1)
    c.resolve(0)
    const result = await build
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.deck.cards.map((card) => card.name)).toEqual(['c0', 'c1', 'c2', 'c3'])
    expect(result.deck.cards.map((card) => card.cardContentId)).toEqual([id(0), id(1), id(2), id(3)])
  })

  it('§4 the first Card gets the first-minted Asset id regardless of completion order', async () => {
    const c = controlledRuntime()
    let n = 0
    const rt: PlayableCardRuntime = { ...c.runtime, createAssetId: vi.fn(() => `asset-${n++}`) }
    const build = buildPlayableDeck(deckOf(3), createCreatorAssetStore(), rt)
    await vi.waitFor(() => expect(c.calls()).toBe(3))
    c.resolve(2)
    c.resolve(1)
    c.resolve(0) // reverse completion
    const result = await build
    expect(result.ok).toBe(true)
    if (!result.ok) return
    const byName = new Map(result.deck.cards.map((card) => [card.name, card.imageAssetId]))
    expect(byName.get('c0')).toBe('asset-0')
    expect(byName.get('c1')).toBe('asset-1')
    expect(byName.get('c2')).toBe('asset-2')
  })

  it('§5 with several render failures, the error is the first one in build order', async () => {
    let n = 0
    const renderCard: PlayableCardRuntime['renderCard'] = vi.fn(async () => {
      const call = n++
      return call === 1 || call === 3
        ? { ok: false as const, error: { code: 'RENDER_FAILED' as const, message: `fail ${call}` } }
        : { ok: true as const, blob: okBlob() }
    })
    const rt: PlayableCardRuntime = { ...fakeRuntime(), renderCard }
    const result = await buildPlayableDeck(deckOf(5), createCreatorAssetStore(), rt)
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error.code).toBe('CARD_RENDER_FAILED')
    expect(result.error.cardContentId).toBe(id(1)) // c1 (call 1), not c3 (call 3)
  })

  it('§6 ASSET_ID_COLLISION is still detected and blamed on the second Card', async () => {
    const rt = fakeRuntime({ createAssetId: vi.fn(() => 'same') })
    const result = await buildPlayableDeck(deckOf(2), createCreatorAssetStore(), rt)
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error.code).toBe('ASSET_ID_COLLISION')
    expect(result.error.cardContentId).toBe(id(1))
  })

  it('§7 a blank Card name still becomes "(1)" (Stage 9C-1 fallback preserved)', async () => {
    const result = await buildPlayableDeck(
      deckOf(2, { blankAt: 1 }),
      createCreatorAssetStore(),
      fakeRuntime(),
    )
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.deck.cards.map((card) => card.name)).toEqual(['c0', '(1)'])
  })

  it('§8 repeat build of the same project is deterministic (order + names)', async () => {
    const project = deckOf(6)
    const first = await buildPlayableDeck(project, createCreatorAssetStore(), fakeRuntime())
    const second = await buildPlayableDeck(project, createCreatorAssetStore(), fakeRuntime())
    expect(first.ok && second.ok).toBe(true)
    if (!first.ok || !second.ok) return
    expect(first.deck.cards.map((card) => card.name)).toEqual(second.deck.cards.map((card) => card.name))
    expect(first.deck.cards.map((card) => card.cardContentId)).toEqual(
      second.deck.cards.map((card) => card.cardContentId),
    )
  })
})
