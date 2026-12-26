/** @vitest-environment jsdom */

import { useEffect, useState } from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { FormalPlaySurface, type FormalPlaySurfaceProps } from '../../src/ui/FormalPlaySurface'
import { createDemoSession, reduceDemoSession, type DemoSessionState } from '../../src/ui/demoSession'
import { createDefaultFormalDeckView } from '../../src/ui/formalDeckView'
import { createDefaultFormalSettings } from '../../src/ui/formalSettings'
import { createDefaultFormalView } from '../../src/ui/formalView'
import type { CoreOperation, InstanceId } from '../../src/core'

/**
 * Main Stage 8I — Advanced Draw / Gestures. Scope: Deck double-click → Draw,
 * reusing the EXISTING `drawCard()` (the Draw button's own handler,
 * unchanged) with no new Draw path, no new gesture state, no new guard, and
 * no Core change (§3/§9/§10 of the request). Same harness pattern as Stage
 * 8G/8H's own suites: `fireEvent.pointerDown/Move/Up` dispatch real DOM
 * PointerEvents jsdom delivers to React's synthetic handlers, and
 * `fireEvent.doubleClick` dispatches a genuine `dblclick` — the Deck's
 * `onDoubleClick` is wired to React's native `onDoubleClick`, so this is the
 * correct, direct way to exercise it.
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
    createObjectURL: vi.fn(() => `blob:8i-advanced-draw-${Math.random().toString(16).slice(2)}`),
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
  readonly onRun?: (operation: CoreOperation) => void
  /** AD-6/AD-7 — exposes the real, persisted Active Spawn Stack (mirroring App's own `drawSpawnStack` state), so a test can assert on membership directly instead of only inferring it from the next Draw's cascade offset. */
  readonly onSpawnStack?: (stack: readonly InstanceId[]) => void
}) {
  const [session, setSession] = useState<DemoSessionState>(props.initialSession ?? createDemoSession())
  const [drawSpawnStack, setDrawSpawnStack] = useState<readonly InstanceId[]>([])
  // AD-11/AD-12/AD-12b need the Deck to genuinely move — a real `useState`,
  // mirroring App's own `deckView` state, same as Stage 8G's own
  // `ControlledFormal`. `baseProps`'s no-op default would silently discard
  // every Deck drag, making Deck-position assertions vacuous.
  const [deckView, setDeckView] = useState(createDefaultFormalDeckView())

  function run(operation: CoreOperation): void {
    props.onRun?.(operation)
    setSession((current) => reduceDemoSession(current, operation))
  }

  const { onSpawnStack } = props
  useEffect(() => {
    onSpawnStack?.(drawSpawnStack)
  }, [drawSpawnStack, onSpawnStack])

  return (
    <FormalPlaySurface
      {...baseProps({
        session,
        run,
        drawSpawnStack,
        onDrawSpawnStackChange: setDrawSpawnStack,
        deckView,
        onDeckViewChange: setDeckView,
      })}
    />
  )
}

function deckObject(): HTMLElement {
  return screen.getByTestId('formal-deck-object')
}
function deckLayer(): HTMLElement {
  return screen.getByTestId('formal-deck-loaded')
}
function drawButton(): HTMLElement {
  return screen.getByTestId('formal-draw-button')
}
function cardEl(id: string): HTMLElement {
  return screen.getByTestId(`formal-board-card-${id}`)
}
function box(el: HTMLElement): { left: number; top: number; width: number; height: number } {
  return {
    left: Number(el.style.left.replace('px', '')),
    top: Number(el.style.top.replace('px', '')),
    width: Number(el.style.width.replace('px', '')),
    height: Number(el.style.height.replace('px', '')),
  }
}
function queryCard(id: string): HTMLElement | null {
  return screen.queryByTestId(`formal-board-card-${id}`)
}
/** Exhausts the demo deck's 4 cards via the (unchanged) Draw button, to reach `deckCount === 0` for AD-8. */
function drawAllFourViaButton(): void {
  for (let i = 0; i < 4; i += 1) fireEvent.click(drawButton())
}

describe('8I — Advanced Draw / Gestures (Deck double-click Draw)', () => {
  it('AD-1 — a single click on the Deck does not Draw', () => {
    const runs: CoreOperation[] = []
    render(<ControlledFormal onRun={(op) => runs.push(op)} />)
    fireEvent.pointerDown(deckObject(), { button: 0, pointerId: 1, clientX: 400, clientY: 225 })
    fireEvent.pointerUp(deckLayer(), { pointerId: 1, clientX: 400, clientY: 225 })
    expect(runs.filter((op) => op.type === 'drawTopCard')).toHaveLength(0)
    expect(queryCard('card-01')).toBeNull()
  })

  it('AD-2 — a double-click on the Deck draws exactly one Card', () => {
    render(<ControlledFormal />)
    fireEvent.doubleClick(deckObject())
    expect(cardEl('card-01')).toBeTruthy()
    expect(queryCard('card-02')).toBeNull()
  })

  it('AD-3 — the double-click Draw dispatches the EXISTING drawTopCard Core operation, unchanged', () => {
    const runs: CoreOperation[] = []
    render(<ControlledFormal onRun={(op) => runs.push(op)} />)
    fireEvent.doubleClick(deckObject())
    expect(runs).toHaveLength(1)
    expect(runs[0].type).toBe('drawTopCard')
  })

  it('AD-4 — after a double-click Draw, the new Card is frontmost MRU (Board Cards render sorted ascending by `mru`, so the frontmost Card is always LAST in DOM order — same as the Draw button)', () => {
    render(<ControlledFormal />)
    // Draw a first Card via the button, then a second via double-click —
    // the second (double-click) Draw must render AFTER the first.
    fireEvent.click(drawButton())
    fireEvent.doubleClick(deckObject())
    const ids = screen
      .getAllByTestId(/^formal-board-card-/)
      .map((el) => el.getAttribute('data-testid'))
    expect(ids).toEqual(['formal-board-card-card-01', 'formal-board-card-card-02'])
  })

  it('AD-5 — a double-click Draw never changes the existing Board Card selection', () => {
    render(<ControlledFormal />)
    fireEvent.click(drawButton())
    fireEvent.pointerDown(cardEl('card-01'), { button: 0, pointerId: 9, clientX: 10, clientY: 10 })
    fireEvent.pointerUp(deckLayer(), { pointerId: 9, clientX: 10, clientY: 10 })
    expect(cardEl('card-01').getAttribute('data-selected')).toBe('true')
    fireEvent.doubleClick(deckObject())
    expect(cardEl('card-01').getAttribute('data-selected')).toBe('true')
    expect(cardEl('card-02').getAttribute('data-selected')).toBe('false')
  })

  it('AD-6 — a double-click Draw registers the new Card in the Active Spawn Stack, exactly like the Draw button', () => {
    let stack: readonly InstanceId[] = []
    render(<ControlledFormal onSpawnStack={(s) => (stack = s)} />)
    fireEvent.doubleClick(deckObject())
    expect(stack).toHaveLength(1)
    expect(String(stack[0])).toBe('card-01')
  })

  it('AD-7 — a double-click Draw spawns at the SAME cascade position the Draw button would (Deck x-4 / y+12 for the 1st Draw)', () => {
    render(<ControlledFormal />)
    const deckBox = box(deckObject())
    fireEvent.doubleClick(deckObject())
    const cardBox = box(cardEl('card-01'))
    expect(cardBox.left - deckBox.left).toBeCloseTo(-4, 5)
    expect(cardBox.top - deckBox.top).toBeCloseTo(12, 5)
  })

  it('AD-7b — a double-click Draw and a button Draw interleave through the SAME Active Spawn Stack cascade (2nd Draw steps to x-8 / y+16 regardless of which path drew the 1st)', () => {
    render(<ControlledFormal />)
    const deckBox = box(deckObject())
    fireEvent.doubleClick(deckObject())
    fireEvent.click(drawButton())
    const second = box(cardEl('card-02'))
    expect(second.left - deckBox.left).toBeCloseTo(-8, 5)
    expect(second.top - deckBox.top).toBeCloseTo(16, 5)
  })

  it('AD-8 — an empty deck: double-click does not Draw', () => {
    const runs: CoreOperation[] = []
    render(<ControlledFormal onRun={(op) => runs.push(op)} />)
    drawAllFourViaButton()
    runs.length = 0
    fireEvent.doubleClick(deckObject())
    expect(runs.filter((op) => op.type === 'drawTopCard')).toHaveLength(0)
    expect(queryCard('card-05')).toBeNull()
  })

  it('AD-9 — Card Detail open (modalLocked): double-click on the Deck does not Draw', () => {
    const runs: CoreOperation[] = []
    render(<ControlledFormal onRun={(op) => runs.push(op)} />)
    fireEvent.click(drawButton())
    fireEvent.doubleClick(cardEl('card-01')) // opens Card Detail (modalLocked)
    expect(screen.getByTestId('formal-card-detail')).toBeTruthy()
    runs.length = 0
    fireEvent.doubleClick(deckObject())
    expect(runs.filter((op) => op.type === 'drawTopCard')).toHaveLength(0)
    expect(queryCard('card-02')).toBeNull()
  })

  it('AD-10 — View Lock ON: double-click Draw still works', () => {
    render(<ControlledFormal />)
    fireEvent.click(screen.getByTestId('formal-view-lock-button'))
    expect(screen.getByTestId('formal-view-lock-button').getAttribute('aria-pressed')).toBe('true')
    fireEvent.doubleClick(deckObject())
    expect(cardEl('card-01')).toBeTruthy()
  })

  it('AD-11 — a left drag on the Deck still moves the Deck itself (unchanged Stage 8B/8G contract)', () => {
    render(<ControlledFormal />)
    const before = box(deckObject())
    fireEvent.pointerDown(deckObject(), { button: 0, pointerId: 2, clientX: 400, clientY: 225 })
    fireEvent.pointerMove(deckLayer(), { pointerId: 2, clientX: 460, clientY: 225 })
    fireEvent.pointerUp(deckLayer(), { pointerId: 2, clientX: 460, clientY: 225 })
    expect(box(deckObject()).left).not.toBeCloseTo(before.left, 1)
  })

  it('AD-12 — a left drag on the Deck never Draws', () => {
    const runs: CoreOperation[] = []
    render(<ControlledFormal onRun={(op) => runs.push(op)} />)
    fireEvent.pointerDown(deckObject(), { button: 0, pointerId: 3, clientX: 400, clientY: 225 })
    fireEvent.pointerMove(deckLayer(), { pointerId: 3, clientX: 460, clientY: 225 })
    fireEvent.pointerUp(deckLayer(), { pointerId: 3, clientX: 460, clientY: 225 })
    expect(runs.filter((op) => op.type === 'drawTopCard')).toHaveLength(0)
    expect(queryCard('card-01')).toBeNull()
  })

  it('AD-12b — a Deck drag immediately followed by a genuine double-click Draws exactly one Card (the drag itself never Draws, the following double-click still does)', () => {
    const runs: CoreOperation[] = []
    render(<ControlledFormal onRun={(op) => runs.push(op)} />)
    fireEvent.pointerDown(deckObject(), { button: 0, pointerId: 4, clientX: 400, clientY: 225 })
    fireEvent.pointerMove(deckLayer(), { pointerId: 4, clientX: 460, clientY: 225 })
    fireEvent.pointerUp(deckLayer(), { pointerId: 4, clientX: 460, clientY: 225 })
    expect(runs.filter((op) => op.type === 'drawTopCard')).toHaveLength(0)
    fireEvent.doubleClick(deckObject())
    expect(runs.filter((op) => op.type === 'drawTopCard')).toHaveLength(1)
    expect(cardEl('card-01')).toBeTruthy()
    expect(queryCard('card-02')).toBeNull()
  })

  it('AD-13 — a right click on the Deck still opens the Deck context menu (unchanged)', () => {
    const runs: CoreOperation[] = []
    render(<ControlledFormal onRun={(op) => runs.push(op)} />)
    fireEvent.contextMenu(deckObject())
    expect(screen.getByTestId('formal-deck-context-menu')).toBeTruthy()
    expect(runs.filter((op) => op.type === 'drawTopCard')).toHaveLength(0)
  })

  it('AD-14 — a double-click Draw never moves the Deck itself', () => {
    render(<ControlledFormal />)
    const before = box(deckObject())
    fireEvent.doubleClick(deckObject())
    expect(box(deckObject())).toEqual(before)
  })
})
