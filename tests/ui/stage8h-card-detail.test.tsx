/** @vitest-environment jsdom */

import { useEffect, useState } from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { FormalPlaySurface, type FormalPlaySurfaceProps } from '../../src/ui/FormalPlaySurface'
import { applyOperation, asInstanceId, type CoreOperation } from '../../src/core'
import { createDemoSession, reduceDemoSession, type DemoSessionState } from '../../src/ui/demoSession'
import { createDefaultFormalDeckView } from '../../src/ui/formalDeckView'
import { createDefaultFormalSettings } from '../../src/ui/formalSettings'
import { createDefaultFormalView } from '../../src/ui/formalView'

/**
 * Main Stage 8H — Card Detail. Same harness pattern as Stage 8G's own suite:
 * `fireEvent.pointerDown/Move/Up` dispatch real DOM PointerEvents jsdom
 * delivers to React's synthetic handlers, and `fireEvent.doubleClick`
 * dispatches a genuine `dblclick` — `openCardDetail` is wired to React's
 * `onDoubleClick` (native `dblclick`), never a custom timer-based detector
 * (§5 of the request), so this is the correct, direct way to exercise it.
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
    createObjectURL: vi.fn(() => `blob:8h-card-detail-${Math.random().toString(16).slice(2)}`),
    revokeObjectURL: vi.fn(),
  })
})
afterEach(() => {
  cleanup()
  // Blocking B-2 tests (CD-4c/CD-4d) below use `vi.useFakeTimers()`; restoring
  // real timers here too (not just at each test's own end) keeps a thrown
  // assertion from leaking fake timers into a later, unrelated test.
  vi.useRealTimers()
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

// Same B-1-fix-era cascade shape Stage 8G's own suite uses, so multiple
// drawn Cards never accidentally overlap in tests that assert on a specific one.
function drawNTimes(session: DemoSessionState, n: number): DemoSessionState {
  let current = session
  for (let index = 0; index < n; index += 1) {
    const result = applyOperation(current.table, {
      type: 'drawTopCard',
      boardPosition: { x: 100 + index * 150, y: 100 + index * 80 },
    })
    if (!result.ok) throw new Error(result.error.code)
    current = { ...current, table: result.state }
  }
  return current
}
function sessionWithOneBoardCard(): DemoSessionState {
  return drawNTimes(createDemoSession(), 1)
}
function sessionWithTwoBoardCards(): DemoSessionState {
  return drawNTimes(createDemoSession(), 2)
}
/** The demo session's own card-01 content already carries a real registered image asset (`asset-sun`) — flipping it face-up is all CD-15 needs, no custom fixture. */
function withFrontFace(session: DemoSessionState): DemoSessionState {
  return {
    ...session,
    table: {
      ...session.table,
      boardCards: Object.fromEntries(
        Object.entries(session.table.boardCards).map(([id, card]) => [id, { ...card, face: 'front' as const }]),
      ),
    },
  }
}

function ControlledFormal(props: {
  readonly initialSession?: DemoSessionState
  readonly onRun?: (operation: CoreOperation) => void
  /**
   * CD-16 — hands the test this harness's own `run`, so it can dispatch a
   * Core operation directly (bypassing the Board's own UI, which correctly
   * BLOCKS Flip/Context/Move/Rotate while Detail is open, §13) to simulate
   * "the Core state changed for some other legitimate reason" — e.g. a
   * Developer-side Flip — while Detail happens to stay open, per §10's own
   * "Detail follows Core state" requirement.
   */
  readonly onRunReady?: (run: (operation: CoreOperation) => void) => void
}) {
  const [session, setSession] = useState<DemoSessionState>(props.initialSession ?? createDemoSession())

  function run(operation: CoreOperation): void {
    props.onRun?.(operation)
    setSession((current) => reduceDemoSession(current, operation))
  }

  const { onRunReady } = props
  useEffect(() => {
    onRunReady?.(run)
    // `run` closes over `setSession`'s functional updater (never a `session`
    // snapshot), so the mount-time closure stays correct for the harness's
    // whole lifetime — intentionally mount-only, same as stage8c's own
    // identical pattern.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [onRunReady])

  return <FormalPlaySurface {...baseProps({ session, run })} />
}

function cardEl(id: string): HTMLElement {
  return screen.getByTestId(`formal-board-card-${id}`)
}
function deckLayer(): HTMLElement {
  return screen.getByTestId('formal-deck-loaded')
}
function box(el: HTMLElement): { left: number; top: number; width: number; height: number } {
  return {
    left: Number(el.style.left.replace('px', '')),
    top: Number(el.style.top.replace('px', '')),
    width: Number(el.style.width.replace('px', '')),
    height: Number(el.style.height.replace('px', '')),
  }
}
function rotateHandle(id: string): HTMLElement {
  return screen.getByTestId(`formal-card-rotate-handle-${id}`)
}
function rotateZone(id: string): HTMLElement {
  return screen.getByTestId(`formal-card-rotate-zone-${id}`)
}
function detail(): HTMLElement {
  return screen.getByTestId('formal-card-detail')
}
function queryDetail(): HTMLElement | null {
  return screen.queryByTestId('formal-card-detail')
}
/** A confirmed Card Move: down, past the click/drag threshold, up — same technique Stage 8G's own suite uses. */
function moveCardBy(id: string, dx: number, dy: number, pointerId = 401): void {
  const start = box(cardEl(id))
  const from = { x: start.left + 5, y: start.top + 5 }
  fireEvent.pointerDown(cardEl(id), { button: 0, pointerId, clientX: from.x, clientY: from.y })
  fireEvent.pointerMove(deckLayer(), { pointerId, clientX: from.x + dx, clientY: from.y + dy })
  fireEvent.pointerUp(deckLayer(), { pointerId, clientX: from.x + dx, clientY: from.y + dy })
}

describe('8H — Card Detail', () => {
  it('CD-1 — a single click still selects/brings to front; Detail does not open', () => {
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} />)
    const card = cardEl('card-01')
    fireEvent.pointerDown(card, { button: 0, pointerId: 1, clientX: 400, clientY: 300 })
    fireEvent.pointerUp(deckLayer(), { pointerId: 1, clientX: 400, clientY: 300 })
    expect(card.getAttribute('data-selected')).toBe('true')
    expect(queryDetail()).toBeNull()
  })

  it('CD-2 — a double-click opens Card Detail', () => {
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} />)
    fireEvent.doubleClick(cardEl('card-01'))
    expect(detail()).toBeTruthy()
  })

  it('CD-3 — the opened Detail targets the correct Card', () => {
    render(<ControlledFormal initialSession={sessionWithTwoBoardCards()} />)
    fireEvent.doubleClick(cardEl('card-02'))
    // card-02's content name ("Moonlit Archivist", the demo session's own 2nd Card) is what should render in the header.
    expect(detail().textContent).toContain('Moonlit Archivist')
  })

  it('CD-4 — a left-drag Card Move never opens Detail, including a stray dblclick right after the drag releases', () => {
    const runs: CoreOperation[] = []
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} onRun={(op) => runs.push(op)} />)
    moveCardBy('card-01', 60, 40)
    expect(runs.filter((op) => op.type === 'moveBoardCard')).toHaveLength(1)
    expect(queryDetail()).toBeNull()
    // The exact real-browser risk §4 describes: a drag's own release can be
    // retargeted (via `setPointerCapture`) into counting toward a
    // browser-perceived double-click with a following, unrelated click.
    fireEvent.doubleClick(cardEl('card-01'))
    expect(queryDetail()).toBeNull()
  })

  it('CD-4b — Blocking B-1: a drag that crosses the threshold but returns to its exact starting position still suppresses the next dblclick, while the Core no-op Move contract (no dispatch, no extra MRU bump) stays untouched', () => {
    const runs: CoreOperation[] = []
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} onRun={(op) => runs.push(op)} />)
    const card = cardEl('card-01')
    const before = box(card)
    const from = { x: before.left + 5, y: before.top + 5 }
    const pointerId = 402
    fireEvent.pointerDown(card, { button: 0, pointerId, clientX: from.x, clientY: from.y })
    // Crosses the click/drag threshold — promotes to a real Card Drag gesture
    // (pointer-captured), well past `CARD_CLICK_DRAG_THRESHOLD_PX`.
    fireEvent.pointerMove(deckLayer(), { pointerId, clientX: from.x + 60, clientY: from.y + 40 })
    // ...then dragged back to the EXACT starting point before releasing —
    // the root-cause reproduction: a genuinely promoted drag whose FINAL
    // displacement is zero.
    fireEvent.pointerMove(deckLayer(), { pointerId, clientX: from.x, clientY: from.y })
    fireEvent.pointerUp(deckLayer(), { pointerId, clientX: from.x, clientY: from.y })
    // §4 of the B-1 fix request — Core's own no-op Move contract is
    // completely untouched: no dispatch, Card position genuinely unchanged,
    // and no SECOND `bringBoardCardToFront` beyond pointerdown's own single,
    // pre-existing MRU bump.
    expect(runs.filter((op) => op.type === 'moveBoardCard')).toHaveLength(0)
    expect(box(card)).toEqual(before)
    expect(runs.filter((op) => op.type === 'bringBoardCardToFront')).toHaveLength(1)
    // The actual Blocking B-1 fix: the drag GESTURE itself (threshold-crossed,
    // pointer-captured) still arms the Detail-suppression guard, even though
    // it never displaced the Card — this is the exact unguarded gap QA
    // reported (the OLD code only armed the guard inside the `moved` branch).
    fireEvent.doubleClick(card)
    expect(queryDetail()).toBeNull()
  })

  it('CD-4c — Blocking B-2: re-dragging the same Card before its first suppression window elapses is not cut short by the first drag\'s now-stale timer', () => {
    vi.useFakeTimers()
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} />)
    const card = cardEl('card-01')

    // Drag #1 ends at t=0 — arms the guard and schedules ITS OWN 500ms timer.
    moveCardBy('card-01', 60, 40, 411)

    act(() => {
      vi.advanceTimersByTime(300)
    })

    // Drag #2 ends at t=300 — re-arms the guard. Blocking B-2's bug: the OLD
    // code left Drag #1's timer (due at t=500) scheduled, and that callback
    // only ever checked "is the guard still pointing at card-01" — true,
    // since Drag #2 re-armed with the SAME instanceId — so it cleared the
    // guard right on schedule at t=500, ending Drag #2's own window 300ms
    // early. The fix cancels Drag #1's timer the moment Drag #2 re-arms.
    moveCardBy('card-01', -20, 15, 412)

    act(() => {
      // §8's required condition — this must pass straight through t=500
      // (Drag #1's own original deadline: 300 + 200) with Drag #2's guard
      // still active, not merely check the final outcome afterward.
      vi.advanceTimersByTime(200)
    })
    fireEvent.doubleClick(card)
    expect(queryDetail()).toBeNull()

    act(() => {
      // Drag #2's OWN deadline: 200 + 300 = 500ms since IT ended. Only now
      // should the guard clear and a normal double-click succeed.
      vi.advanceTimersByTime(300)
    })
    fireEvent.doubleClick(card)
    expect(detail()).toBeTruthy()
  })

  it('CD-4d — Blocking B-2: dragging a DIFFERENT Card re-arms the guard for that Card, and the first Card\'s now-cancelled timer cannot clear it early', () => {
    vi.useFakeTimers()
    render(<ControlledFormal initialSession={sessionWithTwoBoardCards()} />)
    const cardB = cardEl('card-02')

    moveCardBy('card-01', 60, 40, 413) // Drag on A at t=0 — schedules A's own 500ms timer.

    act(() => {
      vi.advanceTimersByTime(300)
    })

    moveCardBy('card-02', 60, 40, 414) // Drag on B at t=300 — ownership transfers to B, cancelling A's timer.

    act(() => {
      vi.advanceTimersByTime(200) // t=500 — A's original (now-cancelled) deadline.
    })
    // B's guard must still be active — A's own, cancelled timer must not
    // have reached into it at A's old deadline.
    fireEvent.doubleClick(cardB)
    expect(queryDetail()).toBeNull()
  })

  it('CD-5 — a middle-click (Face Flip) never opens Detail', () => {
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} />)
    const card = cardEl('card-01')
    fireEvent.pointerDown(card, { button: 1, pointerId: 2, clientX: 400, clientY: 300 })
    fireEvent.pointerUp(deckLayer(), { pointerId: 2, clientX: 400, clientY: 300 })
    fireEvent.doubleClick(card, { button: 1 })
    expect(queryDetail()).toBeNull()
  })

  it('CD-6 — a right-click (Context menu) never opens Detail', () => {
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} />)
    const card = cardEl('card-01')
    fireEvent.contextMenu(card)
    expect(screen.getByTestId('formal-card-context-menu')).toBeTruthy()
    fireEvent.doubleClick(card, { button: 2 })
    expect(queryDetail()).toBeNull()
  })

  it('CD-7 — a right-drag Rotate never opens Detail', () => {
    const runs: CoreOperation[] = []
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} onRun={(op) => runs.push(op)} />)
    const card = cardEl('card-01')
    const b = box(card)
    const center = { x: b.left + b.width / 2, y: b.top + b.height / 2 }
    fireEvent.pointerDown(card, { button: 2, pointerId: 3, clientX: center.x, clientY: center.y - 60 })
    fireEvent.pointerMove(deckLayer(), { pointerId: 3, clientX: center.x, clientY: center.y - 70 })
    fireEvent.pointerMove(deckLayer(), { pointerId: 3, clientX: center.x + 60, clientY: center.y })
    fireEvent.pointerUp(deckLayer(), { pointerId: 3, clientX: center.x + 60, clientY: center.y })
    expect(runs.filter((op) => op.type === 'rotateBoardCard')).toHaveLength(1)
    expect(queryDetail()).toBeNull()
  })

  it('CD-8 — the Rotation Handle (drag or an undragged double-click) never opens Detail', () => {
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} />)
    const card = cardEl('card-01')
    fireEvent.pointerDown(card, { button: 0, pointerId: 4, clientX: 400, clientY: 300 })
    fireEvent.pointerUp(card, { button: 0, pointerId: 4, clientX: 400, clientY: 300 })
    fireEvent.doubleClick(rotateHandle('card-01'))
    expect(queryDetail()).toBeNull()
    fireEvent.doubleClick(rotateZone('card-01'))
    expect(queryDetail()).toBeNull()
  })

  it('CD-9 — View Lock ON still allows double-click Detail open (Stage 8G contract: View Lock only freezes View Pan/Zoom)', () => {
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} />)
    fireEvent.click(screen.getByTestId('formal-view-lock-button'))
    expect(screen.getByTestId('formal-view-lock-button').getAttribute('aria-pressed')).toBe('true')
    fireEvent.doubleClick(cardEl('card-01'))
    expect(detail()).toBeTruthy()
  })

  it('CD-10 — the close button closes Detail', () => {
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} />)
    fireEvent.doubleClick(cardEl('card-01'))
    fireEvent.click(screen.getByTestId('formal-card-detail-close'))
    expect(queryDetail()).toBeNull()
  })

  it('CD-11 — Escape closes Detail', () => {
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} />)
    fireEvent.doubleClick(cardEl('card-01'))
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(queryDetail()).toBeNull()
  })

  it('CD-12 — Board interaction never leaks through while Detail is open (Move/Flip/Context/Rotate/Draw all inert)', () => {
    const runs: CoreOperation[] = []
    render(<ControlledFormal initialSession={sessionWithTwoBoardCards()} onRun={(op) => runs.push(op)} />)
    fireEvent.doubleClick(cardEl('card-01'))
    expect(detail()).toBeTruthy()
    const other = cardEl('card-02')
    // Attempted Move on a DIFFERENT Card.
    fireEvent.pointerDown(other, { button: 0, pointerId: 5, clientX: 400, clientY: 300 })
    fireEvent.pointerMove(deckLayer(), { pointerId: 5, clientX: 460, clientY: 360 })
    fireEvent.pointerUp(deckLayer(), { pointerId: 5, clientX: 460, clientY: 360 })
    // Attempted Flip.
    fireEvent.pointerDown(other, { button: 1, pointerId: 6, clientX: 400, clientY: 300 })
    fireEvent.pointerUp(deckLayer(), { pointerId: 6, clientX: 400, clientY: 300 })
    // Attempted Context menu.
    fireEvent.contextMenu(other)
    // Attempted Draw.
    fireEvent.click(screen.getByTestId('formal-draw-button'))
    expect(runs).toHaveLength(0)
    expect(screen.queryByTestId('formal-card-context-menu')).toBeNull()
    expect(detail()).toBeTruthy() // still open, untouched by all of the above
  })

  it('CD-13 — the Card being Detailed leaving the Board (Return) closes Detail safely', () => {
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} />)
    fireEvent.doubleClick(cardEl('card-01'))
    expect(detail()).toBeTruthy()
    fireEvent.click(screen.getByTestId('formal-card-detail-close'))
    fireEvent.contextMenu(cardEl('card-01'))
    fireEvent.click(screen.getByRole('menuitem', { name: '山札の上へ戻す' }))
    expect(screen.queryByTestId('formal-board-card-card-01')).toBeNull()
    expect(queryDetail()).toBeNull()
  })

  it('CD-13b — a Return dispatched WHILE Detail is open (bypassing the correctly-blocked context menu, §13) closes it with no stale instance dereference', () => {
    let dispatch: ((operation: CoreOperation) => void) | undefined
    render(
      <ControlledFormal
        initialSession={sessionWithOneBoardCard()}
        onRunReady={(run) => {
          dispatch = run
        }}
      />,
    )
    fireEvent.doubleClick(cardEl('card-01'))
    expect(detail()).toBeTruthy()
    act(() => {
      dispatch?.({ type: 'returnBoardCardToDeck', instanceId: asInstanceId('card-01'), placement: 'top' })
    })
    expect(screen.queryByTestId('formal-board-card-card-01')).toBeNull()
    expect(queryDetail()).toBeNull()
  })

  it('CD-14 — a session replacement (every old Card vanishing at once) leaves no stale Detail', () => {
    function ReplaceableSession() {
      const [session, setSession] = useState<DemoSessionState>(sessionWithOneBoardCard())
      return (
        <>
          <button type="button" data-testid="replace-session" onClick={() => setSession(createDemoSession())}>
            replace
          </button>
          <FormalPlaySurface {...baseProps({ session })} />
        </>
      )
    }
    render(<ReplaceableSession />)
    fireEvent.doubleClick(cardEl('card-01'))
    expect(detail()).toBeTruthy()
    fireEvent.click(screen.getByTestId('replace-session'))
    expect(queryDetail()).toBeNull()
  })

  it('CD-15 — Detail shows the current-face image (front, IMAGE mode)', () => {
    render(<ControlledFormal initialSession={withFrontFace(sessionWithOneBoardCard())} />)
    fireEvent.doubleClick(cardEl('card-01'))
    expect(detail().querySelector('.formal-card-detail-surface img.card-image')).toBeTruthy()
    expect(screen.getByTestId('formal-card-detail-face').textContent).toBe('表')
  })

  it('CD-16 — a Core-level Face Flip while Detail is open updates Detail live, without reopening it', () => {
    // §13 correctly BLOCKS the Board's own Flip gestures while Detail is
    // open (see CD-12) — so this dispatches the Core operation directly,
    // simulating "state changed for some other legitimate reason" (e.g. a
    // Developer-side Flip) per §10's own "Detail follows Core state, never a
    // duplicate" requirement.
    let dispatch: ((operation: CoreOperation) => void) | undefined
    render(
      <ControlledFormal
        initialSession={withFrontFace(sessionWithOneBoardCard())}
        onRunReady={(run) => {
          dispatch = run
        }}
      />,
    )
    fireEvent.doubleClick(cardEl('card-01'))
    expect(screen.getByTestId('formal-card-detail-face').textContent).toBe('表')
    expect(detail().querySelector('img.card-image')).toBeTruthy()
    act(() => {
      dispatch?.({ type: 'setBoardCardFace', instanceId: asInstanceId('card-01'), face: 'back' })
    })
    expect(detail()).toBeTruthy() // never closed by the Flip
    expect(screen.getByTestId('formal-card-detail-face').textContent).toBe('裏')
    expect(detail().querySelector('img.card-image')).toBeNull() // no cardBackImage configured by default
  })
})
