/** @vitest-environment jsdom */

import { useState } from 'react'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { asAssetId } from '../../src/core'
import type { CgnldRuntimeAsset } from '../../src/import'
import { FormalPlaySurface, type FormalPlaySurfaceProps } from '../../src/ui/FormalPlaySurface'
import { createDemoSession, reduceDemoSession, type DemoSessionState } from '../../src/ui/demoSession'
import type { CoreOperation } from '../../src/core'
import { createDefaultFormalDeckView, type FormalDeckView } from '../../src/ui/formalDeckView'
import { createDefaultFormalSettings, type FormalSettings } from '../../src/ui/formalSettings'
import { createDefaultFormalView } from '../../src/ui/formalView'

/**
 * Hands-on B-1 fix — the Deck label's readability polish used FIXED
 * font-size/padding/border-radius, sized for a "normal" Deck. Stage 8B's
 * responsive contract (`deriveCardPixelSize`, deliberately with no 63px
 * floor for non-drag rendering — see its own B-3 comment) lets the Deck
 * itself shrink well under 63px on a narrow board, so those fixed values
 * made the label chip wider than the Deck box it sat on, escaping past its
 * edges. `.formal-deck-label` now scales its own font/padding/radius off a
 * `--card-w` custom property (the Deck's actual current pixel width, set
 * inline by FormalPlaySurface) via `clamp()`, with `max-width: 100%` +
 * `box-sizing: border-box` + `overflow: hidden` as the hard containment
 * guarantee underneath that.
 *
 * jsdom cannot compute real `clamp()`/layout pixel values (§16 of the
 * request), so these tests are CSS-contract (regex-read `src/App.css`) plus
 * DOM-wiring (`--card-w`'s actual per-size value) — the real pixel-fitting
 * proof is the browser verification in the completion report.
 */

const BOARD_RECT = {
  width: 800,
  height: 450,
  left: 0,
  top: 0,
  right: 800,
  bottom: 450,
  x: 0,
  y: 0,
  toJSON() {
    return this
  },
} as DOMRect

beforeAll(() => {
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(BOARD_RECT)
  vi.stubGlobal('URL', {
    createObjectURL: vi.fn(() => `blob:deck-label-responsive-${Math.random().toString(16).slice(2)}`),
    revokeObjectURL: vi.fn(),
  })
})
afterEach(() => {
  cleanup()
})

function noop(): void {
  // intentionally empty
}

function baseProps(overrides: Partial<FormalPlaySurfaceProps> = {}): FormalPlaySurfaceProps {
  return {
    session: createDemoSession(),
    run: noop,
    deckLoaded: true,
    deckView: createDefaultFormalDeckView(),
    onDeckViewChange: noop,
    boardCardSlots: {},
    onBoardCardSlotsChange: noop,
    drawSpawnStack: [],
    onDrawSpawnStackChange: noop,
    onDeckBrowserOpenChange: noop,
    settings: createDefaultFormalSettings(),
    onSettingsChange: noop,
    onSettingsOpenChange: noop,
    view: createDefaultFormalView(),
    onViewChange: noop,
    onOpenCreator: vi.fn(),
    importPending: false,
    importFeedback: null,
    importFileName: null,
    importConfirm: null,
    onImportFile: vi.fn(),
    onImportContinue: vi.fn(),
    onImportCancel: vi.fn(),
    ...overrides,
  }
}

/** With the fixed 800px-wide mocked board, `cardWidthRatio * 800` is the exact rendered Deck width. */
function ratioForWidth(widthPx: number): number {
  return widthPx / BOARD_RECT.width
}

function ControlledFormal(props: {
  readonly initialSession?: DemoSessionState
  readonly initialSettings?: FormalSettings
  readonly cardWidthRatio?: number
}) {
  const [session, setSession] = useState<DemoSessionState>(props.initialSession ?? createDemoSession())
  const [view, setView] = useState<FormalDeckView>(() => ({
    ...createDefaultFormalDeckView(),
    ...(props.cardWidthRatio !== undefined ? { cardWidthRatio: props.cardWidthRatio } : {}),
  }))
  const [boardCardSlots, setBoardCardSlots] = useState<Readonly<Record<string, number>>>({})
  const [settings, setSettings] = useState<FormalSettings>(props.initialSettings ?? createDefaultFormalSettings())

  function run(operation: CoreOperation): void {
    setSession((current) => reduceDemoSession(current, operation))
  }

  return (
    <FormalPlaySurface
      {...baseProps({
        session,
        run,
        deckView: view,
        onDeckViewChange: setView,
        boardCardSlots,
        onBoardCardSlotsChange: setBoardCardSlots,
        settings,
        onSettingsChange: setSettings,
      })}
    />
  )
}

function deckObject(): HTMLElement {
  return screen.getByTestId('formal-deck-object')
}
function deckLabel(): HTMLElement {
  return deckObject().querySelector('.formal-deck-label') as HTMLElement
}
function cardW(): string {
  return deckObject().style.getPropertyValue('--card-w')
}

function fakeAsset(id: string): CgnldRuntimeAsset {
  return Object.freeze({
    assetId: asAssetId(id),
    mimeType: 'image/png',
    width: 1,
    height: 1,
    bytes: new Uint8Array([1]),
  })
}

function deckLabelRule(): string {
  const css = readFileSync(resolve(process.cwd(), 'src/App.css'), 'utf8')
  return css.match(/\.formal-deck-label\s*\{([^}]*)\}/)?.[1] ?? ''
}

describe('8E hands-on — Deck label responsive fit (B-1)', () => {
  it('A — normal desktop width (>100px): label present, --card-w wired to the real width', () => {
    render(<ControlledFormal cardWidthRatio={ratioForWidth(120)} />)
    expect(deckLabel()).toBeTruthy()
    expect(cardW()).toBe('120')
  })

  it('B — 63px Deck: --card-w reflects it, and the rule is clamp()-driven (able to go compact)', () => {
    render(<ControlledFormal cardWidthRatio={ratioForWidth(63)} />)
    expect(deckLabel()).toBeTruthy()
    expect(cardW()).toBe('63')
    const rule = deckLabelRule()
    expect(rule).toMatch(/font-size:\s*clamp\(/)
    expect(rule).toMatch(/padding:\s*clamp\(/)
    expect(rule).toMatch(/border-radius:\s*clamp\(/)
    expect(rule).toMatch(/var\(--card-w/)
  })

  it('C — ~30px Deck: --card-w reflects it, and the containment contract (max-width/box-sizing/overflow) is in place', () => {
    render(<ControlledFormal cardWidthRatio={ratioForWidth(30)} />)
    expect(deckLabel()).toBeTruthy()
    expect(cardW()).toBe('30')
    const rule = deckLabelRule()
    expect(rule).toMatch(/max-width:\s*100%/)
    expect(rule).toMatch(/box-sizing:\s*border-box/)
    expect(rule).toMatch(/overflow:\s*hidden/)
  })

  it('D — a tiny (~30px) Deck with a Card Back image still renders both the image and the label', async () => {
    render(
      <ControlledFormal
        cardWidthRatio={ratioForWidth(30)}
        initialSettings={{ ...createDefaultFormalSettings(), cardBackImage: fakeAsset('resp-d') }}
      />,
    )
    await waitFor(() => expect(deckObject().querySelector('img.card-image')).toBeTruthy())
    expect(deckLabel()).toBeTruthy()
  })

  it('E — a tiny (~30px) Deck with no Card Back image still renders the color and the label', () => {
    render(<ControlledFormal cardWidthRatio={ratioForWidth(30)} />)
    expect(deckObject().querySelector('img.card-image')).toBeNull()
    expect(deckLabel()).toBeTruthy()
  })

  it('F — the Deck count text is preserved exactly at every size', () => {
    render(<ControlledFormal cardWidthRatio={ratioForWidth(30)} />)
    expect(screen.getByTestId('deck-count').textContent).toBe('4枚')
  })

  it('G — the label never steals pointer events, at any size', () => {
    render(<ControlledFormal cardWidthRatio={ratioForWidth(30)} />)
    expect(deckLabelRule()).toMatch(/pointer-events:\s*none/)
  })

  it('H — Deck interaction (selection, context menu, Browse) is unaffected at a tiny size', () => {
    render(<ControlledFormal cardWidthRatio={ratioForWidth(30)} />)

    fireEvent.pointerDown(deckObject(), { button: 0, pointerId: 1, clientX: 10, clientY: 10 })
    expect(deckObject().className).toContain('selected')

    fireEvent.contextMenu(deckObject())
    expect(screen.getByRole('menuitem', { name: '山札を見る' })).toBeTruthy()

    fireEvent.click(screen.getByRole('menuitem', { name: '山札を見る' }))
    fireEvent.click(screen.getByRole('button', { name: '見る' }))
    expect(screen.getByTestId('formal-deck-browser')).toBeTruthy()
  })
})
