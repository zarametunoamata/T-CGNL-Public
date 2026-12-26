/** @vitest-environment jsdom */

import { useState } from 'react'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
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
 * Hands-on fix — the Deck itself is visually "the top Card, face down," so it
 * must reflect the same Stage 8E Card Back (`cardBackImage`/`cardBackColor`)
 * and Border (`cardBorderMode`) Settings a face=back Board Card already does.
 * Before this fix `.formal-deck-pile` was a fixed diagonal placeholder,
 * blind to Settings entirely.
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
    createObjectURL: vi.fn(() => `blob:deck-back-${Math.random().toString(16).slice(2)}`),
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
  readonly onRun?: (operation: CoreOperation) => void
}) {
  const [session, setSession] = useState<DemoSessionState>(props.initialSession ?? createDemoSession())
  const [view, setView] = useState<FormalDeckView>(createDefaultFormalDeckView())
  const [boardCardSlots, setBoardCardSlots] = useState<Readonly<Record<string, number>>>({})
  const [settings, setSettings] = useState<FormalSettings>(props.initialSettings ?? createDefaultFormalSettings())

  function run(operation: CoreOperation): void {
    props.onRun?.(operation)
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
function deckPile(): HTMLElement {
  return deckObject().querySelector('.formal-deck-pile') as HTMLElement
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

describe('8E hands-on — Deck visual reflects Card Back / Border Settings', () => {
  it('A — default Deck back: no image, default cardBackColor, BLACK border', () => {
    render(<ControlledFormal />)
    const pile = deckPile()
    expect(within(pile).queryByRole('img')).toBeNull()
    expect(pile.querySelector('img')).toBeNull()
    expect(pile.style.background).toContain('rgb(246, 248, 251)') // #f6f8fb
    expect(pile.style.borderColor).toContain('rgb(0, 0, 0)')
  })

  it('B — a cardBackColor change reflects on the Deck surface immediately', () => {
    render(<ControlledFormal initialSettings={{ ...createDefaultFormalSettings(), cardBackColor: '#123456' }} />)
    expect(deckPile().style.background).toContain('rgb(18, 52, 86)')
  })

  it('C — a cardBackImage makes the Deck render RuntimeAssetImage', async () => {
    render(
      <ControlledFormal
        initialSettings={{ ...createDefaultFormalSettings(), cardBackImage: fakeAsset('deck-back-c') }}
      />,
    )
    // `RuntimeAssetImage` acquires its Object URL synchronously but only
    // renders the `<img>` after its own `queueMicrotask`-deferred state set.
    await waitFor(() => expect(deckPile().querySelector('img.card-image')).toBeTruthy())
  })

  it('D — cardBackImage takes priority over cardBackColor on the Deck', async () => {
    render(
      <ControlledFormal
        initialSettings={{
          ...createDefaultFormalSettings(),
          cardBackColor: '#ff00aa',
          cardBackImage: fakeAsset('deck-back-d'),
        }}
      />,
    )
    await waitFor(() => expect(deckPile().querySelector('img.card-image')).toBeTruthy())
    expect(deckPile().style.background).not.toContain('rgb(255, 0, 170)')
  })

  it('E — removing cardBackImage reverts the Deck to the held cardBackColor', async () => {
    render(
      <ControlledFormal
        initialSettings={{
          ...createDefaultFormalSettings(),
          cardBackColor: '#654321',
          cardBackImage: fakeAsset('deck-back-e'),
        }}
      />,
    )
    await waitFor(() => expect(deckPile().querySelector('img.card-image')).toBeTruthy())

    openSettings()
    fireEvent.click(screen.getByTestId('formal-settings-back-remove')) // synchronous — no loader involved
    fireEvent.click(screen.getByTestId('formal-settings-close'))

    const pile = deckPile()
    expect(pile.querySelector('img.card-image')).toBeNull()
    expect(pile.style.background).toContain('rgb(101, 67, 33)') // #654321, held unchanged
  })

  it('F — BLACK border reflects on the Deck', () => {
    render(<ControlledFormal initialSettings={{ ...createDefaultFormalSettings(), cardBorderMode: 'BLACK' }} />)
    expect(deckPile().style.borderColor).toContain('rgb(0, 0, 0)')
  })

  it('G — WHITE border reflects on the Deck', () => {
    render(<ControlledFormal initialSettings={{ ...createDefaultFormalSettings(), cardBorderMode: 'WHITE' }} />)
    expect(deckPile().style.borderColor).toContain('rgb(255, 255, 255)')
  })

  it('H — NONE border reflects on the Deck', () => {
    render(<ControlledFormal initialSettings={{ ...createDefaultFormalSettings(), cardBorderMode: 'NONE' }} />)
    expect(deckPile().style.borderColor).toBe('transparent')
  })

  it('I — a live back-color/border change while Settings is open reflects on the Deck immediately', () => {
    render(<ControlledFormal />)
    openSettings()
    fireEvent.change(screen.getByTestId('formal-settings-back-color'), { target: { value: '#00ff00' } })
    fireEvent.click(screen.getByTestId('formal-settings-border-white'))
    const pile = deckPile()
    expect(pile.style.background).toContain('rgb(0, 255, 0)')
    expect(pile.style.borderColor).toContain('rgb(255, 255, 255)')
  })

  it('J — Deck drag/resize/context-menu/Browse still work after the presentation change', () => {
    render(<ControlledFormal initialSettings={{ ...createDefaultFormalSettings(), cardBackImage: fakeAsset('deck-back-j') }} />)
    // drag: pointerdown selects the Deck.
    fireEvent.pointerDown(deckObject(), { button: 0, pointerId: 1, clientX: 400, clientY: 225 })
    expect(deckObject().className).toContain('selected')
    expect(screen.getByTestId('formal-deck-resize-handle')).toBeTruthy()
    // context menu still opens.
    fireEvent.contextMenu(deckObject())
    expect(screen.getByRole('menuitem', { name: '山札を見る' })).toBeTruthy()
    // Browse still opens via the confirmation flow.
    fireEvent.click(screen.getByRole('menuitem', { name: '山札を見る' }))
    fireEvent.click(screen.getByRole('button', { name: '見る' }))
    expect(screen.getByTestId('formal-deck-browser')).toBeTruthy()
  })

  it('K — Settings changes never touch Core (Deck/Table state unchanged)', () => {
    const runSpy = vi.fn()
    render(<ControlledFormal onRun={runSpy} />)
    openSettings()
    fireEvent.change(screen.getByTestId('formal-settings-back-color'), { target: { value: '#abcdef' } })
    fireEvent.click(screen.getByTestId('formal-settings-border-none'))
    expect(runSpy).not.toHaveBeenCalled()
  })
})
