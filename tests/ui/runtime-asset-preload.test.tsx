/** @vitest-environment jsdom */

import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  applyOperation,
  asAssetId,
  asContentId,
  asInstanceId,
  createInitialTableState,
} from '../../src/core'
import type { CgnldRuntimeAsset } from '../../src/import'
import { FormalPlaySurface, type FormalPlaySurfaceProps } from '../../src/ui/FormalPlaySurface'
import { RuntimeAssetImage } from '../../src/ui/RuntimeAssetImage'
import {
  acquireObjectUrl,
  peekObjectUrl,
  releaseObjectUrl,
  retainPreloadedAsset,
} from '../../src/ui/runtimeAssetCache'
import { createDefaultFormalDeckView } from '../../src/ui/formalDeckView'
import { createDefaultFormalSettings } from '../../src/ui/formalSettings'
import { createDefaultFormalView } from '../../src/ui/formalView'
import type { DemoSessionState } from '../../src/ui/demoSession'

/**
 * Stage 8G Hands-on Follow-up 3 — Card Back Switch Latency, then the Runtime
 * Asset Preload Lifecycle Blocking Fix (B-1). The latency fix on its own
 * (`RuntimeAssetImage` reading a synchronous cache, `preloadRuntimeAsset`
 * decoding ahead of time) eliminated visible lag, but its `preloadRuntimeAsset`
 * had no release path: every preloaded asset's Object URL was retained for
 * the rest of the page's life regardless of what happened afterward (a
 * Settings Card Back change, a Card's removal, a fresh Import/session
 * replacement). This file now covers BOTH: the original CBL latency
 * guarantees (unchanged, still enforced against the new API) and the new
 * retain/release lifecycle contract (`RL-*` below and the Object-URL
 * invariants from the Blocking Fix request's §17).
 */

function fakeAsset(id: string): CgnldRuntimeAsset {
  return Object.freeze({
    assetId: asAssetId(id),
    mimeType: 'image/png',
    width: 4,
    height: 4,
    bytes: new Uint8Array([1, 2, 3, id.length]),
  })
}

function mockObjectUrls(): {
  readonly createObjectURL: ReturnType<typeof vi.fn>
  readonly revokeObjectURL: ReturnType<typeof vi.fn>
} {
  let nextUrl = 0
  const createObjectURL = vi.fn(() => `blob:rl-${(nextUrl += 1)}`)
  const revokeObjectURL = vi.fn()
  vi.stubGlobal('URL', { createObjectURL, revokeObjectURL })
  return { createObjectURL, revokeObjectURL }
}

/** A minimal `Image`/`decode()` stub — jsdom has no real image decode pipeline. */
function mockImageDecode(): { readonly decode: ReturnType<typeof vi.fn> } {
  const decode = vi.fn(() => Promise.resolve())
  class FakeImage {
    src = ''
    decode(): Promise<void> {
      return decode()
    }
  }
  vi.stubGlobal('Image', FakeImage)
  return { decode }
}

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('Card Back Switch Latency — synchronous availability (no blank-frame gate)', () => {
  it('CBL-1 — a small/already-cached asset renders its <img> immediately, no waitFor needed', () => {
    mockObjectUrls()
    const asset = fakeAsset('small')
    render(<RuntimeAssetImage asset={asset} alt="Small" fallback={<strong>Small</strong>} />)
    expect(screen.getByRole('img', { name: 'Small' })).toBeTruthy()
  })

  it('CBL-2 — switching to a NEW (never-before-seen) asset never shows a blank/fallback frame in between', () => {
    mockObjectUrls()
    const front = fakeAsset('front')
    const back = fakeAsset('back')
    const view = render(<RuntimeAssetImage asset={front} alt="Front" fallback={null} />)
    expect(screen.getByRole('img', { name: 'Front' })).toBeTruthy()
    view.rerender(<RuntimeAssetImage asset={back} alt="Back" fallback={null} />)
    expect(screen.getByRole('img', { name: 'Back' })).toBeTruthy()
  })

  it('CBL-3 — front -> back is a plain prop-driven src swap, not a remount', () => {
    mockObjectUrls()
    const front = fakeAsset('front')
    const back = fakeAsset('back')
    const view = render(<RuntimeAssetImage asset={front} alt="Card" fallback={null} />)
    const imgBefore = screen.getByRole('img', { name: 'Card' })
    view.rerender(<RuntimeAssetImage asset={back} alt="Card" fallback={null} />)
    const imgAfter = screen.getByRole('img', { name: 'Card' })
    expect(imgAfter).toBe(imgBefore)
  })

  it('CBL-4 — back -> front (the reverse direction) is equally immediate and stable', () => {
    mockObjectUrls()
    const front = fakeAsset('front')
    const back = fakeAsset('back')
    const view = render(<RuntimeAssetImage asset={back} alt="Card" fallback={null} />)
    const imgBefore = screen.getByRole('img', { name: 'Card' })
    view.rerender(<RuntimeAssetImage asset={front} alt="Card" fallback={null} />)
    expect(screen.getByRole('img', { name: 'Card' })).toBe(imgBefore)
  })

  it('CBL-8 — repeated flips back and forth never degrade, PROVIDED both faces were preloaded first (models real FormalPlaySurface usage)', () => {
    const urls = mockObjectUrls()
    mockImageDecode()
    const front = fakeAsset('front')
    const back = fakeAsset('back')
    const frontHandle = retainPreloadedAsset(front)
    const backHandle = retainPreloadedAsset(back)
    urls.createObjectURL.mockClear()

    const view = render(<RuntimeAssetImage asset={front} alt="Card" fallback={null} />)
    for (let i = 0; i < 6; i += 1) {
      view.rerender(<RuntimeAssetImage asset={i % 2 === 0 ? back : front} alt="Card" fallback={null} />)
      expect(screen.getByRole('img', { name: 'Card' })).toBeTruthy()
    }
    expect(urls.createObjectURL).not.toHaveBeenCalled()
    expect(urls.revokeObjectURL).not.toHaveBeenCalled()

    // Cleanup — even after the display unmounts, the standing preload
    // handles keep both faces alive (they model "still on the board").
    view.unmount()
    expect(urls.revokeObjectURL).not.toHaveBeenCalled()
    frontHandle?.release()
    backHandle?.release()
    expect(urls.revokeObjectURL).toHaveBeenCalledTimes(2)
  })

  it('without preloading, a single alternating instance DOES still churn Object URLs (documents why the preload above is load-bearing)', () => {
    const urls = mockObjectUrls()
    const front = fakeAsset('unpreloaded-front')
    const back = fakeAsset('unpreloaded-back')
    const view = render(<RuntimeAssetImage asset={front} alt="Card" fallback={null} />)
    view.rerender(<RuntimeAssetImage asset={back} alt="Card" fallback={null} />)
    view.rerender(<RuntimeAssetImage asset={front} alt="Card" fallback={null} />)
    expect(urls.createObjectURL.mock.calls.length).toBeGreaterThan(2)
  })
})

describe('Card Back Switch Latency — preload/decode-ahead', () => {
  it('retainPreloadedAsset creates the Object URL and starts a decode, without inserting anything into the DOM', () => {
    const urls = mockObjectUrls()
    const { decode } = mockImageDecode()
    const asset = fakeAsset('preload-only')
    retainPreloadedAsset(asset)
    expect(urls.createObjectURL).toHaveBeenCalledOnce()
    expect(decode).toHaveBeenCalledOnce()
    expect(document.querySelector('img')).toBeNull()
  })

  it('CBL-5 — retaining the SAME asset from multiple owners never decodes twice (dedup by asset identity)', () => {
    const urls = mockObjectUrls()
    const { decode } = mockImageDecode()
    const sharedBack = fakeAsset('shared-back')
    const handleA = retainPreloadedAsset(sharedBack)
    const handleB = retainPreloadedAsset(sharedBack)
    const handleC = retainPreloadedAsset(sharedBack)
    expect(urls.createObjectURL).toHaveBeenCalledOnce()
    expect(decode).toHaveBeenCalledOnce()
    handleA?.release()
    handleB?.release()
    handleC?.release()
  })

  it('a preloaded asset is already available (no new Object URL) once RuntimeAssetImage actually displays it', () => {
    const urls = mockObjectUrls()
    mockImageDecode()
    const asset = fakeAsset('preloaded-then-shown')
    retainPreloadedAsset(asset)
    expect(urls.createObjectURL).toHaveBeenCalledOnce()
    render(<RuntimeAssetImage asset={asset} alt="Shown" fallback={null} />)
    expect(screen.getByRole('img', { name: 'Shown' })).toBeTruthy()
    expect(urls.createObjectURL).toHaveBeenCalledOnce()
  })

  it('keeps the preloading element itself for as long as any owner is left, and drops it with the last one', () => {
    mockObjectUrls()
    const created: { src: string }[] = []
    vi.stubGlobal(
      'Image',
      class {
        src = ''
        constructor() {
          created.push(this)
        }
        decode(): Promise<void> {
          return Promise.resolve()
        }
      },
    )
    const asset = fakeAsset('kept-element')
    const preloadA = retainPreloadedAsset(asset)
    const preloadB = retainPreloadedAsset(asset)
    const entry = peekObjectUrl(asset)
    expect(created).toHaveLength(1)
    expect(created[0].src).toBe(entry?.source)
    expect(entry?.preloadImage).toBe(created[0])

    // Still the same element while another preload, then only a display, is left.
    preloadA?.release()
    expect(entry?.preloadImage).toBe(created[0])
    const view = render(<RuntimeAssetImage asset={asset} alt="Kept" fallback={null} />)
    preloadB?.release()
    expect(peekObjectUrl(asset)).toBe(entry)
    expect(entry?.preloadImage).toBe(created[0])

    // The last owner is gone: neither the cache nor the old entry refers to it.
    view.unmount()
    expect(peekObjectUrl(asset)).toBeUndefined()
    expect(entry?.preloadImage).toBeUndefined()

    // Needed again: a new element for the new URL, never the stale one.
    const again = retainPreloadedAsset(asset)
    expect(created).toHaveLength(2)
    expect(created[1].src).toBe(peekObjectUrl(asset)?.source)
    expect(peekObjectUrl(asset)?.preloadImage).toBe(created[1])
    again?.release()
  })

  it('retainPreloadedAsset is a safe no-op when the asset is undefined', () => {
    mockObjectUrls()
    mockImageDecode()
    expect(() => retainPreloadedAsset(undefined)).not.toThrow()
  })
})

describe('Runtime Asset Preload Lifecycle Blocking Fix (B-1) — Object URL invariants (§17)', () => {
  it('Invariant A — references > 0 keeps the URL alive', () => {
    const urls = mockObjectUrls()
    const asset = fakeAsset('inv-a')
    const preload = retainPreloadedAsset(asset)
    const view = render(<RuntimeAssetImage asset={asset} alt="A" fallback={null} />)
    view.unmount() // display reference released, but preload's own reference remains
    expect(urls.revokeObjectURL).not.toHaveBeenCalled()
    preload?.release()
    expect(urls.revokeObjectURL).toHaveBeenCalledOnce()
  })

  it('Invariant B — references == 0 revokes exactly once, and a repeated release() is a no-op', () => {
    const urls = mockObjectUrls()
    const asset = fakeAsset('inv-b')
    const handle = retainPreloadedAsset(asset)
    handle?.release()
    expect(urls.revokeObjectURL).toHaveBeenCalledOnce()
    handle?.release() // idempotent — must not double-decrement or revoke again
    expect(urls.revokeObjectURL).toHaveBeenCalledOnce()
  })

  it('Invariant C — repeated acquire/release while some reference remains keeps the URL stable', () => {
    const urls = mockObjectUrls()
    const asset = fakeAsset('inv-c')
    const preload = retainPreloadedAsset(asset)
    const first = render(<RuntimeAssetImage asset={asset} alt="C" fallback={null} />)
    const source1 = screen.getByRole('img', { name: 'C' }).getAttribute('src')
    first.unmount()
    const second = render(<RuntimeAssetImage asset={asset} alt="C" fallback={null} />)
    const source2 = screen.getByRole('img', { name: 'C' }).getAttribute('src')
    expect(source2).toBe(source1)
    expect(urls.createObjectURL).toHaveBeenCalledOnce()
    second.unmount()
    preload?.release()
  })

  it('Invariant D — reacquiring after a FULL release generates a genuinely new URL', () => {
    const urls = mockObjectUrls()
    const asset = fakeAsset('inv-d')
    const handle1 = retainPreloadedAsset(asset)
    const firstSource = peekObjectUrl(asset)?.source
    handle1?.release()
    expect(urls.revokeObjectURL).toHaveBeenCalledWith(firstSource)

    const handle2 = retainPreloadedAsset(asset)
    const secondSource = peekObjectUrl(asset)?.source
    expect(secondSource).not.toBe(firstSource)
    expect(urls.createObjectURL).toHaveBeenCalledTimes(2)
    handle2?.release()
  })

  it('Invariant E — a fully-released asset is not reused as a stale cache entry', () => {
    mockObjectUrls()
    const asset = fakeAsset('inv-e')
    const handle = retainPreloadedAsset(asset)
    handle?.release()
    expect(peekObjectUrl(asset)).toBeUndefined()
  })

  it('peekObjectUrl never creates an entry or increments references (pure read)', () => {
    const urls = mockObjectUrls()
    const asset = fakeAsset('inv-peek')
    expect(peekObjectUrl(asset)).toBeUndefined()
    expect(urls.createObjectURL).not.toHaveBeenCalled()
    // An aborted/never-committed render calling only `peekObjectUrl` (as
    // RuntimeAssetImage's render body now does) can never leak a URL nothing
    // owns — verified structurally: peek alone never calls createObjectURL.
  })

  it('acquireObjectUrl/releaseObjectUrl compose across independent owners without cross-releasing each other', () => {
    const urls = mockObjectUrls()
    const asset = fakeAsset('inv-compose')
    const ownerA = acquireObjectUrl(asset)
    const ownerB = acquireObjectUrl(asset)
    expect(urls.createObjectURL).toHaveBeenCalledOnce()
    expect(ownerA).toBe(ownerB)
    if (ownerA) releaseObjectUrl(asset, ownerA)
    expect(urls.revokeObjectURL).not.toHaveBeenCalled() // B still holds a reference
    if (ownerB) releaseObjectUrl(asset, ownerB)
    expect(urls.revokeObjectURL).toHaveBeenCalledOnce()
  })
})

describe('Runtime Asset Preload Lifecycle Blocking Fix (B-1) — FormalPlaySurface wiring', () => {
  function baseProps(
    session: DemoSessionState,
    overrides: Partial<FormalPlaySurfaceProps> = {},
  ): FormalPlaySurfaceProps {
    return {
      session,
      run: () => {
        // intentionally empty — these tests drive state via `rerender`, not gestures.
      },
      deckLoaded: true,
      deckView: createDefaultFormalDeckView(),
      onDeckViewChange: () => {},
      boardCardSlots: {},
      onBoardCardSlotsChange: () => {},
      drawSpawnStack: [],
      onDrawSpawnStackChange: () => {},
      onDeckBrowserOpenChange: () => {},
      settings: createDefaultFormalSettings(),
      onSettingsChange: () => {},
      onSettingsOpenChange: () => {},
      view: createDefaultFormalView(),
      onViewChange: () => {},
      onOpenCreator: () => {},
      importPending: false,
      importFeedback: null,
      importFileName: null,
      importConfirm: null,
      onImportFile: () => {},
      onImportContinue: () => {},
      onImportCancel: () => {},
      ...overrides,
    }
  }

  function registry(...assets: readonly CgnldRuntimeAsset[]): Record<string, CgnldRuntimeAsset> {
    const value = Object.create(null) as Record<string, CgnldRuntimeAsset>
    for (const asset of assets) Object.defineProperty(value, asset.assetId, { value: asset, enumerable: true })
    return value
  }

  /** Builds a session with N board Cards, each optionally carrying its own front image asset. */
  function sessionWithCards(
    cards: ReadonlyArray<{ readonly instanceId: string; readonly imageAssetId?: string }>,
    assets: readonly CgnldRuntimeAsset[],
  ): DemoSessionState {
    const initialOrder = cards.map((card) => asInstanceId(card.instanceId))
    const result = applyOperation(createInitialTableState(), {
      type: 'registerDeck',
      cardContents: cards.map((card) => ({
        contentId: asContentId(`content-${card.instanceId}`),
        name: card.instanceId,
        imageAssetId: card.imageAssetId ? asAssetId(card.imageAssetId) : undefined,
        notes: [],
      })),
      cardInstances: cards.map((card) => ({
        instanceId: asInstanceId(card.instanceId),
        contentId: asContentId(`content-${card.instanceId}`),
      })),
      initialOrder,
      deckPosition: { x: 0, y: 0 },
      cardSize: { width: 100, height: 140 },
    })
    if (!result.ok) throw new Error(result.error.code)

    let table = result.state
    for (const [index, card] of cards.entries()) {
      const drawn = applyOperation(table, {
        type: 'drawTopCard',
        boardPosition: { x: 50 + index * 60, y: 50 },
      })
      if (!drawn.ok) throw new Error(drawn.error.code)
      table = drawn.state
      void card
    }

    return { table, status: { kind: 'idle', message: '' }, runtimeAssets: Object.freeze(registry(...assets)) }
  }

  it('RL-1 — Settings Card Back A -> B releases A once nothing shows it, and revokes it; B stays alive', () => {
    const urls = mockObjectUrls()
    mockImageDecode()
    const backA = fakeAsset('back-a')
    const backB = fakeAsset('back-b')
    const session = sessionWithCards([{ instanceId: 'card-01' }], [])

    const view = render(
      <FormalPlaySurface
        {...baseProps(session, { settings: { ...createDefaultFormalSettings(), cardBackImage: backA } })}
      />,
    )
    const aSource = peekObjectUrl(backA)?.source
    expect(aSource).toBeTruthy()
    expect(urls.revokeObjectURL).not.toHaveBeenCalled()

    view.rerender(
      <FormalPlaySurface
        {...baseProps(session, { settings: { ...createDefaultFormalSettings(), cardBackImage: backB } })}
      />,
    )
    expect(urls.revokeObjectURL).toHaveBeenCalledWith(aSource)
    expect(peekObjectUrl(backB)).toBeTruthy()
    expect(urls.revokeObjectURL).not.toHaveBeenCalledWith(peekObjectUrl(backB)?.source)
  })

  it('RL-6 — Settings Card Back A -> B -> C -> D revokes each superseded asset; only the last stays alive, with no accumulation', () => {
    const urls = mockObjectUrls()
    mockImageDecode()
    const [a, b, c, d] = ['a', 'b', 'c', 'd'].map((id) => fakeAsset(`chain-${id}`))
    const session = sessionWithCards([{ instanceId: 'card-01' }], [])
    const settingsWith = (image: CgnldRuntimeAsset) => ({ ...createDefaultFormalSettings(), cardBackImage: image })

    const view = render(<FormalPlaySurface {...baseProps(session, { settings: settingsWith(a) })} />)
    const sourceA = peekObjectUrl(a)?.source
    view.rerender(<FormalPlaySurface {...baseProps(session, { settings: settingsWith(b) })} />)
    const sourceB = peekObjectUrl(b)?.source
    expect(urls.revokeObjectURL).toHaveBeenCalledWith(sourceA)
    view.rerender(<FormalPlaySurface {...baseProps(session, { settings: settingsWith(c) })} />)
    const sourceC = peekObjectUrl(c)?.source
    expect(urls.revokeObjectURL).toHaveBeenCalledWith(sourceB)
    view.rerender(<FormalPlaySurface {...baseProps(session, { settings: settingsWith(d) })} />)
    expect(urls.revokeObjectURL).toHaveBeenCalledWith(sourceC)

    expect(urls.revokeObjectURL).toHaveBeenCalledTimes(3) // a, b, c — never d
    expect(peekObjectUrl(d)).toBeTruthy()
  })

  it('RL-2 — removing a Card releases its (unshared) front asset once nothing else needs it', () => {
    const urls = mockObjectUrls()
    mockImageDecode()
    const frontX = fakeAsset('front-x')
    const session = sessionWithCards([{ instanceId: 'card-01', imageAssetId: 'front-x' }], [frontX])
    const cardId = Object.keys(session.table.boardCards)[0]

    const view = render(<FormalPlaySurface {...baseProps(session)} />)
    const source = peekObjectUrl(frontX)?.source
    expect(source).toBeTruthy()
    expect(urls.revokeObjectURL).not.toHaveBeenCalled()

    const removed = applyOperation(session.table, { type: 'removeBoardCard', instanceId: session.table.boardCards[cardId].instanceId })
    if (!removed.ok) throw new Error(removed.error.code)
    const sessionAfterRemoval = { ...session, table: removed.state }

    view.rerender(<FormalPlaySurface {...baseProps(sessionAfterRemoval)} />)
    expect(urls.revokeObjectURL).toHaveBeenCalledWith(source)
  })

  it('RL-3 — a shared asset survives one Card being removed, and revokes only once the LAST consumer is gone', () => {
    const urls = mockObjectUrls()
    mockImageDecode()
    const shared = fakeAsset('shared-x')
    const session = sessionWithCards(
      [
        { instanceId: 'card-01', imageAssetId: 'shared-x' },
        { instanceId: 'card-02', imageAssetId: 'shared-x' },
      ],
      [shared],
    )
    const [firstId, secondId] = Object.keys(session.table.boardCards)

    const view = render(<FormalPlaySurface {...baseProps(session)} />)
    const source = peekObjectUrl(shared)?.source
    expect(urls.createObjectURL).toHaveBeenCalledOnce() // one shared asset, one URL, regardless of 2 Cards

    const afterFirstRemoval = applyOperation(session.table, {
      type: 'removeBoardCard',
      instanceId: session.table.boardCards[firstId].instanceId,
    })
    if (!afterFirstRemoval.ok) throw new Error(afterFirstRemoval.error.code)
    const sessionAfterFirst = { ...session, table: afterFirstRemoval.state }
    view.rerender(<FormalPlaySurface {...baseProps(sessionAfterFirst)} />)
    expect(urls.revokeObjectURL).not.toHaveBeenCalled() // card-02 still needs it

    const afterSecondRemoval = applyOperation(sessionAfterFirst.table, {
      type: 'removeBoardCard',
      instanceId: sessionAfterFirst.table.boardCards[secondId].instanceId,
    })
    if (!afterSecondRemoval.ok) throw new Error(afterSecondRemoval.error.code)
    const sessionAfterBoth = { ...sessionAfterFirst, table: afterSecondRemoval.state }
    view.rerender(<FormalPlaySurface {...baseProps(sessionAfterBoth)} />)
    expect(urls.revokeObjectURL).toHaveBeenCalledWith(source)
    expect(urls.revokeObjectURL).toHaveBeenCalledTimes(1)
  })

  it('RL-4 — a fresh session/import replacement releases every old asset and leaves new ones valid', () => {
    const urls = mockObjectUrls()
    mockImageDecode()
    const oldFront = fakeAsset('old-front')
    const newFront = fakeAsset('new-front')
    const oldSession = sessionWithCards([{ instanceId: 'card-01', imageAssetId: 'old-front' }], [oldFront])
    const newSession = sessionWithCards([{ instanceId: 'card-01', imageAssetId: 'new-front' }], [newFront])

    const view = render(<FormalPlaySurface {...baseProps(oldSession)} />)
    const oldSource = peekObjectUrl(oldFront)?.source
    expect(oldSource).toBeTruthy()

    // A same-instanceId replacement models an in-place session swap (Import
    // over the current session) — the preload effect's dependency array
    // changes because `runtimeAssets`/`cardContents` are fresh objects.
    view.rerender(<FormalPlaySurface {...baseProps(newSession)} />)
    expect(urls.revokeObjectURL).toHaveBeenCalledWith(oldSource)
    expect(peekObjectUrl(newFront)).toBeTruthy()

    // The unmount backstop — releases whatever is still retained (e.g. a
    // session replacement that unmounts `FormalPlaySurface` itself, rather
    // than swapping its `session` prop in place).
    const newSource = peekObjectUrl(newFront)?.source
    view.unmount()
    expect(urls.revokeObjectURL).toHaveBeenCalledWith(newSource)
  })

  it('RL-5 — repeated Face Flips on a Card whose front+back are both already on-board never churn Object URLs', () => {
    const urls = mockObjectUrls()
    mockImageDecode()
    const front = fakeAsset('flip-front')
    const back = fakeAsset('flip-back')
    const session = sessionWithCards([{ instanceId: 'card-01', imageAssetId: 'flip-front' }], [front])
    const settings = { ...createDefaultFormalSettings(), cardBackImage: back }

    const view = render(<FormalPlaySurface {...baseProps(session, { settings })} />)
    expect(urls.createObjectURL).toHaveBeenCalledTimes(2) // front + back, both preloaded up front
    urls.createObjectURL.mockClear()

    const instanceId = session.table.boardCards[Object.keys(session.table.boardCards)[0]].instanceId
    let table = session.table
    for (let i = 0; i < 10; i += 1) {
      const face = i % 2 === 0 ? 'front' : 'back'
      const flipped = applyOperation(table, { type: 'setBoardCardFace', instanceId, face })
      if (!flipped.ok) throw new Error(flipped.error.code)
      table = flipped.state
      view.rerender(<FormalPlaySurface {...baseProps({ ...session, table }, { settings })} />)
    }

    expect(urls.createObjectURL).not.toHaveBeenCalled()
    expect(urls.revokeObjectURL).not.toHaveBeenCalled()

    view.unmount()
    expect(urls.revokeObjectURL).toHaveBeenCalledTimes(2) // final cleanup — front + back
  })
})
