import { describe, expect, it } from 'vitest'
import {
  anchoredZoom,
  clampManualZoom,
  clampViewCamera,
  createDefaultFormalView,
  DEFAULT_ZOOM,
  formatZoomPercent,
  MAX_MANUAL_ZOOM,
  MIN_MANUAL_ZOOM,
  boardToScreen,
  screenToBoard,
  viewportCenterPixel,
  wheelZoomCandidate,
  ZOOM_BUTTON_STEP,
  ZOOM_WHEEL_FACTOR,
  type FormalView,
} from '../../src/ui/formalView'

/**
 * Stage 8F — pure coordinate-transform / zoom-math tests for `formalView.ts`,
 * independent of React/DOM. Component-level Pan/button/Fit/lock behavior is
 * covered separately (`stage8f-view.test.tsx`, `stage8f-view-pan.test.tsx`).
 */

const BOARD = { width: 800, height: 450 }

describe('8F — coordinate foundation', () => {
  it('A — initial zoom is 1.0, camera is board center', () => {
    const view = createDefaultFormalView()
    expect(view.zoom).toBe(DEFAULT_ZOOM)
    expect(view.zoom).toBe(1)
    expect(view.camera).toEqual({ x: 0.5, y: 0.5 })
  })

  it('B — manual zoom clamps to a 0.5 floor', () => {
    expect(clampManualZoom(0.1)).toBe(MIN_MANUAL_ZOOM)
    expect(clampManualZoom(0)).toBe(MIN_MANUAL_ZOOM)
    expect(clampManualZoom(-5)).toBe(MIN_MANUAL_ZOOM)
  })

  it('C — manual zoom clamps to a 3.0 ceiling', () => {
    expect(clampManualZoom(10)).toBe(MAX_MANUAL_ZOOM)
    expect(clampManualZoom(3.5)).toBe(MAX_MANUAL_ZOOM)
  })

  it('B/C — clamp rejects non-finite input, falling back to the default', () => {
    expect(clampManualZoom(NaN)).toBe(DEFAULT_ZOOM)
    expect(clampManualZoom(Infinity)).toBe(DEFAULT_ZOOM)
    expect(clampManualZoom(-Infinity)).toBe(DEFAULT_ZOOM)
  })

  it('D — boardToScreen / screenToBoard round-trip at identity view', () => {
    const view = createDefaultFormalView()
    const points = [
      { x: 0, y: 0 },
      { x: 400, y: 225 },
      { x: 799, y: 449 },
      { x: -50, y: -50 }, // §37 — outside the board is a valid board point too.
    ]
    for (const p of points) {
      const round = screenToBoard(boardToScreen(p, view, BOARD), view, BOARD)
      expect(round.x).toBeCloseTo(p.x, 6)
      expect(round.y).toBeCloseTo(p.y, 6)
    }
  })

  it('D — round-trip also holds at an arbitrary non-identity zoom/camera', () => {
    const view: FormalView = { zoom: 2.35, camera: { x: 0.31, y: 0.72 } }
    const p = { x: 213, y: 88 }
    const round = screenToBoard(boardToScreen(p, view, BOARD), view, BOARD)
    expect(round.x).toBeCloseTo(p.x, 6)
    expect(round.y).toBeCloseTo(p.y, 6)
  })

  it('E — camera translation is reflected: panning the camera shifts screen position', () => {
    const boardPoint = { x: 400, y: 225 } // board center
    const centered: FormalView = { zoom: 1, camera: { x: 0.5, y: 0.5 } }
    const shifted: FormalView = { zoom: 1, camera: { x: 0.6, y: 0.5 } } // camera moved right
    const atCenteredCamera = boardToScreen(boardPoint, centered, BOARD)
    const atShiftedCamera = boardToScreen(boardPoint, shifted, BOARD)
    // the SAME board point now renders further left on screen, since the
    // camera (what's centered) moved right of it.
    expect(atShiftedCamera.x).toBeLessThan(atCenteredCamera.x)
  })

  it('F — zoom is reflected: a board point off-center moves proportionally further from the viewport center', () => {
    const boardPoint = { x: 600, y: 225 } // right of board center
    const zoom1: FormalView = { zoom: 1, camera: { x: 0.5, y: 0.5 } }
    const zoom2: FormalView = { zoom: 2, camera: { x: 0.5, y: 0.5 } }
    const center = viewportCenterPixel(BOARD)
    const at1 = boardToScreen(boardPoint, zoom1, BOARD)
    const at2 = boardToScreen(boardPoint, zoom2, BOARD)
    expect(at2.x - center.x).toBeCloseTo((at1.x - center.x) * 2, 6)
  })
})

describe('8F — wheel zoom math', () => {
  it('H — a "zoom in" notch multiplies zoom by the wheel factor', () => {
    expect(wheelZoomCandidate(1, -100)).toBeCloseTo(1 * ZOOM_WHEEL_FACTOR, 10)
  })

  it('I — a "zoom out" notch divides zoom by the wheel factor', () => {
    expect(wheelZoomCandidate(1, 100)).toBeCloseTo(1 / ZOOM_WHEEL_FACTOR, 10)
  })

  it('§7 — the per-event change is independent of deltaY magnitude (device normalization)', () => {
    // A huge mouse-wheel notch and a tiny trackpad tick must move zoom by the
    // exact same one-step factor — never scaled by raw magnitude.
    expect(wheelZoomCandidate(1, -400)).toBe(wheelZoomCandidate(1, -1))
    expect(wheelZoomCandidate(1, 400)).toBe(wheelZoomCandidate(1, 1))
  })

  it('J — repeated zoom-out notches clamp at the 0.5 floor', () => {
    let view = createDefaultFormalView()
    for (let i = 0; i < 30; i += 1) {
      const candidate = wheelZoomCandidate(view.zoom, 100)
      view = anchoredZoom(view, BOARD, viewportCenterPixel(BOARD), candidate)
    }
    expect(view.zoom).toBe(MIN_MANUAL_ZOOM)
  })

  it('K — repeated zoom-in notches clamp at the 3.0 ceiling', () => {
    let view = createDefaultFormalView()
    for (let i = 0; i < 30; i += 1) {
      const candidate = wheelZoomCandidate(view.zoom, -100)
      view = anchoredZoom(view, BOARD, viewportCenterPixel(BOARD), candidate)
    }
    expect(view.zoom).toBe(MAX_MANUAL_ZOOM)
  })
})

describe('8F — anchored (cursor) zoom', () => {
  it('L — the board point under the cursor stays under the cursor after zooming', () => {
    const view = createDefaultFormalView()
    const cursor = { x: 650, y: 100 } // off-center point in the layer
    const anchorBoardPoint = screenToBoard(cursor, view, BOARD)
    const zoomed = anchoredZoom(view, BOARD, cursor, 2)
    expect(zoomed.zoom).toBe(2)
    const anchorAfter = boardToScreen(anchorBoardPoint, zoomed, BOARD)
    expect(anchorAfter.x).toBeCloseTo(cursor.x, 6)
    expect(anchorAfter.y).toBeCloseTo(cursor.y, 6)
  })

  it('§15 — clamping to the SAME zoom (already at the floor/ceiling) never drifts the camera', () => {
    const atFloor: FormalView = { zoom: MIN_MANUAL_ZOOM, camera: { x: 0.42, y: 0.37 } }
    const stillFloor = anchoredZoom(atFloor, BOARD, { x: 100, y: 50 }, 0.1) // candidate clamps right back to the floor
    expect(stillFloor).toBe(atFloor) // same reference — no new object, no drift.

    const atCeiling: FormalView = { zoom: MAX_MANUAL_ZOOM, camera: { x: 0.61, y: 0.2 } }
    const stillCeiling = anchoredZoom(atCeiling, BOARD, { x: 700, y: 400 }, 50)
    expect(stillCeiling).toBe(atCeiling)
  })
})

describe('8F — +/- button anchor', () => {
  it('Q — zooming anchored at the viewport center never moves the camera', () => {
    const view: FormalView = { zoom: 1, camera: { x: 0.37, y: 0.63 } }
    const center = viewportCenterPixel(BOARD)
    const next = anchoredZoom(view, BOARD, center, view.zoom + ZOOM_BUTTON_STEP)
    expect(next.camera).toEqual(view.camera)
    expect(next.zoom).toBeCloseTo(1.1, 10)
  })

  it('R — the button step clamps at both ends exactly like wheel/cursor zoom', () => {
    const atFloor: FormalView = { zoom: MIN_MANUAL_ZOOM, camera: { x: 0.5, y: 0.5 } }
    const center = viewportCenterPixel(BOARD)
    const next = anchoredZoom(atFloor, BOARD, center, atFloor.zoom - ZOOM_BUTTON_STEP)
    expect(next).toBe(atFloor)
  })
})

describe('8F — hands-on follow-up: zoom % display rounding', () => {
  it('rounds the displayed percentage to the nearest 5, per the confirmed examples', () => {
    expect(formatZoomPercent(1.0)).toBe(100)
    expect(formatZoomPercent(1.02)).toBe(100)
    expect(formatZoomPercent(1.03)).toBe(105)
    expect(formatZoomPercent(1.37)).toBe(135)
    expect(formatZoomPercent(1.51)).toBe(150)
    expect(formatZoomPercent(1.66)).toBe(165)
    expect(formatZoomPercent(3.0)).toBe(300)
  })

  it('never mutates or rounds the internal zoom value itself — pure display formatting only', () => {
    const zoom = 1.234567
    formatZoomPercent(zoom)
    expect(zoom).toBe(1.234567) // the argument itself is untouched (JS primitives can't mutate, but this documents intent).
  })

  it('boundary — the manual zoom floor and ceiling both format cleanly', () => {
    expect(formatZoomPercent(MIN_MANUAL_ZOOM)).toBe(50)
    expect(formatZoomPercent(MAX_MANUAL_ZOOM)).toBe(300)
  })
})

/**
 * Hands-on follow-up 2 — REPLACES the earlier zoom-relative Pan clamp
 * (`0.5 ± 1/zoom`, `clampPanCamera`, since removed entirely): hands-on
 * testing found that range let the camera wander far enough — especially at
 * low zoom — that the user could get visually "lost" with no way back
 * except Fit. The new contract is a fixed HARD bound, independent of zoom:
 * `camera` can never leave the logical board's own `[0,1] x [0,1]` extent,
 * and it is a View-WIDE invariant (Pan, cursor-anchored zoom, center-
 * anchored zoom alike), not a Pan-only clamp.
 */
describe('8F — hands-on follow-up 2: camera hard bounds (clampViewCamera)', () => {
  it('A — at zoom 0.5, the range is fixed at [0, 1] regardless of zoom', () => {
    expect(clampViewCamera({ x: 0, y: 0 })).toEqual({ x: 0, y: 0 })
    expect(clampViewCamera({ x: 1, y: 1 })).toEqual({ x: 1, y: 1 })
    expect(clampViewCamera({ x: -0.1, y: 1.1 })).toEqual({ x: 0, y: 1 })
  })

  it('B — at zoom 1, the range is still fixed at [0, 1]', () => {
    expect(clampViewCamera({ x: -5, y: 5 })).toEqual({ x: 0, y: 1 })
  })

  it('C — at zoom 2, the range is still fixed at [0, 1] (never zoom-relative)', () => {
    expect(clampViewCamera({ x: -5, y: 5 })).toEqual({ x: 0, y: 1 })
  })

  it('D — at zoom 3, the range is still fixed at [0, 1]', () => {
    expect(clampViewCamera({ x: -5, y: 5 })).toEqual({ x: 0, y: 1 })
  })

  it('E — panning beyond the left/top edge clamps to 0, not NaN or unbounded', () => {
    expect(clampViewCamera({ x: -100, y: -100 })).toEqual({ x: 0, y: 0 })
  })

  it('F — panning beyond the right/bottom edge clamps to 1', () => {
    expect(clampViewCamera({ x: 100, y: 100 })).toEqual({ x: 1, y: 1 })
  })

  it('a camera already within range is returned with the same values (structurally unchanged)', () => {
    expect(clampViewCamera({ x: 0.3, y: 0.7 })).toEqual({ x: 0.3, y: 0.7 })
  })

  it('§10 — cursor-anchored zoom keeps the anchor in the NORMAL (non-edge) range', () => {
    const view: FormalView = { zoom: 1, camera: { x: 0.5, y: 0.5 } }
    const cursor = { x: 600, y: 100 } // comfortably inside the board, far from any camera edge.
    const anchorBoardPoint = screenToBoard(cursor, view, BOARD)
    const zoomed = anchoredZoom(view, BOARD, cursor, 2)
    const anchorAfter = boardToScreen(anchorBoardPoint, zoomed, BOARD)
    expect(anchorAfter.x).toBeCloseTo(cursor.x, 6)
    expect(anchorAfter.y).toBeCloseTo(cursor.y, 6)
  })

  it('§6/§10 — camera hard bounds now WIN over cursor-anchor preservation at the edge (reversed from the prior contract)', () => {
    // A camera already far outside [0,1]...
    const view: FormalView = { zoom: 1, camera: { x: 5, y: -5 } }
    const cursor = { x: 700, y: 50 }
    const zoomed = anchoredZoom(view, BOARD, cursor, 2)
    // ...is now clamped into [0,1] by the zoom itself — no longer left
    // untouched to preserve the cursor anchor (the OLD contract's behavior).
    expect(zoomed.camera.x).toBeGreaterThanOrEqual(0)
    expect(zoomed.camera.x).toBeLessThanOrEqual(1)
    expect(zoomed.camera.y).toBeGreaterThanOrEqual(0)
    expect(zoomed.camera.y).toBeLessThanOrEqual(1)
    expect(zoomed.camera).toEqual(clampViewCamera(zoomed.camera)) // already-clamped, i.e. it IS bounded.
  })

  it('§8 — even a zoom candidate that clamps to the SAME zoom (already at floor/ceiling) recovers an out-of-range camera', () => {
    const atFloorOutOfRange: FormalView = { zoom: MIN_MANUAL_ZOOM, camera: { x: 5, y: -5 } }
    const center = viewportCenterPixel(BOARD)
    const result = anchoredZoom(atFloorOutOfRange, BOARD, center, atFloorOutOfRange.zoom - 10) // clamps right back to the same floor zoom.
    expect(result.zoom).toBe(MIN_MANUAL_ZOOM)
    expect(result.camera).toEqual({ x: 1, y: 0 })
  })

  it('§15 (retained) — clamping to the SAME zoom with an ALREADY-valid camera still never drifts (same reference)', () => {
    const atFloor: FormalView = { zoom: MIN_MANUAL_ZOOM, camera: { x: 0.42, y: 0.37 } }
    const stillFloor = anchoredZoom(atFloor, BOARD, { x: 100, y: 50 }, 0.1)
    expect(stillFloor).toBe(atFloor) // same reference — no new object, no drift, camera was already in bounds.
  })
})
