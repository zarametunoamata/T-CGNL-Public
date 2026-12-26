/** @vitest-environment jsdom */

import { useEffect, useState } from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { FormalPlaySurface, type FormalPlaySurfaceProps } from '../../src/ui/FormalPlaySurface'
import { applyOperation, asInstanceId, type CoreOperation, type InstanceId } from '../../src/core'
import { createDemoSession, reduceDemoSession, type DemoSessionState } from '../../src/ui/demoSession'
import { createDefaultFormalDeckView } from '../../src/ui/formalDeckView'
import { createDefaultFormalSettings } from '../../src/ui/formalSettings'
import { createDefaultFormalView } from '../../src/ui/formalView'

/**
 * Main Stage 8J — Remove / Reset. Scope: a "取り除く" (Remove) item on the
 * Board Card context menu, confirmed before dispatch, reusing the EXISTING
 * `removeBoardCard` Core operation unchanged. No new Core operation, no new
 * schema, no new persistent state — `removeConfirm` is a further variant of
 * the existing `contextMenu` union, and every reconciliation path (selection,
 * Card Detail, Active Spawn Stack, the Card menu's own stale-target check)
 * is the SAME pre-existing generic logic, unmodified. Same harness pattern as
 * Stage 8C/8G/8H/8I's own suites: `fireEvent` dispatches real DOM events
 * jsdom delivers to React's synthetic handlers.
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
    createObjectURL: vi.fn(() => `blob:8j-remove-reset-${Math.random().toString(16).slice(2)}`),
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

function ControlledFormal(props: {
  readonly initialSession?: DemoSessionState
  readonly onRun?: (operation: CoreOperation) => void
  /** Exposes the live session (table) after every dispatch, for direct assertions on `removedInstanceIds`/`deck`/`boardCards` beyond what the DOM alone shows. */
  readonly onSession?: (session: DemoSessionState) => void
  /** RJ-8/RJ-13 — hands the test this harness's own `run`, so it can dispatch a Core operation directly (bypassing the Board's own UI, which correctly blocks interaction while a confirmation is open) to simulate "state changed for some other reason" — e.g. a Developer-side action — while a Remove confirmation happens to be open. */
  readonly onRunReady?: (run: (operation: CoreOperation) => void) => void
}) {
  const [session, setSession] = useState<DemoSessionState>(props.initialSession ?? createDemoSession())
  const [drawSpawnStack, setDrawSpawnStack] = useState<readonly InstanceId[]>([])

  function run(operation: CoreOperation): void {
    props.onRun?.(operation)
    setSession((current) => reduceDemoSession(current, operation))
  }

  const { onSession, onRunReady } = props
  useEffect(() => {
    onSession?.(session)
  }, [session, onSession])
  useEffect(() => {
    onRunReady?.(run)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [onRunReady])

  return (
    <FormalPlaySurface
      {...baseProps({ session, run, drawSpawnStack, onDrawSpawnStackChange: setDrawSpawnStack })}
    />
  )
}

function cardEl(id: string): HTMLElement {
  return screen.getByTestId(`formal-board-card-${id}`)
}
function queryCard(id: string): HTMLElement | null {
  return screen.queryByTestId(`formal-board-card-${id}`)
}
function deckLayer(): HTMLElement {
  return screen.getByTestId('formal-deck-loaded')
}
function drawButton(): HTMLElement {
  return screen.getByTestId('formal-draw-button')
}
function box(el: HTMLElement): { left: number; top: number; width: number; height: number } {
  return {
    left: Number(el.style.left.replace('px', '')),
    top: Number(el.style.top.replace('px', '')),
    width: Number(el.style.width.replace('px', '')),
    height: Number(el.style.height.replace('px', '')),
  }
}
function openCardMenu(id: string): void {
  fireEvent.contextMenu(cardEl(id))
}
function clickRemoveMenuItem(): void {
  fireEvent.click(screen.getByRole('menuitem', { name: '取り除く' }))
}
function clickRemoveConfirm(): void {
  fireEvent.click(screen.getByRole('button', { name: '取り除く' }))
}
function clickCancel(): void {
  fireEvent.click(screen.getByRole('button', { name: 'キャンセル' }))
}
function queryRemoveConfirm(): HTMLElement | null {
  return screen.queryByTestId('formal-remove-confirm')
}
function selectCard(id: string, pointerId = 401): void {
  fireEvent.pointerDown(cardEl(id), { button: 0, pointerId, clientX: 10, clientY: 10 })
  fireEvent.pointerUp(deckLayer(), { pointerId, clientX: 10, clientY: 10 })
}

describe('8J — Remove / Reset (Board Card Remove)', () => {
  it('RJ-1 — the Board Card context menu shows "取り除く"', () => {
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} />)
    openCardMenu('card-01')
    expect(screen.getByRole('menuitem', { name: '取り除く' })).toBeTruthy()
  })

  it('RJ-2 — choosing "取り除く" does not yet dispatch removeBoardCard; it opens a confirmation', () => {
    const runs: CoreOperation[] = []
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} onRun={(op) => runs.push(op)} />)
    openCardMenu('card-01')
    clickRemoveMenuItem()
    expect(runs.filter((op) => op.type === 'removeBoardCard')).toHaveLength(0)
    expect(queryRemoveConfirm()).toBeTruthy()
    expect(cardEl('card-01')).toBeTruthy()
  })

  it('RJ-3 — Cancel leaves the Card on the board and removedInstanceIds untouched', () => {
    let latest: DemoSessionState | undefined
    render(
      <ControlledFormal
        initialSession={sessionWithOneBoardCard()}
        onSession={(s) => {
          latest = s
        }}
      />,
    )
    openCardMenu('card-01')
    clickRemoveMenuItem()
    clickCancel()
    expect(cardEl('card-01')).toBeTruthy()
    expect(latest?.table.removedInstanceIds).toEqual([])
    expect(queryRemoveConfirm()).toBeNull()
  })

  it('RJ-4 — Confirm removes the Card from the board', () => {
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} />)
    openCardMenu('card-01')
    clickRemoveMenuItem()
    clickRemoveConfirm()
    expect(queryCard('card-01')).toBeNull()
  })

  it('RJ-5 — Confirm adds the instanceId to removedInstanceIds', () => {
    let latest: DemoSessionState | undefined
    render(
      <ControlledFormal
        initialSession={sessionWithOneBoardCard()}
        onSession={(s) => {
          latest = s
        }}
      />,
    )
    openCardMenu('card-01')
    clickRemoveMenuItem()
    clickRemoveConfirm()
    expect(latest?.table.removedInstanceIds).toEqual([asInstanceId('card-01')])
  })

  it('RJ-6 — removing the currently selected Card clears selection via the EXISTING generic reconciliation', () => {
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} />)
    selectCard('card-01')
    expect(cardEl('card-01').getAttribute('data-selected')).toBe('true')
    openCardMenu('card-01')
    clickRemoveMenuItem()
    clickRemoveConfirm()
    expect(queryCard('card-01')).toBeNull() // nothing left to be "selected" — the reconciliation ran without throwing
  })

  it('RJ-7 — removing the Card Detail\'s own target (via an external dispatch, while Detail is open) closes Detail via the EXISTING Stage 8H stale-target reconciliation', () => {
    let run: ((operation: CoreOperation) => void) | undefined
    render(
      <ControlledFormal
        initialSession={sessionWithOneBoardCard()}
        onRunReady={(r) => {
          run = r
        }}
      />,
    )
    fireEvent.doubleClick(cardEl('card-01')) // opens Card Detail
    expect(screen.getByTestId('formal-card-detail')).toBeTruthy()
    // A right-click can't reach this Card while Detail's own `modalLocked`
    // blocks all Card pointerdown input (§7 of the request) — exactly like
    // Stage 8H's own CD-16, this simulates "removed by some other actor"
    // (e.g. Developer Mode) directly through `run`, bypassing Formal's UI.
    act(() => {
      run?.({ type: 'removeBoardCard', instanceId: asInstanceId('card-01') })
    })
    expect(screen.queryByTestId('formal-card-detail')).toBeNull()
  })

  it('RJ-8 — after Remove, the Active Spawn Stack\'s existing gap-search reuses the vacated cascade step on the next Draw', () => {
    render(<ControlledFormal initialSession={createDemoSession()} />)
    const deckBox = box(screen.getByTestId('formal-deck-object'))
    fireEvent.click(drawButton()) // card-01 at step 0 (x-4/y+12)
    fireEvent.click(drawButton()) // card-02 at step 1 (x-8/y+16)
    openCardMenu('card-01')
    clickRemoveMenuItem()
    clickRemoveConfirm()
    expect(queryCard('card-01')).toBeNull()
    fireEvent.click(drawButton()) // card-03 should reuse the vacated step 0
    const third = box(cardEl('card-03'))
    expect(third.left - deckBox.left).toBeCloseTo(-4, 5)
    expect(third.top - deckBox.top).toBeCloseTo(12, 5)
  })

  it('RJ-9 — Cancel has no side effects on selection, face, rotation, or position', () => {
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} />)
    selectCard('card-01')
    const before = box(cardEl('card-01'))
    const faceBefore = cardEl('card-01').getAttribute('data-face')
    const rotationBefore = cardEl('card-01').getAttribute('data-rotation')
    openCardMenu('card-01')
    clickRemoveMenuItem()
    clickCancel()
    expect(cardEl('card-01').getAttribute('data-selected')).toBe('true')
    expect(box(cardEl('card-01'))).toEqual(before)
    expect(cardEl('card-01').getAttribute('data-face')).toBe(faceBefore)
    expect(cardEl('card-01').getAttribute('data-rotation')).toBe(rotationBefore)
  })

  it('RJ-10 — Return top is unaffected: still goes to the deck, never to removedInstanceIds', () => {
    let latest: DemoSessionState | undefined
    render(
      <ControlledFormal
        initialSession={sessionWithOneBoardCard()}
        onSession={(s) => {
          latest = s
        }}
      />,
    )
    openCardMenu('card-01')
    fireEvent.click(screen.getByRole('menuitem', { name: '山札の上へ戻す' }))
    expect(queryCard('card-01')).toBeNull()
    expect(latest?.table.removedInstanceIds).toEqual([])
    expect(latest?.table.deck?.instanceIds[0]).toBe(asInstanceId('card-01'))
  })

  it('RJ-11 — Return bottom is unaffected: still goes to the deck, never to removedInstanceIds', () => {
    let latest: DemoSessionState | undefined
    render(
      <ControlledFormal
        initialSession={sessionWithOneBoardCard()}
        onSession={(s) => {
          latest = s
        }}
      />,
    )
    openCardMenu('card-01')
    fireEvent.click(screen.getByRole('menuitem', { name: '山札の下へ戻す' }))
    expect(queryCard('card-01')).toBeNull()
    expect(latest?.table.removedInstanceIds).toEqual([])
    expect(latest?.table.deck?.instanceIds.at(-1)).toBe(asInstanceId('card-01'))
  })

  it('RJ-12 — Return-All + Shuffle never restores a previously-Removed Card; removedInstanceIds is untouched', () => {
    vi.spyOn(Math, 'random').mockReturnValue(0)
    let latest: DemoSessionState | undefined
    render(
      <ControlledFormal
        initialSession={sessionWithTwoBoardCards()}
        onSession={(s) => {
          latest = s
        }}
      />,
    )
    openCardMenu('card-01')
    clickRemoveMenuItem()
    clickRemoveConfirm()
    expect(queryCard('card-01')).toBeNull()
    expect(queryCard('card-02')).toBeTruthy()

    fireEvent.contextMenu(screen.getByTestId('formal-deck-object'))
    fireEvent.click(screen.getByRole('menuitem', { name: '盤面上のカードをすべて戻してシャッフル' }))
    fireEvent.click(screen.getByRole('button', { name: '戻してシャッフル' }))

    expect(screen.queryAllByTestId(/^formal-board-card-/)).toHaveLength(0)
    expect(latest?.table.removedInstanceIds).toEqual([asInstanceId('card-01')])
    // Only card-02 (the one genuinely on the board) came back — the deck
    // count reflects 3 original remaining + the 1 returned, never the
    // Removed card.
    expect(screen.getByTestId('deck-count').textContent).toBe('3枚')
  })

  it('RJ-13 — a stale Remove confirmation target (removed by another dispatch while the confirmation is open) closes safely with no throw', () => {
    let run: ((operation: CoreOperation) => void) | undefined
    render(
      <ControlledFormal
        initialSession={sessionWithOneBoardCard()}
        onRunReady={(r) => {
          run = r
        }}
      />,
    )
    openCardMenu('card-01')
    clickRemoveMenuItem()
    expect(queryRemoveConfirm()).toBeTruthy()
    expect(() => {
      act(() => {
        run?.({ type: 'returnBoardCardToDeck', instanceId: asInstanceId('card-01'), placement: 'top' })
      })
    }).not.toThrow()
    // The stale-target reconciliation (widened to cover `removeConfirm`,
    // same as the pre-existing `'card'` check) closes it automatically —
    // no separate cleanup logic was added for this variant.
    expect(queryRemoveConfirm()).toBeNull()
  })

  it('RJ-14 — after choosing Remove then Cancel, no context menu of any kind lingers', () => {
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} />)
    openCardMenu('card-01')
    clickRemoveMenuItem()
    expect(screen.queryByTestId('formal-card-context-menu')).toBeNull() // replaced by the confirmation, not stacked
    clickCancel()
    expect(queryRemoveConfirm()).toBeNull()
    expect(screen.queryByTestId('formal-card-context-menu')).toBeNull()
  })

  it('RJ-15 — while the Remove confirmation is open, Board Card gestures are blocked (viewLocked), matching the existing Return-All/Browse confirmation contract', () => {
    const runs: CoreOperation[] = []
    render(<ControlledFormal initialSession={sessionWithTwoBoardCards()} onRun={(op) => runs.push(op)} />)
    openCardMenu('card-01')
    clickRemoveMenuItem()
    // card-02 (a DIFFERENT, unrelated Card) must not be selectable/movable
    // while the confirmation for card-01 is open.
    fireEvent.pointerDown(cardEl('card-02'), { button: 0, pointerId: 55, clientX: 10, clientY: 10 })
    fireEvent.pointerUp(deckLayer(), { pointerId: 55, clientX: 10, clientY: 10 })
    expect(cardEl('card-02').getAttribute('data-selected')).toBe('false')
    expect(runs.filter((op) => op.type === 'bringBoardCardToFront')).toHaveLength(0)
  })
})
