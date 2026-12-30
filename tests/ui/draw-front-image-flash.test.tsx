/** @vitest-environment jsdom */

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useEffect, useReducer, useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  applyOperation,
  asAssetId,
  asContentId,
  asInstanceId,
  createInitialTableState,
  type CoreOperation,
  type InstanceId,
} from '../../src/core'
import type { CgnldRuntimeAsset } from '../../src/import'
import { reduceDemoSession, type DemoSessionState } from '../../src/ui/demoSession'
import { createDefaultFormalDeckView } from '../../src/ui/formalDeckView'
import { FormalPlaySurface } from '../../src/ui/FormalPlaySurface'
import { createDefaultFormalSettings, type FormalSettings } from '../../src/ui/formalSettings'
import { createDefaultFormalView } from '../../src/ui/formalView'
import { peekObjectUrl, type CachedObjectUrl } from '../../src/ui/runtimeAssetCache'

/**
 * A Card drawn face up must never show its blank surface before its image
 * (seen as a white flash on iOS Safari). jsdom paints nothing, so these tests
 * pin what the paint depends on: when the Card is visible, and which images are
 * prepared ahead.
 */

const CARD_COUNT = 6
const assets = Array.from({ length: CARD_COUNT }, (_, index): CgnldRuntimeAsset =>
  Object.freeze({
    assetId: asAssetId(`image-${index}`),
    mimeType: 'image/png',
    width: 4,
    height: 4,
    bytes: new Uint8Array([index]),
  }),
)

function createSession(): DemoSessionState {
  const order = assets.map((_, index) => asInstanceId(`card-${index}`))
  const registered = applyOperation(createInitialTableState(), {
    type: 'registerDeck',
    cardContents: assets.map((asset, index) => ({
      contentId: asContentId(`content-${index}`),
      name: `Card ${index}`,
      imageAssetId: asset.assetId,
      notes: [],
    })),
    cardInstances: order.map((instanceId, index) => ({
      instanceId,
      contentId: asContentId(`content-${index}`),
    })),
    initialOrder: order,
    deckPosition: { x: 0, y: 0 },
    cardSize: { width: 100, height: 140 },
  })
  if (!registered.ok) throw new Error(registered.error.code)
  return {
    table: registered.state,
    status: { kind: 'idle', message: '' },
    runtimeAssets: Object.fromEntries(assets.map((asset) => [asset.assetId, asset])),
  }
}

/** As `App` does it: an operation on the current session, or a whole new one from an import. */
function reduceSession(session: DemoSessionState, action: CoreOperation | 'import'): DemoSessionState {
  return action === 'import' ? createSession() : reduceDemoSession(session, action)
}

/** Loads a fresh deck with the very same instance ids into the mounted surface. */
let importDeck: () => void

function Harness({ settings }: { readonly settings: FormalSettings }) {
  const [session, dispatch] = useReducer(reduceSession, undefined, createSession)
  useEffect(() => {
    importDeck = () => dispatch('import')
  }, [])
  const [slots, setSlots] = useState<Readonly<Record<string, number>>>({})
  const [stack, setStack] = useState<readonly InstanceId[]>([])
  return (
    <FormalPlaySurface
      session={session}
      run={dispatch}
      deckLoaded
      deckView={createDefaultFormalDeckView()}
      onDeckViewChange={() => {}}
      boardCardSlots={slots}
      onBoardCardSlotsChange={setSlots}
      drawSpawnStack={stack}
      onDrawSpawnStackChange={setStack}
      onDeckBrowserOpenChange={() => {}}
      settings={settings}
      onSettingsChange={() => {}}
      onSettingsOpenChange={() => {}}
      view={createDefaultFormalView()}
      onViewChange={() => {}}
      onOpenCreator={() => {}}
      importPending={false}
      importFeedback={null}
      importFileName={null}
      importConfirm={null}
      onImportFile={() => {}}
      onImportContinue={() => {}}
      onImportCancel={() => {}}
    />
  )
}

const faceUp: FormalSettings = { ...createDefaultFormalSettings(), drawFace: 'front' }

/** Pending decodes of the images actually on the board, by Card index. */
let decodes: Map<string, { resolve: () => void; reject: () => void }>

beforeEach(() => {
  let nextUrl = 0
  vi.stubGlobal('URL', { createObjectURL: () => `blob:${(nextUrl += 1)}`, revokeObjectURL: vi.fn() })
  decodes = new Map()
  Object.defineProperty(HTMLImageElement.prototype, 'decode', {
    configurable: true,
    value(this: HTMLImageElement) {
      return new Promise<void>((resolve, reject) => {
        if (this.alt) decodes.set(this.alt, { resolve, reject: () => reject(new Error('decode')) })
      })
    },
  })
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  Reflect.deleteProperty(HTMLImageElement.prototype, 'decode')
})

function draw(): void {
  fireEvent.click(screen.getByRole('button', { name: '1枚引く' }))
}

/** Picks an entry of a Card's own menu. */
function choose(index: number, item: string): void {
  fireEvent.contextMenu(card(index))
  fireEvent.click(screen.getByRole('menuitem', { name: item }))
}

const FLIP = '表裏を切り替える'
const RETURN_TO_TOP = '山札の上へ戻す'

function advance(ms: number): void {
  act(() => {
    vi.advanceTimersByTime(ms)
  })
}

const card = (index: number): HTMLElement => screen.getByTestId(`formal-board-card-card-${index}`)
const isVisible = (index: number): boolean =>
  card(index).querySelector<HTMLElement>('.formal-board-card-flip')?.style.visibility !== 'hidden'
const preloaded = (): number[] =>
  assets.flatMap((asset, index) => (peekObjectUrl(asset) ? [index] : []))

describe('face-up draw without a blank first frame', () => {
  it('shows the Card only once its own image can be painted', async () => {
    render(<Harness settings={faceUp} />)
    draw()
    expect(card(0).dataset.face).toBe('front')
    expect(isVisible(0)).toBe(false)
    expect(card(0).querySelector('img')?.getAttribute('decoding')).toBe('sync')

    await act(async () => decodes.get('Card 0')?.resolve())
    expect(isVisible(0)).toBe(true)
  })

  it('tracks consecutive draws independently', async () => {
    render(<Harness settings={faceUp} />)
    draw()
    draw()
    draw()
    await act(async () => decodes.get('Card 1')?.resolve())
    expect([0, 1, 2].map(isVisible)).toEqual([false, true, false])
    await act(async () => {
      decodes.get('Card 0')?.resolve()
      decodes.get('Card 2')?.resolve()
    })
    expect([0, 1, 2].map(isVisible)).toEqual([true, true, true])
  })

  it('never leaves a Card hidden when the decode fails or is never reported', async () => {
    vi.useFakeTimers()
    render(<Harness settings={faceUp} />)
    draw()
    draw()
    await act(async () => decodes.get('Card 0')?.reject())
    expect([0, 1].map(isVisible)).toEqual([true, false])
    act(() => {
      vi.advanceTimersByTime(1000)
    })
    expect(isVisible(1)).toBe(true)
  })

  it.each<[string, Partial<FormalSettings>]>([
    ['face-down draws', { drawFace: 'back' }],
    ['the name display', { drawFace: 'front', frontDisplayMode: 'NAME' }],
  ])('does not hold back or preload anything for %s', (_label, overrides) => {
    render(<Harness settings={{ ...faceUp, ...overrides }} />)
    expect(preloaded()).toEqual([])
    draw()
    expect(isVisible(0)).toBe(true)
  })

  it('does not hold back a Card being flipped', () => {
    render(<Harness settings={{ ...faceUp, drawFace: 'back' }} />)
    draw()
    choose(0, FLIP)
    expect(card(0).dataset.face).toBe('front')
    expect(isVisible(0)).toBe(true)
  })

  it('prepares only the next two images, and lets them go when no longer needed', () => {
    const { rerender } = render(<Harness settings={faceUp} />)
    expect(preloaded()).toEqual([0, 1])
    draw()
    expect(preloaded()).toEqual([0, 1, 2])
    rerender(<Harness settings={{ ...faceUp, drawFace: 'back' }} />)
    expect(preloaded()).toEqual([0])
  })

  it('holds a loading element for exactly those images, and lets go of it with them', () => {
    const entries = assets.map(() => new Set<CachedObjectUrl>())
    const held = (): number[] =>
      assets.flatMap((asset, index) => {
        const entry = peekObjectUrl(asset)
        if (entry) entries[index].add(entry)
        return [...entries[index]].some((known) => known.preloadImage) ? [index] : []
      })
    const { rerender, unmount } = render(<Harness settings={faceUp} />)
    expect(held()).toEqual([0, 1])
    draw()
    expect(held()).toEqual([0, 1, 2])
    // Back on top of the Deck: the third image is no longer one of the next two.
    choose(0, RETURN_TO_TOP)
    expect(held()).toEqual([0, 1])
    rerender(<Harness settings={{ ...faceUp, drawFace: 'back' }} />)
    expect(held()).toEqual([])
    rerender(<Harness settings={faceUp} />)
    expect(held()).toEqual([0, 1])
    unmount()
    expect(held()).toEqual([])
  })
})

describe('the same Card drawn again (inspection finding M-01)', () => {
  it('is not shown early by the time limit of the previous draw', () => {
    vi.useFakeTimers()
    render(<Harness settings={faceUp} />)
    draw()
    advance(600)
    choose(0, RETURN_TO_TOP)
    draw()
    // 1000 ms after the first draw, but only 400 ms after the second.
    advance(400)
    expect(isVisible(0)).toBe(false)
    // Its own time limit still applies.
    advance(599)
    expect(isVisible(0)).toBe(false)
    advance(1)
    expect(isVisible(0)).toBe(true)
  })

  // Procedure A of the inspection report, at its exact times.
  it('is not shown early by the time limit of a previous draw that had already been shown', async () => {
    vi.useFakeTimers()
    render(<Harness settings={faceUp} />)
    draw()
    await act(async () => decodes.get('Card 0')?.resolve())
    expect(isVisible(0)).toBe(true)
    advance(700)
    choose(0, RETURN_TO_TOP)
    advance(250)
    draw()
    expect(isVisible(0)).toBe(false)
    // 1000 ms: the time limit of the first draw.
    advance(50)
    expect(isVisible(0)).toBe(false)
    // 1950 ms: its own.
    advance(949)
    expect(isVisible(0)).toBe(false)
    advance(1)
    expect(isVisible(0)).toBe(true)
  })

  // Procedure B of the inspection report ('resolve'), and the same with a failed decode.
  it.each(['resolve', 'reject'] as const)(
    'is not shown early when the decode of the previous draw ends late (%s)',
    async (outcome) => {
      render(<Harness settings={faceUp} />)
      draw()
      const previous = decodes.get('Card 0')
      choose(0, RETURN_TO_TOP)
      draw()
      const current = decodes.get('Card 0')
      expect(current).not.toBe(previous)

      await act(async () => previous?.[outcome]())
      expect(isVisible(0)).toBe(false)
      await act(async () => current?.resolve())
      expect(isVisible(0)).toBe(true)
    },
  )

  it('is not affected by a draw from before a deck with the same Cards was loaded', async () => {
    vi.useFakeTimers()
    render(<Harness settings={faceUp} />)
    draw()
    const previous = decodes.get('Card 0')
    advance(600)
    act(() => importDeck())
    draw()
    await act(async () => previous?.resolve())
    advance(400)
    expect(isVisible(0)).toBe(false)
    advance(600)
    expect(isVisible(0)).toBe(true)
  })
})

describe('the end of a wait', () => {
  it.each<[string, () => void | Promise<void>]>([
    ['the image is ready', () => act(async () => decodes.get('Card 0')?.resolve())],
    ['the Card is returned to the Deck', () => choose(0, RETURN_TO_TOP)],
    [
      'the Card is removed',
      () => {
        choose(0, '取り除く')
        fireEvent.click(screen.getByRole('button', { name: '取り除く' }))
      },
    ],
    ['another deck is loaded', () => act(() => importDeck())],
    ['the Card is flipped', () => choose(0, FLIP)],
  ])('leaves no timer behind when %s', async (_label, end) => {
    vi.useFakeTimers()
    render(<Harness settings={faceUp} />)
    const before = vi.getTimerCount()
    draw()
    expect(vi.getTimerCount()).toBe(before + 1)
    await end()
    advance(0) // jsdom's own timer for a focus change
    expect(vi.getTimerCount()).toBe(before)
  })

  it('leaves no timer behind when the play surface itself goes away', () => {
    vi.useFakeTimers()
    const { unmount } = render(<Harness settings={faceUp} />)
    draw()
    draw()
    unmount()
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe('a Card flipped while its image is awaited (inspection finding L-01)', () => {
  it('stays visible however often it is flipped', () => {
    render(<Harness settings={faceUp} />)
    draw()
    expect(isVisible(0)).toBe(false)
    for (const face of ['back', 'front', 'back', 'front']) {
      choose(0, FLIP)
      expect(card(0).dataset.face).toBe(face)
      expect(isVisible(0)).toBe(true)
    }
  })

  it('stays visible after a look at the name display, too', () => {
    const { rerender } = render(<Harness settings={faceUp} />)
    draw()
    rerender(<Harness settings={{ ...faceUp, frontDisplayMode: 'NAME' }} />)
    expect(isVisible(0)).toBe(true)
    rerender(<Harness settings={faceUp} />)
    expect(isVisible(0)).toBe(true)
  })

  it('leaves the other waiting Cards alone', () => {
    render(<Harness settings={faceUp} />)
    draw()
    draw()
    choose(0, FLIP)
    choose(0, FLIP)
    expect([0, 1].map(isVisible)).toEqual([true, false])
  })
})
