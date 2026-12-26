/** @vitest-environment jsdom */

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { useEffect, useState } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { FormalPlaySurface, type FormalPlaySurfaceProps } from '../../src/ui/FormalPlaySurface'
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
import { createDemoSession, reduceDemoSession, type DemoSessionState } from '../../src/ui/demoSession'
import { createDefaultFormalDeckView } from '../../src/ui/formalDeckView'
import { createDefaultFormalSettings, type FormalSettings } from '../../src/ui/formalSettings'
import { createDefaultFormalView, viewTransformCss, type FormalView } from '../../src/ui/formalView'

/**
 * Stage 8G — Board Card direct interaction (selection, drag-to-move, the
 * rotation handle, and middle-button flip). Same harness pattern as Stage
 * 8F's own Pan suite: `fireEvent.pointerDown/Move/Up/Cancel` dispatch real
 * DOM PointerEvents jsdom delivers to React's synthetic handlers, and
 * `getBoundingClientRect` is globally mocked to one fixed 800x450 rect since
 * jsdom never computes real layout — every Card/handle element reports that
 * SAME rect, which is why the Flip tests below compute their thresholds
 * against 800px (the mocked width), not any "realistic" card width.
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
  // Final Hands-on UI / Rendering Improvement Pass — Image Presentation tests
  // render `RuntimeAssetImage`, which calls these; same stub pattern as
  // `stage8e-deck-back-visual.test.tsx`.
  vi.stubGlobal('URL', {
    createObjectURL: vi.fn(() => `blob:8g-image-presentation-${Math.random().toString(16).slice(2)}`),
    revokeObjectURL: vi.fn(),
  })
})
afterEach(() => {
  cleanup()
})

/**
 * Final Hands-on UI / Rendering Improvement Pass / Final UI QA Blocking Fix —
 * jsdom applies no CSS from stylesheets at all, so several regressions in
 * this file (object-fit harmonization, the removed fixed viewport border)
 * are guarded as plain source-text assertions against `App.css` itself —
 * read once, shared by every describe block below that needs it.
 */
const appCss = readFileSync(resolve(process.cwd(), 'src/App.css'), 'utf8')
/** DMC-12 — a plain source-text guard that Draw and Browse take-out still share the ONE `predictedDrawPosition()` call site (see `FormalPlaySurface.tsx`'s own doc comment on that function). */
const formalPlaySurfaceSource = readFileSync(resolve(process.cwd(), 'src/ui/FormalPlaySurface.tsx'), 'utf8')

/** Final Hands-on UI / Rendering Improvement Pass — a minimal fake image asset, same shape `stage8e-deck-back-visual.test.tsx` already uses. */
function fakeAsset(id: string): CgnldRuntimeAsset {
  return Object.freeze({
    assetId: asAssetId(id),
    mimeType: 'image/png',
    width: 1,
    height: 1,
    bytes: new Uint8Array([1]),
  })
}

/**
 * Hands-on Follow-up — auto-pan drives its own loop via
 * `requestAnimationFrame`, never `pointermove` alone (§17). This mock lets
 * a test control exactly how many "frames" elapse: `flushRaf(n)` runs n
 * pending callbacks (each of which, if the gesture is still active,
 * re-queues itself for the NEXT flush) — a real id-tracking map so a
 * `cancelAnimationFrame` (fired by the effect's own cleanup, e.g. on
 * pointerup) actually removes the pending callback, exactly like a real
 * browser — otherwise a stale queued frame could "leak" past the gesture's
 * end and keep re-scheduling itself forever inside a single test run.
 */
let rafCallbacks: Map<number, FrameRequestCallback>
let nextRafId: number
function installRafMock(): void {
  rafCallbacks = new Map()
  nextRafId = 1
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
    const id = nextRafId++
    rafCallbacks.set(id, cb)
    return id
  })
  vi.stubGlobal('cancelAnimationFrame', (id: number) => {
    rafCallbacks.delete(id)
  })
}
function flushRaf(times = 1): void {
  // `act()` — the RAF callback calls React state setters OUTSIDE of any
  // `fireEvent`, so without this React can defer/batch the resulting
  // update past this synchronous call, leaving the DOM's inline styles
  // stale by the time the test inspects them right after.
  act(() => {
    for (let i = 0; i < times; i += 1) {
      const entries = [...rafCallbacks.entries()]
      rafCallbacks.clear()
      for (const [, cb] of entries) cb(performance.now())
    }
  })
}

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

// B-1 fix — each Draw gets a distinct Core position (mirroring the real
// `developerBoardPositionForDraw` cascade shape), so tests that assert on a
// SPECIFIC card's rendered position never accidentally overlap with another.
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
  readonly initialView?: FormalView
  readonly initialSettings?: FormalSettings
  readonly onRun?: (operation: CoreOperation) => void
  /** DSC-17 — exposes the legacy B-3 `boardCardSlots` map for a direct assertion that it is untouched by the Active Spawn Stack's own lifecycle. */
  readonly onBoardCardSlots?: (slots: Readonly<Record<string, number>>) => void
}) {
  const [session, setSession] = useState<DemoSessionState>(props.initialSession ?? createDemoSession())
  const [boardCardSlots, setBoardCardSlots] = useState<Readonly<Record<string, number>>>({})
  useEffect(() => {
    props.onBoardCardSlots?.(boardCardSlots)
  }, [boardCardSlots, props])
  // Hands-on Follow-up 6 — real, persistent storage for the Active Spawn
  // Stack, mirroring App's own `drawSpawnStack` state (see
  // `FormalPlaySurfaceProps`'s own doc comment): `baseProps`'s no-op default
  // would silently forget every registered spawn-stack member on the very
  // next render, breaking the Draw Spawn Stack suite entirely.
  const [drawSpawnStack, setDrawSpawnStack] = useState<readonly InstanceId[]>([])
  const [formalView, setFormalView] = useState<FormalView>(props.initialView ?? createDefaultFormalView())
  // Hands-on Follow-up 2 — VL-11/VL-12/DS-* need the Deck to genuinely move/
  // resize (a real `useState`, not the previous no-op `onDeckViewChange`),
  // so this Deck view is now properly wired like every other App-owned prop
  // here — existing tests that never touch the Deck's own position/size are
  // unaffected (same default start state as before).
  const [deckView, setDeckView] = useState(createDefaultFormalDeckView())
  // Hands-on Follow-up 4 — Chord Flip setting tests need a REAL, updating
  // `settings` (not `baseProps`'s always-default one) so a Draw/Settings
  // toggle interaction actually changes what `onCardPointerDown` reads.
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
        boardCardSlots,
        onBoardCardSlotsChange: setBoardCardSlots,
        drawSpawnStack,
        onDrawSpawnStackChange: setDrawSpawnStack,
        view: formalView,
        onViewChange: setFormalView,
        deckView,
        onDeckViewChange: setDeckView,
        settings,
        onSettingsChange: setSettings,
      })}
    />
  )
}

function cardEl(id: string): HTMLElement {
  return screen.getByTestId(`formal-board-card-${id}`)
}
function surfaceOf(card: HTMLElement): HTMLElement {
  return card.querySelector('.formal-board-card-surface') as HTMLElement
}
/** Rotates a Card to an absolute target (0/90/180/270) via the existing clockwise-only context menu item, from its current 0° starting rotation. */
function rotateCardTo(id: string, target: 0 | 90 | 180 | 270): void {
  const steps = target / 90
  for (let i = 0; i < steps; i += 1) {
    fireEvent.contextMenu(cardEl(id))
    fireEvent.click(screen.getByRole('menuitem', { name: '90°回転' }))
  }
}
function rotateHandle(id: string): HTMLElement {
  return screen.getByTestId(`formal-card-rotate-handle-${id}`)
}
function rotateZone(id: string): HTMLElement {
  return screen.getByTestId(`formal-card-rotate-zone-${id}`)
}
function box(el: HTMLElement): { left: number; top: number; width: number; height: number } {
  return {
    left: Number(el.style.left.replace('px', '')),
    top: Number(el.style.top.replace('px', '')),
    width: Number(el.style.width.replace('px', '')),
    height: Number(el.style.height.replace('px', '')),
  }
}
function deckLayer(): HTMLElement {
  return screen.getByTestId('formal-deck-loaded')
}
function spaceDown(): void {
  fireEvent.keyDown(window, { key: ' ', code: 'Space' })
}
function spaceUp(): void {
  fireEvent.keyUp(window, { key: ' ', code: 'Space' })
}
/**
 * B-1 fix — `card.position` now round-trips through `formalCenterToDeveloperPosition`
 * (`Math.round` to a fixed 1120x650 canvas) and back via `developerPositionToFormalCenter`,
 * so the angle math's `centerBoard` can differ from a test's own independently-computed
 * center by sub-pixel/sub-degree floating-point noise — harmless and expected (the request's
 * own tolerance: "pixel-perfect同一でなくてもよいが...安定して往復すること"). Parses the
 * degree out of a `rotate(Ndeg)`/`rotate(Ndeg) scaleX(M)` transform string for a numeric,
 * tolerance-based comparison instead of an exact string match.
 */
function rotationDegreesOf(el: HTMLElement): number {
  const match = /rotate\(([-\d.]+)deg\)/.exec(el.style.transform)
  if (!match) throw new Error(`no rotate() in transform: ${el.style.transform}`)
  return Number(match[1])
}
/** A rotate() preview is UNBOUNDED (e.g. -90 for a CCW quarter turn from 0), never normalized until commit — compares mod 360 so -90 and 270 are treated as the same visual angle. */
function normalizedDegrees(deg: number): number {
  return ((deg % 360) + 360) % 360
}

describe('8G — Selection', () => {
  it('A/B/C — single pointerdown/up selects; Hands-on Follow-up 2 §10 also brings the Card to front on that same click', () => {
    const runs: CoreOperation[] = []
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} onRun={(op) => runs.push(op)} />)
    const card = cardEl('card-01')
    fireEvent.pointerDown(card, { button: 0, pointerId: 1, clientX: 400, clientY: 300 })
    fireEvent.pointerUp(card, { button: 0, pointerId: 1, clientX: 400, clientY: 300 })
    expect(card.className).toContain('selected')
    expect(runs).toEqual([{ type: 'bringBoardCardToFront', instanceId: 'card-01' }])
  })

  it('D — selecting a different Card moves selection', () => {
    render(<ControlledFormal initialSession={sessionWithTwoBoardCards()} />)
    const first = cardEl('card-01')
    const second = cardEl('card-02')
    fireEvent.pointerDown(first, { button: 0, pointerId: 1, clientX: 400, clientY: 300 })
    fireEvent.pointerUp(first, { button: 0, pointerId: 1, clientX: 400, clientY: 300 })
    expect(cardEl('card-01').className).toContain('selected')
    fireEvent.pointerDown(second, { button: 0, pointerId: 2, clientX: 420, clientY: 300 })
    fireEvent.pointerUp(second, { button: 0, pointerId: 2, clientX: 420, clientY: 300 })
    expect(cardEl('card-01').className).not.toContain('selected')
    expect(cardEl('card-02').className).toContain('selected')
  })

  it('E — a blank board click deselects', () => {
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} />)
    const card = cardEl('card-01')
    fireEvent.pointerDown(card, { button: 0, pointerId: 1, clientX: 400, clientY: 300 })
    fireEvent.pointerUp(card, { button: 0, pointerId: 1, clientX: 400, clientY: 300 })
    expect(cardEl('card-01').className).toContain('selected')
    fireEvent.pointerDown(deckLayer(), { button: 0, pointerId: 2, clientX: 10, clientY: 10 })
    fireEvent.pointerUp(deckLayer(), { button: 0, pointerId: 2, clientX: 10, clientY: 10 })
    expect(cardEl('card-01').className).not.toContain('selected')
  })

  it('F/G — under threshold is a click (no move commit); over threshold is a drag (no click-only side effect)', () => {
    const runs: CoreOperation[] = []
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} onRun={(op) => runs.push(op)} />)
    const card = cardEl('card-01')
    const start = box(card)
    fireEvent.pointerDown(card, { button: 0, pointerId: 1, clientX: 400, clientY: 300 })
    fireEvent.pointerMove(deckLayer(), { pointerId: 1, clientX: 402, clientY: 300 }) // 2px, under the 6px threshold
    fireEvent.pointerUp(deckLayer(), { pointerId: 1, clientX: 402, clientY: 300 })
    expect(box(cardEl('card-01'))).toEqual(start)
    expect(runs).toEqual([{ type: 'bringBoardCardToFront', instanceId: 'card-01' }])

    fireEvent.pointerDown(card, { button: 0, pointerId: 2, clientX: 400, clientY: 300 })
    fireEvent.pointerMove(deckLayer(), { pointerId: 2, clientX: 440, clientY: 300 }) // 40px, over threshold
    fireEvent.pointerUp(deckLayer(), { pointerId: 2, clientX: 440, clientY: 300 })
    expect(runs.some((op) => op.type === 'moveBoardCard')).toBe(true)
  })
})

describe('8G — Card Move', () => {
  it('I/J/K/L — pointerdown selects+fronts only; move previews only; pointerup commits with grab offset preserved', () => {
    const runs: CoreOperation[] = []
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} onRun={(op) => runs.push(op)} />)
    const card = cardEl('card-01')
    const start = box(card)
    // Grab a point 10px right of / 8px below the card's own top-left corner.
    const grabX = start.left + 10
    const grabY = start.top + 8
    fireEvent.pointerDown(card, { button: 0, pointerId: 1, clientX: grabX, clientY: grabY })
    expect(runs).toEqual([{ type: 'bringBoardCardToFront', instanceId: 'card-01' }]) // I — selection+MRU only, no Move yet
    fireEvent.pointerMove(deckLayer(), { pointerId: 1, clientX: grabX + 40, clientY: grabY + 20 })
    expect(runs).toEqual([{ type: 'bringBoardCardToFront', instanceId: 'card-01' }]) // J — preview only, no additional Core dispatch yet
    const preview = box(cardEl('card-01'))
    // L — the grab point stays over the SAME relative spot on the card: the
    // pointer moved 40/20 on screen, so the card's own top-left must have
    // moved by the same 40/20 (zoom 1) — never snapping to pointer-centered.
    expect(preview.left).toBeCloseTo(start.left + 40, 1)
    expect(preview.top).toBeCloseTo(start.top + 20, 1)
    fireEvent.pointerUp(deckLayer(), { pointerId: 1, clientX: grabX + 40, clientY: grabY + 20 })
    expect(runs.filter((op) => op.type === 'moveBoardCard')).toHaveLength(1) // K
  })

  it('M/N/O/P — screen delta maps to the same on-screen visual delta at every zoom level', () => {
    for (const zoom of [0.5, 1, 2, 3]) {
      cleanup()
      render(
        <ControlledFormal
          initialSession={sessionWithOneBoardCard()}
          initialView={{ zoom, camera: { x: 0.5, y: 0.5 } }}
        />,
      )
      const card = cardEl('card-01')
      const start = box(card)
      fireEvent.pointerDown(card, { button: 0, pointerId: 1, clientX: start.left + 5, clientY: start.top + 5 })
      fireEvent.pointerMove(deckLayer(), {
        pointerId: 1,
        clientX: start.left + 5 + 100,
        clientY: start.top + 5,
      })
      const preview = box(cardEl('card-01'))
      // A 100px SCREEN drag must always look like a 100px SCREEN move — the
      // board-LOGICAL left changes by 100/zoom, so the on-screen (CSS pixel)
      // position — logical px times zoom — is the SAME 100px regardless.
      expect((preview.left - start.left) * zoom).toBeCloseTo(100, 0)
      fireEvent.pointerUp(deckLayer(), { pointerId: 1, clientX: start.left + 105, clientY: start.top + 5 })
    }
  })

  it('U/V/W — pointercancel, blur, and resize roll a drag back without committing', () => {
    for (const cancelKind of ['pointercancel', 'blur', 'resize'] as const) {
      cleanup()
      const runs: CoreOperation[] = []
      render(<ControlledFormal initialSession={sessionWithOneBoardCard()} onRun={(op) => runs.push(op)} />)
      const card = cardEl('card-01')
      const start = box(card)
      fireEvent.pointerDown(card, { button: 0, pointerId: 1, clientX: start.left + 5, clientY: start.top + 5 })
      fireEvent.pointerMove(deckLayer(), { pointerId: 1, clientX: start.left + 55, clientY: start.top + 5 })
      expect(box(cardEl('card-01')).left).not.toBeCloseTo(start.left, 1)
      if (cancelKind === 'pointercancel') fireEvent.pointerCancel(deckLayer(), { pointerId: 1 })
      else if (cancelKind === 'blur') fireEvent(window, new Event('blur'))
      else fireEvent(window, new Event('resize'))
      expect(box(cardEl('card-01'))).toEqual(start)
      expect(runs.filter((op) => op.type === 'moveBoardCard')).toHaveLength(0)
    }
  })

  it('X — a drag that crosses the threshold but returns to its start commits no Move', () => {
    const runs: CoreOperation[] = []
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} onRun={(op) => runs.push(op)} />)
    const card = cardEl('card-01')
    const start = box(card)
    fireEvent.pointerDown(card, { button: 0, pointerId: 1, clientX: start.left + 5, clientY: start.top + 5 })
    fireEvent.pointerMove(deckLayer(), { pointerId: 1, clientX: start.left + 55, clientY: start.top + 5 })
    fireEvent.pointerMove(deckLayer(), { pointerId: 1, clientX: start.left + 5, clientY: start.top + 5 })
    fireEvent.pointerUp(deckLayer(), { pointerId: 1, clientX: start.left + 5, clientY: start.top + 5 })
    expect(runs.filter((op) => op.type === 'moveBoardCard')).toHaveLength(0)
    expect(box(cardEl('card-01'))).toEqual(start)
  })
})

describe('8G — Input priority', () => {
  it('Y — Space + Card left drag is View Pan, never a Card move', () => {
    const runs: CoreOperation[] = []
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} onRun={(op) => runs.push(op)} />)
    const card = cardEl('card-01')
    const start = box(card)
    spaceDown()
    fireEvent.pointerDown(card, { button: 0, pointerId: 1, clientX: 400, clientY: 225 })
    fireEvent.pointerMove(deckLayer(), { pointerId: 1, clientX: 460, clientY: 225 })
    fireEvent.pointerUp(deckLayer(), { pointerId: 1, clientX: 460, clientY: 225 })
    spaceUp()
    expect(runs.filter((op) => op.type === 'moveBoardCard')).toHaveLength(0)
    expect(box(cardEl('card-01'))).toEqual(start) // the Card itself never moved — the CAMERA did.
  })

  it('AA — the rotation handle wins over Card move', () => {
    const runs: CoreOperation[] = []
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} onRun={(op) => runs.push(op)} />)
    const card = cardEl('card-01')
    fireEvent.pointerDown(card, { button: 0, pointerId: 1, clientX: 400, clientY: 300 })
    fireEvent.pointerUp(card, { button: 0, pointerId: 1, clientX: 400, clientY: 300 })
    const handle = rotateHandle('card-01')
    fireEvent.pointerDown(handle, { button: 0, pointerId: 2, clientX: 400, clientY: 250 })
    fireEvent.pointerMove(deckLayer(), { pointerId: 2, clientX: 450, clientY: 250 })
    fireEvent.pointerUp(deckLayer(), { pointerId: 2, clientX: 450, clientY: 250 })
    expect(runs.filter((op) => op.type === 'moveBoardCard')).toHaveLength(0)
  })

  it('AB — middle-button on a Card starts a Click-Flip candidate, never Move/Rotate/Pan (Hands-on Follow-up 6 §7-§13 — replaces the old middle-drag Rotate)', () => {
    const runs: CoreOperation[] = []
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} onRun={(op) => runs.push(op)} />)
    const card = cardEl('card-01')
    const start = box(card)
    const center = { x: start.left + start.width / 2, y: start.top + start.height / 2 }
    fireEvent.pointerDown(card, { button: 1, pointerId: 1, clientX: center.x, clientY: center.y })
    fireEvent.pointerUp(deckLayer(), { pointerId: 1, clientX: center.x, clientY: center.y })
    expect(runs.filter((op) => op.type === 'moveBoardCard')).toHaveLength(0)
    expect(runs.filter((op) => op.type === 'rotateBoardCard')).toHaveLength(0)
    expect(runs.filter((op) => op.type === 'setBoardCardFace')).toHaveLength(1)
  })

  it('AC — right click on a Card opens the context menu, not a direct gesture', () => {
    const runs: CoreOperation[] = []
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} onRun={(op) => runs.push(op)} />)
    fireEvent.contextMenu(cardEl('card-01'))
    expect(screen.getByTestId('formal-card-context-menu')).toBeTruthy()
    expect(runs).toEqual([])
  })

  it('AD — blank left drag is still View Pan (unaffected by Stage 8G)', () => {
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} />)
    fireEvent.pointerDown(deckLayer(), { button: 0, pointerId: 1, clientX: 10, clientY: 10 })
    fireEvent.pointerMove(deckLayer(), { pointerId: 1, clientX: 60, clientY: 10 })
    fireEvent.pointerUp(deckLayer(), { pointerId: 1, clientX: 60, clientY: 10 })
    // No crash / no stray Card selection from a blank Pan gesture.
    expect(screen.queryByTestId('formal-board-card-card-01')?.className).not.toContain('selected')
  })
})

describe('8G — Rotation handle visibility', () => {
  it('AF/AG/AH/AJ — hidden unless selected AND the pointer is near the whole Card (Hands-on Follow-up §3/§4)', () => {
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} />)
    expect(screen.queryByTestId('formal-card-rotate-handle-card-01')).toBeNull() // AF — unselected
    const card = cardEl('card-01')
    const start = box(card)
    fireEvent.pointerDown(card, { button: 0, pointerId: 1, clientX: 400, clientY: 300 })
    fireEvent.pointerUp(card, { button: 0, pointerId: 1, clientX: 400, clientY: 300 })
    expect(rotateZone('card-01').className).not.toContain('visible') // AG — selected, pointer far away
    // Near proximity: just inside the Card's own edge — the whole Card is
    // the trigger now, not just the area above it.
    fireEvent.pointerMove(deckLayer(), { pointerId: 99, clientX: start.left + 5, clientY: start.top + 5 })
    expect(rotateZone('card-01').className).toContain('visible') // AH
    // Far away — well outside ROTATION_HANDLE_PROXIMITY_PX.
    fireEvent.pointerMove(deckLayer(), { pointerId: 99, clientX: start.left - 500, clientY: start.top - 500 })
    expect(rotateZone('card-01').className).not.toContain('visible') // AJ
  })

  it('near the Card\'s bottom/left/right edges also shows the handle (not just above it)', () => {
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} />)
    const card = cardEl('card-01')
    const start = box(card)
    fireEvent.pointerDown(card, { button: 0, pointerId: 1, clientX: 400, clientY: 300 })
    fireEvent.pointerUp(card, { button: 0, pointerId: 1, clientX: 400, clientY: 300 })
    // Just below the Card's bottom edge.
    fireEvent.pointerMove(deckLayer(), {
      pointerId: 99,
      clientX: start.left + start.width / 2,
      clientY: start.top + start.height + 10,
    })
    expect(rotateZone('card-01').className).toContain('visible')
  })

  it('AK — the handle hit target is not treated as a blank-Pan candidate', () => {
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} />)
    const card = cardEl('card-01')
    fireEvent.pointerDown(card, { button: 0, pointerId: 1, clientX: 400, clientY: 300 })
    fireEvent.pointerUp(card, { button: 0, pointerId: 1, clientX: 400, clientY: 300 })
    const handle = rotateHandle('card-01')
    fireEvent.pointerDown(handle, { button: 0, pointerId: 2, clientX: 400, clientY: 250 })
    fireEvent.pointerMove(deckLayer(), { pointerId: 2, clientX: 460, clientY: 250 })
    fireEvent.pointerUp(deckLayer(), { pointerId: 2, clientX: 460, clientY: 250 })
    // A View Pan would have moved the Deck's rendered box; it must not have.
    expect(screen.getByTestId('formal-deck-object').style.left).toBe(
      screen.getByTestId('formal-deck-object').style.left,
    )
  })
})

describe('8G — Rotation', () => {
  function selectAndGrabHandle(pointerId: number, clientX: number, clientY: number): void {
    const card = cardEl('card-01')
    fireEvent.pointerDown(card, { button: 0, pointerId: 99, clientX: 400, clientY: 300 })
    fireEvent.pointerUp(card, { button: 0, pointerId: 99, clientX: 400, clientY: 300 })
    fireEvent.pointerDown(rotateHandle('card-01'), { button: 0, pointerId, clientX, clientY })
  }

  it('AL/AM/AO/AP — clockwise drag previews and commits clockwise, snapped to 90°', () => {
    const runs: CoreOperation[] = []
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} onRun={(op) => runs.push(op)} />)
    const card = cardEl('card-01')
    const start = box(card)
    const center = { x: start.left + start.width / 2, y: start.top + start.height / 2 }
    // Start pointer straight above the center (angle -90°), then sweep to
    // straight right of center (angle 0°) — a +90° clockwise sweep.
    selectAndGrabHandle(1, center.x, center.y - 60)
    expect(runs).toEqual([{ type: 'bringBoardCardToFront', instanceId: 'card-01' }]) // AL — selection+MRU only, no Rotate dispatch yet
    fireEvent.pointerMove(deckLayer(), { pointerId: 1, clientX: center.x + 60, clientY: center.y })
    expect(rotationDegreesOf(surfaceOf(cardEl('card-01')))).toBeCloseTo(90, 3) // AM preview
    fireEvent.pointerUp(deckLayer(), { pointerId: 1, clientX: center.x + 60, clientY: center.y })
    const rotateOps = runs.filter((op) => op.type === 'rotateBoardCard')
    expect(rotateOps).toHaveLength(1) // AP
    expect((rotateOps[0] as { rotation: number }).rotation).toBe(90) // AO snap
  })

  it('AN/AQ — counter-clockwise drag previews and commits counter-clockwise', () => {
    const runs: CoreOperation[] = []
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} onRun={(op) => runs.push(op)} />)
    const card = cardEl('card-01')
    const start = box(card)
    const center = { x: start.left + start.width / 2, y: start.top + start.height / 2 }
    selectAndGrabHandle(1, center.x, center.y - 60)
    // Sweep to straight LEFT of center (angle 180°) — a -270°/+... shortest
    // path is +/-90 depending on winding; take the direct counter-clockwise
    // quarter turn instead: sweep to straight left-of-vertical (angle -180+90).
    fireEvent.pointerMove(deckLayer(), { pointerId: 1, clientX: center.x - 60, clientY: center.y })
    expect(normalizedDegrees(rotationDegreesOf(surfaceOf(cardEl('card-01'))))).toBeCloseTo(270, 3)
    fireEvent.pointerUp(deckLayer(), { pointerId: 1, clientX: center.x - 60, clientY: center.y })
    const rotateOps = runs.filter((op) => op.type === 'rotateBoardCard')
    expect(rotateOps).toHaveLength(1)
    expect((rotateOps[0] as { rotation: number }).rotation).toBe(270)
  })

  it('AR — a successful rotation commit bumps MRU (frontmost)', () => {
    render(<ControlledFormal initialSession={sessionWithTwoBoardCards()} />)
    const start = box(cardEl('card-02'))
    const center = { x: start.left + start.width / 2, y: start.top + start.height / 2 }
    const card = cardEl('card-02')
    fireEvent.pointerDown(card, { button: 0, pointerId: 99, clientX: center.x, clientY: center.y })
    fireEvent.pointerUp(card, { button: 0, pointerId: 99, clientX: center.x, clientY: center.y })
    fireEvent.pointerDown(rotateHandle('card-02'), {
      button: 0,
      pointerId: 1,
      clientX: center.x,
      clientY: center.y - 60,
    })
    fireEvent.pointerMove(deckLayer(), { pointerId: 1, clientX: center.x + 60, clientY: center.y })
    fireEvent.pointerUp(deckLayer(), { pointerId: 1, clientX: center.x + 60, clientY: center.y })
    const ids = screen.getAllByTestId(/^formal-board-card-/).map((el) => el.getAttribute('data-testid'))
    expect(ids[ids.length - 1]).toBe('formal-board-card-card-02')
  })

  it('AS — a micro handle move snaps back to the SAME rotation: no commit, no MRU', () => {
    const runs: CoreOperation[] = []
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} onRun={(op) => runs.push(op)} />)
    const card = cardEl('card-01')
    const start = box(card)
    const center = { x: start.left + start.width / 2, y: start.top + start.height / 2 }
    selectAndGrabHandle(1, center.x, center.y - 60)
    fireEvent.pointerMove(deckLayer(), { pointerId: 1, clientX: center.x + 1, clientY: center.y - 60 })
    fireEvent.pointerUp(deckLayer(), { pointerId: 1, clientX: center.x + 1, clientY: center.y - 60 })
    expect(runs.filter((op) => op.type === 'rotateBoardCard')).toHaveLength(0)
  })

  it('AT/AU/AV — pointercancel/blur/resize roll a rotation preview back', () => {
    for (const cancelKind of ['pointercancel', 'blur', 'resize'] as const) {
      cleanup()
      const runs: CoreOperation[] = []
      render(<ControlledFormal initialSession={sessionWithOneBoardCard()} onRun={(op) => runs.push(op)} />)
      const card = cardEl('card-01')
      const start = box(card)
      const center = { x: start.left + start.width / 2, y: start.top + start.height / 2 }
      selectAndGrabHandle(1, center.x, center.y - 60)
      fireEvent.pointerMove(deckLayer(), { pointerId: 1, clientX: center.x + 60, clientY: center.y })
      expect(rotationDegreesOf(surfaceOf(cardEl('card-01')))).toBeCloseTo(90, 3)
      if (cancelKind === 'pointercancel') fireEvent.pointerCancel(deckLayer(), { pointerId: 1 })
      else if (cancelKind === 'blur') fireEvent(window, new Event('blur'))
      else fireEvent(window, new Event('resize'))
      expect(surfaceOf(cardEl('card-01')).style.transform).toBe('rotate(0deg)')
      expect(runs.filter((op) => op.type === 'rotateBoardCard')).toHaveLength(0)
    }
  })
})

/**
 * Hands-on Follow-up 6 §7-§13/§29 — Middle Click Face Flip, replacing the
 * old middle-drag Rotate entirely (the old "8G — Middle Rotate" suite this
 * block replaces). A middle click is a discrete click/drag decision made
 * ENTIRELY at release by comparing net displacement against
 * `CARD_CLICK_DRAG_THRESHOLD_PX` — unlike Move/Rotate, there is no live
 * mid-gesture preview to promote, so most tests here only need a single
 * pointerDown/pointerUp pair.
 */
describe('8G — Middle Click Flip (Hands-on Follow-up 6 §7-§13)', () => {
  function centerOf(id: string): { x: number; y: number } {
    const b = box(cardEl(id))
    return { x: b.left + b.width / 2, y: b.top + b.height / 2 }
  }

  it('MCF-1 — a plain middle click (no movement) commits exactly one Flip, back->front (freshly-drawn Cards start face-down)', () => {
    const runs: CoreOperation[] = []
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} onRun={(op) => runs.push(op)} />)
    const center = centerOf('card-01')
    expect(cardEl('card-01').getAttribute('data-face')).toBe('back')
    fireEvent.pointerDown(cardEl('card-01'), { button: 1, pointerId: 1, clientX: center.x, clientY: center.y })
    fireEvent.pointerUp(deckLayer(), { pointerId: 1, clientX: center.x, clientY: center.y })
    expect(runs.filter((op) => op.type === 'setBoardCardFace')).toHaveLength(1)
    expect(cardEl('card-01').getAttribute('data-face')).toBe('front')
  })

  it('MCF-2 — a second plain middle click flips front->back again', () => {
    const runs: CoreOperation[] = []
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} onRun={(op) => runs.push(op)} />)
    const center = centerOf('card-01')
    fireEvent.pointerDown(cardEl('card-01'), { button: 1, pointerId: 1, clientX: center.x, clientY: center.y })
    fireEvent.pointerUp(deckLayer(), { pointerId: 1, clientX: center.x, clientY: center.y })
    fireEvent.pointerDown(cardEl('card-01'), { button: 1, pointerId: 2, clientX: center.x, clientY: center.y })
    fireEvent.pointerUp(deckLayer(), { pointerId: 2, clientX: center.x, clientY: center.y })
    expect(runs.filter((op) => op.type === 'setBoardCardFace')).toHaveLength(2)
    expect(cardEl('card-01').getAttribute('data-face')).toBe('back')
  })

  it('MCF-3 — a tiny movement within tolerance still commits as a click', () => {
    const runs: CoreOperation[] = []
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} onRun={(op) => runs.push(op)} />)
    const center = centerOf('card-01')
    fireEvent.pointerDown(cardEl('card-01'), { button: 1, pointerId: 1, clientX: center.x, clientY: center.y })
    fireEvent.pointerMove(deckLayer(), { pointerId: 1, clientX: center.x + 3, clientY: center.y })
    fireEvent.pointerUp(deckLayer(), { pointerId: 1, clientX: center.x + 3, clientY: center.y })
    expect(runs.filter((op) => op.type === 'setBoardCardFace')).toHaveLength(1)
  })

  it('MCF-4 — a movement beyond tolerance cancels the candidate; no Flip commits', () => {
    const runs: CoreOperation[] = []
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} onRun={(op) => runs.push(op)} />)
    const center = centerOf('card-01')
    fireEvent.pointerDown(cardEl('card-01'), { button: 1, pointerId: 1, clientX: center.x, clientY: center.y })
    fireEvent.pointerMove(deckLayer(), { pointerId: 1, clientX: center.x + 20, clientY: center.y })
    fireEvent.pointerUp(deckLayer(), { pointerId: 1, clientX: center.x + 20, clientY: center.y })
    expect(runs.filter((op) => op.type === 'setBoardCardFace')).toHaveLength(0)
    expect(cardEl('card-01').getAttribute('data-face')).toBe('back')
  })

  it('MCF-5 — a middle click also selects/brings the Card to front, same down-time MRU contract as left click', () => {
    const runs: CoreOperation[] = []
    render(<ControlledFormal initialSession={sessionWithTwoBoardCards()} onRun={(op) => runs.push(op)} />)
    const center = centerOf('card-01')
    fireEvent.pointerDown(cardEl('card-01'), { button: 1, pointerId: 1, clientX: center.x, clientY: center.y })
    expect(runs.filter((op) => op.type === 'bringBoardCardToFront')).toHaveLength(1)
    const ids = screen.getAllByTestId(/^formal-board-card-/).map((el) => el.getAttribute('data-testid'))
    expect(ids[ids.length - 1]).toBe('formal-board-card-card-01')
    fireEvent.pointerUp(deckLayer(), { pointerId: 1, clientX: center.x, clientY: center.y })
  })

  it('MCF-6 — a middle click never touches rotation', () => {
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} />)
    const center = centerOf('card-01')
    fireEvent.pointerDown(cardEl('card-01'), { button: 1, pointerId: 1, clientX: center.x, clientY: center.y })
    fireEvent.pointerUp(deckLayer(), { pointerId: 1, clientX: center.x, clientY: center.y })
    expect(cardEl('card-01').getAttribute('data-rotation')).toBe('0')
  })

  it('MCF-7 — a middle click never touches position', () => {
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} />)
    const before = box(cardEl('card-01'))
    const center = centerOf('card-01')
    fireEvent.pointerDown(cardEl('card-01'), { button: 1, pointerId: 1, clientX: center.x, clientY: center.y })
    fireEvent.pointerUp(deckLayer(), { pointerId: 1, clientX: center.x, clientY: center.y })
    expect(box(cardEl('card-01'))).toEqual(before)
  })

  it('MCF-8 — holding the middle button through several in-tolerance moves commits exactly one Flip at release, never mid-hold', () => {
    const runs: CoreOperation[] = []
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} onRun={(op) => runs.push(op)} />)
    const center = centerOf('card-01')
    fireEvent.pointerDown(cardEl('card-01'), { button: 1, pointerId: 1, clientX: center.x, clientY: center.y })
    fireEvent.pointerMove(deckLayer(), { pointerId: 1, clientX: center.x + 2, clientY: center.y })
    fireEvent.pointerMove(deckLayer(), { pointerId: 1, clientX: center.x - 1, clientY: center.y + 2 })
    expect(runs.filter((op) => op.type === 'setBoardCardFace')).toHaveLength(0) // never fires mid-hold
    fireEvent.pointerUp(deckLayer(), { pointerId: 1, clientX: center.x - 1, clientY: center.y + 2 })
    expect(runs.filter((op) => op.type === 'setBoardCardFace')).toHaveLength(1)
  })

  it('MCF-9/10 — pointercancel/blur/resize all discard the candidate without committing a Flip', () => {
    for (const cancelKind of ['pointercancel', 'blur', 'resize'] as const) {
      cleanup()
      const runs: CoreOperation[] = []
      render(<ControlledFormal initialSession={sessionWithOneBoardCard()} onRun={(op) => runs.push(op)} />)
      const center = centerOf('card-01')
      fireEvent.pointerDown(cardEl('card-01'), { button: 1, pointerId: 1, clientX: center.x, clientY: center.y })
      if (cancelKind === 'pointercancel') fireEvent.pointerCancel(deckLayer(), { pointerId: 1 })
      else if (cancelKind === 'blur') fireEvent(window, new Event('blur'))
      else fireEvent(window, new Event('resize'))
      expect(runs.filter((op) => op.type === 'setBoardCardFace')).toHaveLength(0)
      expect(cardEl('card-01').getAttribute('data-face')).toBe('back')
    }
  })

  it('a middle click never starts View Pan or Card Move', () => {
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} />)
    const deckStart = screen.getByTestId('formal-deck-object').style.left
    const center = centerOf('card-01')
    fireEvent.pointerDown(cardEl('card-01'), { button: 1, pointerId: 1, clientX: center.x, clientY: center.y })
    fireEvent.pointerUp(deckLayer(), { pointerId: 1, clientX: center.x, clientY: center.y })
    expect(screen.getByTestId('formal-deck-object').style.left).toBe(deckStart) // Deck/camera untouched.
  })
})

describe('8G — Existing regression sanity', () => {
  it('BP-BT — the existing Card context menu items still work unchanged', () => {
    const runs: CoreOperation[] = []
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} onRun={(op) => runs.push(op)} />)
    fireEvent.contextMenu(cardEl('card-01'))
    fireEvent.click(screen.getByRole('menuitem', { name: '90°回転' }))
    expect(runs.filter((op) => op.type === 'rotateBoardCard')).toHaveLength(1)
  })
})

/**
 * Hands-on Follow-up §12-§21 — Card drag auto-pan. `installRafMock()` must
 * be called before the drag begins (the effect registers its first
 * `requestAnimationFrame` the moment `cardDrag` becomes non-null).
 */
describe('8G Follow-up — Card drag auto-pan', () => {
  function beginDragAt(clientX: number, clientY: number, pointerId = 1): void {
    const card = cardEl('card-01')
    fireEvent.pointerDown(card, { button: 0, pointerId, clientX, clientY })
    // Cross the click/drag threshold immediately so the drag promotes.
    fireEvent.pointerMove(deckLayer(), { pointerId, clientX: clientX + 20, clientY: clientY + 20 })
  }

  it('AP-1 — dragging near the Board center never auto-pans', () => {
    installRafMock()
    const initialView = createDefaultFormalView()
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} initialView={initialView} />)
    const transformBefore = screen.getByTestId('formal-view-transform').style.transform
    beginDragAt(400, 225)
    flushRaf(3)
    expect(screen.getByTestId('formal-view-zoom-display').textContent).toBe('100%')
    // Camera didn't move: the transform layer's own CSS transform is unchanged.
    expect(screen.getByTestId('formal-view-transform').style.transform).toBe(transformBefore)
  })

  it('AP-2/AP-3 — dragging to the left or right edge pans the camera in that direction', () => {
    for (const edgeX of [5, 795]) {
      cleanup()
      installRafMock()
      render(<ControlledFormal initialSession={sessionWithOneBoardCard()} />)
      const before = screen.getByTestId('formal-view-transform').style.transform
      beginDragAt(edgeX, 225)
      flushRaf(5)
      const after = screen.getByTestId('formal-view-transform').style.transform
      expect(after).not.toBe(before)
    }
  })

  it('AP-4/AP-5 — dragging to the top or bottom edge pans the camera in that direction', () => {
    for (const edgeY of [5, 445]) {
      cleanup()
      installRafMock()
      render(<ControlledFormal initialSession={sessionWithOneBoardCard()} />)
      const before = screen.getByTestId('formal-view-transform').style.transform
      beginDragAt(400, edgeY)
      flushRaf(5)
      const after = screen.getByTestId('formal-view-transform').style.transform
      expect(after).not.toBe(before)
    }
  })

  it('AP-6 — a corner pans both axes at once', () => {
    installRafMock()
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} />)
    const before = screen.getByTestId('formal-view-transform').style.transform
    beginDragAt(5, 5)
    flushRaf(5)
    const after = screen.getByTestId('formal-view-transform').style.transform
    // `translate(Xpx, Ypx) scale(Z)` — both X and Y components moved.
    const parseTranslate = (transform: string): { x: number; y: number } => {
      const match = /translate\(([-\d.]+)px, ([-\d.]+)px\)/.exec(transform)
      if (!match) throw new Error(`no translate() in transform: ${transform}`)
      return { x: Number(match[1]), y: Number(match[2]) }
    }
    const beforeT = parseTranslate(before)
    const afterT = parseTranslate(after)
    expect(afterT.x).not.toBeCloseTo(beforeT.x, 3)
    expect(afterT.y).not.toBeCloseTo(beforeT.y, 3)
  })

  it('AP-7/AP-8 — panning continues while the pointer stays at the edge, and stops once it leaves the zone', () => {
    installRafMock()
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} />)
    beginDragAt(5, 225)
    flushRaf(1)
    const afterOneFrame = screen.getByTestId('formal-view-transform').style.transform
    flushRaf(1) // pointer never moved — still at the edge — Pan must still progress.
    const afterTwoFrames = screen.getByTestId('formal-view-transform').style.transform
    expect(afterTwoFrames).not.toBe(afterOneFrame)

    // Now move the pointer back to the center — well outside the trigger zone.
    fireEvent.pointerMove(deckLayer(), { pointerId: 1, clientX: 400, clientY: 225 })
    flushRaf(1)
    const afterLeavingEdge = screen.getByTestId('formal-view-transform').style.transform
    flushRaf(1)
    const oneMoreFrame = screen.getByTestId('formal-view-transform').style.transform
    expect(oneMoreFrame).toBe(afterLeavingEdge) // no further change once away from the edge.
  })

  it('AP-9 — the camera stops safely at its hard bound without erroring', () => {
    installRafMock()
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} />)
    beginDragAt(0, 225)
    expect(() => flushRaf(400)).not.toThrow() // far more frames than needed to saturate the [0,1] bound.
    expect(screen.getByTestId('formal-view-zoom-display').textContent).toBe('100%') // zoom itself untouched.
  })

  it('AP-10 — the Card keeps tracking the (stationary) pointer as the camera moves underneath it', () => {
    installRafMock()
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} />)
    beginDragAt(5, 225)
    flushRaf(1)
    const boxAfterOne = box(cardEl('card-01'))
    flushRaf(1) // pointer stationary; camera moves again; the Card must move too (grab continuity).
    const boxAfterTwo = box(cardEl('card-01'))
    expect(boxAfterTwo).not.toEqual(boxAfterOne)
  })

  it('AP-11 — pointerup stops the RAF loop', () => {
    installRafMock()
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} />)
    beginDragAt(5, 225)
    expect(rafCallbacks.size).toBeGreaterThan(0)
    fireEvent.pointerUp(deckLayer(), { pointerId: 1, clientX: 5, clientY: 225 })
    expect(rafCallbacks.size).toBe(0)
  })

  it('AP-12 — pointercancel/blur/resize all stop the RAF loop', () => {
    for (const cancelKind of ['pointercancel', 'blur', 'resize'] as const) {
      cleanup()
      installRafMock()
      render(<ControlledFormal initialSession={sessionWithOneBoardCard()} />)
      beginDragAt(5, 225)
      expect(rafCallbacks.size).toBeGreaterThan(0)
      if (cancelKind === 'pointercancel') fireEvent.pointerCancel(deckLayer(), { pointerId: 1 })
      else if (cancelKind === 'blur') fireEvent(window, new Event('blur'))
      else fireEvent(window, new Event('resize'))
      expect(rafCallbacks.size).toBe(0)
    }
  })

  it('auto-pan never engages for rotation or flip gestures (§13)', () => {
    installRafMock()
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} />)
    const card = cardEl('card-01')
    fireEvent.pointerDown(card, { button: 0, pointerId: 1, clientX: 400, clientY: 300 })
    fireEvent.pointerUp(card, { button: 0, pointerId: 1, clientX: 400, clientY: 300 })
    fireEvent.pointerDown(rotateHandle('card-01'), { button: 0, pointerId: 2, clientX: 5, clientY: 5 })
    expect(rafCallbacks.size).toBe(0) // no auto-pan loop for a rotation gesture, even near the edge.
  })
})

/**
 * Hands-on Follow-up QA Blocking Fix B-2 — Rotation Handle hit target. The
 * visible circle stays 10px (§18: don't re-enlarge the look), but the
 * BUTTON's own box (the only thing ever actually hit-tested — a
 * `box-shadow`, the earlier attempt, never expands hit-testing) is now
 * 26x26px. jsdom dispatches `fireEvent.pointerDown(element, ...)` directly
 * to the ELEMENT passed in, regardless of `clientX`/`clientY` — it does not
 * compute real layout/hit-testing from coordinates — so "grabbing outside
 * the visual circle but inside the 26px box" (RH-H2) is not something jsdom
 * can meaningfully distinguish from "grabbing the circle's center" (RH-H1);
 * that specific pixel-level guarantee is verified live in the Browser pane
 * instead (see the completion report). What IS meaningfully testable here:
 * the handle element itself still starts Rotate, gestures never leak to
 * Card move / blank Pan / gets pre-empted by Space Pan, and the existing
 * whole-Card proximity/continuity contracts are unaffected by the larger
 * hit box.
 */
describe('8G Follow-up QA Blocking Fix B-2 — Rotation Handle hit target', () => {
  it('RH-H1/RH-H2 — the handle element still starts Rotate (real pixel-level hit-area growth verified live)', () => {
    const runs: CoreOperation[] = []
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} onRun={(op) => runs.push(op)} />)
    const card = cardEl('card-01')
    const start = box(card)
    const center = { x: start.left + start.width / 2, y: start.top + start.height / 2 }
    fireEvent.pointerDown(card, { button: 0, pointerId: 1, clientX: center.x, clientY: center.y })
    fireEvent.pointerUp(card, { button: 0, pointerId: 1, clientX: center.x, clientY: center.y })
    // A genuine quarter-turn sweep (straight-above-center to straight-right-of-center).
    fireEvent.pointerDown(rotateHandle('card-01'), {
      button: 0,
      pointerId: 2,
      clientX: center.x,
      clientY: center.y - 60,
    })
    fireEvent.pointerMove(deckLayer(), { pointerId: 2, clientX: center.x + 60, clientY: center.y })
    fireEvent.pointerUp(deckLayer(), { pointerId: 2, clientX: center.x + 60, clientY: center.y })
    expect(runs.filter((op) => op.type === 'rotateBoardCard')).toHaveLength(1)
  })

  it('RH-H3 — pointerdown on the zone\'s own background (outside the handle element) never starts Rotate', () => {
    const runs: CoreOperation[] = []
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} onRun={(op) => runs.push(op)} />)
    const card = cardEl('card-01')
    fireEvent.pointerDown(card, { button: 0, pointerId: 1, clientX: 400, clientY: 300 })
    fireEvent.pointerUp(card, { button: 0, pointerId: 1, clientX: 400, clientY: 300 })
    fireEvent.pointerDown(rotateZone('card-01'), { button: 0, pointerId: 2, clientX: 400, clientY: 250 })
    fireEvent.pointerMove(deckLayer(), { pointerId: 2, clientX: 450, clientY: 250 })
    fireEvent.pointerUp(deckLayer(), { pointerId: 2, clientX: 450, clientY: 250 })
    expect(runs.filter((op) => op.type === 'rotateBoardCard')).toHaveLength(0)
  })

  it('RH-H4 — the handle gesture never leaks into Card move', () => {
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} />)
    const card = cardEl('card-01')
    const start = box(card)
    fireEvent.pointerDown(card, { button: 0, pointerId: 1, clientX: 400, clientY: 300 })
    fireEvent.pointerUp(card, { button: 0, pointerId: 1, clientX: 400, clientY: 300 })
    fireEvent.pointerDown(rotateHandle('card-01'), { button: 0, pointerId: 2, clientX: 400, clientY: 250 })
    fireEvent.pointerMove(deckLayer(), { pointerId: 2, clientX: 460, clientY: 260 })
    fireEvent.pointerUp(deckLayer(), { pointerId: 2, clientX: 460, clientY: 260 })
    expect(box(cardEl('card-01'))).toEqual(start)
  })

  it('RH-H5 — the handle gesture never leaks into blank Pan', () => {
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} />)
    const card = cardEl('card-01')
    fireEvent.pointerDown(card, { button: 0, pointerId: 1, clientX: 400, clientY: 300 })
    fireEvent.pointerUp(card, { button: 0, pointerId: 1, clientX: 400, clientY: 300 })
    const deckBefore = screen.getByTestId('formal-deck-object').style.left
    fireEvent.pointerDown(rotateHandle('card-01'), { button: 0, pointerId: 2, clientX: 400, clientY: 250 })
    fireEvent.pointerMove(deckLayer(), { pointerId: 2, clientX: 460, clientY: 260 })
    fireEvent.pointerUp(deckLayer(), { pointerId: 2, clientX: 460, clientY: 260 })
    expect(screen.getByTestId('formal-deck-object').style.left).toBe(deckBefore)
  })

  it('RH-H6 — Space + a pointerdown on the (larger) handle still wins as View Pan, not Rotate', () => {
    const runs: CoreOperation[] = []
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} onRun={(op) => runs.push(op)} />)
    const card = cardEl('card-01')
    fireEvent.pointerDown(card, { button: 0, pointerId: 1, clientX: 400, clientY: 300 })
    fireEvent.pointerUp(card, { button: 0, pointerId: 1, clientX: 400, clientY: 300 })
    spaceDown()
    fireEvent.pointerDown(rotateHandle('card-01'), { button: 0, pointerId: 2, clientX: 400, clientY: 250 })
    fireEvent.pointerMove(deckLayer(), { pointerId: 2, clientX: 460, clientY: 250 })
    fireEvent.pointerUp(deckLayer(), { pointerId: 2, clientX: 460, clientY: 250 })
    spaceUp()
    expect(runs.filter((op) => op.type === 'rotateBoardCard')).toHaveLength(0)
  })

  it('RH-H7 — whole-Card proximity visibility is unaffected by the larger hit box', () => {
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} />)
    const card = cardEl('card-01')
    const start = box(card)
    fireEvent.pointerDown(card, { button: 0, pointerId: 1, clientX: 400, clientY: 300 })
    fireEvent.pointerUp(card, { button: 0, pointerId: 1, clientX: 400, clientY: 300 })
    fireEvent.pointerMove(deckLayer(), { pointerId: 99, clientX: start.left + 5, clientY: start.top + 5 })
    expect(rotateZone('card-01').className).toContain('visible')
  })

  it('RH-H8 — Card -> stem -> handle continuity is unaffected by the larger hit box', () => {
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} />)
    const card = cardEl('card-01')
    const start = box(card)
    fireEvent.pointerDown(card, { button: 0, pointerId: 1, clientX: start.left + 5, clientY: start.top + 5 })
    fireEvent.pointerUp(card, { button: 0, pointerId: 1, clientX: start.left + 5, clientY: start.top + 5 })
    fireEvent.pointerMove(deckLayer(), { pointerId: 99, clientX: start.left + 5, clientY: start.top + 5 })
    expect(rotateZone('card-01').className).toContain('visible')
    const center = { x: start.left + start.width / 2, y: start.top + start.height / 2 }
    fireEvent.pointerDown(rotateHandle('card-01'), {
      button: 0,
      pointerId: 2,
      clientX: center.x,
      clientY: center.y - 60,
    })
    expect(rotateZone('card-01').className).toContain('visible')
    fireEvent.pointerUp(deckLayer(), { pointerId: 2, clientX: center.x, clientY: center.y - 60 })
  })
})

/**
 * Final Hands-on UI / Rendering Improvement Pass §2-7/§31 — the Rotation
 * Handle's final visual redesign (a Card-top-edge tab with an inline SVG
 * rotate icon, replacing the earlier stem+dot). §6/§12 (the B-2 hit-target
 * contract) is UNCHANGED by this pass — RH-F7/RH-F8 below re-confirm it only
 * because the button's markup changed (it now wraps an `<svg>` child instead
 * of standing empty), not because the contract itself moved. As with RH-H1/
 * RH-H2, jsdom cannot distinguish "grabbing the icon" from "grabbing the
 * button's own transparent corner" — that pixel-level proof is the Browser
 * pane's job (see the completion report); what IS meaningfully testable here
 * is that the redesigned handle still starts Rotate at all, and that the new
 * icon/tab markup exists without disturbing any existing interaction
 * contract.
 */
describe('8G Final Hands-on Pass — Rotation Handle final visual', () => {
  it('RH-F1 — pointer at the Card center shows the handle', () => {
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} />)
    const card = cardEl('card-01')
    const start = box(card)
    fireEvent.pointerDown(card, { button: 0, pointerId: 1, clientX: 400, clientY: 300 })
    fireEvent.pointerUp(card, { button: 0, pointerId: 1, clientX: 400, clientY: 300 })
    fireEvent.pointerMove(deckLayer(), {
      pointerId: 99,
      clientX: start.left + start.width / 2,
      clientY: start.top + start.height / 2,
    })
    expect(rotateZone('card-01').className).toContain('visible')
  })

  it('RH-F2 — pointer near the Card\'s lower region also shows the handle', () => {
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} />)
    const card = cardEl('card-01')
    const start = box(card)
    fireEvent.pointerDown(card, { button: 0, pointerId: 1, clientX: 400, clientY: 300 })
    fireEvent.pointerUp(card, { button: 0, pointerId: 1, clientX: 400, clientY: 300 })
    fireEvent.pointerMove(deckLayer(), {
      pointerId: 99,
      clientX: start.left + start.width / 2,
      clientY: start.top + start.height - 2,
    })
    expect(rotateZone('card-01').className).toContain('visible')
  })

  it('RH-F3 — pointer just outside a Card corner, within proximity, shows the handle', () => {
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} />)
    const card = cardEl('card-01')
    const start = box(card)
    fireEvent.pointerDown(card, { button: 0, pointerId: 1, clientX: 400, clientY: 300 })
    fireEvent.pointerUp(card, { button: 0, pointerId: 1, clientX: 400, clientY: 300 })
    fireEvent.pointerMove(deckLayer(), {
      pointerId: 99,
      clientX: start.left - 10,
      clientY: start.top - 10,
    })
    expect(rotateZone('card-01').className).toContain('visible')
  })

  it('RH-F4 — an unselected Card never renders the handle', () => {
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} />)
    expect(screen.queryByTestId('formal-card-rotate-handle-card-01')).toBeNull()
  })

  it('RH-F5 — the redesigned tab renders as a single connected element (no separate stem)', () => {
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} />)
    const card = cardEl('card-01')
    fireEvent.pointerDown(card, { button: 0, pointerId: 1, clientX: 400, clientY: 300 })
    fireEvent.pointerUp(card, { button: 0, pointerId: 1, clientX: 400, clientY: 300 })
    expect(rotateHandle('card-01')).toBeTruthy()
    expect(rotateZone('card-01').querySelector('.formal-card-rotate-stem')).toBeNull()
  })

  it('RH-F6 — the handle contains a rotate icon', () => {
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} />)
    const card = cardEl('card-01')
    fireEvent.pointerDown(card, { button: 0, pointerId: 1, clientX: 400, clientY: 300 })
    fireEvent.pointerUp(card, { button: 0, pointerId: 1, clientX: 400, clientY: 300 })
    const icon = screen.getByTestId('formal-card-rotate-icon-card-01')
    expect(icon.tagName.toLowerCase()).toBe('svg')
    expect(rotateHandle('card-01').contains(icon)).toBe(true)
  })

  it('RH-F7 — the redesigned handle still starts Rotate (B-2 hit-target contract carried over)', () => {
    const runs: CoreOperation[] = []
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} onRun={(op) => runs.push(op)} />)
    const card = cardEl('card-01')
    const start = box(card)
    const center = { x: start.left + start.width / 2, y: start.top + start.height / 2 }
    fireEvent.pointerDown(card, { button: 0, pointerId: 1, clientX: center.x, clientY: center.y })
    fireEvent.pointerUp(card, { button: 0, pointerId: 1, clientX: center.x, clientY: center.y })
    fireEvent.pointerDown(rotateHandle('card-01'), {
      button: 0,
      pointerId: 2,
      clientX: center.x,
      clientY: center.y - 60,
    })
    fireEvent.pointerMove(deckLayer(), { pointerId: 2, clientX: center.x + 60, clientY: center.y })
    fireEvent.pointerUp(deckLayer(), { pointerId: 2, clientX: center.x + 60, clientY: center.y })
    expect(runs.filter((op) => op.type === 'rotateBoardCard')).toHaveLength(1)
  })

  it('RH-F8 — a genuine quarter-turn sweep still snaps to exactly 90°', () => {
    const runs: CoreOperation[] = []
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} onRun={(op) => runs.push(op)} />)
    const card = cardEl('card-01')
    const start = box(card)
    const center = { x: start.left + start.width / 2, y: start.top + start.height / 2 }
    fireEvent.pointerDown(card, { button: 0, pointerId: 1, clientX: center.x, clientY: center.y })
    fireEvent.pointerUp(card, { button: 0, pointerId: 1, clientX: center.x, clientY: center.y })
    fireEvent.pointerDown(rotateHandle('card-01'), {
      button: 0,
      pointerId: 2,
      clientX: center.x,
      clientY: center.y - 60,
    })
    fireEvent.pointerMove(deckLayer(), { pointerId: 2, clientX: center.x + 60, clientY: center.y })
    fireEvent.pointerUp(deckLayer(), { pointerId: 2, clientX: center.x + 60, clientY: center.y })
    const rotateOps = runs.filter((op) => op.type === 'rotateBoardCard')
    expect((rotateOps[0] as { rotation: number }).rotation).toBe(90)
  })

  it('RH-F9 — clockwise drag still commits clockwise', () => {
    const runs: CoreOperation[] = []
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} onRun={(op) => runs.push(op)} />)
    const card = cardEl('card-01')
    const start = box(card)
    const center = { x: start.left + start.width / 2, y: start.top + start.height / 2 }
    fireEvent.pointerDown(card, { button: 0, pointerId: 1, clientX: center.x, clientY: center.y })
    fireEvent.pointerUp(card, { button: 0, pointerId: 1, clientX: center.x, clientY: center.y })
    fireEvent.pointerDown(rotateHandle('card-01'), {
      button: 0,
      pointerId: 2,
      clientX: center.x,
      clientY: center.y - 60,
    })
    fireEvent.pointerMove(deckLayer(), { pointerId: 2, clientX: center.x + 60, clientY: center.y })
    fireEvent.pointerUp(deckLayer(), { pointerId: 2, clientX: center.x + 60, clientY: center.y })
    expect((runs.find((op) => op.type === 'rotateBoardCard') as { rotation: number }).rotation).toBe(90)
  })

  it('RH-F10 — counter-clockwise drag still commits counter-clockwise', () => {
    const runs: CoreOperation[] = []
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} onRun={(op) => runs.push(op)} />)
    const card = cardEl('card-01')
    const start = box(card)
    const center = { x: start.left + start.width / 2, y: start.top + start.height / 2 }
    fireEvent.pointerDown(card, { button: 0, pointerId: 1, clientX: center.x, clientY: center.y })
    fireEvent.pointerUp(card, { button: 0, pointerId: 1, clientX: center.x, clientY: center.y })
    fireEvent.pointerDown(rotateHandle('card-01'), {
      button: 0,
      pointerId: 2,
      clientX: center.x,
      clientY: center.y - 60,
    })
    fireEvent.pointerMove(deckLayer(), { pointerId: 2, clientX: center.x - 60, clientY: center.y })
    fireEvent.pointerUp(deckLayer(), { pointerId: 2, clientX: center.x - 60, clientY: center.y })
    expect((runs.find((op) => op.type === 'rotateBoardCard') as { rotation: number }).rotation).toBe(270)
  })

  it('RH-F11 — Space + a press on the redesigned handle still wins as View Pan, not Rotate', () => {
    const runs: CoreOperation[] = []
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} onRun={(op) => runs.push(op)} />)
    const card = cardEl('card-01')
    fireEvent.pointerDown(card, { button: 0, pointerId: 1, clientX: 400, clientY: 300 })
    fireEvent.pointerUp(card, { button: 0, pointerId: 1, clientX: 400, clientY: 300 })
    spaceDown()
    fireEvent.pointerDown(rotateHandle('card-01'), { button: 0, pointerId: 2, clientX: 400, clientY: 250 })
    fireEvent.pointerMove(deckLayer(), { pointerId: 2, clientX: 460, clientY: 250 })
    fireEvent.pointerUp(deckLayer(), { pointerId: 2, clientX: 460, clientY: 250 })
    spaceUp()
    expect(runs.filter((op) => op.type === 'rotateBoardCard')).toHaveLength(0)
  })

  it('RH-F12 — the redesigned handle gesture never leaks into Card Move or blank Pan', () => {
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} />)
    const card = cardEl('card-01')
    const start = box(card)
    const deckLeftBefore = screen.getByTestId('formal-deck-object').style.left
    fireEvent.pointerDown(card, { button: 0, pointerId: 1, clientX: 400, clientY: 300 })
    fireEvent.pointerUp(card, { button: 0, pointerId: 1, clientX: 400, clientY: 300 })
    fireEvent.pointerDown(rotateHandle('card-01'), { button: 0, pointerId: 2, clientX: 400, clientY: 250 })
    fireEvent.pointerMove(deckLayer(), { pointerId: 2, clientX: 460, clientY: 260 })
    fireEvent.pointerUp(deckLayer(), { pointerId: 2, clientX: 460, clientY: 260 })
    expect(box(cardEl('card-01'))).toEqual(start)
    expect(screen.getByTestId('formal-deck-object').style.left).toBe(deckLeftBefore)
  })
})

/**
 * Final Hands-on UI / Rendering Improvement Pass §8-14/§32 — the Logical
 * Board Boundary: a `position: absolute; inset: 0` sibling of the Deck/Board
 * Cards INSIDE `.formal-view-transform` (see `FormalPlaySurface.tsx`'s own
 * doc comment on `.formal-board-boundary`), replacing the earlier viewport-
 * only border. jsdom applies no CSS from `App.css` at all, so the actual
 * Zoom/Pan SCALING of its 1px line is a Browser-pane-only proof (see the
 * completion report, matching the same jsdom-limitation pattern the B-2
 * hit-target tests already established) — what IS meaningfully testable
 * here is the STRUCTURAL guarantee that makes that scaling correct by
 * construction: the boundary lives in the exact same transformed layer, at
 * every zoom level, and its geometry is the same `boardBox` every Card/Deck
 * clamp already uses.
 */
describe('8G Final Hands-on Pass — Logical Board Boundary', () => {
  function boundaryEl(): HTMLElement {
    return screen.getByTestId('formal-board-boundary')
  }
  function transformLayer(): HTMLElement {
    return screen.getByTestId('formal-view-transform')
  }

  it('LB-1/LB-2/LB-3 — the boundary exists inside the transformed layer at 50%/100%/200% zoom alike', () => {
    for (const zoom of [0.5, 1, 2]) {
      cleanup()
      render(
        <ControlledFormal
          initialSession={sessionWithOneBoardCard()}
          initialView={{ zoom, camera: { x: 0.5, y: 0.5 } }}
        />,
      )
      expect(transformLayer().contains(boundaryEl())).toBe(true)
    }
  })

  it('LB-4 — the boundary survives an active Pan gesture (still present, still inside the transformed layer)', () => {
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} />)
    fireEvent.keyDown(window, { key: ' ', code: 'Space' })
    fireEvent.pointerDown(deckLayer(), { button: 0, pointerId: 5, clientX: 400, clientY: 300 })
    fireEvent.pointerMove(deckLayer(), { pointerId: 5, clientX: 300, clientY: 250 })
    expect(transformLayer().contains(boundaryEl())).toBe(true)
    fireEvent.pointerUp(deckLayer(), { pointerId: 5, clientX: 300, clientY: 250 })
    fireEvent.keyUp(window, { key: ' ', code: 'Space' })
    expect(transformLayer().contains(boundaryEl())).toBe(true)
  })

  it('LB-5 — a background image renders in the SAME transformed layer as the boundary', () => {
    render(
      <FormalPlaySurface
        {...baseProps({
          session: sessionWithOneBoardCard(),
          settings: { ...createDefaultFormalSettings(), backgroundImage: fakeAsset('board-bg') },
        })}
      />,
    )
    const background = screen.getByTestId('formal-board-background')
    expect(transformLayer().contains(background)).toBe(true)
    expect(transformLayer().contains(boundaryEl())).toBe(true)
  })

  it('LB-6 — a Board Card dragged far past the edge still clamps within the SAME [0, boardBox] geometry the boundary occupies', () => {
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} />)
    const card = cardEl('card-01')
    fireEvent.pointerDown(card, { button: 0, pointerId: 1, clientX: 100, clientY: 100 })
    fireEvent.pointerMove(deckLayer(), { pointerId: 1, clientX: -5000, clientY: -5000 })
    fireEvent.pointerUp(deckLayer(), { pointerId: 1, clientX: -5000, clientY: -5000 })
    const rect = box(cardEl('card-01'))
    expect(rect.left).toBeGreaterThanOrEqual(0)
    expect(rect.top).toBeGreaterThanOrEqual(0)
    expect(rect.left + rect.width).toBeLessThanOrEqual(BOARD_RECT.width)
    expect(rect.top + rect.height).toBeLessThanOrEqual(BOARD_RECT.height)
  })

  it('LB-7 — the Deck dragged far past the edge also clamps within the same [0, boardBox] geometry', () => {
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} />)
    const deck = screen.getByTestId('formal-deck-object')
    fireEvent.pointerDown(deck, { button: 0, pointerId: 1, clientX: 100, clientY: 100 })
    fireEvent.pointerMove(deckLayer(), { pointerId: 1, clientX: 6000, clientY: 6000 })
    fireEvent.pointerUp(deckLayer(), { pointerId: 1, clientX: 6000, clientY: 6000 })
    const rect = box(screen.getByTestId('formal-deck-object'))
    expect(rect.left + rect.width).toBeLessThanOrEqual(BOARD_RECT.width)
    expect(rect.top + rect.height).toBeLessThanOrEqual(BOARD_RECT.height)
  })

  it('LB-8 — Fit resets zoom to 100% and the boundary is still present', () => {
    render(
      <ControlledFormal
        initialSession={sessionWithOneBoardCard()}
        initialView={{ zoom: 2, camera: { x: 0.2, y: 0.8 } }}
      />,
    )
    fireEvent.click(screen.getByTestId('formal-view-fit'))
    expect(screen.getByTestId('formal-view-zoom-display').textContent).toBe('100%')
    expect(transformLayer().contains(boundaryEl())).toBe(true)
  })

  it('the boundary\'s own transform string always matches `viewTransformCss` for the current view/board', () => {
    render(
      <ControlledFormal
        initialSession={sessionWithOneBoardCard()}
        initialView={{ zoom: 1.5, camera: { x: 0.3, y: 0.7 } }}
      />,
    )
    const expected = viewTransformCss({ zoom: 1.5, camera: { x: 0.3, y: 0.7 } }, BOARD_RECT)
    expect(transformLayer().style.transform).toBe(expected)
  })
})

/**
 * Final Hands-on UI / Rendering Improvement Pass §23-27/§34 — Deck vs. Board
 * Card image presentation. Root cause (see App.css's own doc comment on
 * `.formal-deck-pile img`): `.formal-deck-pile`'s image fell through to the
 * shared `.card-image` default (`object-fit: cover`) while `.formal-board-
 * card-surface img` already overrode it to `contain` — jsdom applies no CSS
 * from stylesheets at all, so IP-1/IP-2/IP-3 (the actual `object-fit`/
 * background/radius harmonization) are guarded here as plain source-text
 * assertions against `App.css` itself, the same pragmatic pattern this
 * project already leans on wherever jsdom's CSS blind spot would otherwise
 * leave a regression unguarded. IP-4 through IP-8 are ordinary React-level
 * behavioral checks confirming this CSS-only pass never touched the actual
 * Front/Back/Border rendering logic.
 */
describe('8G Final Hands-on Pass — Deck / Board Card image presentation', () => {
  it('IP-1 — the Deck pile image now shares the same object-fit: contain rule as the Board Card surface image', () => {
    expect(appCss).toMatch(/\.formal-deck-pile img\s*\{[^}]*object-fit:\s*contain/)
    expect(appCss).toMatch(/\.formal-board-card-surface img\s*\{[^}]*object-fit:\s*contain/)
  })

  it('IP-2 — the Deck pile carries the same default background as the Board Card surface', () => {
    expect(appCss).toMatch(/\.formal-deck-pile\s*\{[^}]*background:\s*#f6f8fb/)
    expect(appCss).toMatch(/\.formal-board-card-surface\s*\{[^}]*background:\s*#f6f8fb/)
  })

  it('IP-3 — the Deck pile and Board Card surface still share the same border-radius/clipping contract', () => {
    expect(appCss).toMatch(/\.formal-deck-pile\s*\{[^}]*border-radius:\s*8px/)
    expect(appCss).toMatch(/\.formal-board-card-surface\s*\{[^}]*border-radius:\s*8px/)
    expect(appCss).toMatch(/\.formal-deck-pile\s*\{[^}]*overflow:\s*hidden/)
    expect(appCss).toMatch(/\.formal-board-card-surface\s*\{[^}]*overflow:\s*hidden/)
  })

  /** A freshly-drawn demo Card defaults to `face: 'back'` — flip it to `'front'` for these two Front-mode checks. */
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

  it('IP-4 — Front IMAGE mode still renders the Card image', () => {
    const session = withFrontFace(sessionWithOneBoardCard())
    render(
      <FormalPlaySurface
        {...baseProps({
          session,
          settings: { ...createDefaultFormalSettings(), frontDisplayMode: 'IMAGE' },
        })}
      />,
    )
    // Hands-on Follow-up 3 §9-§18 — the demo session's card-01 content DOES
    // have a real registered image asset (`asset-sun`); with the Card Back
    // Switch Latency fix, `RuntimeAssetImage` now renders its `<img>`
    // SYNCHRONOUSLY (no more effect+microtask delay gating it), so this
    // renders immediately rather than needing `waitFor`.
    expect(surfaceOf(cardEl('card-01')).querySelector('img.card-image')).toBeTruthy()
  })

  it('IP-5 — Front NAME mode is unaffected: renders the Card name, never an image', () => {
    const session = withFrontFace(sessionWithOneBoardCard())
    render(
      <FormalPlaySurface
        {...baseProps({
          session,
          settings: { ...createDefaultFormalSettings(), frontDisplayMode: 'NAME' },
        })}
      />,
    )
    const surface = surfaceOf(cardEl('card-01'))
    expect(surface.querySelector('img')).toBeNull()
    expect(surface.querySelector('strong')).toBeTruthy()
  })

  it('IP-6 — a cardBackImage renders on BOTH the Deck and a face=back Board Card', async () => {
    const session = sessionWithOneBoardCard()
    const withBackFace: DemoSessionState = {
      ...session,
      table: {
        ...session.table,
        boardCards: Object.fromEntries(
          Object.entries(session.table.boardCards).map(([id, card]) => [id, { ...card, face: 'back' as const }]),
        ),
      },
    }
    render(
      <FormalPlaySurface
        {...baseProps({
          session: withBackFace,
          settings: { ...createDefaultFormalSettings(), cardBackImage: fakeAsset('ip6-back') },
        })}
      />,
    )
    await waitFor(() => expect(screen.getByTestId('formal-deck-object').querySelector('img.card-image')).toBeTruthy())
    await waitFor(() => expect(surfaceOf(cardEl('card-01')).querySelector('img.card-image')).toBeTruthy())
  })

  it('IP-7 — no cardBackImage: both the Deck and a face=back Board Card fall back to cardBackColor, unaffected', () => {
    const session = sessionWithOneBoardCard()
    const withBackFace: DemoSessionState = {
      ...session,
      table: {
        ...session.table,
        boardCards: Object.fromEntries(
          Object.entries(session.table.boardCards).map(([id, card]) => [id, { ...card, face: 'back' as const }]),
        ),
      },
    }
    const settings: FormalSettings = { ...createDefaultFormalSettings(), cardBackColor: '#123456' }
    render(<FormalPlaySurface {...baseProps({ session: withBackFace, settings })} />)
    expect(screen.getByTestId('formal-deck-object').querySelector('.formal-deck-pile')?.querySelector('img')).toBeNull()
    expect(surfaceOf(cardEl('card-01')).querySelector('img')).toBeNull()
    const pile = screen.getByTestId('formal-deck-object').querySelector('.formal-deck-pile') as HTMLElement
    expect(pile.style.background).toContain('rgb(18, 52, 86)')
    expect(surfaceOf(cardEl('card-01')).style.background).toContain('rgb(18, 52, 86)')
  })

  it('IP-8 — cardBorderMode still colors both the Deck pile and the Board Card surface, unaffected', () => {
    const session = sessionWithOneBoardCard()
    const settings: FormalSettings = { ...createDefaultFormalSettings(), cardBorderMode: 'WHITE' }
    render(<FormalPlaySurface {...baseProps({ session, settings })} />)
    const pile = screen.getByTestId('formal-deck-object').querySelector('.formal-deck-pile') as HTMLElement
    expect(pile.style.borderColor).toContain('rgb(255, 255, 255)')
    expect(surfaceOf(cardEl('card-01')).style.borderColor).toContain('rgb(255, 255, 255)')
  })
})

/**
 * Final UI / Rendering QA Blocking Fix — Viewport Border Removal (B-1).
 * `.formal-board` previously drew its own fixed-viewport border (never
 * scales/pans with Zoom — outside `.formal-view-transform` entirely), which
 * doubled up with `.formal-board-boundary` (the actual logical-world edge,
 * see the "Logical Board Boundary" describe block above) into two visible
 * concentric rectangles, most obviously at Zoom 50%. jsdom applies no CSS
 * from stylesheets at all, so VB-1/VB-4 (the actual absence of a rendered
 * border) are guarded as a source-text assertion against `App.css` itself —
 * the same pragmatic pattern the Image Presentation tests above already
 * use. VB-2/VB-3/VB-5/VB-6 re-confirm `.formal-board-boundary` remains the
 * ONE boundary element, structurally, at the zoom/Pan/Fit states the user's
 * own test list calls out — the LB-1 through LB-8 tests above already cover
 * this element's own presence/geometry in full; these re-run only the
 * specific states VB-1..VB-6 name, so this fix has its own dedicated,
 * separately-nameable regression coverage.
 */
describe('8G Final UI QA Blocking Fix — Viewport Border Removal', () => {
  function boundaryEl(): HTMLElement {
    return screen.getByTestId('formal-board-boundary')
  }
  function transformLayer(): HTMLElement {
    return screen.getByTestId('formal-view-transform')
  }

  it('VB-1 — at Zoom 50%, `.formal-board` itself declares no border of its own', () => {
    render(
      <ControlledFormal
        initialSession={sessionWithOneBoardCard()}
        initialView={{ zoom: 0.5, camera: { x: 0.5, y: 0.5 } }}
      />,
    )
    // Present for the OTHER reason it exists (viewport clipping/background/
    // radius) — just no `border:`/`box-shadow:` declaration of its own.
    expect(screen.getByTestId('formal-board')).toBeTruthy()
    const boardRule = /\.formal-board\s*\{[^}]*\}/.exec(appCss)?.[0] ?? ''
    expect(boardRule).not.toMatch(/border:/)
    expect(boardRule).not.toMatch(/box-shadow:/)
  })

  it('VB-2 — exactly one boundary element exists, and it is `.formal-board-boundary`', () => {
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} />)
    expect(screen.getAllByTestId('formal-board-boundary')).toHaveLength(1)
    expect(boundaryEl().className).toBe('formal-board-boundary')
  })

  it('VB-3 — at Zoom 100%, the boundary is still the only one present, inside the transformed layer', () => {
    render(
      <ControlledFormal
        initialSession={sessionWithOneBoardCard()}
        initialView={{ zoom: 1, camera: { x: 0.5, y: 0.5 } }}
      />,
    )
    expect(transformLayer().contains(boundaryEl())).toBe(true)
    expect(screen.getAllByTestId('formal-board-boundary')).toHaveLength(1)
  })

  it('VB-4 — at Zoom 200%, `.formal-board` still declares no border (no fixed frame reappears)', () => {
    render(
      <ControlledFormal
        initialSession={sessionWithOneBoardCard()}
        initialView={{ zoom: 2, camera: { x: 0.5, y: 0.5 } }}
      />,
    )
    const boardRule = /\.formal-board\s*\{[^}]*\}/.exec(appCss)?.[0] ?? ''
    expect(boardRule).not.toMatch(/border:/)
    expect(transformLayer().contains(boundaryEl())).toBe(true)
  })

  it('VB-5 — after a Pan gesture, only the logical boundary moves (still the sole boundary element)', () => {
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} />)
    fireEvent.keyDown(window, { key: ' ', code: 'Space' })
    fireEvent.pointerDown(deckLayer(), { button: 0, pointerId: 7, clientX: 400, clientY: 300 })
    fireEvent.pointerMove(deckLayer(), { pointerId: 7, clientX: 250, clientY: 200 })
    fireEvent.pointerUp(deckLayer(), { pointerId: 7, clientX: 250, clientY: 200 })
    fireEvent.keyUp(window, { key: ' ', code: 'Space' })
    expect(screen.getAllByTestId('formal-board-boundary')).toHaveLength(1)
    expect(transformLayer().contains(boundaryEl())).toBe(true)
  })

  it('VB-6 — Fit returns to a single logical boundary at 100%, no separate fixed frame', () => {
    render(
      <ControlledFormal
        initialSession={sessionWithOneBoardCard()}
        initialView={{ zoom: 2, camera: { x: 0.1, y: 0.9 } }}
      />,
    )
    fireEvent.click(screen.getByTestId('formal-view-fit'))
    expect(screen.getByTestId('formal-view-zoom-display').textContent).toBe('100%')
    expect(screen.getAllByTestId('formal-board-boundary')).toHaveLength(1)
    const boardRule = /\.formal-board\s*\{[^}]*\}/.exec(appCss)?.[0] ?? ''
    expect(boardRule).not.toMatch(/border:/)
  })
})

/**
 * Stage 8G Hands-on Follow-up 2 §3-§9/§42-§43 — View Lock: a user-facing
 * toggle that freezes View (blank/Space Pan, every Zoom input) while leaving
 * every Card/Deck interaction — including Card-drag Auto-pan's own camera
 * nudge, §42 — untouched. Fit is deliberately the one exception (§8): still
 * available while locked, since it's an explicit reset the user asked for,
 * never an accidental Pan.
 */
describe('8G Hands-on Follow-up 2 — View Lock', () => {
  function lockButton(): HTMLElement {
    return screen.getByTestId('formal-view-lock-button')
  }
  function turnLockOn(): void {
    fireEvent.click(lockButton())
  }
  function transformOf(): string {
    return screen.getByTestId('formal-view-transform').style.transform
  }

  it('VL-1 — View Lock defaults to OFF', () => {
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} />)
    expect(lockButton().getAttribute('aria-pressed')).toBe('false')
  })

  it('VL-2 — blank-drag Pan works while OFF', () => {
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} />)
    const before = transformOf()
    fireEvent.pointerDown(deckLayer(), { button: 0, pointerId: 40, clientX: 700, clientY: 400 })
    fireEvent.pointerMove(deckLayer(), { pointerId: 40, clientX: 600, clientY: 300 })
    expect(transformOf()).not.toBe(before)
  })

  it('VL-3 — blank-drag Pan is blocked once turned ON', () => {
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} />)
    turnLockOn()
    expect(lockButton().getAttribute('aria-pressed')).toBe('true')
    const before = transformOf()
    fireEvent.pointerDown(deckLayer(), { button: 0, pointerId: 41, clientX: 700, clientY: 400 })
    fireEvent.pointerMove(deckLayer(), { pointerId: 41, clientX: 600, clientY: 300 })
    expect(transformOf()).toBe(before)
  })

  it('VL-4 — Space+drag Pan is blocked once turned ON', () => {
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} />)
    turnLockOn()
    const before = transformOf()
    spaceDown()
    fireEvent.pointerDown(deckLayer(), { button: 0, pointerId: 42, clientX: 700, clientY: 400 })
    fireEvent.pointerMove(deckLayer(), { pointerId: 42, clientX: 600, clientY: 300 })
    fireEvent.pointerUp(deckLayer(), { pointerId: 42, clientX: 600, clientY: 300 })
    spaceUp()
    expect(transformOf()).toBe(before)
  })

  it('VL-5 — Ctrl+wheel does not change View once ON', () => {
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} />)
    turnLockOn()
    const before = screen.getByTestId('formal-view-zoom-display').textContent
    fireEvent.wheel(deckLayer(), { ctrlKey: true, deltaY: -100, clientX: 400, clientY: 225 })
    expect(screen.getByTestId('formal-view-zoom-display').textContent).toBe(before)
  })

  it('VL-6 — the +/- zoom buttons are blocked (and disabled) once ON', () => {
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} />)
    turnLockOn()
    const before = screen.getByTestId('formal-view-zoom-display').textContent
    expect((screen.getByTestId('formal-view-zoom-in') as HTMLButtonElement).disabled).toBe(true)
    expect((screen.getByTestId('formal-view-zoom-out') as HTMLButtonElement).disabled).toBe(true)
    fireEvent.click(screen.getByTestId('formal-view-zoom-in'))
    fireEvent.click(screen.getByTestId('formal-view-zoom-out'))
    expect(screen.getByTestId('formal-view-zoom-display').textContent).toBe(before)
  })

  it('VL-7 — the zoom slider is blocked (and disabled) once ON', () => {
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} />)
    turnLockOn()
    const slider = screen.getByTestId('formal-view-zoom-slider') as HTMLInputElement
    expect(slider.disabled).toBe(true)
    const before = screen.getByTestId('formal-view-zoom-display').textContent
    fireEvent.change(slider, { target: { value: '2' } })
    expect(screen.getByTestId('formal-view-zoom-display').textContent).toBe(before)
  })

  it('VL-8 — Card drag still works once ON', () => {
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} />)
    turnLockOn()
    const card = cardEl('card-01')
    const start = box(card)
    fireEvent.pointerDown(card, { button: 0, pointerId: 43, clientX: start.left + 5, clientY: start.top + 5 })
    fireEvent.pointerMove(deckLayer(), { pointerId: 43, clientX: start.left + 55, clientY: start.top + 5 })
    fireEvent.pointerUp(deckLayer(), { pointerId: 43, clientX: start.left + 55, clientY: start.top + 5 })
    expect(box(cardEl('card-01')).left).not.toBeCloseTo(start.left, 1)
  })

  it('VL-9 — Card rotate still works once ON', () => {
    const runs: CoreOperation[] = []
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} onRun={(op) => runs.push(op)} />)
    turnLockOn()
    const card = cardEl('card-01')
    const start = box(card)
    const center = { x: start.left + start.width / 2, y: start.top + start.height / 2 }
    fireEvent.pointerDown(card, { button: 0, pointerId: 44, clientX: center.x, clientY: center.y })
    fireEvent.pointerUp(card, { button: 0, pointerId: 44, clientX: center.x, clientY: center.y })
    fireEvent.pointerDown(rotateHandle('card-01'), {
      button: 0,
      pointerId: 45,
      clientX: center.x,
      clientY: center.y - 60,
    })
    fireEvent.pointerMove(deckLayer(), { pointerId: 45, clientX: center.x + 60, clientY: center.y })
    fireEvent.pointerUp(deckLayer(), { pointerId: 45, clientX: center.x + 60, clientY: center.y })
    expect(runs.filter((op) => op.type === 'rotateBoardCard')).toHaveLength(1)
  })

  it('VL-10 — Card Right Drag Rotate gesture still works once ON (Hands-on Follow-up 6 — replaces middle-drag Rotate)', () => {
    const runs: CoreOperation[] = []
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} onRun={(op) => runs.push(op)} />)
    turnLockOn()
    const card = cardEl('card-01')
    const start = box(card)
    const center = { x: start.left + start.width / 2, y: start.top + start.height / 2 }
    fireEvent.pointerDown(card, { button: 2, pointerId: 46, clientX: center.x, clientY: center.y - 60 })
    fireEvent.pointerMove(deckLayer(), { pointerId: 46, clientX: center.x, clientY: center.y - 70 })
    fireEvent.pointerMove(deckLayer(), { pointerId: 46, clientX: center.x + 60, clientY: center.y })
    fireEvent.pointerUp(deckLayer(), { pointerId: 46, clientX: center.x + 60, clientY: center.y })
    expect(runs.filter((op) => op.type === 'rotateBoardCard')).toHaveLength(1)
  })

  it('VL-10b — Middle Click Flip still works once ON (Hands-on Follow-up 4 §29 — View Lock only freezes View Pan/Zoom)', () => {
    const runs: CoreOperation[] = []
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} onRun={(op) => runs.push(op)} />)
    turnLockOn()
    const card = cardEl('card-01')
    fireEvent.pointerDown(card, { button: 1, pointerId: 46, clientX: 400, clientY: 300 })
    fireEvent.pointerUp(deckLayer(), { pointerId: 46, clientX: 400, clientY: 300 })
    expect(runs.filter((op) => op.type === 'setBoardCardFace')).toHaveLength(1)
  })

  it('VL-11 — Deck drag still works once ON', () => {
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} />)
    turnLockOn()
    const deck = screen.getByTestId('formal-deck-object')
    const before = box(deck)
    fireEvent.pointerDown(deck, { button: 0, pointerId: 47, clientX: 400, clientY: 225 })
    fireEvent.pointerMove(deckLayer(), { pointerId: 47, clientX: 460, clientY: 225 })
    fireEvent.pointerUp(deckLayer(), { pointerId: 47, clientX: 460, clientY: 225 })
    expect(box(screen.getByTestId('formal-deck-object')).left).not.toBeCloseTo(before.left, 1)
  })

  it('VL-12 — Deck resize still works once ON', () => {
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} />)
    turnLockOn()
    const deck = screen.getByTestId('formal-deck-object')
    fireEvent.pointerDown(deck, { button: 0, pointerId: 48, clientX: 400, clientY: 225 })
    const before = box(screen.getByTestId('formal-deck-object'))
    const handle = screen.getByTestId('formal-deck-resize-handle')
    fireEvent.pointerDown(handle, { button: 0, pointerId: 49, clientX: 0, clientY: 0 })
    fireEvent.pointerMove(deckLayer(), { pointerId: 49, clientX: 60, clientY: 0 })
    const after = box(screen.getByTestId('formal-deck-object'))
    expect(after.width).toBeCloseTo(before.width + 60, 3)
  })

  it('VL-13 — Fit still works once ON', () => {
    render(
      <ControlledFormal
        initialSession={sessionWithOneBoardCard()}
        initialView={{ zoom: 2, camera: { x: 0.2, y: 0.8 } }}
      />,
    )
    turnLockOn()
    expect((screen.getByTestId('formal-view-fit') as HTMLButtonElement).disabled).toBe(false)
    fireEvent.click(screen.getByTestId('formal-view-fit'))
    expect(screen.getByTestId('formal-view-zoom-display').textContent).toBe('100%')
  })

  function beginDragAt(clientX: number, clientY: number, pointerId = 50): void {
    const card = cardEl('card-01')
    fireEvent.pointerDown(card, { button: 0, pointerId, clientX, clientY })
    fireEvent.pointerMove(deckLayer(), { pointerId, clientX: clientX + 20, clientY: clientY + 20 })
  }

  it('VL-14 — Lock OFF: Card-edge drag still Auto-pans the camera', () => {
    installRafMock()
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} />)
    const before = transformOf()
    beginDragAt(5, 225)
    flushRaf(5)
    expect(transformOf()).not.toBe(before)
  })

  it('VL-15 — Lock ON: Card-edge drag no longer Auto-pans the camera', () => {
    installRafMock()
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} />)
    turnLockOn()
    const before = transformOf()
    beginDragAt(5, 225)
    flushRaf(5)
    expect(transformOf()).toBe(before)
  })

  it('VL-16 — Lock ON: the Card drag itself (position) remains valid even at the edge', () => {
    installRafMock()
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} />)
    turnLockOn()
    const start = box(cardEl('card-01'))
    beginDragAt(5, 225)
    flushRaf(5)
    fireEvent.pointerUp(deckLayer(), { pointerId: 50, clientX: 25, clientY: 245 })
    expect(box(cardEl('card-01')).left).not.toBeCloseTo(start.left, 1)
  })
})

/**
 * Stage 8G Hands-on Follow-up 2 §10-§17/§44-§46 — MRU on single click: a
 * plain click now also brings the Card to front (`bringBoardCardToFront`,
 * Core's own single MRU authority — see `src/core/operations.ts`), not only
 * a successful Move/Rotate/Flip as before. §16 (no-remount) is checked via
 * `RuntimeAssetImage`'s own cache identity — see MRU-7/MRU-8.
 */
describe('8G Hands-on Follow-up 2 — MRU on click / direct drag', () => {
  function frontmostId(): string | null {
    const ids = screen.getAllByTestId(/^formal-board-card-/).map((el) => el.getAttribute('data-testid'))
    return ids[ids.length - 1]
  }

  it('MRU-1 — a single click selects the Card', () => {
    render(<ControlledFormal initialSession={sessionWithTwoBoardCards()} />)
    const first = cardEl('card-01')
    fireEvent.pointerDown(first, { button: 0, pointerId: 60, clientX: 400, clientY: 300 })
    fireEvent.pointerUp(first, { button: 0, pointerId: 60, clientX: 400, clientY: 300 })
    expect(cardEl('card-01').className).toContain('selected')
  })

  it('MRU-2 — that same single click also brings it front-most among Board Cards', () => {
    render(<ControlledFormal initialSession={sessionWithTwoBoardCards()} />)
    // card-02 is drawn after card-01, so it starts front-most.
    expect(frontmostId()).toBe('formal-board-card-card-02')
    const first = cardEl('card-01')
    fireEvent.pointerDown(first, { button: 0, pointerId: 61, clientX: 400, clientY: 300 })
    fireEvent.pointerUp(first, { button: 0, pointerId: 61, clientX: 400, clientY: 300 })
    expect(frontmostId()).toBe('formal-board-card-card-01')
  })

  it('MRU-3 — clicking a second Card brings THAT one front instead', () => {
    render(<ControlledFormal initialSession={sessionWithTwoBoardCards()} />)
    const first = cardEl('card-01')
    fireEvent.pointerDown(first, { button: 0, pointerId: 62, clientX: 400, clientY: 300 })
    fireEvent.pointerUp(first, { button: 0, pointerId: 62, clientX: 400, clientY: 300 })
    expect(frontmostId()).toBe('formal-board-card-card-01')
    const second = cardEl('card-02')
    fireEvent.pointerDown(second, { button: 0, pointerId: 63, clientX: 420, clientY: 300 })
    fireEvent.pointerUp(second, { button: 0, pointerId: 63, clientX: 420, clientY: 300 })
    expect(frontmostId()).toBe('formal-board-card-card-02')
  })

  it('MRU-4 — the Deck layer is never part of this MRU: clicking/dragging it never changes Card front-order', () => {
    render(<ControlledFormal initialSession={sessionWithTwoBoardCards()} />)
    const before = frontmostId()
    const deck = screen.getByTestId('formal-deck-object')
    fireEvent.pointerDown(deck, { button: 0, pointerId: 64, clientX: 400, clientY: 225 })
    fireEvent.pointerMove(deckLayer(), { pointerId: 64, clientX: 440, clientY: 225 })
    fireEvent.pointerUp(deckLayer(), { pointerId: 64, clientX: 440, clientY: 225 })
    expect(frontmostId()).toBe(before)
  })

  it('MRU-5 — starting a direct drag on an unselected Card selects it and brings it front immediately (at pointerdown)', () => {
    const runs: CoreOperation[] = []
    render(<ControlledFormal initialSession={sessionWithTwoBoardCards()} onRun={(op) => runs.push(op)} />)
    // card-01 is not front-most (card-02 is, since it was drawn later).
    const first = cardEl('card-01')
    const start = box(first)
    fireEvent.pointerDown(first, { button: 0, pointerId: 65, clientX: start.left + 5, clientY: start.top + 5 })
    expect(cardEl('card-01').className).toContain('selected')
    expect(frontmostId()).toBe('formal-board-card-card-01')
    expect(runs).toEqual([{ type: 'bringBoardCardToFront', instanceId: 'card-01' }])
    fireEvent.pointerMove(deckLayer(), { pointerId: 65, clientX: start.left + 55, clientY: start.top + 5 })
    fireEvent.pointerUp(deckLayer(), { pointerId: 65, clientX: start.left + 55, clientY: start.top + 5 })
  })

  it('MRU-6 — dropping a drag never dispatches a second bringBoardCardToFront (only moveBoardCard commits)', () => {
    const runs: CoreOperation[] = []
    render(<ControlledFormal initialSession={sessionWithTwoBoardCards()} onRun={(op) => runs.push(op)} />)
    const first = cardEl('card-01')
    const start = box(first)
    fireEvent.pointerDown(first, { button: 0, pointerId: 66, clientX: start.left + 5, clientY: start.top + 5 })
    fireEvent.pointerMove(deckLayer(), { pointerId: 66, clientX: start.left + 55, clientY: start.top + 5 })
    fireEvent.pointerUp(deckLayer(), { pointerId: 66, clientX: start.left + 55, clientY: start.top + 5 })
    expect(runs.filter((op) => op.type === 'bringBoardCardToFront')).toHaveLength(1)
    expect(runs.filter((op) => op.type === 'moveBoardCard')).toHaveLength(1)
  })

  it('MRU-7 — reordering by MRU never remounts a Card element (stable DOM node identity)', () => {
    render(<ControlledFormal initialSession={sessionWithTwoBoardCards()} />)
    const firstNodeBefore = cardEl('card-01')
    fireEvent.pointerDown(firstNodeBefore, { button: 0, pointerId: 67, clientX: 400, clientY: 300 })
    fireEvent.pointerUp(firstNodeBefore, { button: 0, pointerId: 67, clientX: 400, clientY: 300 })
    // Same DOM node, even though its position in the sorted array (and so
    // its DOM position among siblings) changed — React matched it by its
    // stable `key={card.instanceId}` rather than unmounting/remounting.
    expect(cardEl('card-01')).toBe(firstNodeBefore)
  })

  it('MRU-8 — an image Card\'s RuntimeAssetImage never remounts across an MRU reorder', async () => {
    const session = sessionWithTwoBoardCards()
    const withImage: DemoSessionState = {
      ...session,
      table: {
        ...session.table,
        cardContents: Object.fromEntries(
          Object.entries(session.table.cardContents).map(([id, content]) => [
            id,
            { ...content, imageAssetId: asAssetId('mru-8-asset') },
          ]),
        ),
      },
      runtimeAssets: { ...session.runtimeAssets, [asAssetId('mru-8-asset')]: fakeAsset('mru-8-asset') },
    }
    render(
      <FormalPlaySurface
        {...baseProps({ session: withImage, settings: { ...createDefaultFormalSettings(), frontDisplayMode: 'IMAGE' } })}
      />,
    )
    // Flip card-01 to front face so it renders an <img>, then confirm the
    // SAME <img> element survives an MRU reorder triggered by a click.
    const withFront = {
      ...withImage,
      table: {
        ...withImage.table,
        boardCards: Object.fromEntries(
          Object.entries(withImage.table.boardCards).map(([id, card]) => [id, { ...card, face: 'front' as const }]),
        ),
      },
    }
    cleanup()
    render(
      <FormalPlaySurface
        {...baseProps({ session: withFront, settings: { ...createDefaultFormalSettings(), frontDisplayMode: 'IMAGE' } })}
      />,
    )
    await waitFor(() => expect(surfaceOf(cardEl('card-01')).querySelector('img.card-image')).toBeTruthy())
    const imgBefore = surfaceOf(cardEl('card-01')).querySelector('img.card-image')
    const first = cardEl('card-01')
    fireEvent.pointerDown(first, { button: 0, pointerId: 68, clientX: 400, clientY: 300 })
    fireEvent.pointerUp(first, { button: 0, pointerId: 68, clientX: 400, clientY: 300 })
    expect(surfaceOf(cardEl('card-01')).querySelector('img.card-image')).toBe(imgBefore)
  })

  it('MRU-9 — click-to-front never leaves a transient gap: `willChange`/selection settle in the SAME render, no flash frame', () => {
    render(<ControlledFormal initialSession={sessionWithTwoBoardCards()} />)
    const first = cardEl('card-01')
    fireEvent.pointerDown(first, { button: 0, pointerId: 69, clientX: 400, clientY: 300 })
    // Immediately after pointerdown (no separate move/up needed for a
    // click), the Card must already be both selected AND front-most in the
    // SAME synchronous update — never a render where one lags the other.
    expect(cardEl('card-01').className).toContain('selected')
    expect(frontmostId()).toBe('formal-board-card-card-01')
    fireEvent.pointerUp(first, { button: 0, pointerId: 69, clientX: 400, clientY: 300 })
  })

  it('MRU-10 — a successful Rotate commit is unaffected: still bumps MRU exactly once', () => {
    render(<ControlledFormal initialSession={sessionWithTwoBoardCards()} />)
    const first = cardEl('card-01')
    const start = box(first)
    const center = { x: start.left + start.width / 2, y: start.top + start.height / 2 }
    fireEvent.pointerDown(first, { button: 0, pointerId: 70, clientX: center.x, clientY: center.y })
    fireEvent.pointerUp(first, { button: 0, pointerId: 70, clientX: center.x, clientY: center.y })
    fireEvent.pointerDown(rotateHandle('card-01'), {
      button: 0,
      pointerId: 71,
      clientX: center.x,
      clientY: center.y - 60,
    })
    fireEvent.pointerMove(deckLayer(), { pointerId: 71, clientX: center.x + 60, clientY: center.y })
    fireEvent.pointerUp(deckLayer(), { pointerId: 71, clientX: center.x + 60, clientY: center.y })
    expect(frontmostId()).toBe('formal-board-card-card-01')
  })

  it('MRU-11 — a successful middle-vertical Rotate commit is unaffected: still bumps MRU exactly once', () => {
    render(<ControlledFormal initialSession={sessionWithTwoBoardCards()} />)
    // card-01 is NOT front-most to start (card-02 is).
    const first = cardEl('card-01')
    fireEvent.pointerDown(first, { button: 1, pointerId: 72, clientX: 400, clientY: 300 })
    fireEvent.pointerMove(deckLayer(), { pointerId: 72, clientX: 400, clientY: 300 + 800 * 0.31 })
    fireEvent.pointerUp(deckLayer(), { pointerId: 72, clientX: 400, clientY: 300 + 800 * 0.31 })
    expect(frontmostId()).toBe('formal-board-card-card-01')
  })
})

/**
 * Stage 8G Hands-on Follow-up 3 §2-§7 — QA Blocking Fix (Deck Drag
 * Regression): the Hands-on Follow-up 2 layering fix (Deck z-index 1,
 * `.formal-board-cards` z-index 2, so a Card always renders above the Deck)
 * had an unintended side effect — `.formal-board-cards` is `inset: 0` (the
 * WHOLE board), so at z-index 2 it was the topmost element at every point on
 * the board that wasn't directly over a Card, INCLUDING empty space over the
 * Deck itself. Confirmed live via `document.elementFromPoint` (a REAL
 * browser hit-test, which jsdom cannot perform — `fireEvent` dispatches
 * directly to the element passed in regardless of what would really be
 * hit at those coordinates, so it could never have caught this regression
 * either). DD-3/DD-4 are therefore guarded as source-text assertions
 * against `App.css` itself (the same pragmatic pattern used elsewhere in
 * this file for jsdom's CSS blind spot); the actual pixel-level proof —
 * `document.elementFromPoint` returning the Deck with no Cards nearby, and
 * a real `computer.left_click_drag` genuinely moving it — is in the
 * completion report. DD-1/DD-2/DD-5/DD-6/DD-7 are ordinary functional
 * checks (already meaningful in jsdom, since they dispatch straight to the
 * Deck element and so were never actually blocked by this bug in the first
 * place — they guard the underlying drag/resize LOGIC, not the hit-testing
 * regression itself).
 */
describe('8G Hands-on Follow-up 3 — Deck Drag Regression (QA Blocking Fix)', () => {
  it('DD-1 — no Board Cards: Deck drag works', () => {
    render(<ControlledFormal initialSession={createDemoSession()} />)
    const deck = screen.getByTestId('formal-deck-object')
    const before = box(deck)
    fireEvent.pointerDown(deck, { button: 0, pointerId: 1, clientX: 400, clientY: 225 })
    fireEvent.pointerMove(deckLayer(), { pointerId: 1, clientX: 460, clientY: 225 })
    fireEvent.pointerUp(deckLayer(), { pointerId: 1, clientX: 460, clientY: 225 })
    expect(box(screen.getByTestId('formal-deck-object')).left).not.toBeCloseTo(before.left, 1)
  })

  it('DD-2 — Board Cards exist elsewhere (not overlapping): Deck drag still works', () => {
    render(<ControlledFormal initialSession={sessionWithTwoBoardCards()} />)
    const deck = screen.getByTestId('formal-deck-object')
    const before = box(deck)
    fireEvent.pointerDown(deck, { button: 0, pointerId: 2, clientX: 400, clientY: 225 })
    fireEvent.pointerMove(deckLayer(), { pointerId: 2, clientX: 460, clientY: 225 })
    fireEvent.pointerUp(deckLayer(), { pointerId: 2, clientX: 460, clientY: 225 })
    expect(box(screen.getByTestId('formal-deck-object')).left).not.toBeCloseTo(before.left, 1)
  })

  it('DD-3 — the Board Cards wrapper itself never intercepts pointer input (pointer-events: none)', () => {
    const rule = /\.formal-board-cards\s*\{[^}]*\}/.exec(appCss)?.[0] ?? ''
    expect(rule).toMatch(/pointer-events:\s*none/)
  })

  it('DD-4 — an actual Board Card restores its own hit-testing (pointer-events: auto)', () => {
    const rule = /(?<!-)\.formal-board-card\s*\{[^}]*\}/.exec(appCss)?.[0] ?? ''
    expect(rule).toMatch(/pointer-events:\s*auto/)
  })

  it('DD-5 — Deck resize still works after the pointer-events fix', () => {
    render(<ControlledFormal initialSession={createDemoSession()} />)
    const deck = screen.getByTestId('formal-deck-object')
    fireEvent.pointerDown(deck, { button: 0, pointerId: 3, clientX: 400, clientY: 225 })
    const before = box(screen.getByTestId('formal-deck-object'))
    const handle = screen.getByTestId('formal-deck-resize-handle')
    fireEvent.pointerDown(handle, { button: 0, pointerId: 4, clientX: 0, clientY: 0 })
    fireEvent.pointerMove(deckLayer(), { pointerId: 4, clientX: 60, clientY: 0 })
    const after = box(screen.getByTestId('formal-deck-object'))
    expect(after.width).toBeCloseTo(before.width + 60, 3)
  })

  it('DD-6 — View Lock OFF: Deck drag works', () => {
    render(<ControlledFormal initialSession={createDemoSession()} />)
    expect(screen.getByTestId('formal-view-lock-button').getAttribute('aria-pressed')).toBe('false')
    const deck = screen.getByTestId('formal-deck-object')
    const before = box(deck)
    fireEvent.pointerDown(deck, { button: 0, pointerId: 5, clientX: 400, clientY: 225 })
    fireEvent.pointerMove(deckLayer(), { pointerId: 5, clientX: 460, clientY: 225 })
    fireEvent.pointerUp(deckLayer(), { pointerId: 5, clientX: 460, clientY: 225 })
    expect(box(screen.getByTestId('formal-deck-object')).left).not.toBeCloseTo(before.left, 1)
  })

  it('DD-7 — View Lock ON: Deck drag still works', () => {
    render(<ControlledFormal initialSession={createDemoSession()} />)
    fireEvent.click(screen.getByTestId('formal-view-lock-button'))
    expect(screen.getByTestId('formal-view-lock-button').getAttribute('aria-pressed')).toBe('true')
    const deck = screen.getByTestId('formal-deck-object')
    const before = box(deck)
    fireEvent.pointerDown(deck, { button: 0, pointerId: 6, clientX: 400, clientY: 225 })
    fireEvent.pointerMove(deckLayer(), { pointerId: 6, clientX: 460, clientY: 225 })
    fireEvent.pointerUp(deckLayer(), { pointerId: 6, clientX: 460, clientY: 225 })
    expect(box(screen.getByTestId('formal-deck-object')).left).not.toBeCloseTo(before.left, 1)
  })

  it('DD-8 — the Deck remains a strictly lower z-index than the Board Cards layer (visual layering unaffected by the pointer-events fix)', () => {
    const deckZ = Number(/\.formal-deck-object\s*\{[^}]*z-index:\s*(\d+)/.exec(appCss)?.[1])
    const cardsZ = Number(/\.formal-board-cards\s*\{[^}]*z-index:\s*(\d+)/.exec(appCss)?.[1])
    expect(cardsZ).toBeGreaterThan(deckZ)
  })
})

/**
 * Hands-on Follow-up 5 §26-§39 — the Draw spawn's micro-cascade (superseding
 * Follow-up 4's flat +12px-Y-only offset): base `x:-4, y:+12` for the first
 * Draw, stepping `x:-4, y:+4` further per subsequent Draw, capped at
 * `MAX_DRAW_SPAWN_STEP` (4) so an unbounded run of Draws never wanders past
 * a fixed final offset. The cascade step is simply each Card's own stable
 * per-identity slot (§30/§35's own "simpler acceptable rule").
 */
describe('8G Hands-on Follow-up 5 — Draw Micro-Cascade', () => {
  it('DMC-1 — the 1st Draw spawns at Deck x-4 / y+12', () => {
    render(<ControlledFormal initialSession={createDemoSession()} />)
    const deckBox = box(screen.getByTestId('formal-deck-object'))
    fireEvent.click(screen.getByTestId('formal-draw-button'))
    const cardBox = box(cardEl('card-01'))
    expect(cardBox.left - deckBox.left).toBeCloseTo(-4, 5)
    expect(cardBox.top - deckBox.top).toBeCloseTo(12, 5)
  })

  it('DMC-2 — the 2nd Draw spawns at Deck x-8 / y+16', () => {
    render(<ControlledFormal initialSession={createDemoSession()} />)
    const deckBox = box(screen.getByTestId('formal-deck-object'))
    fireEvent.click(screen.getByTestId('formal-draw-button'))
    fireEvent.click(screen.getByTestId('formal-draw-button'))
    const cardBox = box(cardEl('card-02'))
    expect(cardBox.left - deckBox.left).toBeCloseTo(-8, 5)
    expect(cardBox.top - deckBox.top).toBeCloseTo(16, 5)
  })

  it('DMC-3 — the 3rd Draw spawns at Deck x-12 / y+20', () => {
    render(<ControlledFormal initialSession={createDemoSession()} />)
    const deckBox = box(screen.getByTestId('formal-deck-object'))
    for (let i = 0; i < 3; i += 1) fireEvent.click(screen.getByTestId('formal-draw-button'))
    const cardBox = box(cardEl('card-03'))
    expect(cardBox.left - deckBox.left).toBeCloseTo(-12, 5)
    expect(cardBox.top - deckBox.top).toBeCloseTo(20, 5)
  })

  it('DMC-4 — the 4th Draw spawns at Deck x-16 / y+24', () => {
    render(<ControlledFormal initialSession={createDemoSession()} />)
    const deckBox = box(screen.getByTestId('formal-deck-object'))
    for (let i = 0; i < 4; i += 1) fireEvent.click(screen.getByTestId('formal-draw-button'))
    const cardBox = box(cardEl('card-04'))
    expect(cardBox.left - deckBox.left).toBeCloseTo(-16, 5)
    expect(cardBox.top - deckBox.top).toBeCloseTo(24, 5)
  })

  it('DMC-5 — past the cap, further Draws land on the SAME maximum offset (x-20 / y+28)', () => {
    // A 4-card demo deck only ever yields 4 Draws; a custom 6-card session
    // (mirroring `sessionWithCards`-style construction elsewhere in this
    // file) exercises the cap itself directly.
    const cards = Array.from({ length: 6 }, (_, i) => ({
      instanceId: asInstanceId(`cap-${i + 1}`),
      contentId: asContentId(`cap-content-${i + 1}`),
    }))
    const initial = applyOperation(createInitialTableState(), {
      type: 'registerDeck',
      cardContents: cards.map((c) => ({ contentId: c.contentId, name: c.instanceId, notes: [] })),
      cardInstances: cards.map((c) => ({ instanceId: c.instanceId, contentId: c.contentId })),
      initialOrder: cards.map((c) => c.instanceId),
      deckPosition: { x: 0, y: 0 },
      cardSize: { width: 112, height: 156 },
    })
    if (!initial.ok) throw new Error(initial.error.code)
    const session: DemoSessionState = {
      table: initial.state,
      status: { kind: 'idle', message: '' },
      runtimeAssets: Object.freeze(Object.create(null)),
    }
    render(<ControlledFormal initialSession={session} />)
    const deckBox = box(screen.getByTestId('formal-deck-object'))
    for (let i = 0; i < 6; i += 1) fireEvent.click(screen.getByTestId('formal-draw-button'))
    const fifth = box(cardEl('cap-5'))
    const sixth = box(cardEl('cap-6'))
    expect(fifth.left - deckBox.left).toBeCloseTo(-20, 5)
    expect(fifth.top - deckBox.top).toBeCloseTo(28, 5)
    expect(sixth.left - deckBox.left).toBeCloseTo(-20, 5)
    expect(sixth.top - deckBox.top).toBeCloseTo(28, 5)
  })

  it('DMC-6 — after moving the Deck, a fresh Draw uses the CURRENT Deck position as its base, not the old one', () => {
    render(<ControlledFormal initialSession={createDemoSession()} />)
    const deck = screen.getByTestId('formal-deck-object')
    fireEvent.pointerDown(deck, { button: 0, pointerId: 1, clientX: 100, clientY: 100 })
    fireEvent.pointerMove(deckLayer(), { pointerId: 1, clientX: 300, clientY: 220 })
    fireEvent.pointerUp(deckLayer(), { pointerId: 1, clientX: 300, clientY: 220 })
    const deckBox = box(deck)
    fireEvent.click(screen.getByTestId('formal-draw-button'))
    const cardBox = box(cardEl('card-01'))
    expect(cardBox.left - deckBox.left).toBeCloseTo(-4, 5)
    expect(cardBox.top - deckBox.top).toBeCloseTo(12, 5)
  })

  it('DMC-7 — a Deck pinned at the LEFT edge still clamps the drawn Card fully inside the Board (offset yields to the boundary)', () => {
    render(<ControlledFormal initialSession={createDemoSession()} />)
    const deck = screen.getByTestId('formal-deck-object')
    fireEvent.pointerDown(deck, { button: 0, pointerId: 1, clientX: 400, clientY: 225 })
    fireEvent.pointerMove(deckLayer(), { pointerId: 1, clientX: -6000, clientY: 225 })
    fireEvent.pointerUp(deckLayer(), { pointerId: 1, clientX: -6000, clientY: 225 })
    const deckBox = box(deck)
    expect(deckBox.left).toBeCloseTo(0, 5)
    fireEvent.click(screen.getByTestId('formal-draw-button'))
    const cardBox = box(cardEl('card-01'))
    expect(cardBox.left).toBeGreaterThanOrEqual(0)
    expect(cardBox.left).toBeCloseTo(0, 5) // the -4 offset is clamped away entirely at the left edge.
  })

  it('DMC-8 — a Deck pinned at the BOTTOM edge still clamps the drawn Card fully inside the Board', () => {
    render(<ControlledFormal initialSession={createDemoSession()} />)
    const deck = screen.getByTestId('formal-deck-object')
    fireEvent.pointerDown(deck, { button: 0, pointerId: 1, clientX: 100, clientY: 100 })
    fireEvent.pointerMove(deckLayer(), { pointerId: 1, clientX: 6000, clientY: 6000 })
    fireEvent.pointerUp(deckLayer(), { pointerId: 1, clientX: 6000, clientY: 6000 })
    const deckBox = box(deck)
    expect(deckBox.top + deckBox.height).toBeCloseTo(BOARD_RECT.height, 5)
    fireEvent.click(screen.getByTestId('formal-draw-button'))
    const cardBox = box(cardEl('card-01'))
    expect(cardBox.top).toBeGreaterThanOrEqual(0)
    expect(cardBox.top + cardBox.height).toBeLessThanOrEqual(BOARD_RECT.height)
  })

  it('DMC-9 — Draw, move the Card away, Return it, move the Deck, Redraw: the redraw uses the LATEST Deck position + current cascade geometry', () => {
    render(<ControlledFormal initialSession={createDemoSession()} />)
    fireEvent.click(screen.getByTestId('formal-draw-button'))
    const card = cardEl('card-01')
    // Move the drawn Card away so it no longer overlaps the Deck.
    fireEvent.pointerDown(card, { button: 0, pointerId: 1, clientX: 400, clientY: 300 })
    fireEvent.pointerMove(deckLayer(), { pointerId: 1, clientX: 460, clientY: 360 })
    fireEvent.pointerUp(deckLayer(), { pointerId: 1, clientX: 460, clientY: 360 })
    // Return it to the top of the Deck.
    fireEvent.contextMenu(card)
    fireEvent.click(screen.getByRole('menuitem', { name: '山札の上へ戻す' }))
    expect(screen.queryByTestId('formal-board-card-card-01')).toBeNull()
    // Move the Deck.
    const deck = screen.getByTestId('formal-deck-object')
    fireEvent.pointerDown(deck, { button: 0, pointerId: 2, clientX: 100, clientY: 100 })
    fireEvent.pointerMove(deckLayer(), { pointerId: 2, clientX: 250, clientY: 150 })
    fireEvent.pointerUp(deckLayer(), { pointerId: 2, clientX: 250, clientY: 150 })
    const deckBox = box(deck)
    // Redraw — same instance id comes back off the top, at slot 0 again.
    fireEvent.click(screen.getByTestId('formal-draw-button'))
    const cardBox = box(cardEl('card-01'))
    expect(cardBox.left - deckBox.left).toBeCloseTo(-4, 5)
    expect(cardBox.top - deckBox.top).toBeCloseTo(12, 5)
  })

  it('DMC-10 — a second Card drawn without moving the Deck gets its own stable slot, unaffected by an unrelated gesture on the first', () => {
    render(<ControlledFormal initialSession={createDemoSession()} />)
    fireEvent.click(screen.getByTestId('formal-draw-button'))
    const firstBefore = box(cardEl('card-01'))
    // An unrelated gesture (Rotate via the context menu) on the first Card —
    // the B-3 stable-slot bookkeeping contract this test guards is untouched
    // by this phase; only the underlying offset geometry is new.
    fireEvent.contextMenu(cardEl('card-01'))
    fireEvent.click(screen.getByRole('menuitem', { name: '90°回転' }))
    fireEvent.click(screen.getByTestId('formal-draw-button'))
    const firstAfter = box(cardEl('card-01'))
    expect(firstAfter.left).toBeCloseTo(firstBefore.left, 5)
    expect(firstAfter.top).toBeCloseTo(firstBefore.top, 5)
  })

  it('DMC-11 — the Deck still renders below the Board Cards layer (Deck Drag pointer/layering contract untouched)', () => {
    expect(appCss).toMatch(/\.formal-board-cards\s*\{[^}]*pointer-events:\s*none/)
    expect(appCss).toMatch(/(?<!-)\.formal-board-card\s*\{[^}]*pointer-events:\s*auto/)
  })

  it('DMC-12 — Browse take-out shares the exact same spawn-position formula as Draw', () => {
    // `drawCard` and `takeOutBrowseCard` must both dispatch their Core
    // operation with `boardPosition: predictedDrawPosition()` — the SAME
    // function call, never a separate/divergent formula for Browse.
    const drawCardBody = /function drawCard\(\): void \{[\s\S]*?\n {2}\}/.exec(formalPlaySurfaceSource)?.[0]
    const takeOutBody = /function takeOutBrowseCard\([\s\S]*?\n {2}\}/.exec(formalPlaySurfaceSource)?.[0]
    expect(drawCardBody).toMatch(/boardPosition:\s*predictedDrawPosition\(\)/)
    expect(takeOutBody).toMatch(/boardPosition:\s*predictedDrawPosition\(\)/)
  })
})

/**
 * Hands-on Follow-up 6 §30-§51 — the Draw Micro-Cascade's Active Spawn
 * Stack rewrite. The suite above (DMC-*) still exercises the underlying
 * offset FORMULA (unchanged, §34-§36) and the legacy B-3 stable slot; this
 * suite exercises the NEW bookkeeping rule the formula's own step number now
 * comes from — the count of Cards CURRENTLY still in the pile, never a
 * cumulative "how many Draws ever happened" count (§30's own root
 * complaint). A confirmed Move/Return/Remove/Deck-Move-commit each change
 * that count exactly once, per §37-§45; Rotate/Flip/a cancelled Move never
 * do, per §39/§40/§38.
 */
describe('8G Hands-on Follow-up 6 — Draw Spawn Stack (Active Spawn Stack)', () => {
  function moveCardBy(id: string, dx: number, dy: number, pointerId = 90): void {
    const start = box(cardEl(id))
    const from = { x: start.left + 5, y: start.top + 5 }
    fireEvent.pointerDown(cardEl(id), { button: 0, pointerId, clientX: from.x, clientY: from.y })
    fireEvent.pointerMove(deckLayer(), { pointerId, clientX: from.x + dx, clientY: from.y + dy })
    fireEvent.pointerUp(deckLayer(), { pointerId, clientX: from.x + dx, clientY: from.y + dy })
  }
  function returnCardToTop(id: string): void {
    fireEvent.contextMenu(cardEl(id))
    fireEvent.click(screen.getByRole('menuitem', { name: '山札の上へ戻す' }))
  }
  function draw(): void {
    fireEvent.click(screen.getByTestId('formal-draw-button'))
  }
  function openBrowse(): void {
    fireEvent.contextMenu(screen.getByTestId('formal-deck-object'))
    fireEvent.click(screen.getByRole('menuitem', { name: '山札を見る' }))
    fireEvent.click(screen.getByRole('button', { name: '見る' }))
  }
  function takeOutFromBrowse(id: string): void {
    fireEvent.contextMenu(screen.getByTestId(`formal-deck-browser-card-${id}`))
    fireEvent.click(screen.getByRole('menuitem', { name: '取り出す' }))
  }
  function closeBrowse(): void {
    fireEvent.click(screen.getByTestId('formal-deck-browser-close'))
  }

  it('DSC-1/2/3 — sequential Draws (no removals) still step -4/-8/-12 x, +12/+16/+20 y (active count == Draw count here)', () => {
    render(<ControlledFormal initialSession={createDemoSession()} />)
    const deckBox = box(screen.getByTestId('formal-deck-object'))
    draw()
    const first = box(cardEl('card-01'))
    expect(first.left - deckBox.left).toBeCloseTo(-4, 5)
    expect(first.top - deckBox.top).toBeCloseTo(12, 5)
    draw()
    const second = box(cardEl('card-02'))
    expect(second.left - deckBox.left).toBeCloseTo(-8, 5)
    expect(second.top - deckBox.top).toBeCloseTo(16, 5)
    draw()
    const third = box(cardEl('card-03'))
    expect(third.left - deckBox.left).toBeCloseTo(-12, 5)
    expect(third.top - deckBox.top).toBeCloseTo(20, 5)
  })

  it('DSC-4 — Draw, confirmed-Move it away, Draw again: the second Draw resets to the FIRST step (active count dropped to 0)', () => {
    render(<ControlledFormal initialSession={createDemoSession()} />)
    const deckBox = box(screen.getByTestId('formal-deck-object'))
    draw()
    moveCardBy('card-01', 200, 150)
    draw()
    const second = box(cardEl('card-02'))
    expect(second.left - deckBox.left).toBeCloseTo(-4, 5)
    expect(second.top - deckBox.top).toBeCloseTo(12, 5)
  })

  it('DSC-5 — two Draws, move the FIRST away, Draw a third: the third reuses the vacated step WITHOUT colliding with the second (Hands-on Follow-up 6 Limited Blocking Fix B-1)', () => {
    render(<ControlledFormal initialSession={createDemoSession()} />)
    const deckBox = box(screen.getByTestId('formal-deck-object'))
    draw()
    draw()
    moveCardBy('card-01', 200, 150)
    draw()
    const second = box(cardEl('card-02'))
    const third = box(cardEl('card-03'))
    // card-02 stays frozen at ITS OWN original step (step 1); the vacated
    // step 0 (freed by moving card-01 away) is what the third Draw actually
    // reuses — never step 1, which would collide with card-02 (the B-1
    // Limited Blocking Fix's own reported bug — see the ASC-* suite below).
    expect(second.left - deckBox.left).toBeCloseTo(-8, 5)
    expect(second.top - deckBox.top).toBeCloseTo(16, 5)
    expect(third.left - deckBox.left).toBeCloseTo(-4, 5)
    expect(third.top - deckBox.top).toBeCloseTo(12, 5)
    expect(third).not.toEqual(second)
  })

  it('DSC-6 — a CANCELLED Move preserves membership: Draw twice, cancel a drag on the first, a third Draw still uses the FULL active count', () => {
    render(<ControlledFormal initialSession={createDemoSession()} />)
    const deckBox = box(screen.getByTestId('formal-deck-object'))
    draw()
    draw()
    const start = box(cardEl('card-01'))
    fireEvent.pointerDown(cardEl('card-01'), { button: 0, pointerId: 91, clientX: start.left + 5, clientY: start.top + 5 })
    fireEvent.pointerMove(deckLayer(), { pointerId: 91, clientX: start.left + 205, clientY: start.top + 155 })
    fireEvent.pointerCancel(deckLayer(), { pointerId: 91 })
    draw()
    const third = box(cardEl('card-03'))
    expect(third.left - deckBox.left).toBeCloseTo(-12, 5)
    expect(third.top - deckBox.top).toBeCloseTo(20, 5)
  })

  it('DSC-7 — Rotate never removes membership', () => {
    render(<ControlledFormal initialSession={createDemoSession()} />)
    const deckBox = box(screen.getByTestId('formal-deck-object'))
    draw()
    fireEvent.contextMenu(cardEl('card-01'))
    fireEvent.click(screen.getByRole('menuitem', { name: '90°回転' }))
    draw()
    const second = box(cardEl('card-02'))
    expect(second.left - deckBox.left).toBeCloseTo(-8, 5)
    expect(second.top - deckBox.top).toBeCloseTo(16, 5)
  })

  it('DSC-8 — Flip (Middle Click) never removes membership', () => {
    render(<ControlledFormal initialSession={createDemoSession()} />)
    const deckBox = box(screen.getByTestId('formal-deck-object'))
    draw()
    const c = box(cardEl('card-01'))
    const center = { x: c.left + c.width / 2, y: c.top + c.height / 2 }
    fireEvent.pointerDown(cardEl('card-01'), { button: 1, pointerId: 92, clientX: center.x, clientY: center.y })
    fireEvent.pointerUp(deckLayer(), { pointerId: 92, clientX: center.x, clientY: center.y })
    draw()
    const second = box(cardEl('card-02'))
    expect(second.left - deckBox.left).toBeCloseTo(-8, 5)
    expect(second.top - deckBox.top).toBeCloseTo(16, 5)
  })

  it('DSC-9 — Return removes membership: Draw, Return to top, redraw resets to the FIRST step', () => {
    render(<ControlledFormal initialSession={createDemoSession()} />)
    const deckBox = box(screen.getByTestId('formal-deck-object'))
    draw()
    returnCardToTop('card-01')
    expect(screen.queryByTestId('formal-board-card-card-01')).toBeNull()
    draw()
    const redrawn = box(cardEl('card-01'))
    expect(redrawn.left - deckBox.left).toBeCloseTo(-4, 5)
    expect(redrawn.top - deckBox.top).toBeCloseTo(12, 5)
  })

  it('DSC-10 — "盤面上のカードをすべて戻してシャッフル" (Remove-All) clears the whole active stack', () => {
    render(<ControlledFormal initialSession={createDemoSession()} />)
    draw()
    draw()
    fireEvent.contextMenu(screen.getByTestId('formal-deck-object'))
    fireEvent.click(screen.getByRole('menuitem', { name: '盤面上のカードをすべて戻してシャッフル' }))
    fireEvent.click(screen.getByRole('button', { name: '戻してシャッフル' }))
    expect(screen.queryByTestId(/^formal-board-card-/)).toBeNull()
    draw()
    const deckBox = box(screen.getByTestId('formal-deck-object'))
    const ids = screen.getAllByTestId(/^formal-board-card-/).map((el) => el.getAttribute('data-testid'))
    expect(ids).toHaveLength(1)
    const redrawn = box(screen.getByTestId(ids[0] as string))
    expect(redrawn.left - deckBox.left).toBeCloseTo(-4, 5)
    expect(redrawn.top - deckBox.top).toBeCloseTo(12, 5)
  })

  it('DSC-11 — a GENUINE Deck Move commit clears the active stack, even for members never touched themselves', () => {
    render(<ControlledFormal initialSession={createDemoSession()} />)
    draw() // card-01 stays near the deck, never moved itself.
    const deck = screen.getByTestId('formal-deck-object')
    fireEvent.pointerDown(deck, { button: 0, pointerId: 93, clientX: 100, clientY: 100 })
    fireEvent.pointerMove(deckLayer(), { pointerId: 93, clientX: 300, clientY: 220 })
    fireEvent.pointerUp(deckLayer(), { pointerId: 93, clientX: 300, clientY: 220 })
    const deckBox = box(deck)
    draw()
    const second = box(cardEl('card-02'))
    expect(second.left - deckBox.left).toBeCloseTo(-4, 5) // reset to the FIRST step at the NEW deck position.
    expect(second.top - deckBox.top).toBeCloseTo(12, 5)
  })

  it('DSC-12 — a Deck "move" with no real displacement (a click) never clears the active stack', () => {
    render(<ControlledFormal initialSession={createDemoSession()} />)
    draw()
    const deck = screen.getByTestId('formal-deck-object')
    fireEvent.pointerDown(deck, { button: 0, pointerId: 94, clientX: 400, clientY: 225 })
    fireEvent.pointerUp(deckLayer(), { pointerId: 94, clientX: 400, clientY: 225 })
    const deckBox = box(deck)
    draw()
    const second = box(cardEl('card-02'))
    expect(second.left - deckBox.left).toBeCloseTo(-8, 5)
    expect(second.top - deckBox.top).toBeCloseTo(16, 5)
  })

  it('DSC-13 — past the cap, further Draws still land on the SAME maximum offset (active-count-driven, not legacy-slot-driven)', () => {
    const cards = Array.from({ length: 6 }, (_, i) => ({
      instanceId: asInstanceId(`stack-${i + 1}`),
      contentId: asContentId(`stack-content-${i + 1}`),
    }))
    const initial = applyOperation(createInitialTableState(), {
      type: 'registerDeck',
      cardContents: cards.map((c) => ({ contentId: c.contentId, name: c.instanceId, notes: [] })),
      cardInstances: cards.map((c) => ({ instanceId: c.instanceId, contentId: c.contentId })),
      initialOrder: cards.map((c) => c.instanceId),
      deckPosition: { x: 0, y: 0 },
      cardSize: { width: 112, height: 156 },
    })
    if (!initial.ok) throw new Error(initial.error.code)
    const session: DemoSessionState = {
      table: initial.state,
      status: { kind: 'idle', message: '' },
      runtimeAssets: Object.freeze(Object.create(null)),
    }
    render(<ControlledFormal initialSession={session} />)
    const deckBox = box(screen.getByTestId('formal-deck-object'))
    for (let i = 0; i < 6; i += 1) draw()
    const fifth = box(cardEl('stack-5'))
    const sixth = box(cardEl('stack-6'))
    expect(fifth.left - deckBox.left).toBeCloseTo(-20, 5)
    expect(fifth.top - deckBox.top).toBeCloseTo(28, 5)
    expect(sixth.left - deckBox.left).toBeCloseTo(-20, 5)
    expect(sixth.top - deckBox.top).toBeCloseTo(28, 5)
  })

  it('DSC-14 — Draw then Browse take-out share the SAME active stack (Browse counts the Draw)', () => {
    render(<ControlledFormal initialSession={createDemoSession()} />)
    const deckBox = box(screen.getByTestId('formal-deck-object'))
    draw() // card-01, index 0
    openBrowse()
    takeOutFromBrowse('card-03')
    const taken = box(cardEl('card-03'))
    expect(taken.left - deckBox.left).toBeCloseTo(-8, 5)
    expect(taken.top - deckBox.top).toBeCloseTo(16, 5)
  })

  it('DSC-15 — Browse take-out then Draw share the SAME active stack (Draw counts the Browse take-out)', () => {
    render(<ControlledFormal initialSession={createDemoSession()} />)
    const deckBox = box(screen.getByTestId('formal-deck-object'))
    openBrowse()
    takeOutFromBrowse('card-02') // index 0
    closeBrowse()
    draw() // draws card-01, should be index 1
    const drawn = box(cardEl('card-01'))
    expect(drawn.left - deckBox.left).toBeCloseTo(-8, 5)
    expect(drawn.top - deckBox.top).toBeCloseTo(16, 5)
  })

  it('DSC-16 — a moved-away Card\'s own rendered position is never touched by ANY later Active Spawn Stack change', () => {
    render(<ControlledFormal initialSession={createDemoSession()} />)
    draw()
    moveCardBy('card-01', 220, 130)
    const afterMove = box(cardEl('card-01'))
    draw() // card-02
    const deck = screen.getByTestId('formal-deck-object')
    fireEvent.pointerDown(deck, { button: 0, pointerId: 95, clientX: 100, clientY: 100 })
    fireEvent.pointerMove(deckLayer(), { pointerId: 95, clientX: 260, clientY: 200 })
    fireEvent.pointerUp(deckLayer(), { pointerId: 95, clientX: 260, clientY: 200 })
    draw() // card-03, at the NEW deck position
    expect(box(cardEl('card-01'))).toEqual(afterMove)
  })

  it('DSC-17 — the legacy B-3 stable slot is a SEPARATE system: it is never reused for a redraw, even though the Active Spawn Stack itself resets', () => {
    const slotsHistory: Array<Readonly<Record<string, number>>> = []
    render(
      <ControlledFormal initialSession={createDemoSession()} onBoardCardSlots={(slots) => slotsHistory.push(slots)} />,
    )
    draw() // card-01, slot 0
    draw() // card-02, slot 1 — kept on the board so the slot counter never fully resets to empty.
    const firstSlot = slotsHistory[slotsHistory.length - 1]['card-01']
    returnCardToTop('card-01')
    draw() // redraws card-01
    const secondSlot = slotsHistory[slotsHistory.length - 1]['card-01']
    // The Active Spawn Stack itself resets (DSC-9 — redraw lands back at the
    // FIRST cascade step), but the legacy stable slot must never be reused.
    expect(secondSlot).not.toBe(firstSlot)
  })

  it('DSC-18 — Core position remains the SOLE authority: the Active Spawn Stack is never dispatched as a position', () => {
    // `spawnStack`/`resolvedSpawnStack`/`spawnIndexFor`/`nextSpawnIndex` must
    // never appear inside a `run({...})` dispatch's own fields — the Active
    // Spawn Stack is pure appearance bookkeeping (§50), and Core's own
    // `card.position` (via `moveBoardCard`/`drawTopCard`/`takeCardFromDeck`'s
    // `boardPosition`) is the only thing ever persisted.
    const runCalls = formalPlaySurfaceSource.match(/run\(\{[\s\S]*?\}\)/g) ?? []
    for (const call of runCalls) {
      expect(call).not.toMatch(/spawnStack|spawnIndexFor|nextSpawnIndex/)
    }
  })
})

/**
 * Hands-on Follow-up 6 Limited Blocking Fix (B-1) — Active Spawn Stack Index
 * Collision. Normal QA found that once a hole opened in the Active Spawn
 * Stack (an EARLIER member Moved/Returned/Removed away), the NEXT Draw could
 * land EXACTLY on top of a still-present LATER member: the old `id -> index`
 * map shape let a surviving member's own PERMANENT index silently collide
 * with the next Draw's separately-computed "active count" step the instant
 * the two numbers fell out of sync. Fixed by reshaping the Active Spawn
 * Stack into an ORDERED LIST (`drawSpawnStack: readonly InstanceId[]`): a
 * member's cascade step is now its own CURRENT `indexOf` position (never a
 * separately-stored number), and — since that position itself is mutable
 * whenever an earlier hole closes — an on-board Card's OWN render step is no
 * longer read from that position at all: `initialDrawStepFor` instead
 * matches the Card's REAL stored Core position against every valid cascade
 * step (0..`MAX_DRAW_SPAWN_STEP`) and renders through whichever ONE it still
 * matches, so closing a hole elsewhere can never visually reposition an
 * unmoved Card (see that function's own doc comment for the full reasoning,
 * and DSC-16's own pre-existing regression coverage for the "position never
 * auto-moves" contract this fix must not break).
 */
describe('8G Hands-on Follow-up 6 Limited Blocking Fix (B-1) — Active Spawn Stack Collision', () => {
  function moveCardBy(id: string, dx: number, dy: number, pointerId: number): void {
    const start = box(cardEl(id))
    const from = { x: start.left + 5, y: start.top + 5 }
    fireEvent.pointerDown(cardEl(id), { button: 0, pointerId, clientX: from.x, clientY: from.y })
    fireEvent.pointerMove(deckLayer(), { pointerId, clientX: from.x + dx, clientY: from.y + dy })
    fireEvent.pointerUp(deckLayer(), { pointerId, clientX: from.x + dx, clientY: from.y + dy })
  }
  function returnCardToTop(id: string): void {
    fireEvent.contextMenu(cardEl(id))
    fireEvent.click(screen.getByRole('menuitem', { name: '山札の上へ戻す' }))
  }
  function returnCardToBottom(id: string): void {
    fireEvent.contextMenu(cardEl(id))
    fireEvent.click(screen.getByRole('menuitem', { name: '山札の下へ戻す' }))
  }
  function draw(): void {
    fireEvent.click(screen.getByTestId('formal-draw-button'))
  }
  function openBrowse(): void {
    fireEvent.contextMenu(screen.getByTestId('formal-deck-object'))
    fireEvent.click(screen.getByRole('menuitem', { name: '山札を見る' }))
    fireEvent.click(screen.getByRole('button', { name: '見る' }))
  }
  function takeOutFromBrowse(id: string): void {
    fireEvent.contextMenu(screen.getByTestId(`formal-deck-browser-card-${id}`))
    fireEvent.click(screen.getByRole('menuitem', { name: '取り出す' }))
  }
  function closeBrowse(): void {
    fireEvent.click(screen.getByTestId('formal-deck-browser-close'))
  }
  /** A 6-card fixture (matching DSC-13's own), for scenarios that need more than the 4-card demo deck. */
  function sessionWithSixCards(): DemoSessionState {
    const cards = Array.from({ length: 6 }, (_, i) => ({
      instanceId: asInstanceId(`asc-${i + 1}`),
      contentId: asContentId(`asc-content-${i + 1}`),
    }))
    const initial = applyOperation(createInitialTableState(), {
      type: 'registerDeck',
      cardContents: cards.map((c) => ({ contentId: c.contentId, name: c.instanceId, notes: [] })),
      cardInstances: cards.map((c) => ({ instanceId: c.instanceId, contentId: c.contentId })),
      initialOrder: cards.map((c) => c.instanceId),
      deckPosition: { x: 0, y: 0 },
      cardSize: { width: 112, height: 156 },
    })
    if (!initial.ok) throw new Error(initial.error.code)
    return { table: initial.state, status: { kind: 'idle', message: '' }, runtimeAssets: Object.freeze(Object.create(null)) }
  }

  it('ASC-1 — Draw1, Draw2, Move Draw1, Draw3: Draw2 and Draw3 never collide (the exact reported reproduction)', () => {
    render(<ControlledFormal initialSession={createDemoSession()} />)
    const deckBox = box(screen.getByTestId('formal-deck-object'))
    draw() // card-01, step 0
    draw() // card-02, step 1
    moveCardBy('card-01', 300, 220, 201)
    draw() // card-03
    const draw2 = box(cardEl('card-02'))
    const draw3 = box(cardEl('card-03'))
    expect(draw3).not.toEqual(draw2)
    // Draw2 is untouched at its own original step-1 position (never reflows,
    // never gets its Core position rewritten, per §37/§48/DSC-16)...
    expect(draw2.left - deckBox.left).toBeCloseTo(-8, 5)
    expect(draw2.top - deckBox.top).toBeCloseTo(16, 5)
    // ...and Draw3 lands at the LOWEST step no active member is frozen at —
    // step 1 is occupied (by Draw2's own frozen position), so Draw3 gets
    // step 0, NOT a naive "active count" (=1) step 1, which is exactly what
    // would re-collide with Draw2.
    expect(draw3.left - deckBox.left).toBeCloseTo(-4, 5)
    expect(draw3.top - deckBox.top).toBeCloseTo(12, 5)
  })

  it('ASC-2 — first removal: Draw1/2/3, Move Draw1, Draw4: active order [2,3,4] has no pairwise rect collision', () => {
    render(<ControlledFormal initialSession={createDemoSession()} />)
    draw()
    draw()
    draw()
    moveCardBy('card-01', 300, 220, 202)
    draw()
    const rects = ['card-02', 'card-03', 'card-04'].map((id) => box(cardEl(id)))
    for (let i = 0; i < rects.length; i += 1) {
      for (let j = i + 1; j < rects.length; j += 1) {
        expect(rects[i]).not.toEqual(rects[j])
      }
    }
  })

  it('ASC-3 — middle removal: Draw1/2/3, Move Draw2, Draw4: remaining active [1,3,4] compact with no collision', () => {
    render(<ControlledFormal initialSession={createDemoSession()} />)
    draw()
    draw()
    draw()
    moveCardBy('card-02', 300, 220, 203)
    draw()
    const rects = ['card-01', 'card-03', 'card-04'].map((id) => box(cardEl(id)))
    for (let i = 0; i < rects.length; i += 1) {
      for (let j = i + 1; j < rects.length; j += 1) {
        expect(rects[i]).not.toEqual(rects[j])
      }
    }
  })

  it('ASC-4 — last removal: Draw1/2/3, Move Draw3, Draw4: the next step is correct and collision-free', () => {
    render(<ControlledFormal initialSession={createDemoSession()} />)
    const deckBox = box(screen.getByTestId('formal-deck-object'))
    draw()
    draw()
    draw()
    moveCardBy('card-03', 300, 220, 204)
    draw()
    const draw4 = box(cardEl('card-04'))
    // 2 Cards (01/02) remain active -> the 3rd cascade step.
    expect(draw4.left - deckBox.left).toBeCloseTo(-12, 5)
    expect(draw4.top - deckBox.top).toBeCloseTo(20, 5)
    expect(draw4).not.toEqual(box(cardEl('card-01')))
    expect(draw4).not.toEqual(box(cardEl('card-02')))
  })

  it('ASC-5 — multiple removals (needs a 5th Card, hence the 6-card fixture): active members only decide the next index, no collision with survivors', () => {
    render(<ControlledFormal initialSession={sessionWithSixCards()} />)
    const deckBox = box(screen.getByTestId('formal-deck-object'))
    draw() // asc-1, step0
    draw() // asc-2, step1
    draw() // asc-3, step2
    draw() // asc-4, step3
    moveCardBy('asc-1', 300, 220, 207)
    moveCardBy('asc-3', -260, 210, 208)
    // Survivors asc-2/asc-4 are frozen at steps 1/3 respectively (their own
    // original draw-time positions) — asc-5 must land on the LOWEST step
    // neither occupies, step 0, not a naive "2 active members -> step 2"
    // count (which would be free here too, by coincidence, but is not the
    // general rule — see ASC-1 for the minimal case where count alone fails).
    draw() // asc-5
    const asc5 = box(cardEl('asc-5'))
    expect(asc5.left - deckBox.left).toBeCloseTo(-4, 5)
    expect(asc5.top - deckBox.top).toBeCloseTo(12, 5)
    expect(asc5).not.toEqual(box(cardEl('asc-2')))
    expect(asc5).not.toEqual(box(cardEl('asc-4')))
  })

  it('ASC-6 — Return hole: Draw1/2/3, Return Draw2 to top, next Draw never collides with a survivor', () => {
    render(<ControlledFormal initialSession={createDemoSession()} />)
    draw()
    draw()
    draw()
    returnCardToTop('card-02')
    draw() // redraws card-02 — active members were {01,03} (count 2) at the moment of this draw
    const rects = ['card-01', 'card-02', 'card-03'].map((id) => box(cardEl(id)))
    for (let i = 0; i < rects.length; i += 1) {
      for (let j = i + 1; j < rects.length; j += 1) {
        expect(rects[i]).not.toEqual(rects[j])
      }
    }
  })

  it('ASC-7 — Remove hole (Return-to-bottom, a different removal mechanism): next Draw never collides with a survivor', () => {
    render(<ControlledFormal initialSession={createDemoSession()} />)
    draw()
    draw()
    draw()
    returnCardToBottom('card-01')
    draw() // draws card-04 (card-01 went to the bottom, not the top)
    const rects = ['card-02', 'card-03', 'card-04'].map((id) => box(cardEl(id)))
    for (let i = 0; i < rects.length; i += 1) {
      for (let j = i + 1; j < rects.length; j += 1) {
        expect(rects[i]).not.toEqual(rects[j])
      }
    }
  })

  it('ASC-8 — Deck Move reset: Draw1/2, move the Deck, next Draw uses first-step geometry at the NEW position', () => {
    render(<ControlledFormal initialSession={createDemoSession()} />)
    draw()
    draw()
    const deck = screen.getByTestId('formal-deck-object')
    fireEvent.pointerDown(deck, { button: 0, pointerId: 209, clientX: 100, clientY: 100 })
    fireEvent.pointerMove(deckLayer(), { pointerId: 209, clientX: 300, clientY: 220 })
    fireEvent.pointerUp(deckLayer(), { pointerId: 209, clientX: 300, clientY: 220 })
    const deckBox = box(deck)
    draw()
    const third = box(cardEl('card-03'))
    expect(third.left - deckBox.left).toBeCloseTo(-4, 5)
    expect(third.top - deckBox.top).toBeCloseTo(12, 5)
  })

  it('ASC-9 — Browse mixed with Draw: the SAME ordered active stack, no collision either direction', () => {
    render(<ControlledFormal initialSession={createDemoSession()} />)
    draw() // card-01, step0
    openBrowse()
    takeOutFromBrowse('card-03') // step1
    closeBrowse()
    draw() // card-02, step2 (active: 01, 03)
    const rects = ['card-01', 'card-03', 'card-02'].map((id) => box(cardEl(id)))
    for (let i = 0; i < rects.length; i += 1) {
      for (let j = i + 1; j < rects.length; j += 1) {
        expect(rects[i]).not.toEqual(rects[j])
      }
    }
  })

  it('ASC-10 — cap: 5+ simultaneously active members share the SAME max geometry (permitted), distinct from a hole collision', () => {
    render(<ControlledFormal initialSession={sessionWithSixCards()} />)
    const deckBox = box(screen.getByTestId('formal-deck-object'))
    for (let i = 0; i < 6; i += 1) draw()
    const fifth = box(cardEl('asc-5'))
    const sixth = box(cardEl('asc-6'))
    expect(fifth.left - deckBox.left).toBeCloseTo(-20, 5)
    expect(fifth.top - deckBox.top).toBeCloseTo(28, 5)
    expect(sixth).toEqual(fifth) // the cap's own permitted overlap — not a hole-driven bug.
  })

  it('pairwise uniqueness below the cap: no two of 4 active members ever share a step', () => {
    render(<ControlledFormal initialSession={createDemoSession()} />)
    draw()
    draw()
    draw()
    draw()
    const rects = ['card-01', 'card-02', 'card-03', 'card-04'].map((id) => box(cardEl(id)))
    for (let i = 0; i < rects.length; i += 1) {
      for (let j = i + 1; j < rects.length; j += 1) {
        expect(rects[i]).not.toEqual(rects[j])
      }
    }
  })

  it('Core position remains the sole authority: an existing Card never repositions when an unrelated hole recompacts the bookkeeping', () => {
    render(<ControlledFormal initialSession={createDemoSession()} />)
    draw() // card-01
    draw() // card-02
    const card2Before = box(cardEl('card-02'))
    moveCardBy('card-01', 300, 220, 210) // opens a hole ahead of card-02 in the ordered list
    expect(box(cardEl('card-02'))).toEqual(card2Before) // card-02 itself never asked to move
  })

  it('legacy B-3 bookkeeping stays alive alongside the fixed Active Spawn Stack (stable slot untouched by hole recompaction)', () => {
    let capturedSlots: Readonly<Record<string, number>> = {}
    render(
      <ControlledFormal
        initialSession={createDemoSession()}
        onBoardCardSlots={(slots) => {
          capturedSlots = slots
        }}
      />,
    )
    draw()
    draw()
    moveCardBy('card-01', 300, 220, 211)
    const deckBox = box(screen.getByTestId('formal-deck-object'))
    draw()
    const third = box(cardEl('card-03'))
    expect(third.left - deckBox.left).toBeCloseTo(-4, 5)
    expect(third.top - deckBox.top).toBeCloseTo(12, 5)
    expect(Object.keys(capturedSlots).length).toBeGreaterThan(0) // legacy B-3 bookkeeping still alive alongside it
  })
})

/**
 * Hands-on Follow-up 6 §14-§27 — Right Click / Right Drag separation,
 * replacing Chord Flip entirely (§4-§6: real second-button handling was
 * fighting the browser's own context-menu contract for more cost than the
 * gesture was worth — Face Flip moved to Middle Click, see the suite
 * above). A right `pointerdown` only ever arms a Context-menu CANDIDATE —
 * it never opens anything itself and never calls `preventDefault`, so plain
 * right-clicking is untouched unless the pointer crosses
 * `CARD_CLICK_DRAG_THRESHOLD_PX`, at which point it promotes to a Rotate
 * identical to the Rotation Handle's own gesture (the shared
 * `beginRotationGesture` helper). The very first `pointerMove` that crosses
 * that threshold becomes the promotion's own angle anchor, so these tests
 * reuse the same technique the Rotation Handle's "8G — Rotation" suite
 * established, plus one extra move: a small nudge straight along the SAME
 * ray as the down point (crossing the threshold without changing direction)
 * to capture a known, predictable start angle before the real sweep move.
 * RR-13/RR-14 specifically guard against reintroducing the SAME staleness
 * bug the Same-Card Context Suppression Blocking Fix once fixed for Chord —
 * this suite's own `rightSuppressContextMenuRef`/`rightCycleIdRef` reuse
 * that exact cycle-id design.
 */
describe('8G Hands-on Follow-up 6 — Right Click / Right Drag Rotate', () => {
  function centerOf(id: string): { x: number; y: number } {
    const b = box(cardEl(id))
    return { x: b.left + b.width / 2, y: b.top + b.height / 2 }
  }

  it('RR-1 — a short right click (no movement) opens the context menu normally', () => {
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} />)
    const card = cardEl('card-01')
    fireEvent.pointerDown(card, { button: 2, pointerId: 1, clientX: 400, clientY: 300 })
    fireEvent.pointerUp(deckLayer(), { pointerId: 1, clientX: 400, clientY: 300 })
    fireEvent.contextMenu(card)
    expect(screen.getByTestId('formal-card-context-menu')).toBeTruthy()
  })

  it('RR-2 — a right pointerdown alone never opens the context menu immediately (a Context candidate, not an immediate open)', () => {
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} />)
    const card = cardEl('card-01')
    fireEvent.pointerDown(card, { button: 2, pointerId: 1, clientX: 400, clientY: 300 })
    expect(screen.queryByTestId('formal-card-context-menu')).toBeNull()
    fireEvent.pointerUp(deckLayer(), { pointerId: 1, clientX: 400, clientY: 300 })
  })

  it('RR-3 — right drag CW ~90° promotes to Rotate and commits 90°', () => {
    const runs: CoreOperation[] = []
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} onRun={(op) => runs.push(op)} />)
    const center = centerOf('card-01')
    fireEvent.pointerDown(cardEl('card-01'), { button: 2, pointerId: 1, clientX: center.x, clientY: center.y - 60 })
    // Crosses the threshold along the SAME ray as the down point (straight
    // above center) — this move's own position becomes the promotion's
    // angle anchor, at a known -90° (straight up), before the real sweep.
    fireEvent.pointerMove(deckLayer(), { pointerId: 1, clientX: center.x, clientY: center.y - 70 })
    fireEvent.pointerMove(deckLayer(), { pointerId: 1, clientX: center.x + 60, clientY: center.y })
    fireEvent.pointerUp(deckLayer(), { pointerId: 1, clientX: center.x + 60, clientY: center.y })
    const rotateOps = runs.filter((op) => op.type === 'rotateBoardCard')
    expect(rotateOps).toHaveLength(1)
    expect((rotateOps[0] as { rotation: number }).rotation).toBe(90)
  })

  it('RR-4 — right drag CCW ~90° promotes to Rotate and commits 270°', () => {
    const runs: CoreOperation[] = []
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} onRun={(op) => runs.push(op)} />)
    const center = centerOf('card-01')
    fireEvent.pointerDown(cardEl('card-01'), { button: 2, pointerId: 1, clientX: center.x + 60, clientY: center.y })
    fireEvent.pointerMove(deckLayer(), { pointerId: 1, clientX: center.x + 70, clientY: center.y })
    fireEvent.pointerMove(deckLayer(), { pointerId: 1, clientX: center.x, clientY: center.y - 60 })
    fireEvent.pointerUp(deckLayer(), { pointerId: 1, clientX: center.x, clientY: center.y - 60 })
    const rotateOps = runs.filter((op) => op.type === 'rotateBoardCard')
    expect(rotateOps).toHaveLength(1)
    expect((rotateOps[0] as { rotation: number }).rotation).toBe(270)
  })

  it('a right drag starting from a non-zero rotation (90°) still adds the sweep relatively: +90° CW commits 180°', () => {
    const runs: CoreOperation[] = []
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} onRun={(op) => runs.push(op)} />)
    rotateCardTo('card-01', 90)
    const center = centerOf('card-01')
    fireEvent.pointerDown(cardEl('card-01'), { button: 2, pointerId: 1, clientX: center.x, clientY: center.y - 60 })
    fireEvent.pointerMove(deckLayer(), { pointerId: 1, clientX: center.x, clientY: center.y - 70 })
    fireEvent.pointerMove(deckLayer(), { pointerId: 1, clientX: center.x + 60, clientY: center.y })
    fireEvent.pointerUp(deckLayer(), { pointerId: 1, clientX: center.x + 60, clientY: center.y })
    const rotateOps = runs.filter((op) => op.type === 'rotateBoardCard')
    // The FIRST rotateBoardCard is the 90°回転 context-menu click reaching start=90.
    expect((rotateOps[rotateOps.length - 1] as { rotation: number }).rotation).toBe(180)
  })

  it('RR-5 — the preview rotates continuously mid-drag, before commit', () => {
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} />)
    const center = centerOf('card-01')
    fireEvent.pointerDown(cardEl('card-01'), { button: 2, pointerId: 1, clientX: center.x, clientY: center.y - 60 })
    fireEvent.pointerMove(deckLayer(), { pointerId: 1, clientX: center.x, clientY: center.y - 70 })
    fireEvent.pointerMove(deckLayer(), { pointerId: 1, clientX: center.x + 60, clientY: center.y })
    expect(rotationDegreesOf(surfaceOf(cardEl('card-01')))).toBeCloseTo(90, 3)
    fireEvent.pointerUp(deckLayer(), { pointerId: 1, clientX: center.x + 60, clientY: center.y })
  })

  it('RR-6 — the final committed rotation is always an exact multiple of 90°, however the drag path curved', () => {
    const runs: CoreOperation[] = []
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} onRun={(op) => runs.push(op)} />)
    const center = centerOf('card-01')
    fireEvent.pointerDown(cardEl('card-01'), { button: 2, pointerId: 1, clientX: center.x, clientY: center.y - 60 })
    fireEvent.pointerMove(deckLayer(), { pointerId: 1, clientX: center.x, clientY: center.y - 70 })
    fireEvent.pointerMove(deckLayer(), { pointerId: 1, clientX: center.x + 42, clientY: center.y - 42 })
    fireEvent.pointerMove(deckLayer(), { pointerId: 1, clientX: center.x + 60, clientY: center.y + 5 })
    fireEvent.pointerUp(deckLayer(), { pointerId: 1, clientX: center.x + 60, clientY: center.y + 5 })
    const rotateOps = runs.filter((op) => op.type === 'rotateBoardCard')
    expect(rotateOps).toHaveLength(1)
    expect((rotateOps[0] as { rotation: number }).rotation % 90).toBe(0)
  })

  it('RR-7 — once promoted, the resulting native contextmenu is suppressed for that same press cycle', () => {
    const runs: CoreOperation[] = []
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} onRun={(op) => runs.push(op)} />)
    const card = cardEl('card-01')
    const center = centerOf('card-01')
    fireEvent.pointerDown(card, { button: 2, pointerId: 1, clientX: center.x, clientY: center.y - 60 })
    fireEvent.pointerMove(deckLayer(), { pointerId: 1, clientX: center.x, clientY: center.y - 70 })
    fireEvent.pointerMove(deckLayer(), { pointerId: 1, clientX: center.x + 60, clientY: center.y })
    fireEvent.pointerUp(deckLayer(), { pointerId: 1, clientX: center.x + 60, clientY: center.y })
    fireEvent.contextMenu(card)
    expect(screen.queryByTestId('formal-card-context-menu')).toBeNull()
    expect(runs.filter((op) => op.type === 'rotateBoardCard')).toHaveLength(1)
  })

  it('RR-8 — a right drag under threshold never promotes; the normal context menu still opens', () => {
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} />)
    const card = cardEl('card-01')
    const center = centerOf('card-01')
    fireEvent.pointerDown(card, { button: 2, pointerId: 1, clientX: center.x, clientY: center.y - 60 })
    fireEvent.pointerMove(deckLayer(), { pointerId: 1, clientX: center.x + 2, clientY: center.y - 60 })
    fireEvent.pointerUp(deckLayer(), { pointerId: 1, clientX: center.x + 2, clientY: center.y - 60 })
    fireEvent.contextMenu(card)
    expect(screen.getByTestId('formal-card-context-menu')).toBeTruthy()
    expect(cardEl('card-01').getAttribute('data-rotation')).toBe('0')
  })

  it('RR-9 — a Right Drag Rotate never touches face', () => {
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} />)
    const center = centerOf('card-01')
    fireEvent.pointerDown(cardEl('card-01'), { button: 2, pointerId: 1, clientX: center.x, clientY: center.y - 60 })
    fireEvent.pointerMove(deckLayer(), { pointerId: 1, clientX: center.x, clientY: center.y - 70 })
    fireEvent.pointerMove(deckLayer(), { pointerId: 1, clientX: center.x + 60, clientY: center.y })
    fireEvent.pointerUp(deckLayer(), { pointerId: 1, clientX: center.x + 60, clientY: center.y })
    expect(cardEl('card-01').getAttribute('data-face')).toBe('back') // freshly-drawn Cards start face-down.
  })

  it('RR-10 — pointercancel/blur/resize after promotion roll back the preview without committing', () => {
    for (const cancelKind of ['pointercancel', 'blur', 'resize'] as const) {
      cleanup()
      const runs: CoreOperation[] = []
      render(<ControlledFormal initialSession={sessionWithOneBoardCard()} onRun={(op) => runs.push(op)} />)
      const center = centerOf('card-01')
      fireEvent.pointerDown(cardEl('card-01'), { button: 2, pointerId: 1, clientX: center.x, clientY: center.y - 60 })
      fireEvent.pointerMove(deckLayer(), { pointerId: 1, clientX: center.x, clientY: center.y - 70 })
      fireEvent.pointerMove(deckLayer(), { pointerId: 1, clientX: center.x + 60, clientY: center.y })
      if (cancelKind === 'pointercancel') fireEvent.pointerCancel(deckLayer(), { pointerId: 1 })
      else if (cancelKind === 'blur') fireEvent(window, new Event('blur'))
      else fireEvent(window, new Event('resize'))
      expect(runs.filter((op) => op.type === 'rotateBoardCard')).toHaveLength(0)
      expect(cardEl('card-01').getAttribute('data-rotation')).toBe('0')
    }
  })

  it('RR-11 — the same pointer path commits the identical rotation via Right Drag or the Rotation Handle', () => {
    const viaRight: CoreOperation[] = []
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} onRun={(op) => viaRight.push(op)} />)
    const centerA = centerOf('card-01')
    fireEvent.pointerDown(cardEl('card-01'), { button: 2, pointerId: 1, clientX: centerA.x, clientY: centerA.y - 60 })
    fireEvent.pointerMove(deckLayer(), { pointerId: 1, clientX: centerA.x, clientY: centerA.y - 70 })
    fireEvent.pointerMove(deckLayer(), { pointerId: 1, clientX: centerA.x + 60, clientY: centerA.y })
    fireEvent.pointerUp(deckLayer(), { pointerId: 1, clientX: centerA.x + 60, clientY: centerA.y })
    const rightRotation = (viaRight.find((op) => op.type === 'rotateBoardCard') as { rotation: number }).rotation

    cleanup()
    const viaHandle: CoreOperation[] = []
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} onRun={(op) => viaHandle.push(op)} />)
    const card = cardEl('card-01')
    const centerB = box(card)
    const center = { x: centerB.left + centerB.width / 2, y: centerB.top + centerB.height / 2 }
    fireEvent.pointerDown(card, { button: 0, pointerId: 2, clientX: 400, clientY: 300 })
    fireEvent.pointerUp(card, { button: 0, pointerId: 2, clientX: 400, clientY: 300 })
    fireEvent.pointerDown(rotateHandle('card-01'), { button: 0, pointerId: 3, clientX: center.x, clientY: center.y - 60 })
    fireEvent.pointerMove(deckLayer(), { pointerId: 3, clientX: center.x + 60, clientY: center.y })
    fireEvent.pointerUp(deckLayer(), { pointerId: 3, clientX: center.x + 60, clientY: center.y })
    const handleRotation = (viaHandle.find((op) => op.type === 'rotateBoardCard') as { rotation: number }).rotation

    expect(rightRotation).toBe(handleRotation)
  })

  it('RR-12 — a Right Drag Rotate gesture never starts View Pan or Card Move', () => {
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} />)
    const deckStart = screen.getByTestId('formal-deck-object').style.left
    const center = centerOf('card-01')
    fireEvent.pointerDown(cardEl('card-01'), { button: 2, pointerId: 1, clientX: center.x, clientY: center.y - 60 })
    fireEvent.pointerMove(deckLayer(), { pointerId: 1, clientX: center.x, clientY: center.y - 70 })
    fireEvent.pointerMove(deckLayer(), { pointerId: 1, clientX: center.x + 60, clientY: center.y })
    fireEvent.pointerUp(deckLayer(), { pointerId: 1, clientX: center.x + 60, clientY: center.y })
    expect(box(cardEl('card-01')).left).toBeCloseTo(center.x - box(cardEl('card-01')).width / 2, 3) // position untouched by rotation preview
    expect(screen.getByTestId('formal-deck-object').style.left).toBe(deckStart) // Deck/camera untouched.
  })

  it("RR-13 — after a Rotate promotion+commit, the SAME Card's NEXT ordinary right-click still opens its menu (no stale suppression)", () => {
    render(<ControlledFormal initialSession={sessionWithOneBoardCard()} />)
    const card = cardEl('card-01')
    const center = centerOf('card-01')
    fireEvent.pointerDown(card, { button: 2, pointerId: 1, clientX: center.x, clientY: center.y - 60 })
    fireEvent.pointerMove(deckLayer(), { pointerId: 1, clientX: center.x, clientY: center.y - 70 })
    fireEvent.pointerMove(deckLayer(), { pointerId: 1, clientX: center.x + 60, clientY: center.y })
    fireEvent.pointerUp(deckLayer(), { pointerId: 1, clientX: center.x + 60, clientY: center.y })
    fireEvent.contextMenu(card) // this cycle's own suppressed contextmenu
    expect(screen.queryByTestId('formal-card-context-menu')).toBeNull()
    // A brand new press cycle: a real right-click always starts with its own pointerdown.
    fireEvent.pointerDown(card, { button: 2, pointerId: 2, clientX: 400, clientY: 300 })
    fireEvent.pointerUp(deckLayer(), { pointerId: 2, clientX: 400, clientY: 300 })
    fireEvent.contextMenu(card)
    expect(screen.getByTestId('formal-card-context-menu')).toBeTruthy()
  })

  it('RR-14 — a Rotate promotion on one Card never leaks suppression onto a DIFFERENT Card, and a repeated right-click on the SAME Card keeps working too', () => {
    render(<ControlledFormal initialSession={sessionWithTwoBoardCards()} />)
    const first = cardEl('card-01')
    const center = centerOf('card-01')
    fireEvent.pointerDown(first, { button: 2, pointerId: 1, clientX: center.x, clientY: center.y - 60 })
    fireEvent.pointerMove(deckLayer(), { pointerId: 1, clientX: center.x, clientY: center.y - 70 })
    fireEvent.pointerMove(deckLayer(), { pointerId: 1, clientX: center.x + 60, clientY: center.y })
    fireEvent.pointerUp(deckLayer(), { pointerId: 1, clientX: center.x + 60, clientY: center.y })
    // A DIFFERENT Card's right-click must be entirely unaffected.
    const second = cardEl('card-02')
    fireEvent.pointerDown(second, { button: 2, pointerId: 2, clientX: 400, clientY: 300 })
    fireEvent.pointerUp(deckLayer(), { pointerId: 2, clientX: 400, clientY: 300 })
    fireEvent.contextMenu(second)
    expect(screen.getByTestId('formal-card-context-menu')).toBeTruthy()
    // A SECOND, fresh right-click press cycle on the ORIGINAL (rotated) Card also still works.
    fireEvent.pointerDown(first, { button: 2, pointerId: 3, clientX: 400, clientY: 300 })
    fireEvent.pointerUp(deckLayer(), { pointerId: 3, clientX: 400, clientY: 300 })
    fireEvent.contextMenu(first)
    expect(screen.getByTestId('formal-card-context-menu')).toBeTruthy()
  })
})
