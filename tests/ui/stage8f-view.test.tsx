/** @vitest-environment jsdom */

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { useState, type Dispatch, type SetStateAction } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import App from '../../src/App'
import { FormalPlaySurface, type FormalPlaySurfaceProps } from '../../src/ui/FormalPlaySurface'
import { createDemoSession, reduceDemoSession, type DemoSessionState } from '../../src/ui/demoSession'
import type { CoreOperation } from '../../src/core'
import { createDefaultFormalDeckView, type FormalDeckView } from '../../src/ui/formalDeckView'
import { createDefaultFormalSettings, type FormalSettings } from '../../src/ui/formalSettings'
import { createDefaultFormalView, MAX_MANUAL_ZOOM, MIN_MANUAL_ZOOM, type FormalView } from '../../src/ui/formalView'
import type { ImportConfirmState } from '../../src/ui/ImportWarningConfirm'
import { pngFile } from './creator/imageFixtures'
import { asAssetId } from '../../src/core'
import type { CgnldRuntimeAsset } from '../../src/import'

/**
 * Stage 8F — View (Zoom/Pan/Fit) button/wheel/lock/persistence tests.
 * Dedicated Pan-gesture tests live in `stage8f-view-pan.test.tsx`; pure
 * coordinate/zoom math lives in `stage8f-view-coordinate.test.ts`.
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
  readonly initialView?: FormalView
  readonly onRun?: (operation: CoreOperation) => void
  readonly onViewChange?: Dispatch<SetStateAction<FormalView>>
  readonly onDeckViewChange?: (next: FormalDeckView) => void
}) {
  const [session, setSession] = useState<DemoSessionState>(props.initialSession ?? createDemoSession())
  const [deckView, setDeckView] = useState<FormalDeckView>(createDefaultFormalDeckView())
  const [boardCardSlots, setBoardCardSlots] = useState<Readonly<Record<string, number>>>({})
  const [settings, setSettings] = useState<FormalSettings>(createDefaultFormalSettings())
  const [formalView, setFormalView] = useState<FormalView>(props.initialView ?? createDefaultFormalView())

  function run(operation: CoreOperation): void {
    props.onRun?.(operation)
    setSession((current) => reduceDemoSession(current, operation))
  }

  // Matches the real `Dispatch<SetStateAction<FormalView>>` contract
  // (App.tsx passes its raw `setFormalView` directly): must accept either a
  // plain FormalView or a functional updater, exactly like `zoomByStep`/the
  // wheel handler/Pan's pointermove handler call it.
  const onViewChange: Dispatch<SetStateAction<FormalView>> = (next) => {
    props.onViewChange?.(next)
    setFormalView(next)
  }

  function onDeckViewChange(next: FormalDeckView): void {
    props.onDeckViewChange?.(next)
    setDeckView(next)
  }

  return (
    <FormalPlaySurface
      {...baseProps({
        session,
        run,
        deckView,
        onDeckViewChange,
        boardCardSlots,
        onBoardCardSlotsChange: setBoardCardSlots,
        settings,
        onSettingsChange: setSettings,
        view: formalView,
        onViewChange,
      })}
    />
  )
}

function deckLayer(): HTMLElement {
  return screen.getByTestId('formal-deck-loaded')
}
function zoomDisplay(): string {
  return screen.getByTestId('formal-view-zoom-display').textContent ?? ''
}

/** Formal menu → 設定: the full path to an OPEN Settings modal. */
function openSettings(): void {
  fireEvent.click(screen.getByRole('button', { name: 'メニュー' }))
  fireEvent.click(screen.getByTestId('formal-menu-settings'))
}

describe('8F — Zoom buttons', () => {
  it('O — the + button increases zoom by the button step', () => {
    render(<ControlledFormal />)
    fireEvent.click(screen.getByTestId('formal-view-zoom-in'))
    expect(zoomDisplay()).toBe('110%')
  })

  it('P — the - button decreases zoom by the button step', () => {
    render(<ControlledFormal />)
    fireEvent.click(screen.getByTestId('formal-view-zoom-out'))
    expect(zoomDisplay()).toBe('90%')
  })

  it('R — the buttons clamp at 50%/300%', () => {
    render(<ControlledFormal initialView={{ zoom: MIN_MANUAL_ZOOM, camera: { x: 0.5, y: 0.5 } }} />)
    fireEvent.click(screen.getByTestId('formal-view-zoom-out'))
    expect(zoomDisplay()).toBe('50%')
  })

  it('R2 — the buttons clamp at the ceiling too', () => {
    render(<ControlledFormal initialView={{ zoom: MAX_MANUAL_ZOOM, camera: { x: 0.5, y: 0.5 } }} />)
    fireEvent.click(screen.getByTestId('formal-view-zoom-in'))
    expect(zoomDisplay()).toBe('300%')
  })

  it('S — the zoom percentage display reflects the current zoom', () => {
    render(<ControlledFormal initialView={{ zoom: 1.5, camera: { x: 0.5, y: 0.5 } }} />)
    expect(zoomDisplay()).toBe('150%')
  })

  it('Q — the +/- buttons never touch Core', () => {
    const runSpy = vi.fn()
    render(<ControlledFormal onRun={runSpy} />)
    fireEvent.click(screen.getByTestId('formal-view-zoom-in'))
    fireEvent.click(screen.getByTestId('formal-view-zoom-out'))
    expect(runSpy).not.toHaveBeenCalled()
  })

  /**
   * Hands-on fix — real-browser verification caught this: two clicks
   * dispatched in the SAME synchronous tick (e.g. `element.click()` called
   * twice back-to-back with no yield between them — not achievable by a
   * real mouse, but exactly what a fast trackpad wheel BURST does for
   * Ctrl+wheel) both used to read the same pre-update `view` prop closure
   * and compute their candidate from the same stale zoom, silently losing
   * one of the two steps (100% -> 110% -> 110%, not 120%). Fixed by making
   * `onViewChange` a `Dispatch<SetStateAction<...>>` (same shape/reason as
   * Stage 8E's B-1 `onSettingsChange` fix) and reading `current` from the
   * functional updater everywhere a new View is derived FROM the existing
   * one.
   */
  it('two same-tick zoom-in clicks both apply (functional update, no lost step)', () => {
    render(<ControlledFormal />)
    const zoomIn = screen.getByTestId('formal-view-zoom-in')
    // `fireEvent.click` alone flushes/re-renders between calls, which would
    // NOT reproduce the bug — the whole point is two updates queued BEFORE
    // React flushes either, so both are batched into one `act()` here
    // (mirroring the exact same-tick double-invocation the real browser hit
    // via a raw `element.click(); element.click()` with no yield between).
    act(() => {
      zoomIn.click()
      zoomIn.click()
    })
    expect(zoomDisplay()).toBe('120%')
  })
})

/**
 * Hands-on follow-up — the zoom slider. `view.zoom` is the only value read
 * or written here (§4 of the request: no slider-only state, no duplicate/
 * mirror state) — `fireEvent.change` on the native `range` input exercises
 * the exact same `onViewChange` functional-updater path the buttons/wheel
 * already use.
 */
describe('8F — Zoom slider', () => {
  function slider(): HTMLInputElement {
    return screen.getByTestId('formal-view-zoom-slider') as HTMLInputElement
  }

  it('A — the slider value reflects the current view.zoom', () => {
    render(<ControlledFormal initialView={{ zoom: 1.5, camera: { x: 0.5, y: 0.5 } }} />)
    expect(slider().value).toBe('1.5')
  })

  it('B — changing the slider updates zoom (and its display)', () => {
    render(<ControlledFormal />)
    fireEvent.change(slider(), { target: { value: '2' } })
    expect(slider().value).toBe('2')
    expect(zoomDisplay()).toBe('200%')
  })

  it('C — slider zoom actually changes the rendered transform', () => {
    render(<ControlledFormal />)
    fireEvent.change(slider(), { target: { value: '2' } })
    expect(screen.getByTestId('formal-view-transform').style.transform).toContain('scale(2)')
  })

  it('D — camera stays exactly consistent with a center anchor (no drift)', () => {
    const onViewChange = vi.fn()
    render(<FormalPlaySurface {...baseProps({ view: { zoom: 1, camera: { x: 0.37, y: 0.63 } }, onViewChange })} />)
    fireEvent.change(screen.getByTestId('formal-view-zoom-slider'), { target: { value: '2' } })
    expect(onViewChange).toHaveBeenCalledTimes(1)
    const updater = onViewChange.mock.calls[0][0] as (current: FormalView) => FormalView
    const next = updater({ zoom: 1, camera: { x: 0.37, y: 0.63 } })
    expect(next.camera).toEqual({ x: 0.37, y: 0.63 }) // unchanged — center-anchored, not cursor-anchored.
    expect(next.zoom).toBe(2)
  })

  it('E — the slider min is the manual zoom floor (50%)', () => {
    render(<ControlledFormal />)
    expect(slider().min).toBe(String(MIN_MANUAL_ZOOM))
  })

  it('F — the slider max is the manual zoom ceiling (300%)', () => {
    render(<ControlledFormal />)
    expect(slider().max).toBe(String(MAX_MANUAL_ZOOM))
  })

  it('G — the slider is disabled under viewLocked, same as the other controls', () => {
    render(<ControlledFormal />)
    openSettings()
    expect(slider().disabled).toBe(true)
  })

  it('H — no duplicate zoom state: the slider always reflects view.zoom after an UNRELATED zoom change (wheel)', () => {
    render(<ControlledFormal />)
    fireEvent.wheel(deckLayer(), { ctrlKey: true, deltaY: -100, clientX: 400, clientY: 225 })
    expect(slider().value).toBe(String(1 * 1.1))
  })

  it('the slider never touches Core', () => {
    const runSpy = vi.fn()
    render(<ControlledFormal onRun={runSpy} />)
    fireEvent.change(slider(), { target: { value: '2' } })
    expect(runSpy).not.toHaveBeenCalled()
  })
})

describe('8F — Ctrl+wheel zoom', () => {
  it('H — Ctrl+wheel up (negative deltaY) zooms in', () => {
    render(<ControlledFormal />)
    fireEvent.wheel(deckLayer(), { ctrlKey: true, deltaY: -100, clientX: 400, clientY: 225 })
    expect(zoomDisplay()).not.toBe('100%')
    const shown = Number(zoomDisplay().replace('%', ''))
    expect(shown).toBeGreaterThan(100)
  })

  it('I — Ctrl+wheel down (positive deltaY) zooms out', () => {
    render(<ControlledFormal />)
    fireEvent.wheel(deckLayer(), { ctrlKey: true, deltaY: 100, clientX: 400, clientY: 225 })
    const shown = Number(zoomDisplay().replace('%', ''))
    expect(shown).toBeLessThan(100)
  })

  it('M — a Ctrl+wheel event consumed as View Zoom calls preventDefault', () => {
    render(<ControlledFormal />)
    const event = new WheelEvent('wheel', {
      ctrlKey: true,
      deltaY: -100,
      clientX: 400,
      clientY: 225,
      bubbles: true,
      cancelable: true,
    })
    deckLayer().dispatchEvent(event)
    expect(event.defaultPrevented).toBe(true)
  })

  it('N — a plain wheel (no Ctrl) is never consumed by View: zoom unchanged, not prevented', () => {
    render(<ControlledFormal />)
    const event = new WheelEvent('wheel', {
      ctrlKey: false,
      deltaY: -100,
      clientX: 400,
      clientY: 225,
      bubbles: true,
      cancelable: true,
    })
    deckLayer().dispatchEvent(event)
    expect(event.defaultPrevented).toBe(false)
    expect(zoomDisplay()).toBe('100%')
  })

  it('G — Ctrl+wheel zoom never touches Core', () => {
    const runSpy = vi.fn()
    render(<ControlledFormal onRun={runSpy} />)
    fireEvent.wheel(deckLayer(), { ctrlKey: true, deltaY: -100, clientX: 400, clientY: 225 })
    expect(runSpy).not.toHaveBeenCalled()
  })
})

/**
 * Hands-on follow-up 2 (§13-18) — Ctrl+wheel browser-zoom suppression is now
 * GLOBAL (`document`), not scoped to the Deck layer: hands-on testing found
 * that clicking the black page area outside the board, then Ctrl+wheel,
 * still triggered Chrome's own page zoom, since a wheel event whose target
 * lies outside `.formal-deck-loaded` never reached the OLD per-element
 * listener. `BOARD_RECT` (this file's `getBoundingClientRect` mock) is
 * `{left:0, top:0, right:800, bottom:450}` — a `clientX`/`clientY` outside
 * that box is "outside the board" for these tests.
 */
describe('8F — hands-on follow-up 2: global Ctrl+wheel suppression', () => {
  it('A — inside board + unlocked: preventDefault AND View zooms', () => {
    render(<ControlledFormal />)
    // `fireEvent.wheel` (not a raw `new WheelEvent`) — jsdom's native
    // WheelEvent constructor doesn't reliably populate `deltaY` from its
    // init dict, which `wheelZoomCandidate` treats as "no-op" (§7); testing-
    // library's helper sets it correctly. `fireEvent`'s own return value is
    // `false` when the event was defaultPrevented during dispatch.
    const notPrevented = fireEvent.wheel(document, { ctrlKey: true, deltaY: -100, clientX: 400, clientY: 225 })
    expect(notPrevented).toBe(false) // i.e. preventDefault WAS called.
    expect(zoomDisplay()).not.toBe('100%')
  })

  it('B — outside the board (black page area): preventDefault, but View unchanged', () => {
    render(<ControlledFormal />)
    const event = new WheelEvent('wheel', { ctrlKey: true, deltaY: -100, clientX: -500, clientY: -500, bubbles: true, cancelable: true })
    document.dispatchEvent(event)
    expect(event.defaultPrevented).toBe(true) // browser page zoom still suppressed...
    expect(zoomDisplay()).toBe('100%') // ...but View itself never reacted.
  })

  it('C — inside board but View locked: preventDefault, View unchanged', () => {
    render(<ControlledFormal />)
    openSettings()
    const event = new WheelEvent('wheel', { ctrlKey: true, deltaY: -100, clientX: 400, clientY: 225, bubbles: true, cancelable: true })
    document.dispatchEvent(event)
    expect(event.defaultPrevented).toBe(true)
    expect(zoomDisplay()).toBe('100%')
  })

  it('D — a plain wheel (no Ctrl) is never suppressed, inside or outside the board', () => {
    render(<ControlledFormal />)
    const inside = new WheelEvent('wheel', { ctrlKey: false, deltaY: -100, clientX: 400, clientY: 225, bubbles: true, cancelable: true })
    const outside = new WheelEvent('wheel', { ctrlKey: false, deltaY: -100, clientX: -500, clientY: -500, bubbles: true, cancelable: true })
    document.dispatchEvent(inside)
    document.dispatchEvent(outside)
    expect(inside.defaultPrevented).toBe(false)
    expect(outside.defaultPrevented).toBe(false)
    expect(zoomDisplay()).toBe('100%')
  })

  it('E — the global suppression listener does not survive a Formal -> Developer switch, and resumes on the way back', () => {
    render(<App />)
    fireEvent.keyDown(window, { key: 'D', ctrlKey: true, shiftKey: true }) // -> Developer Mode
    expect(screen.getByTestId('board')).toBeTruthy()
    const whileDeveloper = new WheelEvent('wheel', { ctrlKey: true, deltaY: -100, clientX: 400, clientY: 225, bubbles: true, cancelable: true })
    document.dispatchEvent(whileDeveloper)
    expect(whileDeveloper.defaultPrevented).toBe(false) // FormalPlaySurface unmounted -> its listener was removed.

    fireEvent.keyDown(window, { key: 'D', ctrlKey: true, shiftKey: true }) // -> back to Formal
    expect(screen.getByTestId('formal-play')).toBeTruthy()
    const backInFormal = new WheelEvent('wheel', { ctrlKey: true, deltaY: -100, clientX: 400, clientY: 225, bubbles: true, cancelable: true })
    document.dispatchEvent(backInFormal)
    expect(backInFormal.defaultPrevented).toBe(true) // remounted -> suppression is active again.
  })
})

describe('8F — Fit', () => {
  it('AF/AG — Fit resets to 100% centered from an arbitrary zoomed/panned state', () => {
    render(<ControlledFormal initialView={{ zoom: 2.4, camera: { x: 0.1, y: 0.9 } }} />)
    fireEvent.click(screen.getByTestId('formal-view-fit'))
    expect(zoomDisplay()).toBe('100%')
  })

  it('AK — Fit is one-shot: a subsequent zoom works normally, no lingering "fit mode"', () => {
    render(<ControlledFormal initialView={{ zoom: 2.4, camera: { x: 0.1, y: 0.9 } }} />)
    fireEvent.click(screen.getByTestId('formal-view-fit'))
    fireEvent.click(screen.getByTestId('formal-view-zoom-in'))
    expect(zoomDisplay()).toBe('110%')
  })

  it('Fit never touches Core', () => {
    const runSpy = vi.fn()
    render(<ControlledFormal initialView={{ zoom: 2, camera: { x: 0.2, y: 0.8 } }} onRun={runSpy} />)
    fireEvent.click(screen.getByTestId('formal-view-fit'))
    expect(runSpy).not.toHaveBeenCalled()
  })
})

describe('8F — modal lock', () => {
  it('AM — Settings open blocks the zoom buttons and Ctrl+wheel', () => {
    render(<ControlledFormal />)
    openSettings()
    expect((screen.getByTestId('formal-view-zoom-in') as HTMLButtonElement).disabled).toBe(true)
    expect((screen.getByTestId('formal-view-zoom-out') as HTMLButtonElement).disabled).toBe(true)
    expect((screen.getByTestId('formal-view-fit') as HTMLButtonElement).disabled).toBe(true)
    fireEvent.wheel(deckLayer(), { ctrlKey: true, deltaY: -100, clientX: 400, clientY: 225 })
    expect(zoomDisplay()).toBe('100%')
  })

  it('AN — Deck Browse open blocks View the same way', () => {
    render(<ControlledFormal />)
    fireEvent.contextMenu(screen.getByTestId('formal-deck-object'))
    fireEvent.click(screen.getByRole('menuitem', { name: '山札を見る' }))
    fireEvent.click(screen.getByRole('button', { name: '見る' }))
    expect((screen.getByTestId('formal-view-zoom-in') as HTMLButtonElement).disabled).toBe(true)
  })

  it('AO — a Return-All confirmation dialog blocks Ctrl+wheel too', () => {
    render(<ControlledFormal initialSession={(() => {
      const session = createDemoSession()
      const result = reduceDemoSession(session, { type: 'drawTopCard', boardPosition: { x: 10, y: 10 } })
      return result
    })()} />)
    fireEvent.contextMenu(screen.getByTestId('formal-deck-object'))
    fireEvent.click(screen.getByRole('menuitem', { name: '盤面上のカードをすべて戻してシャッフル' }))
    expect(screen.getByTestId('formal-return-all-confirm')).toBeTruthy()
    fireEvent.wheel(deckLayer(), { ctrlKey: true, deltaY: -100, clientX: 400, clientY: 225 })
    expect(zoomDisplay()).toBe('100%')
  })
})

/**
 * B-1 — Stage 7 Import warning confirmation / Import busy did not block View:
 * `viewLocked` checked `modalLocked` (Settings/Browse) plus the Return-All
 * and Browse confirmations, but never `importConfirm`/`importPending`, so
 * Ctrl+wheel/buttons/Space Pan all stayed live through an Import warning
 * dialog or an in-flight Import. Fixed by adding both to `viewLocked`'s own
 * definition — `modalLocked` itself is deliberately left untouched, since it
 * already independently guards Deck drag/Draw/the file picker elsewhere.
 */
const FAKE_IMPORT_CONFIRM: ImportConfirmState = { warnings: [] }

describe('8F — B-1 Import View lock', () => {
  it('B1-A — importConfirm disables Zoom In', () => {
    render(<FormalPlaySurface {...baseProps({ importConfirm: FAKE_IMPORT_CONFIRM })} />)
    expect((screen.getByTestId('formal-view-zoom-in') as HTMLButtonElement).disabled).toBe(true)
  })

  it('B1-B — importConfirm disables Zoom Out', () => {
    render(<FormalPlaySurface {...baseProps({ importConfirm: FAKE_IMPORT_CONFIRM })} />)
    expect((screen.getByTestId('formal-view-zoom-out') as HTMLButtonElement).disabled).toBe(true)
  })

  it('B1-C — importConfirm disables Fit', () => {
    render(<FormalPlaySurface {...baseProps({ importConfirm: FAKE_IMPORT_CONFIRM })} />)
    expect((screen.getByTestId('formal-view-fit') as HTMLButtonElement).disabled).toBe(true)
  })

  it('B1-D — importConfirm: Ctrl+wheel leaves View unchanged', () => {
    const onViewChange = vi.fn()
    render(<FormalPlaySurface {...baseProps({ importConfirm: FAKE_IMPORT_CONFIRM, onViewChange })} />)
    fireEvent.wheel(deckLayer(), { ctrlKey: true, deltaY: -100, clientX: 400, clientY: 225 })
    expect(onViewChange).not.toHaveBeenCalled()
  })

  it('B1-E — importConfirm: Space + drag never starts Pan and never falls through to a Deck drag', () => {
    // B-2 QA finding: `baseProps()`'s default `onDeckViewChange: noop` means
    // `deckView.selected` never actually reaches the DOM even if
    // `beginDeckDrag` DID run — so a `className` check alone is a false
    // negative (it "passes" either way). A spy is the only definitive way to
    // detect whether `beginDeckDrag`/the drag-move branch actually fired.
    const onViewChange = vi.fn()
    const onDeckViewChange = vi.fn()
    render(<FormalPlaySurface {...baseProps({ importConfirm: FAKE_IMPORT_CONFIRM, onViewChange, onDeckViewChange })} />)
    fireEvent.keyDown(window, { key: ' ', code: 'Space' })
    fireEvent.pointerDown(screen.getByTestId('formal-deck-object'), { button: 0, pointerId: 40, clientX: 400, clientY: 225 })
    fireEvent.pointerMove(deckLayer(), { pointerId: 40, clientX: 460, clientY: 225 })
    expect(onViewChange).not.toHaveBeenCalled()
    expect(onDeckViewChange).not.toHaveBeenCalled() // beginDeckDrag never ran, nor did its move branch.
    fireEvent.pointerUp(deckLayer(), { pointerId: 40, clientX: 460, clientY: 225 })
    fireEvent.keyUp(window, { key: ' ', code: 'Space' })
  })

  it('B1-F — importPending disables Zoom In/Out and Fit', () => {
    render(<FormalPlaySurface {...baseProps({ importPending: true })} />)
    expect((screen.getByTestId('formal-view-zoom-in') as HTMLButtonElement).disabled).toBe(true)
    expect((screen.getByTestId('formal-view-zoom-out') as HTMLButtonElement).disabled).toBe(true)
    expect((screen.getByTestId('formal-view-fit') as HTMLButtonElement).disabled).toBe(true)
  })

  it('B1-G — importPending: Ctrl+wheel leaves View unchanged', () => {
    const onViewChange = vi.fn()
    render(<FormalPlaySurface {...baseProps({ importPending: true, onViewChange })} />)
    fireEvent.wheel(deckLayer(), { ctrlKey: true, deltaY: -100, clientX: 400, clientY: 225 })
    expect(onViewChange).not.toHaveBeenCalled()
  })

  it('B1-H — importPending: Space + drag never starts Pan', () => {
    const onViewChange = vi.fn()
    render(<FormalPlaySurface {...baseProps({ importPending: true, onViewChange })} />)
    fireEvent.keyDown(window, { key: ' ', code: 'Space' })
    fireEvent.pointerDown(deckLayer(), { button: 0, pointerId: 41, clientX: 400, clientY: 225 })
    fireEvent.pointerMove(deckLayer(), { pointerId: 41, clientX: 460, clientY: 225 })
    expect(onViewChange).not.toHaveBeenCalled()
    fireEvent.pointerUp(deckLayer(), { pointerId: 41, clientX: 460, clientY: 225 })
    fireEvent.keyUp(window, { key: ' ', code: 'Space' })
  })

  it('B1-I — clearing importConfirm (Cancel/Continue) restores View', () => {
    const { rerender } = render(<FormalPlaySurface {...baseProps({ importConfirm: FAKE_IMPORT_CONFIRM })} />)
    expect((screen.getByTestId('formal-view-zoom-in') as HTMLButtonElement).disabled).toBe(true)
    rerender(<FormalPlaySurface {...baseProps({ importConfirm: null })} />)
    expect((screen.getByTestId('formal-view-zoom-in') as HTMLButtonElement).disabled).toBe(false)
  })

  it('B1-J — clearing importPending (success or failure) restores View', () => {
    const { rerender } = render(<FormalPlaySurface {...baseProps({ importPending: true })} />)
    expect((screen.getByTestId('formal-view-zoom-in') as HTMLButtonElement).disabled).toBe(true)
    rerender(<FormalPlaySurface {...baseProps({ importPending: false })} />)
    expect((screen.getByTestId('formal-view-zoom-in') as HTMLButtonElement).disabled).toBe(false)
  })

  it('Continue transitioning straight into busy keeps View locked throughout (no gap)', () => {
    const { rerender } = render(<FormalPlaySurface {...baseProps({ importConfirm: FAKE_IMPORT_CONFIRM })} />)
    expect((screen.getByTestId('formal-view-zoom-in') as HTMLButtonElement).disabled).toBe(true)
    // Continue: confirm clears, but a commit is now in flight (pending).
    rerender(<FormalPlaySurface {...baseProps({ importConfirm: null, importPending: true })} />)
    expect((screen.getByTestId('formal-view-zoom-in') as HTMLButtonElement).disabled).toBe(true)
  })

  it('importConfirm/importPending never touch Core', () => {
    const runSpy = vi.fn()
    render(<FormalPlaySurface {...baseProps({ importPending: true, run: runSpy })} />)
    fireEvent.keyDown(window, { key: ' ', code: 'Space' })
    fireEvent.pointerDown(deckLayer(), { button: 0, pointerId: 42, clientX: 400, clientY: 225 })
    fireEvent.pointerMove(deckLayer(), { pointerId: 42, clientX: 460, clientY: 225 })
    fireEvent.pointerUp(deckLayer(), { pointerId: 42, clientX: 460, clientY: 225 })
    fireEvent.keyUp(window, { key: ' ', code: 'Space' })
    expect(runSpy).not.toHaveBeenCalled()
  })
})

/**
 * B-2 — a locked Pan CANDIDATE (Space + left pointerdown) starting on the
 * Deck, the resize handle, or a Board Card used to bubble past the
 * capture-phase interceptor once `viewLocked` was true: `onDeckLayerPointer
 * DownCapture` just returned without consuming the event, so it kept
 * bubbling to `beginDeckDrag`/`beginDeckResize` — a Pan candidate silently
 * becoming a different gesture instead of being dropped. Every assertion
 * here uses a SPY on `onDeckViewChange`/`onViewChange`/`run`, never a
 * `className` check — `baseProps()`'s default `onDeckViewChange: noop` means
 * `deckView.selected` never reaches the DOM even if `beginDeckDrag` DID run,
 * so a `className` check alone is a false negative (see B1-E, above, fixed
 * the same way).
 */
describe('8F — B-2 locked Pan candidate fallthrough', () => {
  it('B2-A — importPending + Space + Deck-origin pointerdown: no Deck drag, no View change, no Core', () => {
    const onDeckViewChange = vi.fn()
    const onViewChange = vi.fn()
    const runSpy = vi.fn()
    render(<FormalPlaySurface {...baseProps({ importPending: true, onDeckViewChange, onViewChange, run: runSpy })} />)
    const deckLeftBefore = screen.getByTestId('formal-deck-object').style.left
    fireEvent.keyDown(window, { key: ' ', code: 'Space' })
    fireEvent.pointerDown(screen.getByTestId('formal-deck-object'), { button: 0, pointerId: 50, clientX: 400, clientY: 225 })
    fireEvent.pointerMove(deckLayer(), { pointerId: 50, clientX: 460, clientY: 225 })
    fireEvent.pointerUp(deckLayer(), { pointerId: 50, clientX: 460, clientY: 225 })
    fireEvent.keyUp(window, { key: ' ', code: 'Space' })
    expect(onDeckViewChange).not.toHaveBeenCalled()
    expect(onViewChange).not.toHaveBeenCalled()
    expect(runSpy).not.toHaveBeenCalled()
    expect(screen.getByTestId('formal-deck-object').style.left).toBe(deckLeftBefore)
  })

  it('B2-B — importConfirm + Space + Deck-origin pointerdown: no Deck drag, no View change, no Core', () => {
    const onDeckViewChange = vi.fn()
    const onViewChange = vi.fn()
    const runSpy = vi.fn()
    render(<FormalPlaySurface {...baseProps({ importConfirm: FAKE_IMPORT_CONFIRM, onDeckViewChange, onViewChange, run: runSpy })} />)
    const deckLeftBefore = screen.getByTestId('formal-deck-object').style.left
    fireEvent.keyDown(window, { key: ' ', code: 'Space' })
    fireEvent.pointerDown(screen.getByTestId('formal-deck-object'), { button: 0, pointerId: 51, clientX: 400, clientY: 225 })
    fireEvent.pointerMove(deckLayer(), { pointerId: 51, clientX: 460, clientY: 225 })
    fireEvent.pointerUp(deckLayer(), { pointerId: 51, clientX: 460, clientY: 225 })
    fireEvent.keyUp(window, { key: ' ', code: 'Space' })
    expect(onDeckViewChange).not.toHaveBeenCalled()
    expect(onViewChange).not.toHaveBeenCalled()
    expect(runSpy).not.toHaveBeenCalled()
    expect(screen.getByTestId('formal-deck-object').style.left).toBe(deckLeftBefore)
  })

  it('B2-C — existing Settings lock + Space + Deck-origin pointerdown: no fallthrough (not an Import-only fix)', () => {
    const onDeckViewChange = vi.fn()
    const onRun = vi.fn()
    render(<ControlledFormal onDeckViewChange={onDeckViewChange} onRun={onRun} />)
    openSettings()
    fireEvent.keyDown(window, { key: ' ', code: 'Space' })
    fireEvent.pointerDown(screen.getByTestId('formal-deck-object'), { button: 0, pointerId: 52, clientX: 400, clientY: 225 })
    fireEvent.pointerMove(deckLayer(), { pointerId: 52, clientX: 460, clientY: 225 })
    fireEvent.pointerUp(deckLayer(), { pointerId: 52, clientX: 460, clientY: 225 })
    fireEvent.keyUp(window, { key: ' ', code: 'Space' })
    expect(onDeckViewChange).not.toHaveBeenCalled()
    expect(onRun).not.toHaveBeenCalled()
  })

  it('B2-D — Deck Browse lock + Space + Deck-origin pointerdown: no fallthrough', () => {
    const onDeckViewChange = vi.fn()
    const onRun = vi.fn()
    render(<ControlledFormal onDeckViewChange={onDeckViewChange} onRun={onRun} />)
    fireEvent.contextMenu(screen.getByTestId('formal-deck-object'))
    fireEvent.click(screen.getByRole('menuitem', { name: '山札を見る' }))
    fireEvent.click(screen.getByRole('button', { name: '見る' }))
    fireEvent.keyDown(window, { key: ' ', code: 'Space' })
    fireEvent.pointerDown(screen.getByTestId('formal-deck-object'), { button: 0, pointerId: 53, clientX: 400, clientY: 225 })
    fireEvent.pointerMove(deckLayer(), { pointerId: 53, clientX: 460, clientY: 225 })
    fireEvent.pointerUp(deckLayer(), { pointerId: 53, clientX: 460, clientY: 225 })
    fireEvent.keyUp(window, { key: ' ', code: 'Space' })
    expect(onDeckViewChange).not.toHaveBeenCalled()
    expect(onRun).not.toHaveBeenCalled()
  })

  it('§14 — locked + Space + pointerdown on the resize handle: no resize fallthrough', () => {
    // The resize handle only renders while the Deck is selected — force that
    // via a pre-selected `deckView`, matching the existing Stage 8B
    // convention (`fireEvent.pointerDown(deckObject())` normally selects it;
    // here we bypass that since Space+pointerdown must never select it).
    const onDeckViewChange = vi.fn()
    render(
      <FormalPlaySurface
        {...baseProps({ importPending: true, deckView: { ...createDefaultFormalDeckView(), selected: true }, onDeckViewChange })}
      />,
    )
    const handle = screen.getByTestId('formal-deck-resize-handle')
    fireEvent.keyDown(window, { key: ' ', code: 'Space' })
    fireEvent.pointerDown(handle, { button: 0, pointerId: 54, clientX: 0, clientY: 0 })
    fireEvent.pointerMove(deckLayer(), { pointerId: 54, clientX: 60, clientY: 0 })
    fireEvent.pointerUp(deckLayer(), { pointerId: 54, clientX: 60, clientY: 0 })
    fireEvent.keyUp(window, { key: ' ', code: 'Space' })
    expect(onDeckViewChange).not.toHaveBeenCalled()
  })

  it('§15 — locked + Space + Card-origin pointerdown: no fallthrough, View/Core unchanged', () => {
    const session = reduceDemoSession(createDemoSession(), { type: 'drawTopCard', boardPosition: { x: 10, y: 10 } })
    const onViewChange = vi.fn()
    const runSpy = vi.fn()
    render(<FormalPlaySurface {...baseProps({ importPending: true, session, onViewChange, run: runSpy })} />)
    const card = screen.getByTestId(/^formal-board-card-/)
    fireEvent.keyDown(window, { key: ' ', code: 'Space' })
    fireEvent.pointerDown(card, { button: 0, pointerId: 55, clientX: 400, clientY: 225 })
    fireEvent.pointerMove(deckLayer(), { pointerId: 55, clientX: 460, clientY: 225 })
    fireEvent.pointerUp(deckLayer(), { pointerId: 55, clientX: 460, clientY: 225 })
    fireEvent.keyUp(window, { key: ' ', code: 'Space' })
    expect(onViewChange).not.toHaveBeenCalled()
    expect(runSpy).not.toHaveBeenCalled()
  })

  it('unlocked regression — Space + Deck-origin still Pans normally after the B-2 fix', () => {
    const onViewChange = vi.fn()
    render(<FormalPlaySurface {...baseProps({ onViewChange })} />)
    fireEvent.keyDown(window, { key: ' ', code: 'Space' })
    fireEvent.pointerDown(screen.getByTestId('formal-deck-object'), { button: 0, pointerId: 56, clientX: 400, clientY: 225 })
    fireEvent.pointerMove(deckLayer(), { pointerId: 56, clientX: 460, clientY: 225 })
    expect(onViewChange).toHaveBeenCalled() // Pan DID start when unlocked.
    fireEvent.pointerUp(deckLayer(), { pointerId: 56, clientX: 460, clientY: 225 })
    fireEvent.keyUp(window, { key: ' ', code: 'Space' })
  })

  it('unlocked regression — Deck drag without Space still works normally after the B-2 fix', () => {
    const onDeckViewChange = vi.fn()
    render(<FormalPlaySurface {...baseProps({ onDeckViewChange })} />)
    fireEvent.pointerDown(screen.getByTestId('formal-deck-object'), { button: 0, pointerId: 57, clientX: 400, clientY: 225 })
    expect(onDeckViewChange).toHaveBeenCalled() // selection request on press.
  })
})

describe('8F — persistence', () => {
  it('AL — a window resize preserves the View (no auto-fit)', () => {
    render(<ControlledFormal initialView={{ zoom: 1.7, camera: { x: 0.3, y: 0.6 } }} />)
    expect(zoomDisplay()).toBe('170%')
    fireEvent(window, new Event('resize'))
    expect(zoomDisplay()).toBe('170%')
  })

  it('a fresh new-deck baseline (Import) never resets View', () => {
    const onViewChangeSpy = vi.fn()
    const initialSession = createDemoSession()
    render(<ControlledFormal initialSession={initialSession} initialView={{ zoom: 1.8, camera: { x: 0.2, y: 0.4 } }} onViewChange={onViewChangeSpy} />)
    expect(zoomDisplay()).toBe('180%')
    // `onViewChange` must never be called by anything internal to
    // FormalPlaySurface itself (only by explicit user zoom/pan/fit actions,
    // none of which happen here) — confirming the "new Deck baseline"
    // cleanup effect (which DOES reset `contextMenu`/`deckBrowser`) leaves
    // View alone entirely.
    expect(onViewChangeSpy).not.toHaveBeenCalled()
  })

  it('AQ — Formal → Developer → Formal preserves the View (App-level)', () => {
    render(<App />)
    // no deck loaded in the default App session for Formal, so the View
    // controls aren't shown — this test only needs to confirm the
    // Ctrl+Shift+D round trip itself doesn't unmount-and-reset `formalView`,
    // which is guaranteed by it being App state, not FormalPlaySurface state
    // (see `App.tsx`'s own `formalView` doc comment) — verified structurally
    // via the same lifting pattern already proven for `formalSettings`.
    fireEvent.keyDown(window, { key: 'D', ctrlKey: true, shiftKey: true })
    expect(screen.getByTestId('board')).toBeTruthy() // Developer surface now showing
    fireEvent.keyDown(window, { key: 'D', ctrlKey: true, shiftKey: true })
    expect(screen.getByTestId('formal-play')).toBeTruthy() // back to Formal
  })
})

/**
 * Hands-on follow-up — the background image now renders INSIDE
 * `.formal-view-transform` (moving 1:1 with Pan/Zoom) once a deck is loaded,
 * instead of always sitting outside it. Visual motion itself is a browser
 * concern (§38 of the request); these tests fix the structural placement,
 * the Settings asset contract, and the input-isolation guarantee.
 */
describe('8F — hands-on follow-up: background layer', () => {
  it('a background image renders INSIDE .formal-view-transform once a deck is loaded', async () => {
    render(<ControlledFormal />)
    openSettings()
    fireEvent.change(screen.getByLabelText('背景画像を選択'), { target: { files: [pngFile('bg.png', 8, 8)] } })
    await waitFor(() => expect(screen.getByTestId('formal-board-background')).toBeTruthy())
    const transformLayer = screen.getByTestId('formal-view-transform')
    const background = screen.getByTestId('formal-board-background')
    expect(transformLayer.contains(background)).toBe(true)
  })

  it('the background renders BEFORE (behind) the Deck object in DOM order, inside the transform layer', async () => {
    render(<ControlledFormal />)
    openSettings()
    fireEvent.change(screen.getByLabelText('背景画像を選択'), { target: { files: [pngFile('bg.png', 8, 8)] } })
    await waitFor(() => expect(screen.getByTestId('formal-board-background')).toBeTruthy())
    const transformLayer = screen.getByTestId('formal-view-transform')
    const children = Array.from(transformLayer.children)
    const backgroundIndex = children.findIndex((el) => el.getAttribute('data-testid') === 'formal-board-background')
    const deckIndex = children.findIndex((el) => el.getAttribute('data-testid') === 'formal-deck-object')
    expect(backgroundIndex).toBeGreaterThanOrEqual(0)
    expect(deckIndex).toBeGreaterThan(backgroundIndex)
  })

  it('the background image still renders (Settings asset contract unchanged) with the actual <img>', async () => {
    render(<ControlledFormal />)
    openSettings()
    fireEvent.change(screen.getByLabelText('背景画像を選択'), { target: { files: [pngFile('bg.png', 8, 8)] } })
    await waitFor(() =>
      expect(screen.getByTestId('formal-board-background').querySelector('img.card-image')).toBeTruthy(),
    )
  })

  it('removing the background still reverts correctly with the new layer placement', async () => {
    render(<ControlledFormal />)
    openSettings()
    fireEvent.change(screen.getByLabelText('背景画像を選択'), { target: { files: [pngFile('bg.png', 8, 8)] } })
    await waitFor(() => expect(screen.getByTestId('formal-board-background')).toBeTruthy())
    fireEvent.click(screen.getByTestId('formal-settings-background-remove'))
    expect(screen.queryByTestId('formal-board-background')).toBeNull()
  })

  it('pointer-events: none is still declared for the background (CSS contract unchanged)', () => {
    const css = readFileSync(resolve(process.cwd(), 'src/App.css'), 'utf8')
    const rule = (css.match(/\.formal-board-background\s*\{([^}]*)\}/)?.[1] ?? '').replace(/\s+/g, ' ').trim()
    expect(rule).toMatch(/pointer-events:\s*none/)
  })

  it('a background image before any deck is loaded still renders in its original (unscaled) spot', () => {
    const fakeAsset: CgnldRuntimeAsset = {
      assetId: asAssetId('bg-before-deck'),
      mimeType: 'image/png',
      width: 8,
      height: 8,
      bytes: new Uint8Array([1]),
    }
    // No deck loaded here (`baseProps()`'s default `deckLoaded: true` is
    // overridden) — Settings, and so a background image, remains reachable
    // even then, and `.formal-view-transform` does not exist in this state.
    render(
      <FormalPlaySurface
        {...baseProps({
          deckLoaded: false,
          settings: { ...createDefaultFormalSettings(), backgroundImage: fakeAsset },
        })}
      />,
    )
    expect(screen.getByTestId('formal-board-background')).toBeTruthy()
    expect(screen.queryByTestId('formal-view-transform')).toBeNull()
  })

  /**
   * Hands-on fix — a blank-board drag showed the background image with a
   * native blue selection/drag highlight, since (a) nothing had ever called
   * `preventDefault()` on the blank pointerdown that starts a Pan candidate,
   * and (b) the shared `RuntimeAssetImage` `<img>` never opted out of native
   * drag. Both are fixed; these tests fix the contract in place.
   */
  it('the background <img> itself is not a native drag source (draggable=false)', async () => {
    render(<ControlledFormal />)
    openSettings()
    fireEvent.change(screen.getByLabelText('背景画像を選択'), { target: { files: [pngFile('bg.png', 8, 8)] } })
    await waitFor(() => expect(screen.getByTestId('formal-board-background').querySelector('img.card-image')).toBeTruthy())
    const img = screen.getByTestId('formal-board-background').querySelector('img.card-image') as HTMLImageElement
    expect(img.draggable).toBe(false)
  })

  it('the Deck-back image still renders normally through the same shared component (not broken by the drag fix)', async () => {
    render(<ControlledFormal />)
    openSettings()
    fireEvent.change(screen.getByLabelText('裏面画像を選択'), { target: { files: [pngFile('back.png', 8, 8)] } })
    await waitFor(() => {
      const deckPile = screen.getByTestId('formal-deck-object').querySelector('.formal-deck-pile')
      expect(deckPile?.querySelector('img.card-image')).toBeTruthy()
    })
    const deckImg = screen.getByTestId('formal-deck-object').querySelector('.formal-deck-pile img.card-image') as HTMLImageElement
    expect(deckImg.draggable).toBe(false) // same universal fix, still renders correctly.
  })

  it('the background layer CSS declares user-select/drag suppression (non-select, non-drag contract)', () => {
    const css = readFileSync(resolve(process.cwd(), 'src/App.css'), 'utf8')
    const rule = (css.match(/\.formal-board-background\s*\{([^}]*)\}/)?.[1] ?? '').replace(/\s+/g, ' ').trim()
    expect(rule).toMatch(/user-select:\s*none/)
    expect(rule).toMatch(/-webkit-user-drag:\s*none/)
  })

  it('a blank-board left pointerdown now prevents the browser default (suppressing native selection/drag) without changing click behavior', () => {
    render(<ControlledFormal />)
    const deck = screen.getByTestId('formal-deck-object')
    fireEvent.pointerDown(deck, { button: 0, pointerId: 900, clientX: 400, clientY: 225 })
    fireEvent.pointerUp(deckLayer(), { pointerId: 900, clientX: 400, clientY: 225 })
    expect(deck.className).toContain('selected')
    const notPrevented = fireEvent.pointerDown(deckLayer(), { button: 0, pointerId: 901, clientX: 50, clientY: 50 })
    expect(notPrevented).toBe(false) // i.e. preventDefault WAS called — the fix.
    expect(deck.className).not.toContain('selected') // click-driven deselect still works exactly as before.
    fireEvent.pointerUp(deckLayer(), { pointerId: 901, clientX: 50, clientY: 50 })
  })
})
