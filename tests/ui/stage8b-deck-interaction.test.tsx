/** @vitest-environment jsdom */
/// <reference types="node" />

import { useState } from 'react'
import { Blob as NodeBlob } from 'node:buffer'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import App from '../../src/App'
import { FormalPlaySurface, type FormalPlaySurfaceProps } from '../../src/ui/FormalPlaySurface'
import { createDemoSession, type DemoSessionState } from '../../src/ui/demoSession'
import { applyOperation, asInstanceId } from '../../src/core'
import {
  CARD_RATIO_HEIGHT,
  CARD_RATIO_WIDTH,
  DEFAULT_CARD_WIDTH_RATIO,
  MIN_RESIZE_CARD_WIDTH_PX,
  createDefaultFormalDeckView,
  deriveCardPixelSize,
  maxCardWidthForBoard,
  type FormalDeckView,
} from '../../src/ui/formalDeckView'
import { createDefaultFormalSettings } from '../../src/ui/formalSettings'
import { createDefaultFormalView } from '../../src/ui/formalView'
import { applyCreatorOperation, createCreatorProject, type CreatorRuntime } from '../../src/creator'
import { buildPlayableDeck, type PlayableCardRuntime } from '../../src/creator-playable'
import { serializePlayableDeck } from '../../src/creator-cgnld'
import { createCreatorAssetStore } from '../../src/ui/creator/assetStore'
import { readCgnldImageDimensions, type CgnldImageDecoder } from '../../src/import'
import { prepareMainImport } from '../../src/ui/mainImportCgnld'

/**
 * Stage 8B — Deck selection / move / resize on the Formal surface, and the
 * shared card-size contract with existing board cards. `FormalPlaySurface` is
 * tested directly (a controlled component: `deckView` + `onDeckViewChange`)
 * for the interaction math, wrapped in a small stateful harness so a drag/
 * resize sequence actually re-renders like it would under `App`. The board's
 * pixel size is mocked to a fixed 800x450 rect since jsdom never computes
 * real layout — see `formalDeckView.test.ts` for the underlying pure math.
 *
 * Hands-on fix: the resize handle moved from bottom-right to TOP-RIGHT (with
 * the bottom-left corner as the anchor), and card size became a
 * board-RELATIVE ratio (`cardWidthRatio`) that scales with every board
 * resize, replacing the earlier "fixed logical pixel size, shrink only when
 * it stops fitting" model.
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

beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(BOARD_RECT)
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

function resizeBoardTo(width: number, height: number): void {
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
    ...BOARD_RECT,
    width,
    height,
    right: width,
    bottom: height,
  })
  fireEvent(window, new Event('resize'))
}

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
 * A stateful harness so pointer-driven `onDeckViewChange` calls actually
 * re-render. `onViewChange` (optional) mirrors every update to a place tests
 * can inspect the `FormalDeckView` directly (e.g. `cardWidthRatio`).
 */
function ControlledFormal(props: {
  readonly session?: DemoSessionState
  readonly initialView?: FormalDeckView
  readonly onViewChange?: (view: FormalDeckView) => void
}) {
  const [view, setView] = useState<FormalDeckView>(props.initialView ?? createDefaultFormalDeckView())
  return (
    <FormalPlaySurface
      {...baseProps({
        ...(props.session ? { session: props.session } : {}),
        deckView: view,
        onDeckViewChange: (next) => {
          setView(next)
          props.onViewChange?.(next)
        },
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
function boxOf(el: HTMLElement): { left: number; top: number; width: number; height: number } {
  return {
    left: Number(el.style.left.replace('px', '')),
    top: Number(el.style.top.replace('px', '')),
    width: Number(el.style.width.replace('px', '')),
    height: Number(el.style.height.replace('px', '')),
  }
}

function sessionWithOneBoardCard(): DemoSessionState {
  const session = createDemoSession()
  const result = applyOperation(session.table, {
    type: 'drawTopCard',
    boardPosition: { x: 10, y: 10 },
  })
  if (!result.ok) throw new Error(result.error.code)
  return { ...session, table: result.state }
}

describe('8B — initial loaded state', () => {
  it('A — the Deck exists, at the default centered position and default shared size', () => {
    render(<FormalPlaySurface {...baseProps()} />)
    const box = boxOf(deckObject())
    // centered in an 800x450 board: left/top derive from center (0.5, 0.5) minus half the box.
    expect(box.left).toBeCloseTo(400 - box.width / 2, 3)
    expect(box.top).toBeCloseTo(225 - box.height / 2, 3)
    expect(box.width / box.height).toBeCloseTo(CARD_RATIO_WIDTH / CARD_RATIO_HEIGHT, 6)
    expect(screen.getByTestId('deck-count').textContent).toBe('4枚')
  })
})

describe('8B — selection', () => {
  it('B — clicking the Deck selects it; clicking the board background deselects it', () => {
    render(<ControlledFormal />)
    expect(deckObject().className).not.toContain('selected')

    fireEvent.pointerDown(deckObject(), { button: 0, pointerId: 1, clientX: 400, clientY: 225 })
    expect(deckObject().className).toContain('selected')

    fireEvent.pointerDown(deckLayer(), { button: 0, pointerId: 2, clientX: 10, clientY: 10 })
    expect(deckObject().className).not.toContain('selected')
  })

  it('C — the resize handle only renders while selected', () => {
    render(<ControlledFormal />)
    expect(screen.queryByTestId('formal-deck-resize-handle')).toBeNull()
    fireEvent.pointerDown(deckObject(), { button: 0, pointerId: 1, clientX: 400, clientY: 225 })
    expect(screen.getByTestId('formal-deck-resize-handle')).toBeTruthy()
  })
})

describe('8B — resize handle is positioned top-right (CSS contract)', () => {
  it('declares top + right, never bottom', () => {
    const css = readFileSync(resolve(process.cwd(), 'src/App.css'), 'utf8')
    const rule = (css.match(/\.formal-deck-resize-handle\s*\{([^}]*)\}/)?.[1] ?? '')
      .replace(/\s+/g, ' ')
      .trim()
    expect(rule).toMatch(/top:\s*-?[\d.]+/)
    expect(rule).toMatch(/right:\s*-?[\d.]+/)
    expect(rule).not.toMatch(/bottom\s*:/)
    expect(rule).not.toMatch(/\bleft\s*:/)
  })
})

describe('8B — drag move', () => {
  it('D — pointer down, move, up updates the Deck position', () => {
    render(<ControlledFormal />)
    const before = boxOf(deckObject())
    const layer = deckLayer()

    fireEvent.pointerDown(deckObject(), { button: 0, pointerId: 3, clientX: 400, clientY: 225 })
    fireEvent.pointerMove(layer, { pointerId: 3, clientX: 500, clientY: 300 })
    const after = boxOf(deckObject())
    expect(after.left).toBeCloseTo(before.left + 100, 3)
    expect(after.top).toBeCloseTo(before.top + 75, 3)

    fireEvent.pointerUp(layer, { pointerId: 3, clientX: 500, clientY: 300 })
    expect(boxOf(deckObject())).toEqual(after) // still committed after release
  })

  it('a pointerCancel reverts to the position at drag start', () => {
    render(<ControlledFormal />)
    const before = boxOf(deckObject())
    const layer = deckLayer()

    fireEvent.pointerDown(deckObject(), { button: 0, pointerId: 4, clientX: 400, clientY: 225 })
    fireEvent.pointerMove(layer, { pointerId: 4, clientX: 600, clientY: 350 })
    expect(boxOf(deckObject())).not.toEqual(before)

    fireEvent.pointerCancel(layer, { pointerId: 4 })
    expect(boxOf(deckObject())).toEqual(before)
  })

  it('E — grab offset: dragging from a corner keeps the same pointer-to-box offset throughout', () => {
    render(<ControlledFormal />)
    const before = boxOf(deckObject())
    const layer = deckLayer()
    // grab near the box's own top-left corner, not its center
    const grabX = before.left + 5
    const grabY = before.top + 5

    fireEvent.pointerDown(deckObject(), { button: 0, pointerId: 5, clientX: grabX, clientY: grabY })
    fireEvent.pointerMove(layer, { pointerId: 5, clientX: grabX + 40, clientY: grabY + 30 })
    const after = boxOf(deckObject())
    // the box's top-left should have moved by the same delta as the pointer.
    expect(after.left).toBeCloseTo(before.left + 40, 3)
    expect(after.top).toBeCloseTo(before.top + 30, 3)
  })

  it('F — dragging past the board edge clamps the whole Deck box on-board', () => {
    render(<ControlledFormal />)
    const layer = deckLayer()

    fireEvent.pointerDown(deckObject(), { button: 0, pointerId: 6, clientX: 400, clientY: 225 })
    fireEvent.pointerMove(layer, { pointerId: 6, clientX: 5000, clientY: 5000 })
    const box = boxOf(deckObject())
    expect(box.left + box.width).toBeLessThanOrEqual(BOARD_RECT.width + 0.01)
    expect(box.top + box.height).toBeLessThanOrEqual(BOARD_RECT.height + 0.01)

    fireEvent.pointerMove(layer, { pointerId: 6, clientX: -5000, clientY: -5000 })
    const box2 = boxOf(deckObject())
    expect(box2.left).toBeGreaterThanOrEqual(-0.01)
    expect(box2.top).toBeGreaterThanOrEqual(-0.01)
  })
})

describe('8B — resize (top-right handle, bottom-left anchor)', () => {
  it('G — dragging the resize handle changes the Deck size', () => {
    render(<ControlledFormal />)
    fireEvent.pointerDown(deckObject(), { button: 0, pointerId: 7, clientX: 400, clientY: 225 })
    const handle = screen.getByTestId('formal-deck-resize-handle')
    const before = boxOf(deckObject())

    fireEvent.pointerDown(handle, { button: 0, pointerId: 8, clientX: 0, clientY: 0 })
    fireEvent.pointerMove(deckLayer(), { pointerId: 8, clientX: 60, clientY: 0 })
    const after = boxOf(deckObject())
    expect(after.width).toBeCloseTo(before.width + 60, 3)
  })

  it('H — the 63:88 ratio holds at every size', () => {
    render(<ControlledFormal />)
    fireEvent.pointerDown(deckObject(), { button: 0, pointerId: 9, clientX: 400, clientY: 225 })
    const handle = screen.getByTestId('formal-deck-resize-handle')
    fireEvent.pointerDown(handle, { button: 0, pointerId: 10, clientX: 0, clientY: 0 })
    fireEvent.pointerMove(deckLayer(), { pointerId: 10, clientX: 137, clientY: 0 })
    const box = boxOf(deckObject())
    expect(box.width / box.height).toBeCloseTo(CARD_RATIO_WIDTH / CARD_RATIO_HEIGHT, 6)
  })

  it('I — cannot shrink below the minimum width', () => {
    render(<ControlledFormal />)
    fireEvent.pointerDown(deckObject(), { button: 0, pointerId: 11, clientX: 400, clientY: 225 })
    const handle = screen.getByTestId('formal-deck-resize-handle')
    fireEvent.pointerDown(handle, { button: 0, pointerId: 12, clientX: 0, clientY: 0 })
    fireEvent.pointerMove(deckLayer(), { pointerId: 12, clientX: -10000, clientY: 0 })
    expect(boxOf(deckObject()).width).toBeCloseTo(MIN_RESIZE_CARD_WIDTH_PX, 3)
  })

  it('J — cannot grow past the board (the maximum is board-relative)', () => {
    render(<ControlledFormal />)
    fireEvent.pointerDown(deckObject(), { button: 0, pointerId: 13, clientX: 400, clientY: 225 })
    const handle = screen.getByTestId('formal-deck-resize-handle')
    fireEvent.pointerDown(handle, { button: 0, pointerId: 14, clientX: 0, clientY: 0 })
    fireEvent.pointerMove(deckLayer(), { pointerId: 14, clientX: 100000, clientY: 0 })
    const box = boxOf(deckObject())
    const maxWidth = maxCardWidthForBoard({ width: BOARD_RECT.width, height: BOARD_RECT.height })
    expect(box.width).toBeCloseTo(maxWidth, 3)
    expect(box.left).toBeGreaterThanOrEqual(-0.01)
    expect(box.top).toBeGreaterThanOrEqual(-0.01)
    expect(box.left + box.width).toBeLessThanOrEqual(BOARD_RECT.width + 0.01)
    expect(box.top + box.height).toBeLessThanOrEqual(BOARD_RECT.height + 0.01)
  })

  it('a resize pointerCancel reverts to the size at resize start', () => {
    render(<ControlledFormal />)
    fireEvent.pointerDown(deckObject(), { button: 0, pointerId: 15, clientX: 400, clientY: 225 })
    const before = boxOf(deckObject())
    const handle = screen.getByTestId('formal-deck-resize-handle')
    fireEvent.pointerDown(handle, { button: 0, pointerId: 16, clientX: 0, clientY: 0 })
    fireEvent.pointerMove(deckLayer(), { pointerId: 16, clientX: 80, clientY: 0 })
    expect(boxOf(deckObject())).not.toEqual(before)
    fireEvent.pointerCancel(deckLayer(), { pointerId: 16 })
    expect(boxOf(deckObject())).toEqual(before)
  })

  it('growing keeps the bottom-left corner fixed — right and top edges move, left and bottom do not', () => {
    render(<ControlledFormal />)
    fireEvent.pointerDown(deckObject(), { button: 0, pointerId: 40, clientX: 400, clientY: 225 })
    const before = boxOf(deckObject())
    const beforeRight = before.left + before.width
    const beforeBottom = before.top + before.height
    const handle = screen.getByTestId('formal-deck-resize-handle')

    fireEvent.pointerDown(handle, { button: 0, pointerId: 41, clientX: 0, clientY: 0 })
    fireEvent.pointerMove(deckLayer(), { pointerId: 41, clientX: 60, clientY: 0 })
    const after = boxOf(deckObject())
    const afterRight = after.left + after.width
    const afterBottom = after.top + after.height

    expect(after.left).toBeCloseTo(before.left, 3) // left: fixed (anchor)
    expect(afterBottom).toBeCloseTo(beforeBottom, 3) // bottom: fixed (anchor)
    expect(afterRight).toBeGreaterThan(beforeRight) // right: moved outward
    expect(after.top).toBeLessThan(before.top) // top: moved up
  })

  it('shrinking keeps the same bottom-left anchor — right and top edges move inward', () => {
    render(<ControlledFormal />)
    fireEvent.pointerDown(deckObject(), { button: 0, pointerId: 42, clientX: 400, clientY: 225 })
    const before = boxOf(deckObject())
    const beforeRight = before.left + before.width
    const beforeBottom = before.top + before.height
    const handle = screen.getByTestId('formal-deck-resize-handle')

    fireEvent.pointerDown(handle, { button: 0, pointerId: 43, clientX: 0, clientY: 0 })
    fireEvent.pointerMove(deckLayer(), { pointerId: 43, clientX: -30, clientY: 0 })
    const after = boxOf(deckObject())
    const afterRight = after.left + after.width
    const afterBottom = after.top + after.height

    expect(after.left).toBeCloseTo(before.left, 3)
    expect(afterBottom).toBeCloseTo(beforeBottom, 3)
    expect(afterRight).toBeLessThan(beforeRight)
    expect(after.top).toBeGreaterThan(before.top)
  })
})

describe('8B — shared card size', () => {
  it('K — resizing the Deck updates an existing board card to the same size', () => {
    render(<ControlledFormal session={sessionWithOneBoardCard()} />)
    const boardCard = screen.getByTestId(/^formal-board-card-/)
    const beforeWidth = boardCard.style.width

    fireEvent.pointerDown(deckObject(), { button: 0, pointerId: 17, clientX: 400, clientY: 225 })
    const handle = screen.getByTestId('formal-deck-resize-handle')
    fireEvent.pointerDown(handle, { button: 0, pointerId: 18, clientX: 0, clientY: 0 })
    fireEvent.pointerMove(deckLayer(), { pointerId: 18, clientX: 60, clientY: 0 })

    const deckBox = boxOf(deckObject())
    expect(boardCard.style.width).not.toBe(beforeWidth)
    expect(Number(boardCard.style.width.replace('px', ''))).toBeCloseTo(deckBox.width, 3)
    expect(Number(boardCard.style.height.replace('px', ''))).toBeCloseTo(deckBox.height, 3)
  })

  it('window resize keeps the Deck and Board Card at the same (newly-scaled) size', () => {
    render(<ControlledFormal session={sessionWithOneBoardCard()} />)
    resizeBoardTo(1600, 900)
    const deckBox = boxOf(deckObject())
    const boardCard = screen.getByTestId(/^formal-board-card-/)
    expect(Number(boardCard.style.width.replace('px', ''))).toBeCloseTo(deckBox.width, 3)
    expect(Number(boardCard.style.height.replace('px', ''))).toBeCloseTo(deckBox.height, 3)
  })

  it('L — Formal has no Draw path yet, so a newly-drawn-card size contract does not apply this stage', () => {
    render(<FormalPlaySurface {...baseProps()} />)
    expect(screen.queryByRole('button', { name: 'Draw' })).toBeNull()
  })
})

function sessionWithOneFrontBoardCard(): DemoSessionState {
  const session = createDemoSession()
  const drawn = applyOperation(session.table, {
    type: 'drawTopCard',
    boardPosition: { x: 10, y: 10 },
  })
  if (!drawn.ok) throw new Error(drawn.error.code)
  const instanceId = asInstanceId(Object.keys(drawn.state.boardCards)[0]!)
  const flipped = applyOperation(drawn.state, {
    type: 'setBoardCardFace',
    instanceId,
    face: 'front',
  })
  if (!flipped.ok) throw new Error(flipped.error.code)
  return { ...session, table: flipped.state }
}

/**
 * Hands-on fix — the Board Card BOX already followed the shared size, but its
 * `<img class="card-image">` (shared with Developer Mode) is `position:
 * absolute; inset: 0; width/height: 100%` and `.formal-board-card` had no
 * `position` of its own — so the image escaped to the next positioned
 * ancestor up the tree (`.formal-board-cards`, sized to the whole board) and
 * rendered at roughly board size. Fix: the card's containing block got
 * `position: relative`.
 *
 * B-1 split this one element into two: `.formal-board-card` (outer) is now
 * the unrotated hit target — pointer events, the context-menu target, and
 * `left`/`top`/`width`/`height` placement — while `.formal-board-card-surface`
 * (inner) carries the border/background/image AND the rotation `transform`,
 * so a rotated card's visual spin never moves its own hit box. The
 * containing-block fix now lives on the inner surface (`position: relative`),
 * one level further in than before, but otherwise unchanged in spirit.
 */
describe('8B — Board Card image containment', () => {
  it('A — the image renders inside a container sized to the shared cardPixelSize', async () => {
    render(<FormalPlaySurface {...baseProps({ session: sessionWithOneFrontBoardCard() })} />)
    const boardCard = screen.getByTestId(/^formal-board-card-/)
    const img = await within(boardCard).findByRole('img')
    expect(img.className).toContain('card-image')

    const deckBox = boxOf(deckObject())
    expect(Number(boardCard.style.width.replace('px', ''))).toBeCloseTo(deckBox.width, 3)
    expect(Number(boardCard.style.height.replace('px', ''))).toBeCloseTo(deckBox.height, 3)
  })

  it('B — CSS contract: the inner surface is the positioned container the image fills at 100%/100%', () => {
    const css = readFileSync(resolve(process.cwd(), 'src/App.css'), 'utf8')
    const outerRule = (css.match(/\.formal-board-card\s*\{([^}]*)\}/)?.[1] ?? '')
      .replace(/\s+/g, ' ')
      .trim()
    const surfaceRule = (css.match(/\.formal-board-card-surface\s*\{([^}]*)\}/)?.[1] ?? '')
      .replace(/\s+/g, ' ')
      .trim()
    const cardImageRule = (css.match(/\.card-image\s*\{([^}]*)\}/)?.[1] ?? '')
      .replace(/\s+/g, ' ')
      .trim()

    // The outer hit box stays positioned (needed for its own left/top
    // placement); the inner surface is the actual containing block for the
    // image, and the one that carries the rotation transform (B-1).
    expect(outerRule).toMatch(/position:\s*absolute/)
    expect(surfaceRule).toMatch(/position:\s*relative/)
    expect(cardImageRule).toMatch(/position:\s*absolute/)
    expect(cardImageRule).toMatch(/width:\s*100%/)
    expect(cardImageRule).toMatch(/height:\s*100%/)
    // `position: absolute` forces a block-level box per the CSS spec — no
    // separate `display: block` declaration is needed (or present).
  })

  it('C — CSS contract: the inner surface clips anything that would still overflow it, while the outer hit box never clips the rotated visual against its own slot', () => {
    const css = readFileSync(resolve(process.cwd(), 'src/App.css'), 'utf8')
    const outerRule = (css.match(/\.formal-board-card\s*\{([^}]*)\}/)?.[1] ?? '')
      .replace(/\s+/g, ' ')
      .trim()
    const surfaceRule = (css.match(/\.formal-board-card-surface\s*\{([^}]*)\}/)?.[1] ?? '')
      .replace(/\s+/g, ' ')
      .trim()
    expect(surfaceRule).toMatch(/overflow:\s*hidden/)
    expect(outerRule).toMatch(/overflow:\s*visible/)
  })

  it('D — CSS contract: the image never crops or distorts (object-fit: contain)', () => {
    const css = readFileSync(resolve(process.cwd(), 'src/App.css'), 'utf8')
    const imgRule = (css.match(/\.formal-board-card-surface img\s*\{([^}]*)\}/)?.[1] ?? '')
      .replace(/\s+/g, ' ')
      .trim()
    expect(imgRule).toMatch(/object-fit:\s*contain/)
  })

  it('E — a window resize keeps the image mounted, following the container to its new size', async () => {
    render(<FormalPlaySurface {...baseProps({ session: sessionWithOneFrontBoardCard() })} />)
    const boardCard = screen.getByTestId(/^formal-board-card-/)
    await within(boardCard).findByRole('img')

    resizeBoardTo(1600, 900)
    const img = within(boardCard).getByRole('img')
    expect(img.className).toContain('card-image')
    const deckBox = boxOf(deckObject())
    expect(Number(boardCard.style.width.replace('px', ''))).toBeCloseTo(deckBox.width, 3)
    expect(Number(boardCard.style.height.replace('px', ''))).toBeCloseTo(deckBox.height, 3)
  })

  it('the fallback (no resolvable image) keeps the same box size — content never breaks the box', () => {
    // face stays 'back' (default draw), so RuntimeAssetImage never resolves — fallback renders.
    render(<FormalPlaySurface {...baseProps({ session: sessionWithOneBoardCard() })} />)
    const boardCard = screen.getByTestId(/^formal-board-card-/)
    expect(within(boardCard).queryByRole('img')).toBeNull()
    const deckBox = boxOf(deckObject())
    expect(Number(boardCard.style.width.replace('px', ''))).toBeCloseTo(deckBox.width, 3)
    expect(Number(boardCard.style.height.replace('px', ''))).toBeCloseTo(deckBox.height, 3)
  })
})

/**
 * Hands-on fix — card size is now a board-RELATIVE ratio (`cardWidthRatio`),
 * not a fixed pixel value. A window resize scales the rendered size up and
 * down proportionally with the board — it is never left untouched while only
 * position re-clamps, and it never merely "shrinks to fit" and stays shrunk.
 */
describe('8B — responsive: size is always board-relative (not shrink-to-fit)', () => {
  it('scales UP and DOWN proportionally with the board; cardWidthRatio itself never changes', () => {
    let latestView: FormalDeckView | undefined
    render(<ControlledFormal onViewChange={(v) => (latestView = v)} />)
    const initial = boxOf(deckObject()) // on the default 800x450 mock
    const initialRatio = latestView?.cardWidthRatio ?? DEFAULT_CARD_WIDTH_RATIO

    resizeBoardTo(1600, 900) // exactly double the board
    const grown = boxOf(deckObject())
    expect(grown.width).toBeCloseTo(initial.width * 2, 3)
    expect(latestView?.cardWidthRatio ?? initialRatio).toBeCloseTo(initialRatio, 10)

    resizeBoardTo(400, 225) // exactly half the original board
    const shrunk = boxOf(deckObject())
    expect(shrunk.width).toBeCloseTo(initial.width / 2, 3)
    expect(latestView?.cardWidthRatio ?? initialRatio).toBeCloseTo(initialRatio, 10)
  })

  it('A/B/C — a maxed-out Deck scales down on a narrow board and back up on restore, ratio constant throughout', () => {
    let latestView: FormalDeckView | undefined
    // A — resize to the maximum on a real 1600x900 board.
    resizeBoardTo(1600, 900)
    render(<ControlledFormal onViewChange={(v) => (latestView = v)} />)
    fireEvent.pointerDown(deckObject(), { button: 0, pointerId: 60, clientX: 400, clientY: 225 })
    const handle = screen.getByTestId('formal-deck-resize-handle')
    fireEvent.pointerDown(handle, { button: 0, pointerId: 61, clientX: 0, clientY: 0 })
    fireEvent.pointerMove(deckLayer(), { pointerId: 61, clientX: 100000, clientY: 0 })
    fireEvent.pointerUp(deckLayer(), { pointerId: 61, clientX: 100000, clientY: 0 })

    const maxWidth = maxCardWidthForBoard({ width: 1600, height: 900 })
    const grown = boxOf(deckObject())
    expect(grown.width).toBeCloseTo(maxWidth, 3)
    const grownRatio = latestView!.cardWidthRatio

    // B — the board shrinks to a narrow/short size (a real 375-wide mobile board).
    resizeBoardTo(375, 210.9375)
    const narrow = boxOf(deckObject())
    const expectedNarrowSize = deriveCardPixelSize(grownRatio, { width: 375, height: 210.9375 })

    expect(latestView?.cardWidthRatio).toBeCloseTo(grownRatio, 10) // ratio SSOT: unchanged
    expect(narrow.width).toBeCloseTo(expectedNarrowSize.width, 3) // rendered size: scaled down
    expect(narrow.width).toBeLessThan(grown.width)
    expect(narrow.width / narrow.height).toBeCloseTo(CARD_RATIO_WIDTH / CARD_RATIO_HEIGHT, 6)
    expect(narrow.left).toBeGreaterThanOrEqual(-0.01)
    expect(narrow.top).toBeGreaterThanOrEqual(-0.01)
    expect(narrow.left + narrow.width).toBeLessThanOrEqual(375 + 0.01)
    expect(narrow.top + narrow.height).toBeLessThanOrEqual(210.9375 + 0.01)
    // a Board Card would share the same (now smaller) rendered size too.
    const boardCardStyle = screen.queryByTestId(/^formal-board-card-/)
    if (boardCardStyle) {
      expect(Number(boardCardStyle.style.width.replace('px', ''))).toBeCloseTo(narrow.width, 3)
    }

    // C — the board grows back to 1600x900.
    resizeBoardTo(1600, 900)
    const restored = boxOf(deckObject())
    expect(latestView?.cardWidthRatio).toBeCloseTo(grownRatio, 10)
    expect(restored.width).toBeCloseTo(grown.width, 3) // rendered size: back to the pre-shrink size
    expect(restored.height).toBeCloseTo(grown.height, 3)
  })

  it('a shrink after a corner-drag still re-clamps the box fully on-board', () => {
    resizeBoardTo(1600, 900)
    render(<ControlledFormal />)
    fireEvent.pointerDown(deckObject(), { button: 0, pointerId: 70, clientX: 400, clientY: 225 })
    const handle = screen.getByTestId('formal-deck-resize-handle')
    fireEvent.pointerDown(handle, { button: 0, pointerId: 71, clientX: 0, clientY: 0 })
    fireEvent.pointerMove(deckLayer(), { pointerId: 71, clientX: 100000, clientY: 0 })
    fireEvent.pointerUp(deckLayer(), { pointerId: 71, clientX: 100000, clientY: 0 })
    // drag the grown Deck up against the top-left corner
    fireEvent.pointerMove(deckLayer(), { pointerId: 70, clientX: -100000, clientY: -100000 })
    fireEvent.pointerUp(deckLayer(), { pointerId: 70, clientX: -100000, clientY: -100000 })
    const grown = boxOf(deckObject())
    expect(grown.left).toBeCloseTo(0, 1)
    expect(grown.top).toBeCloseTo(0, 1)

    resizeBoardTo(1400, 400)
    const after = boxOf(deckObject())
    expect(after.left).toBeGreaterThanOrEqual(-0.01)
    expect(after.top).toBeGreaterThanOrEqual(-0.01)
    expect(after.left + after.width).toBeLessThanOrEqual(1400 + 0.01)
    expect(after.top + after.height).toBeLessThanOrEqual(400 + 0.01)
  })
})

/**
 * B-3 — official contract: `MIN_RESIZE_CARD_WIDTH_PX` bounds the manual
 * resize GESTURE only. Responsive (window/board) rendering has no such
 * floor — on a small enough board the Deck (and every Board Card) may, and
 * should, render narrower than that, still at 63:88, still fully on-board,
 * still driven by the unchanged `cardWidthRatio`.
 */
describe('8B B-3 — responsive rendering has no gesture-minimum floor', () => {
  it('A — a narrow board renders the Deck under the gesture minimum, and this is allowed', () => {
    render(<FormalPlaySurface {...baseProps()} />)
    resizeBoardTo(375, 210.9375)
    const box = boxOf(deckObject())
    expect(box.width).toBeCloseTo(DEFAULT_CARD_WIDTH_RATIO * 375, 3) // ≈30px
    expect(box.width).toBeLessThan(MIN_RESIZE_CARD_WIDTH_PX)
  })

  it('B — the resize GESTURE still cannot configure a size below the minimum, even on that narrow board', () => {
    render(<ControlledFormal />)
    resizeBoardTo(375, 210.9375)
    fireEvent.pointerDown(deckObject(), { button: 0, pointerId: 80, clientX: 5, clientY: 5 })
    const handle = screen.getByTestId('formal-deck-resize-handle')
    fireEvent.pointerDown(handle, { button: 0, pointerId: 81, clientX: 0, clientY: 0 })
    fireEvent.pointerMove(deckLayer(), { pointerId: 81, clientX: -10000, clientY: 0 })
    expect(boxOf(deckObject()).width).toBeCloseTo(MIN_RESIZE_CARD_WIDTH_PX, 3)
  })

  it('C — the 63:88 ratio holds even when responsive rendering is under the gesture minimum', () => {
    render(<FormalPlaySurface {...baseProps()} />)
    resizeBoardTo(375, 210.9375)
    const box = boxOf(deckObject())
    expect(box.width).toBeLessThan(MIN_RESIZE_CARD_WIDTH_PX)
    expect(box.width / box.height).toBeCloseTo(CARD_RATIO_WIDTH / CARD_RATIO_HEIGHT, 6)
  })

  it('D — the Deck stays fully on-board even when responsive rendering is under the gesture minimum', () => {
    render(<FormalPlaySurface {...baseProps()} />)
    resizeBoardTo(375, 210.9375)
    const box = boxOf(deckObject())
    expect(box.width).toBeLessThan(MIN_RESIZE_CARD_WIDTH_PX)
    expect(box.left).toBeGreaterThanOrEqual(-0.01)
    expect(box.top).toBeGreaterThanOrEqual(-0.01)
    expect(box.left + box.width).toBeLessThanOrEqual(375 + 0.01)
    expect(box.top + box.height).toBeLessThanOrEqual(210.9375 + 0.01)
  })

  it('E — a Board Card shares the same under-minimum size as the Deck', () => {
    render(<FormalPlaySurface {...baseProps({ session: sessionWithOneBoardCard() })} />)
    resizeBoardTo(375, 210.9375)
    const deckBox = boxOf(deckObject())
    expect(deckBox.width).toBeLessThan(MIN_RESIZE_CARD_WIDTH_PX)
    const boardCard = screen.getByTestId(/^formal-board-card-/)
    expect(Number(boardCard.style.width.replace('px', ''))).toBeCloseTo(deckBox.width, 3)
    expect(Number(boardCard.style.height.replace('px', ''))).toBeCloseTo(deckBox.height, 3)
  })

  it('F — restoring to a normal board scales back up via the unchanged cardWidthRatio', () => {
    let latestView: FormalDeckView | undefined
    render(<ControlledFormal onViewChange={(v) => (latestView = v)} />)
    const initialRatio = latestView?.cardWidthRatio ?? DEFAULT_CARD_WIDTH_RATIO

    resizeBoardTo(375, 210.9375)
    expect(boxOf(deckObject()).width).toBeLessThan(MIN_RESIZE_CARD_WIDTH_PX)

    resizeBoardTo(1600, 900)
    const restored = boxOf(deckObject())
    expect(latestView?.cardWidthRatio ?? initialRatio).toBeCloseTo(initialRatio, 10) // ratio: unchanged throughout
    const expected = deriveCardPixelSize(initialRatio, { width: 1600, height: 900 })
    expect(restored.width).toBeCloseTo(expected.width, 3)
    expect(restored.width).toBeGreaterThan(MIN_RESIZE_CARD_WIDTH_PX) // clearly back above the gesture floor
  })
})

/**
 * B-2 — a blank pointer down inside the Deck layer must deselect regardless
 * of which DOM node it lands on, as long as that node isn't the Deck, its
 * resize handle, or an actual Board Card. `.formal-board-cards` — the
 * absolutely-positioned wrapper that visually covers the whole layer even
 * where there is no card — is itself never "interactive".
 */
describe('8B B-2 — background click detection', () => {
  it('A — a pointer down on the formal-board-cards wrapper (blank, no card under it) deselects', () => {
    render(<ControlledFormal session={sessionWithOneBoardCard()} />)
    fireEvent.pointerDown(deckObject(), { button: 0, pointerId: 1, clientX: 400, clientY: 225 })
    expect(deckObject().className).toContain('selected')

    fireEvent.pointerDown(screen.getByTestId('formal-board-cards'), { button: 0, pointerId: 2 })
    expect(deckObject().className).not.toContain('selected')
  })

  it('B — a pointer down on the Deck itself never deselects', () => {
    render(<ControlledFormal />)
    fireEvent.pointerDown(deckObject(), { button: 0, pointerId: 1, clientX: 400, clientY: 225 })
    expect(deckObject().className).toContain('selected')
    fireEvent.pointerDown(deckObject(), { button: 0, pointerId: 3, clientX: 400, clientY: 225 })
    expect(deckObject().className).toContain('selected')
  })

  it('C — a pointer down on the resize handle never deselects', () => {
    render(<ControlledFormal />)
    fireEvent.pointerDown(deckObject(), { button: 0, pointerId: 1, clientX: 400, clientY: 225 })
    const handle = screen.getByTestId('formal-deck-resize-handle')
    fireEvent.pointerDown(handle, { button: 0, pointerId: 4, clientX: 0, clientY: 0 })
    expect(deckObject().className).toContain('selected')
  })

  it('D — a pointer down on an actual Board Card never deselects (fixed contract for a future interactive card)', () => {
    render(<ControlledFormal session={sessionWithOneBoardCard()} />)
    fireEvent.pointerDown(deckObject(), { button: 0, pointerId: 1, clientX: 400, clientY: 225 })
    expect(deckObject().className).toContain('selected')

    const boardCard = screen.getByTestId(/^formal-board-card-/)
    fireEvent.pointerDown(boardCard, { button: 0, pointerId: 5 })
    expect(deckObject().className).toContain('selected')
  })
})

// --- App-level regression: Developer round trip + new-import reset ---------

const headerDecoder: CgnldImageDecoder = async (bytes, mimeType) => {
  const dims = readCgnldImageDimensions(bytes, mimeType)
  if (!dims) throw new Error('no dims')
  return dims
}
const jsdomPrepare = (file: Blob) => prepareMainImport(file, { decodeImage: headerDecoder })

async function withNodeBlob<T>(run: () => Promise<T>): Promise<T> {
  const jsdomBlob = globalThis.Blob
  globalThis.Blob = NodeBlob as unknown as typeof Blob
  try {
    return await run()
  } finally {
    globalThis.Blob = jsdomBlob
  }
}

async function makeCgnldFile(prefix: string, count: number): Promise<File> {
  const id = (n: number) => `8b0b0000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`
  const runtime = (...ids: string[]): Partial<CreatorRuntime> => {
    let i = 0
    return { createUuid: () => ids[i++]!, now: () => new Date('2026-09-11T00:00:00.000Z') }
  }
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
  const realPng = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64',
  )
  const fakeRuntime: Partial<PlayableCardRuntime> = {
    renderCard: async () => ({ ok: true, blob: new Blob([realPng], { type: 'image/png' }) }),
    createAssetId: () => `8b-asset-${Math.random().toString(16).slice(2)}`,
  }
  const { bytes, fileName } = await withNodeBlob(async () => {
    const built = await buildPlayableDeck(project, createCreatorAssetStore(), fakeRuntime)
    if (!built.ok) throw new Error(built.error.code)
    const serialized = await serializePlayableDeck(built.deck)
    if (!serialized.ok) throw new Error(serialized.error.code)
    return { bytes: serialized.bytes, fileName: serialized.fileName }
  })
  return new File([bytes.slice().buffer as ArrayBuffer], fileName, { type: 'application/octet-stream' })
}

beforeAll(() => {
  HTMLCanvasElement.prototype.getContext = (() => null) as unknown as HTMLCanvasElement['getContext']
  vi.stubGlobal('URL', {
    createObjectURL: vi.fn(() => `blob:s8b-${Math.random().toString(16).slice(2)}`),
    revokeObjectURL: vi.fn(),
  })
})

describe('8B — App-level: Developer round trip preserves the Deck view', () => {
  it('surviving a Formal -> Developer -> Formal toggle after a move', async () => {
    render(<App prepareCgnldImport={jsdomPrepare} />)
    fireEvent.change(screen.getByLabelText('デッキを読み込む'), {
      target: { files: [await makeCgnldFile('RoundTrip', 2)] },
    })
    await screen.findByTestId('formal-deck-loaded')

    fireEvent.pointerDown(deckObject(), { button: 0, pointerId: 20, clientX: 400, clientY: 225 })
    fireEvent.pointerMove(deckLayer(), { pointerId: 20, clientX: 460, clientY: 260 })
    fireEvent.pointerUp(deckLayer(), { pointerId: 20, clientX: 460, clientY: 260 })
    const moved = boxOf(deckObject())

    fireEvent.keyDown(window, { key: 'D', ctrlKey: true, shiftKey: true })
    expect(screen.getByTestId('board')).toBeTruthy()
    fireEvent.keyDown(window, { key: 'D', ctrlKey: true, shiftKey: true })

    expect(boxOf(deckObject())).toEqual(moved)
  })
})

describe('8B — App-level: a new Import resets the Deck view to default', () => {
  it('a second Import after a move/resize starts the new Deck fresh, centered and default-sized', async () => {
    render(<App prepareCgnldImport={jsdomPrepare} />)
    fireEvent.change(screen.getByLabelText('デッキを読み込む'), {
      target: { files: [await makeCgnldFile('First', 1)] },
    })
    await screen.findByTestId('formal-deck-loaded')

    fireEvent.pointerDown(deckObject(), { button: 0, pointerId: 21, clientX: 400, clientY: 225 })
    fireEvent.pointerMove(deckLayer(), { pointerId: 21, clientX: 700, clientY: 400 })
    fireEvent.pointerUp(deckLayer(), { pointerId: 21, clientX: 700, clientY: 400 })
    expect(deckObject().className).toContain('selected')

    fireEvent.change(screen.getByLabelText('デッキを読み込む'), {
      target: { files: [await makeCgnldFile('Second', 1)] },
    })
    // `formal-deck-loaded` was already present from the first Import, so wait
    // for the reset itself (selection clears) rather than for the testid.
    await waitFor(() => expect(deckObject().className).not.toContain('selected'))

    const box = boxOf(deckObject())
    expect(box.left).toBeCloseTo(400 - box.width / 2, 3)
    expect(box.top).toBeCloseTo(225 - box.height / 2, 3)
    expect(deckObject().className).not.toContain('selected')
  })
})
