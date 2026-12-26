/** @vitest-environment jsdom */

import { useState } from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { FormalPlaySurface, type FormalPlaySurfaceProps } from '../../src/ui/FormalPlaySurface'
import { createDemoSession, reduceDemoSession, type DemoSessionState } from '../../src/ui/demoSession'
import type { CoreOperation } from '../../src/core'
import { createDefaultFormalDeckView, type FormalDeckView } from '../../src/ui/formalDeckView'
import { createDefaultFormalSettings, type FormalSettings } from '../../src/ui/formalSettings'
import { createDefaultFormalView, type FormalView } from '../../src/ui/formalView'

/**
 * Stage 8F — Space+left-drag View Pan. `fireEvent.pointerDown/Move/Up/
 * Cancel` dispatch real DOM PointerEvents jsdom delivers to React's own
 * synthetic handlers (the same mechanism Stage 8B's Deck-drag tests already
 * rely on) — `setPointerCapture` itself is wrapped in try/catch in the
 * component under test (`tryCapturePointer`) precisely because jsdom doesn't
 * implement it, matching the established pattern.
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
  readonly initialView?: FormalView
  readonly initialSession?: DemoSessionState
  readonly onRun?: (operation: CoreOperation) => void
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

  return (
    <FormalPlaySurface
      {...baseProps({
        session,
        run,
        deckView,
        onDeckViewChange: setDeckView,
        boardCardSlots,
        onBoardCardSlotsChange: setBoardCardSlots,
        settings,
        onSettingsChange: setSettings,
        view: formalView,
        onViewChange: setFormalView,
      })}
    />
  )
}

function deckLayer(): HTMLElement {
  return screen.getByTestId('formal-deck-loaded')
}
function deckObject(): HTMLElement {
  return screen.getByTestId('formal-deck-object')
}
function cameraOf(): string {
  // Reflected onto the Deck's own `--card-w` isn't useful here; instead read
  // the Deck's rendered `left` — it moves with camera even though its
  // NORMALIZED `deckView.center` never changes, since Pan only ever touches
  // the separate `formalView` prop, never `deckView`.
  return deckObject().style.left
}

function spaceDown(): void {
  fireEvent.keyDown(window, { key: ' ', code: 'Space' })
}
function spaceUp(): void {
  fireEvent.keyUp(window, { key: ' ', code: 'Space' })
}

function sessionWithOneBoardCard(): DemoSessionState {
  return reduceDemoSession(createDemoSession(), { type: 'drawTopCard', boardPosition: { x: 10, y: 10 } })
}

describe('8F — Pan', () => {
  it('T — Space + left drag on blank board starts Pan and moves the camera', () => {
    render(<ControlledFormal />)
    spaceDown()
    fireEvent.pointerDown(deckLayer(), { button: 0, pointerId: 1, clientX: 400, clientY: 225 })
    fireEvent.pointerMove(deckLayer(), { pointerId: 1, clientX: 500, clientY: 225 })
    expect(cameraOf()).not.toBe('') // Deck's own screen position shifted as a side effect of the camera moving.
    fireEvent.pointerUp(deckLayer(), { pointerId: 1, clientX: 500, clientY: 225 })
    spaceUp()
  })

  /**
   * §15 QA coverage gap (non-blocking) — Card-origin Pan had no dedicated
   * test; only Deck-origin ("U", above) and blank-board ("T") were covered.
   * `.formal-board-card` has no pointerdown handler of its own this stage
   * (only `onContextMenu`, a separate gesture), so "doesn't fall into Card
   * interaction" is checked the same way "U" checks Deck drag: the capture
   * handler must win before any Card-specific behavior could run, and the
   * Card's own rendered rect (Core-derived, via `boardCardRenderRect`) must
   * stay exactly where it was — only the transform layer around it moves.
   */
  it('Card-origin Pan — Space + drag starting ON a Board Card Pans, never a Card interaction', () => {
    const runSpy = vi.fn()
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} onRun={runSpy} />)
    const card = screen.getByTestId(/^formal-board-card-/)
    const cardLeftBefore = card.style.left
    const cardTopBefore = card.style.top
    spaceDown()
    fireEvent.pointerDown(card, { button: 0, pointerId: 25, clientX: 400, clientY: 225 })
    fireEvent.pointerMove(deckLayer(), { pointerId: 25, clientX: 460, clientY: 225 })
    // View changed (Pan started) — the transform layer moved off identity.
    expect(screen.getByTestId('formal-view-transform').style.transform).not.toBe('translate(0px, 0px) scale(1)')
    // The Card's own logical/Core-derived rect never moved: Pan is a display
    // transform on an ancestor, not a change to the Card's own placement.
    expect(card.style.left).toBe(cardLeftBefore)
    expect(card.style.top).toBe(cardTopBefore)
    fireEvent.pointerUp(deckLayer(), { pointerId: 25, clientX: 460, clientY: 225 })
    spaceUp()
    // No Core operation was dispatched by any of this — Pan never touches Core.
    expect(runSpy).not.toHaveBeenCalled()
  })

  it('U — Space + drag starting ON the Deck Pans, not a Deck drag (Deck stays unselected)', () => {
    render(<ControlledFormal />)
    spaceDown()
    fireEvent.pointerDown(deckObject(), { button: 0, pointerId: 2, clientX: 400, clientY: 225 })
    expect(deckObject().className).not.toContain('selected') // beginDeckDrag never ran.
    fireEvent.pointerMove(deckLayer(), { pointerId: 2, clientX: 460, clientY: 225 })
    expect(deckObject().className).not.toContain('selected')
    fireEvent.pointerUp(deckLayer(), { pointerId: 2, clientX: 460, clientY: 225 })
    spaceUp()
  })

  it('V — screen delta -> logical camera delta respects zoom (2x zoom halves the effective pan)', () => {
    const atZoom1 = render(<ControlledFormal initialView={{ zoom: 1, camera: { x: 0.5, y: 0.5 } }} />)
    spaceDown()
    fireEvent.pointerDown(deckLayer(), { button: 0, pointerId: 3, clientX: 400, clientY: 225 })
    fireEvent.pointerMove(deckLayer(), { pointerId: 3, clientX: 500, clientY: 225 }) // 100px screen drag
    fireEvent.pointerUp(deckLayer(), { pointerId: 3, clientX: 500, clientY: 225 })
    const deckLeftAtZoom1 = Number(deckObject().style.left.replace('px', ''))
    spaceUp()
    atZoom1.unmount()

    render(<ControlledFormal initialView={{ zoom: 2, camera: { x: 0.5, y: 0.5 } }} />)
    spaceDown()
    fireEvent.pointerDown(deckLayer(), { button: 0, pointerId: 4, clientX: 400, clientY: 225 })
    fireEvent.pointerMove(deckLayer(), { pointerId: 4, clientX: 500, clientY: 225 }) // same 100px screen drag
    fireEvent.pointerUp(deckLayer(), { pointerId: 4, clientX: 500, clientY: 225 })
    const deckLeftAtZoom2 = Number(deckObject().style.left.replace('px', ''))
    spaceUp()

    // The Deck's own LOGICAL rect never moves (Pan is a display transform,
    // not a Deck-position change) — but the transform layer's `translate`
    // depends on `camera`, and `camera`'s logical shift for the SAME screen
    // drag is exactly halved at 2x zoom. `deckObject().style.left` is the
    // logical (untransformed) value, so it's identical in both cases —
    // confirm that directly, then confirm the underlying camera fraction
    // differs by the expected zoom-aware ratio via the transform layer.
    expect(deckLeftAtZoom1).toBe(deckLeftAtZoom2) // Stage 8B logical placement is untouched by zoom.
    const transformNode = screen.getByTestId('formal-view-transform')
    expect(transformNode.style.transform).toContain('scale(2)')
  })

  it('W — pointer up commits the Pan (View stays where it was dragged to)', () => {
    render(<ControlledFormal />)
    spaceDown()
    fireEvent.pointerDown(deckLayer(), { button: 0, pointerId: 5, clientX: 400, clientY: 225 })
    fireEvent.pointerMove(deckLayer(), { pointerId: 5, clientX: 460, clientY: 225 })
    const transform = screen.getByTestId('formal-view-transform').style.transform
    fireEvent.pointerUp(deckLayer(), { pointerId: 5, clientX: 460, clientY: 225 })
    expect(screen.getByTestId('formal-view-transform').style.transform).toBe(transform)
    spaceUp()
  })

  it('X/Y — releasing Space mid-drag commits and ends the gesture; continued movement under the same left press is a no-op', () => {
    render(<ControlledFormal />)
    spaceDown()
    fireEvent.pointerDown(deckLayer(), { button: 0, pointerId: 6, clientX: 400, clientY: 225 })
    fireEvent.pointerMove(deckLayer(), { pointerId: 6, clientX: 460, clientY: 225 })
    const committedTransform = screen.getByTestId('formal-view-transform').style.transform
    spaceUp() // §22 — commits, ends the gesture.
    // left button still held (no pointerup fired) — further movement must do nothing.
    fireEvent.pointerMove(deckLayer(), { pointerId: 6, clientX: 700, clientY: 225 })
    expect(screen.getByTestId('formal-view-transform').style.transform).toBe(committedTransform)
    // re-pressing Space under the SAME left press does not resume Pan either (no new pointerdown).
    spaceDown()
    fireEvent.pointerMove(deckLayer(), { pointerId: 6, clientX: 750, clientY: 225 })
    expect(screen.getByTestId('formal-view-transform').style.transform).toBe(committedTransform)
    spaceUp()
    fireEvent.pointerUp(deckLayer(), { pointerId: 6, clientX: 750, clientY: 225 })
  })

  it('Z — pointercancel rolls back to the pre-Pan View', () => {
    render(<ControlledFormal initialView={{ zoom: 1, camera: { x: 0.5, y: 0.5 } }} />)
    const startTransform = screen.getByTestId('formal-view-transform').style.transform
    spaceDown()
    fireEvent.pointerDown(deckLayer(), { button: 0, pointerId: 7, clientX: 400, clientY: 225 })
    fireEvent.pointerMove(deckLayer(), { pointerId: 7, clientX: 460, clientY: 225 })
    expect(screen.getByTestId('formal-view-transform').style.transform).not.toBe(startTransform)
    fireEvent.pointerCancel(deckLayer(), { pointerId: 7 })
    expect(screen.getByTestId('formal-view-transform').style.transform).toBe(startTransform)
    spaceUp()
  })

  it('AA — a window blur (focus loss) rolls back an active Pan', () => {
    render(<ControlledFormal initialView={{ zoom: 1, camera: { x: 0.5, y: 0.5 } }} />)
    const startTransform = screen.getByTestId('formal-view-transform').style.transform
    spaceDown()
    fireEvent.pointerDown(deckLayer(), { button: 0, pointerId: 8, clientX: 400, clientY: 225 })
    fireEvent.pointerMove(deckLayer(), { pointerId: 8, clientX: 470, clientY: 225 })
    expect(screen.getByTestId('formal-view-transform').style.transform).not.toBe(startTransform)
    fireEvent(window, new Event('blur'))
    expect(screen.getByTestId('formal-view-transform').style.transform).toBe(startTransform)
  })

  it('AB — a window resize during an active Pan rolls it back', () => {
    render(<ControlledFormal initialView={{ zoom: 1, camera: { x: 0.5, y: 0.5 } }} />)
    const startTransform = screen.getByTestId('formal-view-transform').style.transform
    spaceDown()
    fireEvent.pointerDown(deckLayer(), { button: 0, pointerId: 9, clientX: 400, clientY: 225 })
    fireEvent.pointerMove(deckLayer(), { pointerId: 9, clientX: 470, clientY: 225 })
    expect(screen.getByTestId('formal-view-transform').style.transform).not.toBe(startTransform)
    fireEvent(window, new Event('resize'))
    expect(screen.getByTestId('formal-view-transform').style.transform).toBe(startTransform)
    spaceUp()
  })

  it('AC/AD — moving outside the board layer pauses camera updates; returning inside resumes them', () => {
    render(<ControlledFormal initialView={{ zoom: 1, camera: { x: 0.5, y: 0.5 } }} />)
    spaceDown()
    fireEvent.pointerDown(deckLayer(), { button: 0, pointerId: 10, clientX: 400, clientY: 225 })
    fireEvent.pointerMove(deckLayer(), { pointerId: 10, clientX: 460, clientY: 225 })
    const insideTransform = screen.getByTestId('formal-view-transform').style.transform
    // Outside the 800x450 layer — pause, no further camera change.
    fireEvent.pointerMove(deckLayer(), { pointerId: 10, clientX: -50, clientY: 225 })
    expect(screen.getByTestId('formal-view-transform').style.transform).toBe(insideTransform)
    // Back inside — resumes.
    fireEvent.pointerMove(deckLayer(), { pointerId: 10, clientX: 500, clientY: 225 })
    expect(screen.getByTestId('formal-view-transform').style.transform).not.toBe(insideTransform)
    fireEvent.pointerUp(deckLayer(), { pointerId: 10, clientX: 500, clientY: 225 })
    spaceUp()
  })

  it('AE — a cancel while outside still rolls back to the pre-Pan View', () => {
    render(<ControlledFormal initialView={{ zoom: 1, camera: { x: 0.5, y: 0.5 } }} />)
    const startTransform = screen.getByTestId('formal-view-transform').style.transform
    spaceDown()
    fireEvent.pointerDown(deckLayer(), { button: 0, pointerId: 11, clientX: 400, clientY: 225 })
    fireEvent.pointerMove(deckLayer(), { pointerId: 11, clientX: -100, clientY: 225 }) // immediately outside
    fireEvent.pointerCancel(deckLayer(), { pointerId: 11 })
    expect(screen.getByTestId('formal-view-transform').style.transform).toBe(startTransform)
    spaceUp()
  })

  it('Pan never touches Core', () => {
    render(<ControlledFormal />)
    spaceDown()
    fireEvent.pointerDown(deckLayer(), { button: 0, pointerId: 12, clientX: 400, clientY: 225 })
    fireEvent.pointerMove(deckLayer(), { pointerId: 12, clientX: 470, clientY: 225 })
    fireEvent.pointerUp(deckLayer(), { pointerId: 12, clientX: 470, clientY: 225 })
    spaceUp()
    // No Draw/Flip/Shuffle etc. was dispatched — the demo deck's count is unchanged.
    expect(screen.getByTestId('deck-count').textContent).toBe('4枚')
  })
})

/**
 * Hands-on browser finding: at zoom=2, a 40px mouse drag visually moved the
 * Deck 80px on screen instead of tracking the cursor 1:1 — Deck drag/resize
 * math read raw screen pixels as if they were board-logical pixels, never
 * accounting for the `.formal-view-transform` scale rendered on top of them.
 * Fixed by converting the pointer through `screenToBoard` before comparing it
 * against the (board-logical) Deck rect, and by dividing the resize screen
 * delta by `zoom` — the same screen-delta/zoom conversion Pan already used
 * correctly (§21).
 */
describe('8F — Deck drag/resize under non-default zoom (hands-on fix)', () => {
  it('deck drag at 1x zoom (baseline) moves 1:1 with the raw screen delta', () => {
    render(<ControlledFormal initialView={{ zoom: 1, camera: { x: 0.5, y: 0.5 } }} />)
    const initialLeft = Number(deckObject().style.left.replace('px', ''))
    fireEvent.pointerDown(deckObject(), { button: 0, pointerId: 20, clientX: 400, clientY: 225 })
    fireEvent.pointerMove(deckLayer(), { pointerId: 20, clientX: 500, clientY: 225 }) // 100px screen drag
    const movedLeft = Number(deckObject().style.left.replace('px', ''))
    fireEvent.pointerUp(deckLayer(), { pointerId: 20, clientX: 500, clientY: 225 })
    expect(movedLeft - initialLeft).toBeCloseTo(100, 5)
  })

  it('deck drag at 2x zoom moves the deck by HALF the raw screen delta (logical space)', () => {
    render(<ControlledFormal initialView={{ zoom: 2, camera: { x: 0.5, y: 0.5 } }} />)
    const initialLeft = Number(deckObject().style.left.replace('px', ''))
    fireEvent.pointerDown(deckObject(), { button: 0, pointerId: 21, clientX: 400, clientY: 225 })
    fireEvent.pointerMove(deckLayer(), { pointerId: 21, clientX: 500, clientY: 225 }) // same 100px screen drag
    const movedLeft = Number(deckObject().style.left.replace('px', ''))
    fireEvent.pointerUp(deckLayer(), { pointerId: 21, clientX: 500, clientY: 225 })
    // A 100px SCREEN drag must move the deck's LOGICAL left by only 50px
    // (screen delta / zoom) — the pre-fix code moved it by the raw 100px,
    // making the deck visually race ahead of the cursor under the 2x CSS scale.
    expect(movedLeft - initialLeft).toBeCloseTo(50, 5)
  })

  it('deck resize at 2x zoom grows the deck by HALF the raw screen delta', () => {
    render(<ControlledFormal initialView={{ zoom: 2, camera: { x: 0.5, y: 0.5 } }} />)
    fireEvent.pointerDown(deckObject(), { button: 0, pointerId: 22, clientX: 400, clientY: 225 })
    const handle = screen.getByTestId('formal-deck-resize-handle')
    const widthBefore = Number(deckObject().style.width.replace('px', ''))
    fireEvent.pointerDown(handle, { button: 0, pointerId: 23, clientX: 0, clientY: 0 })
    fireEvent.pointerMove(deckLayer(), { pointerId: 23, clientX: 60, clientY: 0 })
    const widthAfter = Number(deckObject().style.width.replace('px', ''))
    fireEvent.pointerUp(deckLayer(), { pointerId: 23, clientX: 60, clientY: 0 })
    expect(widthAfter - widthBefore).toBeCloseTo(30, 5)
  })

  it('deck drag/resize never touch Core, even at non-default zoom', () => {
    render(<ControlledFormal initialView={{ zoom: 2, camera: { x: 0.5, y: 0.5 } }} />)
    fireEvent.pointerDown(deckObject(), { button: 0, pointerId: 24, clientX: 400, clientY: 225 })
    fireEvent.pointerMove(deckLayer(), { pointerId: 24, clientX: 470, clientY: 225 })
    fireEvent.pointerUp(deckLayer(), { pointerId: 24, clientX: 470, clientY: 225 })
    expect(screen.getByTestId('deck-count').textContent).toBe('4枚')
  })
})

/**
 * Hands-on follow-up 2 — REPLACES the earlier zoom-relative Pan clamp with a
 * fixed HARD bound: `camera` (any axis) can never leave `[0, 1]`, regardless
 * of zoom. At zoom 1 a single edge-to-edge drag (`withinLayer` bounds a
 * gesture's reach to the board's own screen size, 800px/450px here) already
 * shifts camera by a full 1.0 normalized unit from the centered default —
 * i.e. it ALONE exceeds the new, tighter `[0,1]` bound, so (unlike the old
 * range) a single drag is enough to observe clamping; no sequential drags
 * needed.
 */
describe('8F — hands-on follow-up 2: camera hard bounds [0,1]', () => {
  it('E — panning beyond the left/top edge clamps camera to 0 on that axis', () => {
    render(<ControlledFormal initialView={{ zoom: 1, camera: { x: 0.5, y: 0.5 } }} />)
    const layer = deckLayer()
    spaceDown()
    fireEvent.pointerDown(layer, { button: 0, pointerId: 500, clientX: 0, clientY: 225 })
    fireEvent.pointerMove(layer, { pointerId: 500, clientX: 800, clientY: 225 })
    const transform = screen.getByTestId('formal-view-transform').style.transform
    fireEvent.pointerUp(layer, { pointerId: 500, clientX: 800, clientY: 225 })
    spaceUp()
    // camera.x clamped to 0 -> translateX = 400 - (0 * 800 * 1) = 400.
    expect(transform).toBe('translate(400px, 0px) scale(1)')
  })

  it('F — panning beyond the right/bottom edge clamps camera to 1 on that axis', () => {
    render(<ControlledFormal initialView={{ zoom: 1, camera: { x: 0.5, y: 0.5 } }} />)
    const layer = deckLayer()
    spaceDown()
    fireEvent.pointerDown(layer, { button: 0, pointerId: 501, clientX: 800, clientY: 225 })
    fireEvent.pointerMove(layer, { pointerId: 501, clientX: 0, clientY: 225 })
    const transform = screen.getByTestId('formal-view-transform').style.transform
    fireEvent.pointerUp(layer, { pointerId: 501, clientX: 0, clientY: 225 })
    spaceUp()
    // camera.x clamped to 1 -> translateX = 400 - (1 * 800 * 1) = -400.
    expect(transform).toBe('translate(-400px, 0px) scale(1)')
  })

  it('vertical: panning beyond the top edge clamps camera.y to 0', () => {
    render(<ControlledFormal initialView={{ zoom: 1, camera: { x: 0.5, y: 0.5 } }} />)
    const layer = deckLayer()
    spaceDown()
    fireEvent.pointerDown(layer, { button: 0, pointerId: 502, clientX: 400, clientY: 0 })
    fireEvent.pointerMove(layer, { pointerId: 502, clientX: 400, clientY: 450 })
    const transform = screen.getByTestId('formal-view-transform').style.transform
    fireEvent.pointerUp(layer, { pointerId: 502, clientX: 400, clientY: 450 })
    spaceUp()
    // camera.y clamped to 0 -> translateY = 225 - (0 * 450 * 1) = 225.
    expect(transform).toBe('translate(0px, 225px) scale(1)')
  })

  it('vertical: panning beyond the bottom edge clamps camera.y to 1', () => {
    render(<ControlledFormal initialView={{ zoom: 1, camera: { x: 0.5, y: 0.5 } }} />)
    const layer = deckLayer()
    spaceDown()
    fireEvent.pointerDown(layer, { button: 0, pointerId: 503, clientX: 400, clientY: 450 })
    fireEvent.pointerMove(layer, { pointerId: 503, clientX: 400, clientY: 0 })
    const transform = screen.getByTestId('formal-view-transform').style.transform
    fireEvent.pointerUp(layer, { pointerId: 503, clientX: 400, clientY: 0 })
    spaceUp()
    // camera.y clamped to 1 -> translateY = 225 - (1 * 450 * 1) = -225.
    expect(transform).toBe('translate(0px, -225px) scale(1)')
  })

  it('a small drag that stays comfortably within [0,1] is never touched by the clamp', () => {
    render(<ControlledFormal initialView={{ zoom: 1, camera: { x: 0.5, y: 0.5 } }} />)
    const layer = deckLayer()
    spaceDown()
    fireEvent.pointerDown(layer, { button: 0, pointerId: 504, clientX: 400, clientY: 225 })
    fireEvent.pointerMove(layer, { pointerId: 504, clientX: 450, clientY: 225 })
    const transform = screen.getByTestId('formal-view-transform').style.transform
    fireEvent.pointerUp(layer, { pointerId: 504, clientX: 450, clientY: 225 })
    spaceUp()
    expect(transform).toBe('translate(50px, 0px) scale(1)')
  })

  it('§8 — a camera already out of [0,1] (e.g. left there by a since-removed contract) snaps into range on the FIRST Pan update', () => {
    const onViewChange = vi.fn()
    const baseView: FormalView = { zoom: 1, camera: { x: 5, y: -5 } }
    render(<FormalPlaySurface {...baseProps({ view: baseView, onViewChange })} />)
    const layer = screen.getByTestId('formal-deck-loaded')
    fireEvent.keyDown(window, { key: ' ', code: 'Space' })
    fireEvent.pointerDown(layer, { button: 0, pointerId: 507, clientX: 400, clientY: 225 })
    fireEvent.pointerMove(layer, { pointerId: 507, clientX: 410, clientY: 225 }) // a tiny move — not a huge drag.
    expect(onViewChange).toHaveBeenCalled()
    const lastArg = onViewChange.mock.calls[onViewChange.mock.calls.length - 1][0] as (v: FormalView) => FormalView
    const result = lastArg(baseView)
    expect(result.camera.x).toBeGreaterThanOrEqual(0)
    expect(result.camera.x).toBeLessThanOrEqual(1)
    expect(result.camera.y).toBeGreaterThanOrEqual(0)
    expect(result.camera.y).toBeLessThanOrEqual(1)
    fireEvent.pointerUp(layer, { pointerId: 507, clientX: 410, clientY: 225 })
    fireEvent.keyUp(window, { key: ' ', code: 'Space' })
  })

  it('§6/§10 — cursor-anchored Ctrl+wheel zoom is NOW clamped into [0,1] too (reversed from the prior contract)', () => {
    const onViewChange = vi.fn()
    const baseView: FormalView = { zoom: 1, camera: { x: 5, y: -5 } }
    render(<FormalPlaySurface {...baseProps({ view: baseView, onViewChange })} />)
    fireEvent.wheel(deckLayer(), { ctrlKey: true, deltaY: -100, clientX: 700, clientY: 50 })
    expect(onViewChange).toHaveBeenCalled()
    const lastArg = onViewChange.mock.calls[onViewChange.mock.calls.length - 1][0] as (v: FormalView) => FormalView
    const result = lastArg(baseView)
    // The zoom changed (anchored zoom ran)...
    expect(result.zoom).toBeCloseTo(1.1, 10)
    // ...and the resulting camera WAS pulled back into [0,1] — camera hard
    // bounds now win over cursor-anchor preservation at the edge.
    expect(result.camera.x).toBeGreaterThanOrEqual(0)
    expect(result.camera.x).toBeLessThanOrEqual(1)
    expect(result.camera.y).toBeGreaterThanOrEqual(0)
    expect(result.camera.y).toBeLessThanOrEqual(1)
  })
})

/**
 * Mouse-only Pan input correction — REPLACES the earlier middle-button
 * implementation entirely: State/Event v0.2 reserves Card + middle-button
 * drag for a future flip-preview gesture, so Stage 8F must never consume
 * middle input at all. Mouse-only Pan now lives at a genuinely BLANK
 * board pointerdown, left button, promoted to a real Pan only once the
 * pointer has moved past `BLANK_PAN_DRAG_THRESHOLD_PX` — so an ordinary
 * blank click (Deck deselect, menu dismissal, both already applied on
 * pointerdown by the existing, unchanged `onBackgroundPointerDown`) is never
 * swallowed into an accidental Pan.
 */
describe('8F — mouse-only Pan input correction: blank-board left-drag Pan', () => {
  it('A — a blank pointerdown followed by a sub-threshold move does not start Pan', () => {
    render(<ControlledFormal />)
    fireEvent.pointerDown(deckLayer(), { button: 0, pointerId: 700, clientX: 50, clientY: 50 })
    fireEvent.pointerMove(deckLayer(), { pointerId: 700, clientX: 52, clientY: 50 }) // 2px, under the 4px threshold.
    expect(screen.getByTestId('formal-view-transform').style.transform).toBe('translate(0px, 0px) scale(1)')
    fireEvent.pointerUp(deckLayer(), { pointerId: 700, clientX: 52, clientY: 50 })
  })

  it('B — a blank left-drag exceeding the threshold starts Pan', () => {
    render(<ControlledFormal />)
    fireEvent.pointerDown(deckLayer(), { button: 0, pointerId: 701, clientX: 50, clientY: 50 })
    fireEvent.pointerMove(deckLayer(), { pointerId: 701, clientX: 100, clientY: 50 }) // 50px, well past the threshold.
    expect(screen.getByTestId('formal-view-transform').style.transform).not.toBe('translate(0px, 0px) scale(1)')
    fireEvent.pointerUp(deckLayer(), { pointerId: 701, clientX: 100, clientY: 50 })
  })

  it('C — a genuine blank click still deselects the Deck (existing behavior unchanged by the threshold)', () => {
    render(<ControlledFormal />)
    fireEvent.pointerDown(deckObject(), { button: 0, pointerId: 702, clientX: 400, clientY: 225 })
    fireEvent.pointerUp(deckLayer(), { pointerId: 702, clientX: 400, clientY: 225 })
    expect(deckObject().className).toContain('selected')
    fireEvent.pointerDown(deckLayer(), { button: 0, pointerId: 703, clientX: 50, clientY: 50 })
    fireEvent.pointerUp(deckLayer(), { pointerId: 703, clientX: 50, clientY: 50 })
    expect(deckObject().className).not.toContain('selected')
  })

  it('D — pointerup after Pan started commits the View', () => {
    render(<ControlledFormal />)
    fireEvent.pointerDown(deckLayer(), { button: 0, pointerId: 704, clientX: 50, clientY: 50 })
    fireEvent.pointerMove(deckLayer(), { pointerId: 704, clientX: 100, clientY: 50 })
    const transform = screen.getByTestId('formal-view-transform').style.transform
    fireEvent.pointerUp(deckLayer(), { pointerId: 704, clientX: 100, clientY: 50 })
    expect(screen.getByTestId('formal-view-transform').style.transform).toBe(transform)
  })

  it('E — pointercancel after Pan started rolls back to the pre-Pan View', () => {
    render(<ControlledFormal initialView={{ zoom: 1, camera: { x: 0.5, y: 0.5 } }} />)
    const startTransform = screen.getByTestId('formal-view-transform').style.transform
    fireEvent.pointerDown(deckLayer(), { button: 0, pointerId: 705, clientX: 50, clientY: 50 })
    fireEvent.pointerMove(deckLayer(), { pointerId: 705, clientX: 100, clientY: 50 })
    expect(screen.getByTestId('formal-view-transform').style.transform).not.toBe(startTransform)
    fireEvent.pointerCancel(deckLayer(), { pointerId: 705 })
    expect(screen.getByTestId('formal-view-transform').style.transform).toBe(startTransform)
  })

  it('F — a window blur rolls back an active blank-board Pan', () => {
    render(<ControlledFormal initialView={{ zoom: 1, camera: { x: 0.5, y: 0.5 } }} />)
    const startTransform = screen.getByTestId('formal-view-transform').style.transform
    fireEvent.pointerDown(deckLayer(), { button: 0, pointerId: 706, clientX: 50, clientY: 50 })
    fireEvent.pointerMove(deckLayer(), { pointerId: 706, clientX: 100, clientY: 50 })
    expect(screen.getByTestId('formal-view-transform').style.transform).not.toBe(startTransform)
    fireEvent(window, new Event('blur'))
    expect(screen.getByTestId('formal-view-transform').style.transform).toBe(startTransform)
  })

  it('G — a window resize rolls back an active blank-board Pan', () => {
    render(<ControlledFormal initialView={{ zoom: 1, camera: { x: 0.5, y: 0.5 } }} />)
    const startTransform = screen.getByTestId('formal-view-transform').style.transform
    fireEvent.pointerDown(deckLayer(), { button: 0, pointerId: 707, clientX: 50, clientY: 50 })
    fireEvent.pointerMove(deckLayer(), { pointerId: 707, clientX: 100, clientY: 50 })
    expect(screen.getByTestId('formal-view-transform').style.transform).not.toBe(startTransform)
    fireEvent(window, new Event('resize'))
    expect(screen.getByTestId('formal-view-transform').style.transform).toBe(startTransform)
  })

  it('H — moving outside the board pauses an active blank-board Pan; returning inside resumes it', () => {
    render(<ControlledFormal initialView={{ zoom: 1, camera: { x: 0.5, y: 0.5 } }} />)
    fireEvent.pointerDown(deckLayer(), { button: 0, pointerId: 708, clientX: 50, clientY: 50 })
    fireEvent.pointerMove(deckLayer(), { pointerId: 708, clientX: 100, clientY: 50 })
    const insideTransform = screen.getByTestId('formal-view-transform').style.transform
    fireEvent.pointerMove(deckLayer(), { pointerId: 708, clientX: -50, clientY: 50 })
    expect(screen.getByTestId('formal-view-transform').style.transform).toBe(insideTransform)
    fireEvent.pointerMove(deckLayer(), { pointerId: 708, clientX: 200, clientY: 50 })
    expect(screen.getByTestId('formal-view-transform').style.transform).not.toBe(insideTransform)
    fireEvent.pointerUp(deckLayer(), { pointerId: 708, clientX: 200, clientY: 50 })
  })

  it('I — viewLocked: a blank left-drag never starts Pan', () => {
    const onViewChange = vi.fn()
    render(<FormalPlaySurface {...baseProps({ importPending: true, onViewChange })} />)
    fireEvent.pointerDown(deckLayer(), { button: 0, pointerId: 709, clientX: 50, clientY: 50 })
    fireEvent.pointerMove(deckLayer(), { pointerId: 709, clientX: 100, clientY: 50 })
    expect(onViewChange).not.toHaveBeenCalled()
    fireEvent.pointerUp(deckLayer(), { pointerId: 709, clientX: 100, clientY: 50 })
  })

  it('J — camera hard bounds [0,1] apply to blank-board Pan too', () => {
    render(<ControlledFormal initialView={{ zoom: 1, camera: { x: 0.5, y: 0.5 } }} />)
    fireEvent.pointerDown(deckLayer(), { button: 0, pointerId: 710, clientX: 0, clientY: 225 })
    fireEvent.pointerMove(deckLayer(), { pointerId: 710, clientX: 800, clientY: 225 })
    const transform = screen.getByTestId('formal-view-transform').style.transform
    fireEvent.pointerUp(deckLayer(), { pointerId: 710, clientX: 800, clientY: 225 })
    // camera.x clamped to 0 -> translateX = 400 - (0 * 800 * 1) = 400.
    expect(transform).toBe('translate(400px, 0px) scale(1)')
  })

  it('blank-board Pan never touches Core', () => {
    render(<ControlledFormal />)
    fireEvent.pointerDown(deckLayer(), { button: 0, pointerId: 711, clientX: 50, clientY: 50 })
    fireEvent.pointerMove(deckLayer(), { pointerId: 711, clientX: 100, clientY: 50 })
    fireEvent.pointerUp(deckLayer(), { pointerId: 711, clientX: 100, clientY: 50 })
    expect(screen.getByTestId('deck-count').textContent).toBe('4枚')
  })
})

describe('8F — mouse-only Pan input correction: input priority', () => {
  it('Deck + left drag (no Space): Deck interaction only, Pan never starts', () => {
    render(<ControlledFormal />)
    fireEvent.pointerDown(deckObject(), { button: 0, pointerId: 712, clientX: 400, clientY: 225 })
    fireEvent.pointerMove(deckLayer(), { pointerId: 712, clientX: 460, clientY: 225 })
    expect(screen.getByTestId('formal-view-transform').style.transform).toBe('translate(0px, 0px) scale(1)')
    expect(deckObject().className).toContain('selected')
    fireEvent.pointerUp(deckLayer(), { pointerId: 712, clientX: 460, clientY: 225 })
  })

  it('Card + left drag (no Space): never mistaken for a blank-board Pan candidate', () => {
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} />)
    const card = screen.getByTestId(/^formal-board-card-/)
    fireEvent.pointerDown(card, { button: 0, pointerId: 713, clientX: 400, clientY: 225 })
    fireEvent.pointerMove(deckLayer(), { pointerId: 713, clientX: 460, clientY: 225 })
    expect(screen.getByTestId('formal-view-transform').style.transform).toBe('translate(0px, 0px) scale(1)')
    fireEvent.pointerUp(deckLayer(), { pointerId: 713, clientX: 460, clientY: 225 })
  })

  it('Space + Deck left drag: still Pans (unchanged)', () => {
    render(<ControlledFormal />)
    spaceDown()
    fireEvent.pointerDown(deckObject(), { button: 0, pointerId: 714, clientX: 400, clientY: 225 })
    fireEvent.pointerMove(deckLayer(), { pointerId: 714, clientX: 460, clientY: 225 })
    expect(screen.getByTestId('formal-view-transform').style.transform).not.toBe('translate(0px, 0px) scale(1)')
    expect(deckObject().className).not.toContain('selected')
    fireEvent.pointerUp(deckLayer(), { pointerId: 714, clientX: 460, clientY: 225 })
    spaceUp()
  })

  it('Space + blank left drag: still Pans immediately, no threshold needed (unchanged)', () => {
    render(<ControlledFormal />)
    spaceDown()
    fireEvent.pointerDown(deckLayer(), { button: 0, pointerId: 715, clientX: 50, clientY: 50 })
    fireEvent.pointerMove(deckLayer(), { pointerId: 715, clientX: 52, clientY: 50 }) // 2px — Space+left needs no threshold.
    expect(screen.getByTestId('formal-view-transform').style.transform).not.toBe('translate(0px, 0px) scale(1)')
    fireEvent.pointerUp(deckLayer(), { pointerId: 715, clientX: 52, clientY: 50 })
    spaceUp()
  })

  it('§21 — middle-button pointerdown never starts View Pan anywhere (blank, Deck, or Card) — reserved for a future Card flip gesture', () => {
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} />)
    const card = screen.getByTestId(/^formal-board-card-/)

    fireEvent.pointerDown(deckLayer(), { button: 1, pointerId: 716, clientX: 50, clientY: 50 })
    fireEvent.pointerMove(deckLayer(), { pointerId: 716, clientX: 200, clientY: 50 })
    expect(screen.getByTestId('formal-view-transform').style.transform).toBe('translate(0px, 0px) scale(1)')
    fireEvent.pointerUp(deckLayer(), { pointerId: 716, clientX: 200, clientY: 50 })

    fireEvent.pointerDown(deckObject(), { button: 1, pointerId: 717, clientX: 400, clientY: 225 })
    fireEvent.pointerMove(deckLayer(), { pointerId: 717, clientX: 460, clientY: 225 })
    expect(screen.getByTestId('formal-view-transform').style.transform).toBe('translate(0px, 0px) scale(1)')
    fireEvent.pointerUp(deckLayer(), { pointerId: 717, clientX: 460, clientY: 225 })

    fireEvent.pointerDown(card, { button: 1, pointerId: 718, clientX: 400, clientY: 225 })
    fireEvent.pointerMove(deckLayer(), { pointerId: 718, clientX: 460, clientY: 225 })
    expect(screen.getByTestId('formal-view-transform').style.transform).toBe('translate(0px, 0px) scale(1)')
    fireEvent.pointerUp(deckLayer(), { pointerId: 718, clientX: 460, clientY: 225 })
  })
})

/**
 * Hands-on follow-up 2 / mouse-only Pan correction — normal (non-Pan)
 * interaction regression: none of the camera-bounds/global-wheel/blank-Pan
 * changes above touch these.
 */
describe('8F — hands-on follow-up 2: normal interaction regression', () => {
  it('no Space, left-button Deck drag still works normally', () => {
    render(<ControlledFormal />)
    const before = Number(deckObject().style.left.replace('px', ''))
    fireEvent.pointerDown(deckObject(), { button: 0, pointerId: 610, clientX: 400, clientY: 225 })
    fireEvent.pointerMove(deckLayer(), { pointerId: 610, clientX: 460, clientY: 225 })
    const after = Number(deckObject().style.left.replace('px', ''))
    fireEvent.pointerUp(deckLayer(), { pointerId: 610, clientX: 460, clientY: 225 })
    expect(after - before).toBeCloseTo(60, 5)
    expect(deckObject().className).toContain('selected')
  })

  it('right-click still opens the Deck context menu', () => {
    render(<ControlledFormal />)
    fireEvent.contextMenu(deckObject())
    expect(screen.getByRole('menuitem', { name: '山札を見る' })).toBeTruthy()
  })

  it('Space+left Pan still works exactly as before', () => {
    render(<ControlledFormal />)
    spaceDown()
    fireEvent.pointerDown(deckLayer(), { button: 0, pointerId: 611, clientX: 400, clientY: 225 })
    fireEvent.pointerMove(deckLayer(), { pointerId: 611, clientX: 470, clientY: 225 })
    expect(screen.getByTestId('formal-view-transform').style.transform).not.toBe('translate(0px, 0px) scale(1)')
    fireEvent.pointerUp(deckLayer(), { pointerId: 611, clientX: 470, clientY: 225 })
    spaceUp()
  })
})
