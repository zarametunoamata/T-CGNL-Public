/** @vitest-environment jsdom */
/// <reference types="node" />

import { useEffect, useState } from 'react'
import { Blob as NodeBlob } from 'node:buffer'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import App from '../../src/App'
import { FormalPlaySurface, type FormalPlaySurfaceProps } from '../../src/ui/FormalPlaySurface'
import {
  createDemoSession,
  reduceDemoSession,
  type DemoSessionState,
} from '../../src/ui/demoSession'
import { applyOperation, asInstanceId, type CoreOperation, type InstanceId } from '../../src/core'
import { createDefaultFormalDeckView, type FormalDeckView } from '../../src/ui/formalDeckView'
import { createDefaultFormalSettings } from '../../src/ui/formalSettings'
import { createDefaultFormalView } from '../../src/ui/formalView'
import { applyCreatorOperation, createCreatorProject, type CreatorRuntime } from '../../src/creator'
import { buildPlayableDeck, type PlayableCardRuntime } from '../../src/creator-playable'
import { serializePlayableDeck } from '../../src/creator-cgnld'
import { createCreatorAssetStore } from '../../src/ui/creator/assetStore'
import { readCgnldImageDimensions, type CgnldImageDecoder } from '../../src/import'
import { prepareMainImport } from '../../src/ui/mainImportCgnld'

/**
 * Stage 8C — Draw, the Card/Deck right-click context menus, and the
 * Return-All-and-Shuffle confirmation, all wired to EXISTING Core operations
 * only. `FormalPlaySurface` is tested directly through a small stateful
 * harness (mirroring Stage 8B's `ControlledFormal`) for the interaction/menu
 * behavior, and through the full `App` for the two cases that genuinely need
 * App-owned state (`deckLoaded`, the Import pipeline, the Developer-Mode
 * toggle). The board's pixel size is mocked to a fixed 800x450 rect since
 * jsdom never computes real layout.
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
  // intentionally empty — default handler for props this suite does not exercise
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

/**
 * A stateful harness: `run` dispatches through the real `reduceDemoSession`
 * reducer (the same one `App` uses) so Draw/Flip/Rotate/Return/Shuffle actually
 * re-render, and `onDeckViewChange` mirrors Stage 8B's controlled `deckView`.
 */
function ControlledFormal(props: {
  readonly initialSession?: DemoSessionState
  readonly initialView?: FormalDeckView
  readonly onSessionChange?: (session: DemoSessionState) => void
  readonly onViewChange?: (view: FormalDeckView) => void
  /**
   * Hands the test this harness's own `run`, so it can dispatch an operation
   * against the SAME live session from outside — e.g. to simulate "another
   * Board Card arrives via Developer Mode while a Formal confirmation is
   * open" without a no-op `run` stub masking whether the component actually
   * re-reads current state. `run` closes over `setSession`'s functional
   * updater, never a snapshot of `session`, so capturing it once at mount is
   * enough — it stays correct for the harness's entire lifetime.
   */
  readonly onRunReady?: (run: (operation: CoreOperation) => void) => void
}) {
  const [session, setSession] = useState<DemoSessionState>(props.initialSession ?? createDemoSession())
  const [view, setView] = useState<FormalDeckView>(props.initialView ?? createDefaultFormalDeckView())
  // Real, persistent App-like storage (not a no-op stub) — placement-stability
  // tests need this to actually survive across renders, the same way App's
  // own `boardCardSlots` state does.
  const [boardCardSlots, setBoardCardSlots] = useState<Readonly<Record<string, number>>>({})
  // Hands-on Follow-up 6 — same real, persistent storage for the Active
  // Spawn Stack, mirroring App's own `drawSpawnStack` state: a no-op stub
  // here would silently reset every still-at-initial-Draw-position Card's
  // fallback offset on every re-render, exactly the Developer-round-trip
  // regression this prop was lifted out of `FormalPlaySurface` to fix.
  const [drawSpawnStack, setDrawSpawnStack] = useState<readonly InstanceId[]>([])

  function run(operation: CoreOperation): void {
    setSession((current) => {
      const next = reduceDemoSession(current, operation)
      props.onSessionChange?.(next)
      return next
    })
  }

  const { onRunReady } = props
  useEffect(() => {
    onRunReady?.(run)
    // `run` closes over `setSession`'s functional updater (never a `session`
    // snapshot), so the mount-time closure stays correct for the harness's
    // whole lifetime — intentionally mount-only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [onRunReady])

  function onDeckViewChange(next: FormalDeckView): void {
    setView(next)
    props.onViewChange?.(next)
  }

  return (
    <FormalPlaySurface
      {...baseProps({
        session,
        run,
        deckView: view,
        onDeckViewChange,
        boardCardSlots,
        onBoardCardSlotsChange: setBoardCardSlots,
        drawSpawnStack,
        onDrawSpawnStackChange: setDrawSpawnStack,
      })}
    />
  )
}

function deckObject(): HTMLElement {
  return screen.getByTestId('formal-deck-object')
}
function boxOf(el: HTMLElement): { left: number; top: number; width: number; height: number } {
  return {
    left: Number(el.style.left.replace('px', '')),
    top: Number(el.style.top.replace('px', '')),
    width: Number(el.style.width.replace('px', '')),
    height: Number(el.style.height.replace('px', '')),
  }
}

/**
 * Stage 8G B-1 fix — mirrors `developerBoardPositionForDraw` in
 * `FormalPlaySurface.tsx` exactly (a private, unexported helper there):
 * since Formal now derives a Card's render position from `card.position`
 * whenever it differs from this SAME deterministic Draw-assigned value
 * (`isCardAtInitialDrawPosition`), a test-only fixture that dispatched the
 * same fixed `{x:10,y:10}` for every draw — harmless before B-1, since
 * placement was slot-only — would now make every drawn card compare as
 * "moved" and collapse onto one shared position. Passing a per-index value
 * that matches production's own cascade keeps every pre-Stage-8G placement
 * assertion in this file meaningful again.
 */
function developerBoardPositionForDraw(boardCardCount: number): { x: number; y: number } {
  return {
    x: 300 + (boardCardCount % 3) * 150,
    y: 190 + Math.floor(boardCardCount / 3) * 210,
  }
}

function drawNTimes(session: DemoSessionState, n: number): DemoSessionState {
  let current = session
  for (let index = 0; index < n; index += 1) {
    const boardCardCount = Object.keys(current.table.boardCards).length
    const result = applyOperation(current.table, {
      type: 'drawTopCard',
      boardPosition: developerBoardPositionForDraw(boardCardCount),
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
function sessionWithThreeBoardCards(): DemoSessionState {
  return drawNTimes(createDemoSession(), 3)
}
function sessionWithEmptyDeck(): DemoSessionState {
  return drawNTimes(createDemoSession(), 4)
}

function sessionWithFlippedRotatedBoardCard(): DemoSessionState {
  const session = sessionWithOneBoardCard()
  const instanceId = asInstanceId('card-01')
  const flipped = applyOperation(session.table, { type: 'setBoardCardFace', instanceId, face: 'front' })
  if (!flipped.ok) throw new Error(flipped.error.code)
  const rotated = applyOperation(flipped.state, { type: 'rotateBoardCard', instanceId, rotation: 180 })
  if (!rotated.ok) throw new Error(rotated.error.code)
  return { ...session, table: rotated.state }
}

function sessionWithOneFrontBoardCard(): DemoSessionState {
  const session = sessionWithOneBoardCard()
  const flipped = applyOperation(session.table, {
    type: 'setBoardCardFace',
    instanceId: asInstanceId('card-01'),
    face: 'front',
  })
  if (!flipped.ok) throw new Error(flipped.error.code)
  return { ...session, table: flipped.state }
}

function surfaceOf(card: HTMLElement): HTMLElement {
  const surface = card.querySelector('.formal-board-card-surface')
  if (!(surface instanceof HTMLElement)) throw new Error('no .formal-board-card-surface found')
  return surface
}

// --- §27 Draw ----------------------------------------------------------------

describe('8C — Draw', () => {
  it('A — the Draw button is visible', () => {
    render(<ControlledFormal />)
    expect(screen.getByTestId('formal-draw-button')).toBeTruthy()
    expect(screen.getByTestId('formal-draw-button').textContent).toBe('1枚引く')
  })

  it('B — moves the Deck top card onto the Board via drawTopCard', () => {
    render(<ControlledFormal />)
    fireEvent.click(screen.getByTestId('formal-draw-button'))
    expect(screen.getByTestId('formal-board-card-card-01')).toBeTruthy()
  })

  it('C — decrements the deck count by one', () => {
    render(<ControlledFormal />)
    fireEvent.click(screen.getByTestId('formal-draw-button'))
    expect(screen.getByTestId('deck-count').textContent).toBe('3枚')
  })

  it('D — increments the Board Card count by one', () => {
    render(<ControlledFormal />)
    expect(screen.queryAllByTestId(/^formal-board-card-/)).toHaveLength(0)
    fireEvent.click(screen.getByTestId('formal-draw-button'))
    expect(screen.queryAllByTestId(/^formal-board-card-/)).toHaveLength(1)
  })

  it('E — the drawn card uses the shared Deck/Card size', () => {
    render(<ControlledFormal />)
    fireEvent.click(screen.getByTestId('formal-draw-button'))
    const deckBox = boxOf(deckObject())
    const card = boxOf(screen.getByTestId('formal-board-card-card-01'))
    expect(card.width).toBeCloseTo(deckBox.width, 3)
    expect(card.height).toBeCloseTo(deckBox.height, 3)
  })

  it('F — Hands-on Follow-up 2 §18-20, offset by Follow-up 5 §26-29 — a fresh Draw spawns at the Deck\'s own current position (x-4/y+12 micro-cascade base), fully on-board', () => {
    render(<ControlledFormal />)
    fireEvent.click(screen.getByTestId('formal-draw-button'))
    const deckBox = boxOf(deckObject())
    const card = boxOf(screen.getByTestId('formal-board-card-card-01'))
    expect(card.left).toBeCloseTo(deckBox.left - 4, 3)
    expect(card.top).toBeCloseTo(deckBox.top + 12, 3)
    expect(card.left).toBeGreaterThanOrEqual(0)
    expect(card.top).toBeGreaterThanOrEqual(0)
    expect(card.left + card.width).toBeLessThanOrEqual(BOARD_RECT.width + 0.01)
    expect(card.top + card.height).toBeLessThanOrEqual(BOARD_RECT.height + 0.01)
  })

  it('G — Hands-on Follow-up 5 §26-29 — consecutive draws (Deck unmoved) each step a little further left+down, exactly like a real pile fanning slightly', () => {
    render(<ControlledFormal />)
    fireEvent.click(screen.getByTestId('formal-draw-button'))
    fireEvent.click(screen.getByTestId('formal-draw-button'))
    const first = boxOf(screen.getByTestId('formal-board-card-card-01'))
    const second = boxOf(screen.getByTestId('formal-board-card-card-02'))
    expect(second.left).toBeCloseTo(first.left - 4, 3)
    expect(second.top).toBeCloseTo(first.top + 4, 3)
  })

  it('H — every drawn card stays clamped fully on-board across several draws', () => {
    render(<ControlledFormal />)
    for (let index = 0; index < 4; index += 1) {
      fireEvent.click(screen.getByTestId('formal-draw-button'))
    }
    for (const card of screen.queryAllByTestId(/^formal-board-card-/)) {
      const box = boxOf(card)
      expect(box.left).toBeGreaterThanOrEqual(0)
      expect(box.top).toBeGreaterThanOrEqual(0)
      expect(box.left + box.width).toBeLessThanOrEqual(BOARD_RECT.width + 0.01)
      expect(box.top + box.height).toBeLessThanOrEqual(BOARD_RECT.height + 0.01)
    }
  })

  it('I — the Draw button is disabled once the deck is empty, and clicking it is a safe no-op', () => {
    render(<ControlledFormal initialSession={sessionWithEmptyDeck()} />)
    const button = screen.getByTestId('formal-draw-button') as HTMLButtonElement
    expect(button.disabled).toBe(true)
    fireEvent.click(button)
    expect(screen.queryAllByTestId(/^formal-board-card-/)).toHaveLength(4)
    expect(screen.getByTestId('deck-count').textContent).toBe('0枚')
  })
})

// --- §28 Card context menu ----------------------------------------------------

describe('8C — Card context menu', () => {
  it('A — right-click on a Board Card opens its context menu', () => {
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} />)
    fireEvent.contextMenu(screen.getByTestId('formal-board-card-card-01'))
    expect(screen.getByTestId('formal-card-context-menu')).toBeTruthy()
  })

  it('B — prevents the browser default context menu', () => {
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} />)
    const notPrevented = fireEvent.contextMenu(screen.getByTestId('formal-board-card-card-01'))
    expect(notPrevented).toBe(false)
  })

  it('C — Flip toggles the card face via setBoardCardFace', () => {
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} />)
    expect(screen.getByTestId('formal-board-card-card-01').getAttribute('data-face')).toBe('back')
    fireEvent.contextMenu(screen.getByTestId('formal-board-card-card-01'))
    fireEvent.click(screen.getByRole('menuitem', { name: '表裏を切り替える' }))
    expect(screen.getByTestId('formal-board-card-card-01').getAttribute('data-face')).toBe('front')
  })

  it('D — Rotate advances rotation by 90° via rotateBoardCard', () => {
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} />)
    expect(screen.getByTestId('formal-board-card-card-01').getAttribute('data-rotation')).toBe('0')
    fireEvent.contextMenu(screen.getByTestId('formal-board-card-card-01'))
    fireEvent.click(screen.getByRole('menuitem', { name: '90°回転' }))
    expect(screen.getByTestId('formal-board-card-card-01').getAttribute('data-rotation')).toBe('90')
  })

  it('E — Reset orientation sets face=front AND rotation=0 in one action', () => {
    render(<ControlledFormal initialSession={sessionWithFlippedRotatedBoardCard()} />)
    const before = screen.getByTestId('formal-board-card-card-01')
    expect(before.getAttribute('data-face')).toBe('front')
    expect(before.getAttribute('data-rotation')).toBe('180')

    fireEvent.contextMenu(before)
    fireEvent.click(screen.getByRole('menuitem', { name: '正位置に戻す' }))

    const after = screen.getByTestId('formal-board-card-card-01')
    expect(after.getAttribute('data-face')).toBe('front')
    expect(after.getAttribute('data-rotation')).toBe('0')
  })

  it('F — Return top sends the card to the deck top via returnBoardCardToDeck', () => {
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} />)
    fireEvent.contextMenu(screen.getByTestId('formal-board-card-card-01'))
    fireEvent.click(screen.getByRole('menuitem', { name: '山札の上へ戻す' }))

    expect(screen.queryByTestId('formal-board-card-card-01')).toBeNull()
    expect(screen.getByTestId('deck-count').textContent).toBe('4枚')

    fireEvent.click(screen.getByTestId('formal-draw-button'))
    expect(screen.getByTestId('formal-board-card-card-01')).toBeTruthy()
  })

  it('G — Return bottom sends the card behind the existing deck order', () => {
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} />)
    fireEvent.contextMenu(screen.getByTestId('formal-board-card-card-01'))
    fireEvent.click(screen.getByRole('menuitem', { name: '山札の下へ戻す' }))

    expect(screen.queryByTestId('formal-board-card-card-01')).toBeNull()
    fireEvent.click(screen.getByTestId('formal-draw-button'))
    expect(screen.getByTestId('formal-board-card-card-02')).toBeTruthy()
    expect(screen.queryByTestId('formal-board-card-card-01')).toBeNull()
  })

  it('H — the menu closes once the chosen operation runs', () => {
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} />)
    fireEvent.contextMenu(screen.getByTestId('formal-board-card-card-01'))
    fireEvent.click(screen.getByRole('menuitem', { name: '表裏を切り替える' }))
    expect(screen.queryByTestId('formal-card-context-menu')).toBeNull()
  })

  it('I — closes safely if its target card stops being a Board Card via another operation', () => {
    const initialSession = sessionWithOneBoardCard()
    const { rerender } = render(<FormalPlaySurface {...baseProps({ session: initialSession })} />)

    fireEvent.contextMenu(screen.getByTestId('formal-board-card-card-01'))
    expect(screen.getByTestId('formal-card-context-menu')).toBeTruthy()

    const removed = applyOperation(initialSession.table, {
      type: 'returnBoardCardToDeck',
      instanceId: asInstanceId('card-01'),
      placement: 'top',
    })
    if (!removed.ok) throw new Error(removed.error.code)
    rerender(<FormalPlaySurface {...baseProps({ session: { ...initialSession, table: removed.state } })} />)

    expect(screen.queryByTestId('formal-card-context-menu')).toBeNull()
  })
})

// --- B-1 Formal rotation visualization ---------------------------------------

describe('8C — B-1: Formal rotation visualization', () => {
  it('A — rotation 0 renders no visual rotation', () => {
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} />)
    const card = screen.getByTestId('formal-board-card-card-01')
    expect(surfaceOf(card).style.transform).toBe('rotate(0deg)')
  })

  it('B — Rotate applies rotate(90deg) to the visual surface', () => {
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} />)
    fireEvent.contextMenu(screen.getByTestId('formal-board-card-card-01'))
    fireEvent.click(screen.getByRole('menuitem', { name: '90°回転' }))
    const card = screen.getByTestId('formal-board-card-card-01')
    expect(surfaceOf(card).style.transform).toBe('rotate(90deg)')
    expect(card.getAttribute('data-rotation')).toBe('90')
  })

  it('C — a second Rotate reaches rotate(180deg)', () => {
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} />)
    for (let index = 0; index < 2; index += 1) {
      fireEvent.contextMenu(screen.getByTestId('formal-board-card-card-01'))
      fireEvent.click(screen.getByRole('menuitem', { name: '90°回転' }))
    }
    const card = screen.getByTestId('formal-board-card-card-01')
    expect(surfaceOf(card).style.transform).toBe('rotate(180deg)')
  })

  it('D — a third Rotate reaches rotate(270deg)', () => {
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} />)
    for (let index = 0; index < 3; index += 1) {
      fireEvent.contextMenu(screen.getByTestId('formal-board-card-card-01'))
      fireEvent.click(screen.getByRole('menuitem', { name: '90°回転' }))
    }
    const card = screen.getByTestId('formal-board-card-card-01')
    expect(surfaceOf(card).style.transform).toBe('rotate(270deg)')
  })

  it('E — Reset orientation visually returns the card to rotate(0deg), front', () => {
    render(<ControlledFormal initialSession={sessionWithFlippedRotatedBoardCard()} />)
    const before = screen.getByTestId('formal-board-card-card-01')
    expect(surfaceOf(before).style.transform).toBe('rotate(180deg)')

    fireEvent.contextMenu(before)
    fireEvent.click(screen.getByRole('menuitem', { name: '正位置に戻す' }))

    const after = screen.getByTestId('formal-board-card-card-01')
    expect(after.getAttribute('data-face')).toBe('front')
    expect(surfaceOf(after).style.transform).toBe('rotate(0deg)')
  })

  it('F — Flip and Rotate are independent and both take visual effect', () => {
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} />)
    fireEvent.contextMenu(screen.getByTestId('formal-board-card-card-01'))
    fireEvent.click(screen.getByRole('menuitem', { name: '90°回転' }))
    fireEvent.contextMenu(screen.getByTestId('formal-board-card-card-01'))
    fireEvent.click(screen.getByRole('menuitem', { name: '表裏を切り替える' }))

    const after = screen.getByTestId('formal-board-card-card-01')
    expect(after.getAttribute('data-face')).toBe('front')
    expect(surfaceOf(after).style.transform).toBe('rotate(90deg)')
  })

  it('G — the image containment fix carries over to the inner rotated surface', async () => {
    render(<ControlledFormal initialSession={sessionWithOneFrontBoardCard()} />)
    const card = screen.getByTestId('formal-board-card-card-01')
    fireEvent.contextMenu(card)
    fireEvent.click(screen.getByRole('menuitem', { name: '90°回転' }))

    const after = screen.getByTestId('formal-board-card-card-01')
    const img = await within(after).findByRole('img')
    expect(surfaceOf(after).contains(img)).toBe(true)
  })

  it('H — the shared size contract (outer hit box) is unaffected by rotation', () => {
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} />)
    fireEvent.contextMenu(screen.getByTestId('formal-board-card-card-01'))
    fireEvent.click(screen.getByRole('menuitem', { name: '90°回転' }))

    const after = screen.getByTestId('formal-board-card-card-01')
    const deckBox = boxOf(deckObject())
    expect(Number(after.style.width.replace('px', ''))).toBeCloseTo(deckBox.width, 3)
    expect(Number(after.style.height.replace('px', ''))).toBeCloseTo(deckBox.height, 3)
  })

  it('I — the context-menu hit target still works on a rotated card', () => {
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} />)
    fireEvent.contextMenu(screen.getByTestId('formal-board-card-card-01'))
    fireEvent.click(screen.getByRole('menuitem', { name: '90°回転' }))

    const after = screen.getByTestId('formal-board-card-card-01')
    fireEvent.contextMenu(after)
    expect(screen.getByTestId('formal-card-context-menu')).toBeTruthy()
  })

  it('CSS contract: the outer hit box stays unrotated (overflow: visible) while the inner surface carries the transform origin', () => {
    const css = readFileSync(resolve(process.cwd(), 'src/App.css'), 'utf8')
    const outerRule = (css.match(/\.formal-board-card\s*\{([^}]*)\}/)?.[1] ?? '').replace(/\s+/g, ' ').trim()
    const surfaceRule = (css.match(/\.formal-board-card-surface\s*\{([^}]*)\}/)?.[1] ?? '')
      .replace(/\s+/g, ' ')
      .trim()
    expect(outerRule).toMatch(/overflow:\s*visible/)
    expect(outerRule).not.toMatch(/transform/)
    expect(surfaceRule).toMatch(/position:\s*relative/)
  })
})

// --- Stage 8C B-3 — rotation-aware edge clamp --------------------------------

/**
 * Under this app's own cascade-right Draw placement (`boardCardRenderRect`:
 * `deckRect.left + deckRect.width * 0.25 + index * stepX`), a Board Card's
 * raw left is always `deckRect.left + 0.25 * cardWidth`, and `deckRect.left`
 * itself is never negative (Stage 8B's own Deck clamp) — so under THIS
 * app's fixed 63:88 ratio, `0.25 * cardWidth` always exceeds the rotation
 * clamp's own left margin (`(height - width) / 2 ≈ 0.1984 * cardWidth`), for
 * any board/card size. A drawn card's outer box can therefore never reach
 * the board's LEFT edge, and §13's left-edge cases (A, C) are not
 * reachable as a DOM/Draw scenario — they are proven directly and
 * exhaustively at the pure-geometry level instead (see
 * `formalDeckView.test.ts`'s `clampRotatedVisualTopLeft` suite, which
 * places a hit box AT the true left edge). The RIGHT edge (reachable by
 * dragging the Deck there, then Drawing) is what these DOM tests exercise.
 */
function deckViewAtRightEdge(): FormalDeckView {
  return { ...createDefaultFormalDeckView(), center: { x: 0.999, y: 0.5 } }
}

function rotateCardNTimes(times: number): void {
  for (let index = 0; index < times; index += 1) {
    fireEvent.contextMenu(screen.getByTestId('formal-board-card-card-01'))
    fireEvent.click(screen.getByRole('menuitem', { name: '90°回転' }))
  }
}

function visualRightEdge(box: { left: number; width: number; height: number }): number {
  return box.left + (box.width + box.height) / 2
}

describe('8C — B-3: rotation-aware edge clamp', () => {
  it('B — right edge + 90°: the rotated visual stays fully inside the board', () => {
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} initialView={deckViewAtRightEdge()} />)
    rotateCardNTimes(1)
    const box = boxOf(screen.getByTestId('formal-board-card-card-01'))
    expect(visualRightEdge(box)).toBeLessThanOrEqual(BOARD_RECT.width + 0.01)
  })

  it('D — right edge + 270°: the rotated visual stays fully inside the board', () => {
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} initialView={deckViewAtRightEdge()} />)
    rotateCardNTimes(3)
    const box = boxOf(screen.getByTestId('formal-board-card-card-01'))
    expect(visualRightEdge(box)).toBeLessThanOrEqual(BOARD_RECT.width + 0.01)
  })

  it('E — 0°: the existing (pre-B-3) clamp is unaffected at the right edge', () => {
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} initialView={deckViewAtRightEdge()} />)
    const box = boxOf(screen.getByTestId('formal-board-card-card-01'))
    expect(box.left + box.width).toBeLessThanOrEqual(BOARD_RECT.width + 0.01)
  })

  it('F — 180°: unaffected — the visual footprint equals the outer box there', () => {
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} initialView={deckViewAtRightEdge()} />)
    rotateCardNTimes(2)
    const box = boxOf(screen.getByTestId('formal-board-card-card-01'))
    expect(box.left + box.width).toBeLessThanOrEqual(BOARD_RECT.width + 0.01)
  })

  it('G — a rotated, right-edge, front-face (runtime image) Card stays contained', async () => {
    render(
      <ControlledFormal initialSession={sessionWithOneFrontBoardCard()} initialView={deckViewAtRightEdge()} />,
    )
    rotateCardNTimes(1)
    const card = screen.getByTestId('formal-board-card-card-01')
    const img = await within(card).findByRole('img')
    expect(surfaceOf(card).contains(img)).toBe(true)
    expect(visualRightEdge(boxOf(card))).toBeLessThanOrEqual(BOARD_RECT.width + 0.01)
  })

  it('H — a rotated, right-edge fallback (no image) Card stays contained', () => {
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} initialView={deckViewAtRightEdge()} />)
    rotateCardNTimes(1)
    const card = screen.getByTestId('formal-board-card-card-01')
    expect(within(card).queryByRole('img')).toBeNull()
    expect(visualRightEdge(boxOf(card))).toBeLessThanOrEqual(BOARD_RECT.width + 0.01)
  })

  it('I — the shared size contract is unaffected by the edge/rotation adjustment', () => {
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} initialView={deckViewAtRightEdge()} />)
    rotateCardNTimes(1)
    const card = screen.getByTestId('formal-board-card-card-01')
    const deckBox = boxOf(deckObject())
    expect(Number(card.style.width.replace('px', ''))).toBeCloseTo(deckBox.width, 3)
    expect(Number(card.style.height.replace('px', ''))).toBeCloseTo(deckBox.height, 3)
  })

  it('J — the context-menu hit target still works on an edge-adjusted, rotated card', () => {
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} initialView={deckViewAtRightEdge()} />)
    rotateCardNTimes(1)
    fireEvent.contextMenu(screen.getByTestId('formal-board-card-card-01'))
    expect(screen.getByTestId('formal-card-context-menu')).toBeTruthy()
  })
})

// --- Hands-on fix — Board Card placement stability (identity, not MRU) ------

/**
 * 雪さん hands-on found: overlapping Board Cards visibly swapped position
 * when Flip/Rotate ran on one of them. Root cause — confirmed in the actual
 * code, not guessed — `boardCardRenderRect` was receiving the card's index
 * in `boardCards` (an array freshly `.sort()`-ed by MRU every render), not a
 * stable per-card value. Flip/Rotate bump MRU (existing, correct Core
 * contract), which reorders that sort, which silently reassigned every OTHER
 * card's render position too. Fixed by `resolveBoardCardSlots` — a stable
 * `instanceId -> slot` map, App-owned so it survives a Developer round trip,
 * fed to `boardCardRenderRect` INSTEAD of the sort-array index. MRU still
 * drives DOM order (and so z-order/front-most) — only PLACEMENT is now
 * identity-keyed. These tests open a Card menu by explicit `data-testid`
 * (never a coordinate click), so a wrong-card mix-up would fail loudly.
 */
function flipCardById(instanceId: string): void {
  fireEvent.contextMenu(screen.getByTestId(`formal-board-card-${instanceId}`))
  fireEvent.click(screen.getByRole('menuitem', { name: '表裏を切り替える' }))
}

function rotateCardById(instanceId: string): void {
  fireEvent.contextMenu(screen.getByTestId(`formal-board-card-${instanceId}`))
  fireEvent.click(screen.getByRole('menuitem', { name: '90°回転' }))
}

function frontmostCardId(): string {
  const cards = screen.getAllByTestId(/^formal-board-card-/)
  const last = cards[cards.length - 1]
  if (!last) throw new Error('no board cards rendered')
  return last.getAttribute('data-testid')!.replace('formal-board-card-', '')
}

describe('8C — hands-on fix: Board Card placement stability (identity, not MRU)', () => {
  // Tests I/J/K build a real `.cgnld` via the Creator pipeline and mount the
  // full `App` — same canvas/URL stubbing the later "common: Developer
  // toggle / Import reset" describe uses (a `beforeAll` only reaches its own
  // describe block, not this earlier sibling, so it's duplicated here).
  beforeAll(() => {
    HTMLCanvasElement.prototype.getContext = (() => null) as unknown as HTMLCanvasElement['getContext']
    vi.stubGlobal('URL', {
      createObjectURL: vi.fn(() => `blob:placement-${Math.random().toString(16).slice(2)}`),
      revokeObjectURL: vi.fn(),
    })
  })

  it('A — three drawn cards each get a distinct, stable position', () => {
    render(<ControlledFormal initialSession={sessionWithThreeBoardCards()} />)
    const p1 = boxOf(screen.getByTestId('formal-board-card-card-01'))
    const p2 = boxOf(screen.getByTestId('formal-board-card-card-02'))
    const p3 = boxOf(screen.getByTestId('formal-board-card-card-03'))
    expect(p1).not.toEqual(p2)
    expect(p2).not.toEqual(p3)
    expect(p1).not.toEqual(p3)
  })

  it('B — Flipping the bottom-most card only changes ITS face; all three positions stay put', () => {
    render(<ControlledFormal initialSession={sessionWithThreeBoardCards()} />)
    const before = {
      p1: boxOf(screen.getByTestId('formal-board-card-card-01')),
      p2: boxOf(screen.getByTestId('formal-board-card-card-02')),
      p3: boxOf(screen.getByTestId('formal-board-card-card-03')),
    }
    expect(frontmostCardId()).toBe('card-03') // highest MRU (drawn last) starts frontmost

    flipCardById('card-01')

    expect(screen.getByTestId('formal-board-card-card-01').getAttribute('data-face')).toBe('front')
    expect(frontmostCardId()).toBe('card-01') // Flip legitimately bumps MRU
    expect(boxOf(screen.getByTestId('formal-board-card-card-01'))).toEqual(before.p1)
    expect(boxOf(screen.getByTestId('formal-board-card-card-02'))).toEqual(before.p2)
    expect(boxOf(screen.getByTestId('formal-board-card-card-03'))).toEqual(before.p3)
  })

  it('C — Flipping a second card afterward still leaves every position exactly where it was', () => {
    render(<ControlledFormal initialSession={sessionWithThreeBoardCards()} />)
    const before = {
      p1: boxOf(screen.getByTestId('formal-board-card-card-01')),
      p2: boxOf(screen.getByTestId('formal-board-card-card-02')),
      p3: boxOf(screen.getByTestId('formal-board-card-card-03')),
    }

    flipCardById('card-01')
    flipCardById('card-02')

    expect(screen.getByTestId('formal-board-card-card-02').getAttribute('data-face')).toBe('front')
    expect(frontmostCardId()).toBe('card-02')
    expect(boxOf(screen.getByTestId('formal-board-card-card-01'))).toEqual(before.p1)
    expect(boxOf(screen.getByTestId('formal-board-card-card-02'))).toEqual(before.p2)
    expect(boxOf(screen.getByTestId('formal-board-card-card-03'))).toEqual(before.p3)
  })

  it('D — Rotate changes only rotation; placement (the base, pre-edge-clamp position) is unaffected', () => {
    render(<ControlledFormal initialSession={sessionWithThreeBoardCards()} />)
    const before = boxOf(screen.getByTestId('formal-board-card-card-02'))

    rotateCardById('card-02')

    expect(screen.getByTestId('formal-board-card-card-02').getAttribute('data-rotation')).toBe('90')
    expect(boxOf(screen.getByTestId('formal-board-card-card-02'))).toEqual(before)
    // siblings, again, are completely unaffected
    expect(screen.getByTestId('formal-board-card-card-01').getAttribute('data-rotation')).toBe('0')
    expect(screen.getByTestId('formal-board-card-card-03').getAttribute('data-rotation')).toBe('0')
  })

  it('E — Reset orientation returns to front/0° with placement unchanged throughout', () => {
    render(<ControlledFormal initialSession={sessionWithThreeBoardCards()} />)
    const before = boxOf(screen.getByTestId('formal-board-card-card-02'))

    rotateCardById('card-02')
    fireEvent.contextMenu(screen.getByTestId('formal-board-card-card-02'))
    fireEvent.click(screen.getByRole('menuitem', { name: '正位置に戻す' }))

    const after = screen.getByTestId('formal-board-card-card-02')
    expect(after.getAttribute('data-face')).toBe('front')
    expect(after.getAttribute('data-rotation')).toBe('0')
    expect(boxOf(after)).toEqual(before)
  })

  it('F — target identity is correct: Flip dispatches against the RIGHT-CLICKED card only, never a different one', () => {
    render(<ControlledFormal initialSession={sessionWithThreeBoardCards()} />)
    flipCardById('card-02')

    expect(screen.getByTestId('formal-board-card-card-01').getAttribute('data-face')).toBe('back')
    expect(screen.getByTestId('formal-board-card-card-02').getAttribute('data-face')).toBe('front')
    expect(screen.getByTestId('formal-board-card-card-03').getAttribute('data-face')).toBe('back')
  })

  it('G — Return drops that card\'s placement; the deck-relative cascade behaves as if it never existed', () => {
    // Stage 8G B-3 fix — built via a REAL click (not the `sessionWithOneBoardCard`
    // fixture's own direct `applyOperation` dispatch): the fixture and
    // production `drawCard()` are no longer required to agree on a Core
    // position formula (only on the Formal-visible RESULT for a never-moved
    // Card), so `originalP1` must come from the SAME real Draw path the
    // redraw below also uses, for this before/after comparison to mean
    // anything.
    render(<ControlledFormal initialSession={createDemoSession()} />)
    fireEvent.click(screen.getByTestId('formal-draw-button'))
    const originalP1 = boxOf(screen.getByTestId('formal-board-card-card-01'))

    fireEvent.contextMenu(screen.getByTestId('formal-board-card-card-01'))
    fireEvent.click(screen.getByRole('menuitem', { name: '山札の上へ戻す' }))
    fireEvent.click(screen.getByTestId('formal-draw-button')) // re-draws card-01 (same deck, placement 'top')

    // A fresh Draw of the same instance lands at the SAME first-slot cascade
    // position — nothing was left over from its earlier, now-dropped slot.
    expect(boxOf(screen.getByTestId('formal-board-card-card-01'))).toEqual(originalP1)
  })

  it('H — Return All + Shuffle clears every placement; the next Draw starts the cascade fresh', () => {
    vi.spyOn(Math, 'random').mockReturnValue(0)
    // Stage 8G B-3 fix — same reasoning as G: built via 3 real clicks.
    render(<ControlledFormal initialSession={createDemoSession()} />)
    fireEvent.click(screen.getByTestId('formal-draw-button'))
    fireEvent.click(screen.getByTestId('formal-draw-button'))
    fireEvent.click(screen.getByTestId('formal-draw-button'))
    const originalP1 = boxOf(screen.getByTestId('formal-board-card-card-01'))

    fireEvent.contextMenu(deckObject())
    fireEvent.click(screen.getByRole('menuitem', { name: '盤面上のカードをすべて戻してシャッフル' }))
    fireEvent.click(screen.getByRole('button', { name: '戻してシャッフル' }))
    expect(screen.queryAllByTestId(/^formal-board-card-/)).toHaveLength(0)

    fireEvent.click(screen.getByTestId('formal-draw-button'))
    const firstNewCard = screen.getAllByTestId(/^formal-board-card-/)[0]!
    expect(boxOf(firstNewCard)).toEqual(originalP1)
  })

  it('I — a fresh Import resets placements (verified via the App-level pipeline)', async () => {
    render(<App prepareCgnldImport={jsdomPrepare} />)
    loadFormalDeck(await makeCgnldFile('PlaceA', 2))
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('Imported .cgnld'))
    fireEvent.click(screen.getByTestId('formal-draw-button'))
    const firstDeckPosition = boxOf(screen.getByTestId(/^formal-board-card-/))

    loadFormalDeck(await makeCgnldFile('PlaceB', 2))
    await waitFor(() => expect(screen.queryAllByTestId(/^formal-board-card-/)).toHaveLength(0))
    fireEvent.click(screen.getByTestId('formal-draw-button'))

    // The new deck's first Draw lands at the SAME first-slot cascade position
    // as the old deck's did — no stale slot carried over from the old Import.
    expect(boxOf(screen.getByTestId(/^formal-board-card-/))).toEqual(firstDeckPosition)
  })

  it('J — Developer round-trip preserves surviving Cards\' placements', async () => {
    render(<App prepareCgnldImport={jsdomPrepare} />)
    loadFormalDeck(await makeCgnldFile('RoundTrip', 2))
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('Imported .cgnld'))
    fireEvent.click(screen.getByTestId('formal-draw-button'))
    fireEvent.click(screen.getByTestId('formal-draw-button'))
    const cardsBefore = screen.getAllByTestId(/^formal-board-card-/)
    const before = cardsBefore.map((card) => ({ id: card.getAttribute('data-testid'), box: boxOf(card) }))
    expect(before).toHaveLength(2)

    fireEvent.keyDown(window, { key: 'D', ctrlKey: true, shiftKey: true }) // -> Developer
    fireEvent.keyDown(window, { key: 'D', ctrlKey: true, shiftKey: true }) // -> back to Formal

    for (const { id, box } of before) {
      expect(boxOf(screen.getByTestId(id!))).toEqual(box)
    }
  })

  it('K — a Board Card drawn while in Developer Mode gets a deterministic placement back in Formal', async () => {
    render(<App prepareCgnldImport={jsdomPrepare} />)
    loadFormalDeck(await makeCgnldFile('DevDraw', 3))
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('Imported .cgnld'))
    fireEvent.click(screen.getByTestId('formal-draw-button'))
    const survivorId = screen.getAllByTestId(/^formal-board-card-/)[0]!.getAttribute('data-testid')!
    const survivorBox = boxOf(screen.getByTestId(survivorId))

    fireEvent.keyDown(window, { key: 'D', ctrlKey: true, shiftKey: true }) // -> Developer
    fireEvent.click(screen.getByRole('button', { name: 'Draw' })) // Developer draws a second card
    fireEvent.keyDown(window, { key: 'D', ctrlKey: true, shiftKey: true }) // -> back to Formal

    expect(screen.queryAllByTestId(/^formal-board-card-/)).toHaveLength(2)
    // The surviving card kept its exact old placement...
    expect(boxOf(screen.getByTestId(survivorId))).toEqual(survivorBox)
    // ...and the new one got a real, on-board placement (not NaN/undefined).
    const newCard = screen.getAllByTestId(/^formal-board-card-/).find((c) => c.getAttribute('data-testid') !== survivorId)!
    const newBox = boxOf(newCard)
    expect(Number.isNaN(newBox.left)).toBe(false)
    expect(Number.isNaN(newBox.top)).toBe(false)
  })
})

// --- §29 Deck context menu ----------------------------------------------------

describe('8C — Deck context menu', () => {
  it('A — right-click on the Deck opens its context menu', () => {
    render(<ControlledFormal />)
    fireEvent.contextMenu(deckObject())
    expect(screen.getByTestId('formal-deck-context-menu')).toBeTruthy()
  })

  it('B — Shuffle permutes the deck via the existing shuffleDeck operation', () => {
    vi.spyOn(Math, 'random').mockReturnValue(0)
    render(<ControlledFormal />)
    fireEvent.contextMenu(deckObject())
    fireEvent.click(screen.getByRole('menuitem', { name: 'シャッフル' }))

    fireEvent.click(screen.getByTestId('formal-draw-button'))
    expect(screen.getByTestId('formal-board-card-card-02')).toBeTruthy()
  })

  it('C — a simple Shuffle never touches existing Board Cards', () => {
    vi.spyOn(Math, 'random').mockReturnValue(0)
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} />)
    fireEvent.contextMenu(deckObject())
    fireEvent.click(screen.getByRole('menuitem', { name: 'シャッフル' }))

    expect(screen.getByTestId('formal-board-card-card-01')).toBeTruthy()
    expect(screen.queryAllByTestId(/^formal-board-card-/)).toHaveLength(1)
  })

  it('D — "Return all + Shuffle" opens a confirmation before changing anything', () => {
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} />)
    fireEvent.contextMenu(deckObject())
    fireEvent.click(screen.getByRole('menuitem', { name: '盤面上のカードをすべて戻してシャッフル' }))

    expect(screen.getByTestId('formal-return-all-confirm')).toBeTruthy()
    expect(screen.getByTestId('formal-return-all-confirm').textContent).toContain('1')
    expect(screen.getByTestId('formal-board-card-card-01')).toBeTruthy()
    expect(screen.getByTestId('deck-count').textContent).toBe('3枚')
  })

  it('E — Cancel leaves Core state completely unchanged', () => {
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} />)
    fireEvent.contextMenu(deckObject())
    fireEvent.click(screen.getByRole('menuitem', { name: '盤面上のカードをすべて戻してシャッフル' }))
    fireEvent.click(screen.getByRole('button', { name: 'キャンセル' }))

    expect(screen.queryByTestId('formal-return-all-confirm')).toBeNull()
    expect(screen.getByTestId('formal-board-card-card-01')).toBeTruthy()
    expect(screen.getByTestId('deck-count').textContent).toBe('3枚')
  })

  it('F/G/H — Confirm returns every Board Card, restores the deck count, and shuffles', () => {
    vi.spyOn(Math, 'random').mockReturnValue(0)
    const initial = sessionWithTwoBoardCards()
    let latestSession: DemoSessionState = initial
    render(
      <ControlledFormal
        initialSession={initial}
        onSessionChange={(session) => {
          latestSession = session
        }}
      />,
    )
    expect(screen.getByTestId('deck-count').textContent).toBe('2枚')

    fireEvent.contextMenu(deckObject())
    fireEvent.click(screen.getByRole('menuitem', { name: '盤面上のカードをすべて戻してシャッフル' }))
    fireEvent.click(screen.getByRole('button', { name: '戻してシャッフル' }))

    expect(screen.queryAllByTestId(/^formal-board-card-/)).toHaveLength(0) // F
    expect(screen.getByTestId('deck-count').textContent).toBe('4枚') // G
    // H — shuffled: not left in the un-shuffled "returned" order.
    expect(latestSession.table.deck?.instanceIds).not.toEqual(['card-02', 'card-01', 'card-03', 'card-04'])
  })

  it('I — the Deck menu closes once an operation runs', () => {
    render(<ControlledFormal />)
    fireEvent.contextMenu(deckObject())
    fireEvent.click(screen.getByRole('menuitem', { name: 'シャッフル' }))
    expect(screen.queryByTestId('formal-deck-context-menu')).toBeNull()
  })
})

// --- B-2 Return-All+Shuffle Core-boundary cleanup ----------------------------

describe('8C — B-2: Return-All+Shuffle Core boundary', () => {
  it('A — Formal never re-implements Core\'s "return to top" prepend formula itself', () => {
    const source = readFileSync(resolve(process.cwd(), 'src/ui/FormalPlaySurface.tsx'), 'utf8')
    expect(source).not.toContain('simulatedDeckOrder')
    expect(source).toContain('previewTableAfterOperations')
  })

  it('B — multiple Board Cards → Return All leaves the Board at 0', () => {
    vi.spyOn(Math, 'random').mockReturnValue(0)
    render(<ControlledFormal initialSession={sessionWithTwoBoardCards()} />)
    fireEvent.contextMenu(deckObject())
    fireEvent.click(screen.getByRole('menuitem', { name: '盤面上のカードをすべて戻してシャッフル' }))
    fireEvent.click(screen.getByRole('button', { name: '戻してシャッフル' }))
    expect(screen.queryAllByTestId(/^formal-board-card-/)).toHaveLength(0)
  })

  it('C — every returned card actually lands back in the deck (count restored)', () => {
    vi.spyOn(Math, 'random').mockReturnValue(0)
    render(<ControlledFormal initialSession={sessionWithTwoBoardCards()} />)
    fireEvent.contextMenu(deckObject())
    fireEvent.click(screen.getByRole('menuitem', { name: '盤面上のカードをすべて戻してシャッフル' }))
    fireEvent.click(screen.getByRole('button', { name: '戻してシャッフル' }))
    expect(screen.getByTestId('deck-count').textContent).toBe('4枚')
  })

  it('D — the resulting deck order is genuinely shuffled, not left in the pre-shuffle returned order', () => {
    vi.spyOn(Math, 'random').mockReturnValue(0)
    const initial = sessionWithTwoBoardCards()
    let latestSession: DemoSessionState = initial
    render(
      <ControlledFormal
        initialSession={initial}
        onSessionChange={(session) => {
          latestSession = session
        }}
      />,
    )
    fireEvent.contextMenu(deckObject())
    fireEvent.click(screen.getByRole('menuitem', { name: '盤面上のカードをすべて戻してシャッフル' }))
    fireEvent.click(screen.getByRole('button', { name: '戻してシャッフル' }))
    expect(latestSession.table.deck?.instanceIds).not.toEqual(['card-02', 'card-01', 'card-03', 'card-04'])
  })

  it('E — Cancel leaves Core state completely unchanged', () => {
    render(<ControlledFormal initialSession={sessionWithTwoBoardCards()} />)
    fireEvent.contextMenu(deckObject())
    fireEvent.click(screen.getByRole('menuitem', { name: '盤面上のカードをすべて戻してシャッフル' }))
    fireEvent.click(screen.getByRole('button', { name: 'キャンセル' }))
    expect(screen.queryAllByTestId(/^formal-board-card-/)).toHaveLength(2)
    expect(screen.getByTestId('deck-count').textContent).toBe('2枚')
  })

  it('F — a single Return top/bottom still behaves exactly as before (existing Core semantics unchanged)', () => {
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} />)
    fireEvent.contextMenu(screen.getByTestId('formal-board-card-card-01'))
    fireEvent.click(screen.getByRole('menuitem', { name: '山札の上へ戻す' }))
    expect(screen.queryByTestId('formal-board-card-card-01')).toBeNull()
    expect(screen.getByTestId('deck-count').textContent).toBe('4枚')
    fireEvent.click(screen.getByTestId('formal-draw-button'))
    expect(screen.getByTestId('formal-board-card-card-01')).toBeTruthy()
  })

  it('G — Developer Mode (reading the same session) sees the identical resulting state', () => {
    vi.spyOn(Math, 'random').mockReturnValue(0)
    const initial = sessionWithTwoBoardCards()
    let latestSession: DemoSessionState = initial
    render(
      <ControlledFormal
        initialSession={initial}
        onSessionChange={(session) => {
          latestSession = session
        }}
      />,
    )
    fireEvent.contextMenu(deckObject())
    fireEvent.click(screen.getByRole('menuitem', { name: '盤面上のカードをすべて戻してシャッフル' }))
    fireEvent.click(screen.getByRole('button', { name: '戻してシャッフル' }))
    expect(latestSession.table.boardCards).toEqual({})
    expect(latestSession.table.deck?.instanceIds).toHaveLength(4)
  })

  it('H — Confirm acts on the CURRENT Board Cards, never a stale snapshot from when the confirmation opened', () => {
    let externalRun: ((operation: CoreOperation) => void) | undefined
    render(
      <ControlledFormal
        initialSession={sessionWithOneBoardCard()}
        onRunReady={(run) => {
          externalRun = run
        }}
      />,
    )

    fireEvent.contextMenu(deckObject())
    fireEvent.click(screen.getByRole('menuitem', { name: '盤面上のカードをすべて戻してシャッフル' }))
    expect(screen.getByTestId('formal-return-all-confirm').textContent).toContain('1')

    // A second Board Card arrives (e.g. via Developer Mode, dispatching
    // against the SAME live session) WHILE the confirmation is still open.
    act(() => {
      externalRun?.({ type: 'drawTopCard', boardPosition: { x: 10, y: 10 } })
    })
    expect(screen.queryAllByTestId(/^formal-board-card-/)).toHaveLength(2)

    fireEvent.click(screen.getByRole('button', { name: '戻してシャッフル' }))

    // Both cards — the original plus the one that arrived mid-dialog — got
    // returned: a stale (request-time) snapshot would have returned only 1.
    expect(screen.queryAllByTestId(/^formal-board-card-/)).toHaveLength(0)
    expect(screen.getByTestId('deck-count').textContent).toBe('4枚')
  })
})

// --- §30 Common close / replace / no-leak behavior ----------------------------

describe('8C — context menu common behavior', () => {
  it('a blank click closes any open menu', () => {
    render(<ControlledFormal />)
    fireEvent.contextMenu(deckObject())
    expect(screen.getByTestId('formal-deck-context-menu')).toBeTruthy()

    fireEvent.pointerDown(screen.getByTestId('formal-board-cards'), { button: 0, pointerId: 9 })
    expect(screen.queryByTestId('formal-deck-context-menu')).toBeNull()
  })

  it('Escape closes any open menu', () => {
    render(<ControlledFormal />)
    fireEvent.contextMenu(deckObject())
    expect(screen.getByTestId('formal-deck-context-menu')).toBeTruthy()

    fireEvent.keyDown(window, { key: 'Escape' })
    expect(screen.queryByTestId('formal-deck-context-menu')).toBeNull()
  })

  it('opening a different menu replaces the current one instead of stacking', () => {
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} />)
    fireEvent.contextMenu(deckObject())
    expect(screen.getByTestId('formal-deck-context-menu')).toBeTruthy()

    fireEvent.contextMenu(screen.getByTestId('formal-board-card-card-01'))
    expect(screen.queryByTestId('formal-deck-context-menu')).toBeNull()
    expect(screen.getByTestId('formal-card-context-menu')).toBeTruthy()
  })

  it('a click inside an open menu never leaks into the blank-click deselect', () => {
    render(<ControlledFormal />)
    fireEvent.pointerDown(deckObject(), { button: 0, pointerId: 1, clientX: 400, clientY: 225 })
    expect(deckObject().className).toContain('selected')

    fireEvent.contextMenu(deckObject())
    fireEvent.pointerDown(screen.getByTestId('formal-deck-context-menu'), { button: 0, pointerId: 2 })
    expect(deckObject().className).toContain('selected')
  })

  it('a right-click on the Deck never starts a drag or selects it', () => {
    let viewChanges = 0
    render(
      <ControlledFormal
        onViewChange={() => {
          viewChanges += 1
        }}
      />,
    )
    fireEvent.pointerDown(deckObject(), { button: 2, pointerId: 3, clientX: 400, clientY: 225 })
    fireEvent.contextMenu(deckObject())

    expect(deckObject().className).not.toContain('selected')
    expect(viewChanges).toBe(0)
    expect(screen.getByTestId('formal-deck-context-menu')).toBeTruthy()
  })

  it('a right-click on the (visible) resize handle never starts a resize', () => {
    let viewChanges = 0
    render(
      <ControlledFormal
        onViewChange={() => {
          viewChanges += 1
        }}
      />,
    )
    fireEvent.pointerDown(deckObject(), { button: 0, pointerId: 1, clientX: 400, clientY: 225 })
    viewChanges = 0 // discard the selecting left-click's own (expected) view change

    const handle = screen.getByTestId('formal-deck-resize-handle')
    fireEvent.pointerDown(handle, { button: 2, pointerId: 4, clientX: 400, clientY: 225 })
    fireEvent.contextMenu(handle)

    expect(viewChanges).toBe(0)
    expect(screen.getByTestId('formal-deck-context-menu')).toBeTruthy()
  })
})

// --- Common behavior that genuinely needs App-owned state --------------------

const runtime = (...ids: string[]): Partial<CreatorRuntime> => {
  let i = 0
  return { createUuid: () => ids[i++]!, now: () => new Date('2026-09-12T00:00:00.000Z') }
}
function fakePlayableRuntime(): Partial<PlayableCardRuntime> {
  const realPng = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64',
  )
  return {
    renderCard: async () => ({ ok: true, blob: new Blob([realPng], { type: 'image/png' }) }),
    createAssetId: () => `s8c-asset-${(assetSeq += 1)}`,
  }
}
let assetSeq = 0

async function withNodeBlob<T>(run: () => Promise<T>): Promise<T> {
  const jsdomBlob = globalThis.Blob
  globalThis.Blob = NodeBlob as unknown as typeof Blob
  try {
    return await run()
  } finally {
    globalThis.Blob = jsdomBlob
  }
}
let fixtureSeq = 0
async function makeCgnldFile(prefix: string, count: number): Promise<File> {
  const batch = fixtureSeq++
  const id = (n: number) => `8c8c0000-0000-4000-8000-${(batch * 100 + n).toString(16).padStart(12, '0')}`
  let project = createCreatorProject({ creatorVersion: '0.7.0' }, runtime(id(0)))
  for (let c = 1; c <= count; c += 1) {
    const cardId = id(c)
    const added = applyCreatorOperation(project, { type: 'addCardContent' }, runtime(cardId))
    if (!added.ok) throw new Error(added.error.code)
    project = {
      ...added.state,
      cardContents: {
        ...added.state.cardContents,
        [cardId]: { ...added.state.cardContents[cardId as never], name: `${prefix} ${c}` },
      },
    }
    const counted = applyCreatorOperation(project, {
      type: 'setDeckEntryCount',
      cardContentId: cardId as never,
      count: 1,
    })
    if (!counted.ok) throw new Error(counted.error.code)
    project = counted.state
  }
  const { bytes, fileName } = await withNodeBlob(async () => {
    const built = await buildPlayableDeck(project, createCreatorAssetStore(), fakePlayableRuntime())
    if (!built.ok) throw new Error(built.error.code)
    const serialized = await serializePlayableDeck(built.deck)
    if (!serialized.ok) throw new Error(serialized.error.code)
    return { bytes: serialized.bytes, fileName: serialized.fileName }
  })
  return new File([bytes.slice().buffer as ArrayBuffer], fileName, { type: 'application/octet-stream' })
}
const headerDecoder: CgnldImageDecoder = async (bytes, mimeType) => {
  const dimensions = readCgnldImageDimensions(bytes, mimeType)
  if (!dimensions) throw new Error('no dims')
  return dimensions
}
const jsdomPrepare = (file: Blob) => prepareMainImport(file, { decodeImage: headerDecoder })

function loadFormalDeck(file: File): void {
  fireEvent.change(screen.getByLabelText('デッキを読み込む'), { target: { files: [file] } })
}

describe('8C — common: Developer toggle / Import reset close the menu', () => {
  beforeAll(() => {
    HTMLCanvasElement.prototype.getContext = (() => null) as unknown as HTMLCanvasElement['getContext']
    vi.stubGlobal('URL', {
      createObjectURL: vi.fn(() => `blob:s8c-${Math.random().toString(16).slice(2)}`),
      revokeObjectURL: vi.fn(),
    })
  })

  it('closes any open Formal menu when toggling into Developer Mode', async () => {
    render(<App prepareCgnldImport={jsdomPrepare} />)
    loadFormalDeck(await makeCgnldFile('Dev', 1))
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('Imported .cgnld'))

    fireEvent.contextMenu(screen.getByTestId('formal-deck-object'))
    expect(screen.getByTestId('formal-deck-context-menu')).toBeTruthy()

    fireEvent.keyDown(window, { key: 'D', ctrlKey: true, shiftKey: true })
    fireEvent.keyDown(window, { key: 'D', ctrlKey: true, shiftKey: true })

    expect(screen.queryByTestId('formal-deck-context-menu')).toBeNull()
  })

  it('closes any open Formal menu on a fresh .cgnld Import', async () => {
    render(<App prepareCgnldImport={jsdomPrepare} />)
    loadFormalDeck(await makeCgnldFile('First', 1))
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('Imported .cgnld'))

    fireEvent.contextMenu(screen.getByTestId('formal-deck-object'))
    expect(screen.getByTestId('formal-deck-context-menu')).toBeTruthy()

    loadFormalDeck(await makeCgnldFile('Second', 1))
    // The alert already reads "Imported .cgnld" from the FIRST import, so
    // waiting on that text again would resolve instantly without proving the
    // second (async) import actually landed — wait on the assertion under
    // test itself instead, which only becomes true once `registerDeck`'s
    // fresh `registeredDeckBaseline` has actually propagated (§18).
    await waitFor(() => expect(screen.queryByTestId('formal-deck-context-menu')).toBeNull())
  })
})

/**
 * Stage 8G — QA Blocking Fix B-1 (Board Card position dual-SSOT). App-level
 * integration per the fix report's own §13: Core's `card.position` must be
 * the ONE authoritative source visible from BOTH surfaces, in both
 * directions — a Developer-side move must never be masked by a stale
 * Formal-only position left over from an earlier Formal move. Uses the same
 * `App` + `.cgnld` Import + Ctrl+Shift+D infrastructure as the suite above.
 */
describe('8G B-1 — Developer/Formal position dual-SSOT', () => {
  beforeAll(() => {
    HTMLCanvasElement.prototype.getContext = (() => null) as unknown as HTMLCanvasElement['getContext']
    vi.stubGlobal('URL', {
      createObjectURL: vi.fn(() => `blob:s8g-b1-${Math.random().toString(16).slice(2)}`),
      revokeObjectURL: vi.fn(),
    })
  })

  it('A/B/C — a Developer move after a Formal move is what Formal shows next, never the stale Formal position', async () => {
    render(<App prepareCgnldImport={jsdomPrepare} />)
    loadFormalDeck(await makeCgnldFile('DualSSOT', 1))
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('Imported .cgnld'))
    fireEvent.click(screen.getByTestId('formal-draw-button'))
    const cardId = screen.getByTestId(/^formal-board-card-/).getAttribute('data-testid')!.replace('formal-board-card-', '')

    // 1) Formal move — drag the Card a good distance from wherever Draw put it.
    const formalCard = screen.getByTestId(`formal-board-card-${cardId}`)
    fireEvent.pointerDown(formalCard, { button: 0, pointerId: 1, clientX: 100, clientY: 100 })
    fireEvent.pointerMove(screen.getByTestId('formal-deck-loaded'), { pointerId: 1, clientX: 260, clientY: 300 })
    fireEvent.pointerUp(screen.getByTestId('formal-deck-loaded'), { pointerId: 1, clientX: 260, clientY: 300 })
    const afterFormalMove = boxOf(screen.getByTestId(`formal-board-card-${cardId}`))

    // 2) Switch to Developer and move the SAME Card to a clearly different spot.
    fireEvent.keyDown(window, { key: 'D', ctrlKey: true, shiftKey: true })
    const devCard = screen.getByTestId(`board-card-${cardId}`)
    fireEvent.pointerDown(devCard, { button: 0, pointerId: 2, clientX: 500, clientY: 50 })
    fireEvent.pointerMove(screen.getByTestId('board'), { pointerId: 2, clientX: 700, clientY: 400 })
    fireEvent.pointerUp(screen.getByTestId('board'), { pointerId: 2, clientX: 700, clientY: 400 })

    // 3) Back to Formal — it must reflect the DEVELOPER move, not go back to
    // (or stay stuck at) the earlier Formal-drag position (B-1's own bug).
    fireEvent.keyDown(window, { key: 'D', ctrlKey: true, shiftKey: true })
    const afterDeveloperMove = boxOf(screen.getByTestId(`formal-board-card-${cardId}`))
    expect(afterDeveloperMove).not.toEqual(afterFormalMove)
  })

  it('D — resize keeps the Core position meaningfully (normalized) projected, not broken', async () => {
    render(<App prepareCgnldImport={jsdomPrepare} />)
    loadFormalDeck(await makeCgnldFile('ResizeSSOT', 1))
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('Imported .cgnld'))
    fireEvent.click(screen.getByTestId('formal-draw-button'))
    const cardId = screen.getByTestId(/^formal-board-card-/).getAttribute('data-testid')!.replace('formal-board-card-', '')

    const card = screen.getByTestId(`formal-board-card-${cardId}`)
    fireEvent.pointerDown(card, { button: 0, pointerId: 1, clientX: 100, clientY: 100 })
    fireEvent.pointerMove(screen.getByTestId('formal-deck-loaded'), { pointerId: 1, clientX: 260, clientY: 300 })
    fireEvent.pointerUp(screen.getByTestId('formal-deck-loaded'), { pointerId: 1, clientX: 260, clientY: 300 })
    const before = boxOf(screen.getByTestId(`formal-board-card-${cardId}`))
    const beforeFractionX = before.left / BOARD_RECT.width
    const beforeFractionY = before.top / BOARD_RECT.height

    const doubled = { ...BOARD_RECT, width: 1600, height: 900, right: 1600, bottom: 900 } as DOMRect
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(doubled)
    fireEvent(window, new Event('resize'))

    const after = boxOf(screen.getByTestId(`formal-board-card-${cardId}`))
    // Same NORMALIZED position on the new board size — the board-fraction
    // stays meaningfully stable across a resize (never pixel-identical).
    expect(after.left / doubled.width).toBeCloseTo(beforeFractionX, 2)
    expect(after.top / doubled.height).toBeCloseTo(beforeFractionY, 2)
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(BOARD_RECT)
  })

  it('E — a fresh Import leaves no stale Formal position behind for the new deck\'s cards', async () => {
    render(<App prepareCgnldImport={jsdomPrepare} />)
    loadFormalDeck(await makeCgnldFile('ImportOld', 1))
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('Imported .cgnld'))
    fireEvent.click(screen.getByTestId('formal-draw-button'))
    const oldCard = screen.getByTestId(/^formal-board-card-/)
    fireEvent.pointerDown(oldCard, { button: 0, pointerId: 1, clientX: 100, clientY: 100 })
    fireEvent.pointerMove(screen.getByTestId('formal-deck-loaded'), { pointerId: 1, clientX: 500, clientY: 400 })
    fireEvent.pointerUp(screen.getByTestId('formal-deck-loaded'), { pointerId: 1, clientX: 500, clientY: 400 })
    const movedOldBox = boxOf(screen.getByTestId(/^formal-board-card-/))

    loadFormalDeck(await makeCgnldFile('ImportNew', 1))
    await waitFor(() => expect(screen.queryAllByTestId(/^formal-board-card-/)).toHaveLength(0))
    fireEvent.click(screen.getByTestId('formal-draw-button'))

    // The new deck's first Draw must land at its OWN fresh Draw position,
    // never the old (moved) Card's leftover position.
    expect(boxOf(screen.getByTestId(/^formal-board-card-/))).not.toEqual(movedOldBox)
  })

  it('F — Return then redraw of the same instance starts a new lifecycle, never the old Formal-moved position', () => {
    // Stage 8G B-3 fix — built via a REAL click, same reasoning as suite G/H above.
    render(<ControlledFormal initialSession={createDemoSession()} />)
    fireEvent.click(screen.getByTestId('formal-draw-button'))
    const card = screen.getByTestId('formal-board-card-card-01')
    const originalBox = boxOf(card)
    fireEvent.pointerDown(card, { button: 0, pointerId: 1, clientX: 100, clientY: 100 })
    fireEvent.pointerMove(screen.getByTestId('formal-deck-loaded'), { pointerId: 1, clientX: 500, clientY: 400 })
    fireEvent.pointerUp(screen.getByTestId('formal-deck-loaded'), { pointerId: 1, clientX: 500, clientY: 400 })
    const movedBox = boxOf(screen.getByTestId('formal-board-card-card-01'))
    expect(movedBox).not.toEqual(originalBox) // sanity: the Formal move actually took effect

    fireEvent.contextMenu(screen.getByTestId('formal-board-card-card-01'))
    fireEvent.click(screen.getByRole('menuitem', { name: '山札の上へ戻す' }))
    fireEvent.click(screen.getByTestId('formal-draw-button')) // re-draws card-01, same instance

    const redrawnBox = boxOf(screen.getByTestId('formal-board-card-card-01'))
    expect(redrawnBox).not.toEqual(movedBox)
    // It lands at the ORDINARY first-slot cascade position, exactly like any
    // other fresh Draw — Stage 8C's own contract (see suite G above), still intact.
    expect(redrawnBox).toEqual(originalBox)
  })
})

/**
 * Stage 8G — QA Blocking Fix B-2 (selection lifecycle). `selectedBoardCardId`
 * must reconcile against current Board membership — never survive past the
 * instant its Card leaves the board, and never resurrect on a later redraw
 * of the same instanceId.
 */
describe('8G B-2 — selection lifecycle reconciliation', () => {
  function selectCard(card: HTMLElement, pointerId: number): void {
    fireEvent.pointerDown(card, { button: 0, pointerId, clientX: 100, clientY: 100 })
    fireEvent.pointerUp(card, { button: 0, pointerId, clientX: 100, clientY: 100 })
  }

  it('G — select then Return top clears selection', () => {
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} />)
    const card = screen.getByTestId('formal-board-card-card-01')
    selectCard(card, 1)
    expect(screen.getByTestId('formal-board-card-card-01').className).toContain('selected')
    fireEvent.contextMenu(screen.getByTestId('formal-board-card-card-01'))
    fireEvent.click(screen.getByRole('menuitem', { name: '山札の上へ戻す' }))
    expect(screen.queryByTestId('formal-board-card-card-01')).toBeNull()
    // No stale rotation handle either — a real symptom of the same bug.
    expect(screen.queryByTestId('formal-card-rotate-handle-card-01')).toBeNull()
  })

  it('H — select then Return bottom clears selection', () => {
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} />)
    selectCard(screen.getByTestId('formal-board-card-card-01'), 1)
    fireEvent.contextMenu(screen.getByTestId('formal-board-card-card-01'))
    fireEvent.click(screen.getByRole('menuitem', { name: '山札の下へ戻す' }))
    expect(screen.queryByTestId('formal-board-card-card-01')).toBeNull()
  })

  it('I — select then Remove (via Developer Mode, same session) clears selection', () => {
    let externalRun: ((operation: CoreOperation) => void) | undefined
    render(
      <ControlledFormal
        initialSession={sessionWithOneBoardCard()}
        onRunReady={(run) => {
          externalRun = run
        }}
      />,
    )
    selectCard(screen.getByTestId('formal-board-card-card-01'), 1)
    expect(screen.getByTestId('formal-board-card-card-01').className).toContain('selected')
    act(() => {
      externalRun?.({ type: 'removeBoardCard', instanceId: asInstanceId('card-01') })
    })
    expect(screen.queryByTestId('formal-board-card-card-01')).toBeNull()
  })

  it('J — select then Return-All-and-shuffle clears selection', () => {
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} />)
    selectCard(screen.getByTestId('formal-board-card-card-01'), 1)
    fireEvent.contextMenu(deckObject())
    fireEvent.click(screen.getByRole('menuitem', { name: '盤面上のカードをすべて戻してシャッフル' }))
    fireEvent.click(screen.getByRole('button', { name: '戻してシャッフル' }))
    expect(screen.queryAllByTestId(/^formal-board-card-/)).toHaveLength(0)
    // Redraw and confirm the new card is never auto-selected either.
    fireEvent.click(screen.getByTestId('formal-draw-button'))
    expect(screen.getByTestId(/^formal-board-card-/).className).not.toContain('selected')
  })

  it('K — select then a fresh Import clears selection', async () => {
    render(<App prepareCgnldImport={jsdomPrepare} />)
    loadFormalDeck(await makeCgnldFile('SelImport', 1))
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('Imported .cgnld'))
    fireEvent.click(screen.getByTestId('formal-draw-button'))
    const card = screen.getByTestId(/^formal-board-card-/)
    fireEvent.pointerDown(card, { button: 0, pointerId: 1, clientX: 100, clientY: 100 })
    fireEvent.pointerUp(card, { button: 0, pointerId: 1, clientX: 100, clientY: 100 })
    expect(screen.getByTestId(/^formal-board-card-/).className).toContain('selected')

    loadFormalDeck(await makeCgnldFile('SelImportNew', 1))
    await waitFor(() => expect(screen.queryAllByTestId(/^formal-board-card-/)).toHaveLength(0))
    fireEvent.click(screen.getByTestId('formal-draw-button'))
    expect(screen.getByTestId(/^formal-board-card-/).className).not.toContain('selected')
  })

  it('L — select, Return, redraw the SAME instance: not auto-reselected', () => {
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} />)
    selectCard(screen.getByTestId('formal-board-card-card-01'), 1)
    expect(screen.getByTestId('formal-board-card-card-01').className).toContain('selected')

    fireEvent.contextMenu(screen.getByTestId('formal-board-card-card-01'))
    fireEvent.click(screen.getByRole('menuitem', { name: '山札の上へ戻す' }))
    fireEvent.click(screen.getByTestId('formal-draw-button')) // redraws card-01, same instanceId

    expect(screen.getByTestId('formal-board-card-card-01').className).not.toContain('selected')
  })
})

/**
 * Stage 8G — QA Blocking Fix B-3 (initial Draw fallback lifecycle). Root
 * cause: the fallback compared a Card's own STABLE `slot` against
 * `developerBoardPositionForDraw(slot)`, silently assuming `slot` equals the
 * Draw-time `boardCards.length` — an assumption that breaks the instant a
 * Return leaves a hole (a later card's own stable slot then differs from
 * whatever board-card count existed when it was actually (re)drawn). Every
 * scenario here builds its fixture via REAL `formal-draw-button` clicks
 * (never the `sessionWithOneBoardCard`-style `applyOperation` fixture) so a
 * test's own "before" position and a later real redraw's "after" position
 * are always produced by the SAME production code path.
 */
describe('8G B-3 — initial Draw fallback lifecycle (slot/hole independence)', () => {
  function drawN(n: number): void {
    for (let index = 0; index < n; index += 1) fireEvent.click(screen.getByTestId('formal-draw-button'))
  }
  function selectAndReturn(testId: string, placement: 'top' | 'bottom' = 'top'): void {
    const card = screen.getByTestId(testId)
    fireEvent.pointerDown(card, { button: 0, pointerId: 999, clientX: 1, clientY: 1 })
    fireEvent.pointerUp(card, { button: 0, pointerId: 999, clientX: 1, clientY: 1 })
    fireEvent.contextMenu(screen.getByTestId(testId))
    fireEvent.click(
      screen.getByRole('menuitem', { name: placement === 'top' ? '山札の上へ戻す' : '山札の下へ戻す' }),
    )
  }

  it('B3-1 — middle-slot Return then redraw: A/C unchanged, B spawns fresh at the Deck\'s current position, not auto-selected', () => {
    render(<ControlledFormal initialSession={createDemoSession()} />)
    drawN(3) // A = card-01 (slot 0), B = card-02 (slot 1), C = card-03 (slot 2)
    const aBefore = boxOf(screen.getByTestId('formal-board-card-card-01'))
    const cBefore = boxOf(screen.getByTestId('formal-board-card-card-03'))

    selectAndReturn('formal-board-card-card-02', 'top') // creates the hole at slot 1
    expect(boxOf(screen.getByTestId('formal-board-card-card-01'))).toEqual(aBefore)
    expect(boxOf(screen.getByTestId('formal-board-card-card-03'))).toEqual(cBefore)

    drawN(1) // redraws card-02 (same instanceId, was returned to top)
    expect(boxOf(screen.getByTestId('formal-board-card-card-01'))).toEqual(aBefore) // A still unchanged
    expect(boxOf(screen.getByTestId('formal-board-card-card-03'))).toEqual(cBefore) // C still unchanged
    const bRedrawn = screen.getByTestId('formal-board-card-card-02')
    expect(bRedrawn.className).not.toContain('selected')
    // Hands-on Follow-up 2 §18-22 — a fresh redraw spawns at the Deck's own
    // CURRENT position (never a stale/NaN/degenerate box regardless of the
    // hole left at slot 1 — the exact independence B-3 itself guards).
    const bBox = boxOf(bRedrawn)
    const deckBox = boxOf(deckObject())
    // Hands-on Follow-up 6 §30-§51, step source fixed by the Follow-up 6
    // Limited Blocking Fix (B-1) — the redraw's cascade step is the LOWEST
    // step no currently-active member is frozen at, never the legacy stable
    // slot: A is frozen at step 0, C at step 2 (their own original draw-time
    // positions, unaffected by B's Return) — step 1 is the one free gap, so
    // the redrawn B lands there, x-8/y+16 (never step 2's "2 active members"
    // naive count, which would collide with C).
    expect(bBox.left).toBeCloseTo(deckBox.left - 8, 3)
    expect(bBox.top).toBeCloseTo(deckBox.top + 16, 3)
  })

  it('B3-2 — first-slot Return then redraw: B/C unchanged, A spawns fresh at the Deck\'s current position', () => {
    render(<ControlledFormal initialSession={createDemoSession()} />)
    drawN(3)
    const bBefore = boxOf(screen.getByTestId('formal-board-card-card-02'))
    const cBefore = boxOf(screen.getByTestId('formal-board-card-card-03'))

    selectAndReturn('formal-board-card-card-01', 'top')
    drawN(1) // redraws card-01

    expect(boxOf(screen.getByTestId('formal-board-card-card-02'))).toEqual(bBefore)
    expect(boxOf(screen.getByTestId('formal-board-card-card-03'))).toEqual(cBefore)
    const aRedrawn = screen.getByTestId('formal-board-card-card-01')
    expect(aRedrawn.className).not.toContain('selected')
    const aBox = boxOf(aRedrawn)
    const deckBox = boxOf(deckObject())
    // Hands-on Follow-up 6 §30-§51, step source fixed by the Follow-up 6
    // Limited Blocking Fix (B-1) — B is frozen at step 1, C at step 2 (their
    // own original draw-time positions); step 0 is the free gap A's own
    // Return opened, so the redrawn A lands there, x-4/y+12 (never step 2's
    // "2 active members" naive count, which would collide with C).
    expect(aBox.left).toBeCloseTo(deckBox.left - 4, 3)
    expect(aBox.top).toBeCloseTo(deckBox.top + 12, 3)
  })

  it('B3-3 — last-slot Return then redraw: A/B unchanged, C spawns fresh at the Deck\'s current position', () => {
    render(<ControlledFormal initialSession={createDemoSession()} />)
    drawN(3)
    const aBefore = boxOf(screen.getByTestId('formal-board-card-card-01'))
    const bBefore = boxOf(screen.getByTestId('formal-board-card-card-02'))

    selectAndReturn('formal-board-card-card-03', 'top')
    drawN(1) // redraws card-03

    expect(boxOf(screen.getByTestId('formal-board-card-card-01'))).toEqual(aBefore)
    expect(boxOf(screen.getByTestId('formal-board-card-card-02'))).toEqual(bBefore)
    const cRedrawn = screen.getByTestId('formal-board-card-card-03')
    expect(cRedrawn.className).not.toContain('selected')
    const cBox = boxOf(cRedrawn)
    const deckBox = boxOf(deckObject())
    // Hands-on Follow-up 6 §30-§51 — 2 Cards (A/B) are still active members
    // when C redraws -> the 3rd cascade step, x-12/y+20 (unchanged from the
    // legacy stable-slot formula's own result here — coincidentally the same
    // active count as the dropped slot number happened to be, in this
    // specific two-remaining-Cards scenario).
    expect(cBox.left).toBeCloseTo(deckBox.left - 12, 3)
    expect(cBox.top).toBeCloseTo(deckBox.top + 20, 3)
  })

  it('B3-4 — multiple holes: two middle Returns, then both redraws, every Card is valid and none mis-selected', () => {
    render(<ControlledFormal initialSession={createDemoSession()} />)
    drawN(4) // A/B/C/D = card-01..04, slots 0..3
    const aBefore = boxOf(screen.getByTestId('formal-board-card-card-01'))
    const dBefore = boxOf(screen.getByTestId('formal-board-card-card-04'))

    selectAndReturn('formal-board-card-card-02', 'top') // hole at slot 1
    selectAndReturn('formal-board-card-card-03', 'top') // hole at slot 2 too
    // Deck top order after two "return to top" is [card-03, card-02, ...]; redraw both.
    drawN(1) // redraws card-03
    drawN(1) // redraws card-02

    expect(boxOf(screen.getByTestId('formal-board-card-card-01'))).toEqual(aBefore)
    expect(boxOf(screen.getByTestId('formal-board-card-card-04'))).toEqual(dBefore)
    for (const id of ['card-02', 'card-03']) {
      expect(screen.getByTestId(`formal-board-card-${id}`).className).not.toContain('selected')
    }
    // Hands-on Follow-up 2 §18-22 — both redraws spawn at the Deck's own
    // CURRENT position (never a stale/NaN/degenerate box, regardless of
    // either hole) — the exact slot/hole independence B-3 itself guards.
    // Hands-on Follow-up 6 §30-§51, step source fixed by the Follow-up 6
    // Limited Blocking Fix (B-1) — A is frozen at step 0, D at step 3 (their
    // own original draw-time positions); card-03 redraws first into the
    // LOWEST free gap (step 1, x-8/y+16); card-02 redraws second into the
    // NEXT lowest free gap once card-03 itself now occupies step 1 (step 2,
    // x-12/y+20). Never a naive "active count" (2, then 3) — that would
    // instead compute steps 2 then 3, colliding card-02's redraw with D's
    // own frozen step-3 position.
    const deckBox = boxOf(deckObject())
    const card03Box = boxOf(screen.getByTestId('formal-board-card-card-03'))
    expect(card03Box.left).toBeCloseTo(deckBox.left - 8, 3)
    expect(card03Box.top).toBeCloseTo(deckBox.top + 16, 3)
    const card02Box = boxOf(screen.getByTestId('formal-board-card-card-02'))
    expect(card02Box.left).toBeCloseTo(deckBox.left - 12, 3)
    expect(card02Box.top).toBeCloseTo(deckBox.top + 20, 3)
  })

  it('B3-5 — Return All then sequential redraw: every fresh Card spawns at the Deck\'s current position, none selected', () => {
    vi.spyOn(Math, 'random').mockReturnValue(0)
    render(<ControlledFormal initialSession={createDemoSession()} />)
    drawN(3)
    fireEvent.contextMenu(deckObject())
    fireEvent.click(screen.getByRole('menuitem', { name: '盤面上のカードをすべて戻してシャッフル' }))
    fireEvent.click(screen.getByRole('button', { name: '戻してシャッフル' }))
    expect(screen.queryAllByTestId(/^formal-board-card-/)).toHaveLength(0)

    drawN(3)
    const cards = screen.getAllByTestId(/^formal-board-card-/)
    expect(cards).toHaveLength(3)
    for (const card of cards) expect(card.className).not.toContain('selected')
    // Hands-on Follow-up 2 §18-20 — Deck never moved during this whole
    // sequence. Return All empties the board, so the slot bookkeeping
    // resets entirely (`resolveBoardCardSlots` drops every id that left);
    // these 3 fresh draws start over at slots 0/1/2 (Hands-on Follow-up 5
    // §26-35's cascade), matching `drawN`'s own draw order.
    const deckBox = boxOf(deckObject())
    cards.forEach((card, index) => {
      const box = boxOf(card)
      expect(box.left).toBeCloseTo(deckBox.left - 4 * (index + 1), 3)
      expect(box.top).toBeCloseTo(deckBox.top + 12 + 4 * index, 3)
    })
  })

  it('B3-6 — a Developer mutation is never mistaken for a fresh-Draw fallback, even after a hole elsewhere', async () => {
    render(<App prepareCgnldImport={jsdomPrepare} />)
    loadFormalDeck(await makeCgnldFile('B3Dev', 3))
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('Imported .cgnld'))
    fireEvent.click(screen.getByTestId('formal-draw-button'))
    fireEvent.click(screen.getByTestId('formal-draw-button'))
    fireEvent.click(screen.getByTestId('formal-draw-button'))
    const middleInstanceId = screen
      .getAllByTestId(/^formal-board-card-/)[1]!
      .getAttribute('data-testid')!
      .replace('formal-board-card-', '')

    // Return the FIRST card (creates a hole), then redraw it — establishes
    // the hole scenario B-3 is about, on a DIFFERENT card than the one
    // we're about to test the Developer-mutation contract on.
    const firstTestId = screen.getAllByTestId(/^formal-board-card-/)[0]!.getAttribute('data-testid')!
    fireEvent.contextMenu(screen.getByTestId(firstTestId))
    fireEvent.click(screen.getByRole('menuitem', { name: '山札の上へ戻す' }))
    fireEvent.click(screen.getByTestId('formal-draw-button'))

    // Now move the MIDDLE card in Developer Mode.
    fireEvent.keyDown(window, { key: 'D', ctrlKey: true, shiftKey: true })
    const devCard = screen.getByTestId(`board-card-${middleInstanceId}`)
    fireEvent.pointerDown(devCard, { button: 0, pointerId: 5, clientX: 500, clientY: 50 })
    fireEvent.pointerMove(screen.getByTestId('board'), { pointerId: 5, clientX: 750, clientY: 420 })
    fireEvent.pointerUp(screen.getByTestId('board'), { pointerId: 5, clientX: 750, clientY: 420 })
    fireEvent.keyDown(window, { key: 'D', ctrlKey: true, shiftKey: true })

    // The Developer move must be visible — NOT overridden by a fresh-Draw
    // fallback misfire caused by the unrelated hole from the first Return.
    const beforeDevMove = boxOf(screen.getByTestId(`formal-board-card-${middleInstanceId}`))
    // Re-derive independently: move it AGAIN in Developer and confirm Formal
    // keeps tracking it (proves the fallback never "locks" this card back
    // onto a cascade position).
    fireEvent.keyDown(window, { key: 'D', ctrlKey: true, shiftKey: true })
    fireEvent.pointerDown(screen.getByTestId(`board-card-${middleInstanceId}`), {
      button: 0,
      pointerId: 6,
      clientX: 750,
      clientY: 420,
    })
    fireEvent.pointerMove(screen.getByTestId('board'), { pointerId: 6, clientX: 200, clientY: 120 })
    fireEvent.pointerUp(screen.getByTestId('board'), { pointerId: 6, clientX: 200, clientY: 120 })
    fireEvent.keyDown(window, { key: 'D', ctrlKey: true, shiftKey: true })
    const afterSecondDevMove = boxOf(screen.getByTestId(`formal-board-card-${middleInstanceId}`))
    expect(afterSecondDevMove).not.toEqual(beforeDevMove)
  })

  it('B3-7 — same-instance redraw is never auto-selected, even across a hole', () => {
    render(<ControlledFormal initialSession={createDemoSession()} />)
    drawN(3)
    selectAndReturn('formal-board-card-card-02', 'top')
    drawN(1)
    expect(screen.getByTestId('formal-board-card-card-02').className).not.toContain('selected')
  })

  it('B3-8 — a second Formal-move-then-Developer round trip still sees the LATEST Formal move', async () => {
    render(<App prepareCgnldImport={jsdomPrepare} />)
    loadFormalDeck(await makeCgnldFile('B3RoundTrip2', 1))
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('Imported .cgnld'))
    fireEvent.click(screen.getByTestId('formal-draw-button'))
    const instanceId = screen
      .getByTestId(/^formal-board-card-/)
      .getAttribute('data-testid')!
      .replace('formal-board-card-', '')
    const formalTestId = `formal-board-card-${instanceId}`
    const devTestId = `board-card-${instanceId}`

    // Formal move #1 -> Developer -> Developer move -> Formal -> Formal move #2 -> Developer.
    fireEvent.pointerDown(screen.getByTestId(formalTestId), { button: 0, pointerId: 1, clientX: 100, clientY: 100 })
    fireEvent.pointerMove(screen.getByTestId('formal-deck-loaded'), { pointerId: 1, clientX: 200, clientY: 150 })
    fireEvent.pointerUp(screen.getByTestId('formal-deck-loaded'), { pointerId: 1, clientX: 200, clientY: 150 })

    fireEvent.keyDown(window, { key: 'D', ctrlKey: true, shiftKey: true })
    fireEvent.pointerDown(screen.getByTestId(devTestId), { button: 0, pointerId: 2, clientX: 300, clientY: 60 })
    fireEvent.pointerMove(screen.getByTestId('board'), { pointerId: 2, clientX: 600, clientY: 350 })
    fireEvent.pointerUp(screen.getByTestId('board'), { pointerId: 2, clientX: 600, clientY: 350 })

    fireEvent.keyDown(window, { key: 'D', ctrlKey: true, shiftKey: true })
    fireEvent.pointerDown(screen.getByTestId(formalTestId), { button: 0, pointerId: 3, clientX: 260, clientY: 300 })
    fireEvent.pointerMove(screen.getByTestId('formal-deck-loaded'), { pointerId: 3, clientX: 700, clientY: 50 })
    fireEvent.pointerUp(screen.getByTestId('formal-deck-loaded'), { pointerId: 3, clientX: 700, clientY: 50 })
    const secondFormalMoveBox = boxOf(screen.getByTestId(formalTestId))

    fireEvent.keyDown(window, { key: 'D', ctrlKey: true, shiftKey: true })
    // The SECOND Formal move must be what Developer now shows — never the
    // first Developer move or the first Formal move.
    expect(screen.getByTestId(devTestId)).toBeTruthy()
    fireEvent.keyDown(window, { key: 'D', ctrlKey: true, shiftKey: true })
    expect(boxOf(screen.getByTestId(formalTestId))).toEqual(secondFormalMoveBox)
  })
})

/**
 * Stage 8G Hands-on Follow-up 2 §18-§25 — Draw Spawn Position: a fresh Draw
 * (or Deck-Browse take-out) now spawns exactly at the Deck's own CURRENT
 * position, re-read live at every dispatch — see `predictedDrawPosition`/
 * `boardCardRenderRect`'s own doc comments in `FormalPlaySurface.tsx`. Test
 * IDs DS-1/DS-3/DS-5/DS-6/DS-7 substantially restate what "8C — Draw"'s own
 * F/G/H and "8G B-3"'s own B3-* describe blocks (above) already cover in
 * more depth — kept here anyway, under their own requested IDs, alongside
 * the two genuinely NEW scenarios (DS-2/DS-4: the Deck having MOVED before a
 * Draw/redraw) this pass specifically introduces.
 */
describe('8G Hands-on Follow-up 2 — Draw Spawn Position', () => {
  it('DS-1 — Deck at its default position: a fresh Draw spawns the Card there', () => {
    render(<ControlledFormal />)
    fireEvent.click(screen.getByTestId('formal-draw-button'))
    const deckBox = boxOf(deckObject())
    const card = boxOf(screen.getByTestId('formal-board-card-card-01'))
    expect(card.left).toBeCloseTo(deckBox.left - 4, 3) // Hands-on Follow-up 5 §26-29 — Draw Micro-Cascade base offset
    expect(card.top).toBeCloseTo(deckBox.top + 12, 3)
  })

  it('DS-2 — Deck moved BEFORE any Draw: the Card spawns at the Deck\'s NEW position, not the old default', () => {
    render(<ControlledFormal initialView={{ ...createDefaultFormalDeckView(), center: { x: 0.2, y: 0.7 } }} />)
    const deckBox = boxOf(deckObject())
    // Sanity: this fixture's Deck is genuinely NOT at the 0.5/0.5 default —
    // otherwise this test couldn't distinguish "spawns at the Deck" from
    // "spawns at the old fixed default".
    expect(deckBox.left).not.toBeCloseTo(400 - deckBox.width / 2, 3)
    fireEvent.click(screen.getByTestId('formal-draw-button'))
    const card = boxOf(screen.getByTestId('formal-board-card-card-01'))
    expect(card.left).toBeCloseTo(deckBox.left - 4, 3) // Hands-on Follow-up 5 §26-29 — Draw Micro-Cascade base offset
    expect(card.top).toBeCloseTo(deckBox.top + 12, 3)
  })

  it('DS-3 — the freshly-drawn Card renders in a HIGHER stacking layer than the Deck (visible above it, not hidden under it)', () => {
    render(<ControlledFormal />)
    fireEvent.click(screen.getByTestId('formal-draw-button'))
    // jsdom applies no CSS from stylesheets at all — this is a source-text
    // guard on the actual layering contract (see `.formal-deck-object`'s own
    // doc comment in App.css), the same pragmatic pattern this project
    // already leans on wherever jsdom's CSS blind spot would otherwise leave
    // a regression unguarded.
    const cssPath = resolve(process.cwd(), 'src/App.css')
    const css = readFileSync(cssPath, 'utf8')
    const deckZ = Number(/\.formal-deck-object\s*\{[^}]*z-index:\s*(\d+)/.exec(css)?.[1])
    const cardsZ = Number(/\.formal-board-cards\s*\{[^}]*z-index:\s*(\d+)/.exec(css)?.[1])
    expect(Number.isFinite(deckZ)).toBe(true)
    expect(Number.isFinite(cardsZ)).toBe(true)
    expect(cardsZ).toBeGreaterThan(deckZ)
  })

  it('DS-4 — Return then redraw, with the Deck moved in between: the redraw uses the Deck\'s LATEST position, not the position at the original Draw or Return', () => {
    render(<ControlledFormal />)
    fireEvent.click(screen.getByTestId('formal-draw-button'))
    const originalDrawBox = boxOf(screen.getByTestId('formal-board-card-card-01'))

    // Return it to the deck top.
    const card = screen.getByTestId('formal-board-card-card-01')
    fireEvent.pointerDown(card, { button: 0, pointerId: 900, clientX: 1, clientY: 1 })
    fireEvent.pointerUp(card, { button: 0, pointerId: 900, clientX: 1, clientY: 1 })
    fireEvent.contextMenu(screen.getByTestId('formal-board-card-card-01'))
    fireEvent.click(screen.getByRole('menuitem', { name: '山札の上へ戻す' }))
    expect(screen.queryByTestId('formal-board-card-card-01')).toBeNull()

    // Move the Deck (a real drag) before redrawing.
    fireEvent.pointerDown(deckObject(), { button: 0, pointerId: 901, clientX: 400, clientY: 225 })
    fireEvent.pointerMove(screen.getByTestId('formal-deck-loaded'), { pointerId: 901, clientX: 550, clientY: 340 })
    fireEvent.pointerUp(screen.getByTestId('formal-deck-loaded'), { pointerId: 901, clientX: 550, clientY: 340 })
    const movedDeckBox = boxOf(deckObject())
    expect(movedDeckBox).not.toEqual(originalDrawBox)

    fireEvent.click(screen.getByTestId('formal-draw-button'))
    const redrawnBox = boxOf(screen.getByTestId('formal-board-card-card-01'))
    // Hands-on Follow-up 5 §26-35 — the board was fully empty right before
    // this redraw (the ONLY Card had just been Returned), so the stable-slot
    // bookkeeping reset entirely and this redraw lands back on slot 0 — the
    // cascade's own base offset, same as any board's very first Draw.
    expect(redrawnBox.left).toBeCloseTo(movedDeckBox.left - 4, 3)
    expect(redrawnBox.top).toBeCloseTo(movedDeckBox.top + 12, 3)
  })

  it('DS-5 — several Draws in a row (Deck never moved) each step a little further along the SAME micro-cascade', () => {
    render(<ControlledFormal />)
    for (let index = 0; index < 3; index += 1) fireEvent.click(screen.getByTestId('formal-draw-button'))
    const deckBox = boxOf(deckObject())
    ;['card-01', 'card-02', 'card-03'].forEach((id, index) => {
      const box = boxOf(screen.getByTestId(`formal-board-card-${id}`))
      expect(box.left).toBeCloseTo(deckBox.left - 4 * (index + 1), 3)
      expect(box.top).toBeCloseTo(deckBox.top + 12 + 4 * index, 3)
    })
  })

  it('DS-6 — each drawn Card keeps its own stable instance identity across the whole sequence', () => {
    render(<ControlledFormal />)
    for (let index = 0; index < 3; index += 1) fireEvent.click(screen.getByTestId('formal-draw-button'))
    expect(screen.getByTestId('formal-board-card-card-01')).toBeTruthy()
    expect(screen.getByTestId('formal-board-card-card-02')).toBeTruthy()
    expect(screen.getByTestId('formal-board-card-card-03')).toBeTruthy()
  })

  it('DS-7 — see also the dedicated "8G B-3" describe block above: the stable-slot Draw/redraw lifecycle is unaffected by this position-formula change', () => {
    // A light smoke re-check here; B3-1 through B3-8 (above) are the full
    // dedicated regression suite for this contract.
    render(<ControlledFormal initialSession={createDemoSession()} />)
    fireEvent.click(screen.getByTestId('formal-draw-button'))
    fireEvent.click(screen.getByTestId('formal-draw-button'))
    expect(screen.getByTestId('formal-board-card-card-01')).toBeTruthy()
    expect(screen.getByTestId('formal-board-card-card-02')).toBeTruthy()
  })
})

/**
 * Stage 8G Hands-on Follow-up 2 §26-§30 — formal layering contract: the Deck
 * is a fixed layer strictly below every Board Card, regardless of MRU,
 * selection, or an active drag/resize. jsdom applies no CSS at all, so the
 * actual z-index values are guarded as source-text assertions (see DS-3
 * above for the same pattern) — LY-2/LY-4 (MRU ordering AMONG Cards) are
 * DOM-order checks instead, since that part IS something jsdom expresses
 * (no z-index needed to reason about it — normal DOM stacking order within
 * one `.formal-board-cards` layer already determines Card-vs-Card front/back).
 */
describe('8G Hands-on Follow-up 2 — Layering', () => {
  function zIndexOf(selector: string, css: string): number {
    const pattern = new RegExp(`\\${selector}\\s*\\{[^}]*z-index:\\s*(\\d+)`)
    return Number(pattern.exec(css)?.[1])
  }

  it('LY-1 — the Deck\'s own z-index is below the Board Cards layer\'s', () => {
    const css = readFileSync(resolve(process.cwd(), 'src/App.css'), 'utf8')
    expect(zIndexOf('.formal-deck-object', css)).toBeLessThan(zIndexOf('.formal-board-cards', css))
  })

  it('LY-2 — clicking a Card brings it front-most among Board Cards (DOM order = paint order within that layer)', () => {
    render(<ControlledFormal initialSession={createDemoSession()} />)
    fireEvent.click(screen.getByTestId('formal-draw-button'))
    fireEvent.click(screen.getByTestId('formal-draw-button'))
    const first = screen.getByTestId('formal-board-card-card-01')
    fireEvent.pointerDown(first, { button: 0, pointerId: 910, clientX: 1, clientY: 1 })
    fireEvent.pointerUp(first, { button: 0, pointerId: 910, clientX: 1, clientY: 1 })
    const ids = screen.getAllByTestId(/^formal-board-card-/).map((el) => el.getAttribute('data-testid'))
    expect(ids[ids.length - 1]).toBe('formal-board-card-card-01')
  })

  it('LY-3 — Deck drag never lifts it above the Board Cards layer (the z-index rule is static, not gesture-conditional)', () => {
    const css = readFileSync(resolve(process.cwd(), 'src/App.css'), 'utf8')
    // The Deck's z-index rule carries no `:hover`/`.dragging`/gesture-scoped
    // variant anywhere in the stylesheet — it is the SAME fixed value
    // whether idle, selected, or mid-drag.
    const deckRuleMatches = css.match(/\.formal-deck-object(?:\.\w+)?\s*\{[^}]*z-index:\s*(\d+)/g) ?? []
    expect(deckRuleMatches).toHaveLength(1)
  })

  it('LY-4 — with several overlapping Cards, MRU order is preserved through the whole sequence', () => {
    render(<ControlledFormal initialSession={createDemoSession()} />)
    for (let index = 0; index < 3; index += 1) fireEvent.click(screen.getByTestId('formal-draw-button'))
    const secondCard = screen.getByTestId('formal-board-card-card-02')
    fireEvent.pointerDown(secondCard, { button: 0, pointerId: 911, clientX: 1, clientY: 1 })
    fireEvent.pointerUp(secondCard, { button: 0, pointerId: 911, clientX: 1, clientY: 1 })
    const ids = screen.getAllByTestId(/^formal-board-card-/).map((el) => el.getAttribute('data-testid'))
    expect(ids[ids.length - 1]).toBe('formal-board-card-card-02')
  })

  it('LY-5 — a Card drawn at the Deck\'s position is a real, separately-selectable element (not swallowed by the Deck)', () => {
    render(<ControlledFormal />)
    fireEvent.click(screen.getByTestId('formal-draw-button'))
    const card = screen.getByTestId('formal-board-card-card-01')
    fireEvent.pointerDown(card, { button: 0, pointerId: 912, clientX: 1, clientY: 1 })
    fireEvent.pointerUp(card, { button: 0, pointerId: 912, clientX: 1, clientY: 1 })
    expect(card.className).toContain('selected')
  })

  it('LY-6 — the rotation handle layer renders above the Card\'s own surface (later DOM sibling, same stacking context)', () => {
    render(<ControlledFormal />)
    fireEvent.click(screen.getByTestId('formal-draw-button'))
    const card = screen.getByTestId('formal-board-card-card-01')
    fireEvent.pointerDown(card, { button: 0, pointerId: 913, clientX: 1, clientY: 1 })
    fireEvent.pointerUp(card, { button: 0, pointerId: 913, clientX: 1, clientY: 1 })
    const children = Array.from(card.children).map((el) => el.className)
    const flipIndex = children.indexOf('formal-board-card-flip')
    const rotateIndex = children.findIndex((className) => className.includes('formal-card-rotate-layer'))
    expect(flipIndex).toBeGreaterThanOrEqual(0)
    expect(rotateIndex).toBeGreaterThan(flipIndex)
  })

  it('LY-7 — the Logical Board Boundary is unaffected by this pass (still present, still the sole boundary element)', () => {
    render(<ControlledFormal />)
    expect(screen.getAllByTestId('formal-board-boundary')).toHaveLength(1)
  })
})
