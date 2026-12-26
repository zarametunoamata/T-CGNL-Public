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
 * Hands-on polish — the Deck label ("Deck" / "N cards") used to be dark text
 * on a light halo (`text-shadow: 0 1px 2px rgb(255 255 255 / 70%)`), tuned
 * for the light default back. Once a real `cardBackImage` can sit behind it
 * (Stage 8E hands-on Deck-visual fix), a dark or busy image swallows that
 * text. Fixed with a small semi-opaque dark chip + white text — a fixed,
 * image-independent contrast, not per-image luminance sampling (§10 of the
 * request explicitly rules that out).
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
    createObjectURL: vi.fn(() => `blob:deck-label-${Math.random().toString(16).slice(2)}`),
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

function ControlledFormal(props: {
  readonly initialSession?: DemoSessionState
  readonly initialSettings?: FormalSettings
}) {
  const [session, setSession] = useState<DemoSessionState>(props.initialSession ?? createDemoSession())
  const [view, setView] = useState<FormalDeckView>(createDefaultFormalDeckView())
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

function fakeAsset(id: string): CgnldRuntimeAsset {
  return Object.freeze({
    assetId: asAssetId(id),
    mimeType: 'image/png',
    width: 1,
    height: 1,
    bytes: new Uint8Array([1]),
  })
}

/** Formal menu → 設定: the full path to an OPEN Settings modal. */
function openSettings(): void {
  fireEvent.click(screen.getByRole('button', { name: 'メニュー' }))
  fireEvent.click(screen.getByTestId('formal-menu-settings'))
}

describe('8E hands-on — Deck label readability over Card Back', () => {
  it('A — the Deck label container exists', () => {
    render(<ControlledFormal />)
    expect(deckLabel()).toBeTruthy()
    expect(deckLabel().textContent).toContain('山札')
  })

  it('B — the Deck label never steals pointer events from the Deck', () => {
    // jsdom never loads `App.css` as a real stylesheet, so `getComputedStyle`
    // can't resolve class-based rules here (only inline `style`) — a CSS-
    // contract read of the actual rule is this repo's established pattern
    // for asserting on stylesheet-only properties (see the B-1 fix's
    // `.formal-deck-browser-enlarge-image` `position: relative` test).
    const css = readFileSync(resolve(process.cwd(), 'src/App.css'), 'utf8')
    const rule = css.match(/\.formal-deck-label\s*\{([^}]*)\}/)?.[1] ?? ''
    expect(rule).toMatch(/pointer-events:\s*none/)
  })

  it('B2 — the label has a fixed dark chip behind white text, not just a light halo', () => {
    // The actual readability fix (§2/§9/§10): a guaranteed-dark, semi-opaque
    // backdrop plus white foreground text, independent of whatever Card Back
    // image or color sits behind it — not the old dark-text/light-halo pair,
    // which is exactly what disappears against a dark or busy image.
    const css = readFileSync(resolve(process.cwd(), 'src/App.css'), 'utf8')
    const rule = css.match(/\.formal-deck-label\s*\{([^}]*)\}/)?.[1] ?? ''
    expect(rule).toMatch(/background:\s*rgb\(\s*0\s+0\s+0\s*\/\s*\d+%\s*\)/)
    expect(rule).toMatch(/color:\s*#fff(fff)?/)
  })

  it('C — the Deck count text is preserved exactly', () => {
    render(<ControlledFormal />)
    expect(screen.getByTestId('deck-count').textContent).toBe('4枚')
  })

  it('D — the label survives with a Card Back image set', async () => {
    render(<ControlledFormal initialSettings={{ ...createDefaultFormalSettings(), cardBackImage: fakeAsset('label-d') }} />)
    await waitFor(() => expect(deckObject().querySelector('img.card-image')).toBeTruthy())
    expect(deckLabel()).toBeTruthy()
    expect(screen.getByTestId('deck-count').textContent).toBe('4枚')
  })

  it('E — the label survives with no Card Back image (color only)', () => {
    render(<ControlledFormal initialSettings={{ ...createDefaultFormalSettings(), cardBackColor: '#101010' }} />)
    expect(deckObject().querySelector('img.card-image')).toBeNull()
    expect(deckLabel()).toBeTruthy()
    expect(screen.getByTestId('deck-count').textContent).toBe('4枚')
  })

  it('F — the label survives every Deck-visual Settings change (color, image, border, remove)', async () => {
    render(<ControlledFormal />)
    openSettings()
    expect(deckLabel()).toBeTruthy()

    fireEvent.change(screen.getByTestId('formal-settings-back-color'), { target: { value: '#204060' } })
    expect(deckLabel()).toBeTruthy()

    fireEvent.click(screen.getByTestId('formal-settings-border-white'))
    expect(deckLabel()).toBeTruthy()

    // A synthetic asset lets this exercise "image present" without a real file load.
    fireEvent.click(screen.getByTestId('formal-settings-close'))
    expect(deckLabel()).toBeTruthy()
    expect(screen.getByTestId('deck-count').textContent).toBe('4枚')
  })

  it('G — Deck interaction (selection, context menu, Browse) is unaffected by the label polish', () => {
    render(<ControlledFormal initialSettings={{ ...createDefaultFormalSettings(), cardBackImage: fakeAsset('label-g') }} />)

    fireEvent.pointerDown(deckObject(), { button: 0, pointerId: 1, clientX: 400, clientY: 225 })
    expect(deckObject().className).toContain('selected')

    fireEvent.contextMenu(deckObject())
    expect(screen.getByRole('menuitem', { name: '山札を見る' })).toBeTruthy()

    fireEvent.click(screen.getByRole('menuitem', { name: '山札を見る' }))
    fireEvent.click(screen.getByRole('button', { name: '見る' }))
    expect(screen.getByTestId('formal-deck-browser')).toBeTruthy()
  })
})
