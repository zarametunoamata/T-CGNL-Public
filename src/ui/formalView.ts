import type { NormalizedPoint, PixelSize } from './formalDeckView'

/**
 * Stage 8F — Formal Play's Zoom/Pan/Fit camera. Deliberately App-owned VIEW
 * state (see `FormalPlaySurfaceProps.onViewChange`'s own doc comment): it
 * never touches Core, and it must survive a Formal ⇄ Developer round trip
 * and a fresh `.cgnld` Import unchanged, exactly like `FormalDeckView` /
 * `FormalSettings` — neither of which this module reads or affects.
 *
 * Architecture note (resolved with the user before implementation): Stage 8B
 * never established a fixed "logical board" pixel size independent of the
 * viewport — every Deck/Card position is a NORMALIZED FRACTION of the
 * board's CURRENT rendered pixel size (`boardBox`, measured fresh each
 * render). `.formal-board`'s own CSS already keeps it always exactly filling
 * its available space. Rather than inventing a new fixed design-resolution
 * coordinate system (which would fight that existing, working contract),
 * `camera` here is ALSO a `NormalizedPoint` — the fraction of the CURRENT
 * board that sits at the viewport's center — exactly mirroring
 * `FormalDeckView.center`. `zoom` is a plain scalar magnifying that same
 * board-fraction space. This means "Fit" (§25-27 of the request) reduces to
 * a fixed reset — `{ zoom: 1, camera: {0.5, 0.5} }` — since the board, by
 * this same existing contract, already always presents its full [0,1]x[0,1]
 * content at zoom 1. See the module doc in `FormalPlaySurface.tsx` for where
 * this is actually applied as a CSS transform.
 */
export interface FormalView {
  readonly zoom: number
  /** The board-fraction point that renders at the viewport's own center — same units as `FormalDeckView.center`. */
  readonly camera: NormalizedPoint
}

export const DEFAULT_ZOOM = 1
/**
 * Manual zoom range (Ctrl+wheel, +/- buttons). Isolated, hands-on-tunable
 * constants — not a finalized product spec (per the user's own correction
 * during this stage's kickoff).
 */
export const MIN_MANUAL_ZOOM = 0.5
export const MAX_MANUAL_ZOOM = 3.0
/** Absolute step per +/- button press. */
export const ZOOM_BUTTON_STEP = 0.1
/** Multiplicative step per Ctrl+wheel notch (normalized — see `wheelZoomCandidate`), not applied to raw wheel delta. */
export const ZOOM_WHEEL_FACTOR = 1.1

export function createDefaultFormalView(): FormalView {
  return { zoom: DEFAULT_ZOOM, camera: { x: 0.5, y: 0.5 } }
}

export function clampManualZoom(zoom: number): number {
  if (!Number.isFinite(zoom)) return DEFAULT_ZOOM
  return Math.min(Math.max(zoom, MIN_MANUAL_ZOOM), MAX_MANUAL_ZOOM)
}

/**
 * Hands-on follow-up 2 — REPLACES the earlier zoom-relative Pan clamp
 * (`0.5 ± 1/zoom`, since removed): hands-on testing found that range let the
 * camera wander far enough from the board — especially at low zoom — that
 * the user could get visually "lost" with no way back except Fit. The new
 * contract is a fixed HARD bound, independent of zoom: `camera` (the
 * board-fraction point centered in the viewport) can never leave the
 * logical board's own `[0,1] x [0,1]` extent — the same normalized space
 * `FormalDeckView.center` already lives in. This is a View-wide invariant,
 * not a Pan-only clamp (§5 of the request): every code path that produces a
 * new `camera` — Pan (any input device), cursor-anchored Ctrl+wheel,
 * center-anchored slider/+/-  — funnels through this ONE helper, so there is
 * exactly one place the bound is enforced. Cursor-anchor preservation no
 * longer wins at the edge (§6 — reversed from the prior contract): once
 * `anchoredZoom` computes its candidate camera, THIS clamp runs after it and
 * can move the result, so the anchored board point may drift out from under
 * the cursor right at the boundary — an accepted, deliberate trade-off.
 */
export function clampViewCamera(camera: NormalizedPoint): NormalizedPoint {
  return {
    x: Math.min(Math.max(camera.x, 0), 1),
    y: Math.min(Math.max(camera.y, 0), 1),
  }
}

/** A pixel point in the board's OWN current coordinate space — the exact same space `boxForCenterAndSize` results (`deckRect`, Board Card rects) already live in. */
export interface BoardPoint {
  readonly x: number
  readonly y: number
}

function isPositiveSize(size: PixelSize): boolean {
  return size.width > 0 && size.height > 0
}

function cameraPixel(camera: NormalizedPoint, board: PixelSize): BoardPoint {
  return { x: camera.x * board.width, y: camera.y * board.height }
}

function pixelToNormalized(point: BoardPoint, board: PixelSize, fallback: NormalizedPoint): NormalizedPoint {
  if (!isPositiveSize(board)) return fallback
  return { x: point.x / board.width, y: point.y / board.height }
}

/** The board pixel point currently centered in the viewport — same layer-relative frame `pointOnLayer` already uses for pointer events. */
export function viewportCenterPixel(board: PixelSize): BoardPoint {
  return { x: board.width / 2, y: board.height / 2 }
}

/**
 * Board (logical) pixel -> screen (layer-relative) pixel.
 * `screenToBoard(boardToScreen(p, view, board), view, board) ≈ p` for any
 * zoom/camera/board — verified directly by a round-trip test.
 */
export function boardToScreen(point: BoardPoint, view: FormalView, board: PixelSize): BoardPoint {
  const camera = cameraPixel(view.camera, board)
  const center = viewportCenterPixel(board)
  return {
    x: center.x + (point.x - camera.x) * view.zoom,
    y: center.y + (point.y - camera.y) * view.zoom,
  }
}

export function screenToBoard(point: BoardPoint, view: FormalView, board: PixelSize): BoardPoint {
  const camera = cameraPixel(view.camera, board)
  const center = viewportCenterPixel(board)
  return {
    x: camera.x + (point.x - center.x) / view.zoom,
    y: camera.y + (point.y - center.y) / view.zoom,
  }
}

/**
 * The CSS `transform` value that applies this exact mapping to a
 * `position: absolute; inset: 0; transform-origin: 0 0` layer whose children
 * are positioned (via `left`/`top`/`width`/`height`) in the SAME board pixel
 * space `boardToScreen` above operates on — i.e. everything Stage 8B/8C
 * already computes (`deckRect`, Board Card rects) needs no change at all;
 * only this one wrapper's `style.transform` is new.
 */
export function viewTransformCss(view: FormalView, board: PixelSize): string {
  const camera = cameraPixel(view.camera, board)
  const center = viewportCenterPixel(board)
  const translateX = center.x - camera.x * view.zoom
  const translateY = center.y - camera.y * view.zoom
  return `translate(${translateX}px, ${translateY}px) scale(${view.zoom})`
}

/**
 * §14/§15 — cursor/center-anchored zoom: recompute `camera` so that the
 * board point currently under `pointerScreen` renders at that exact same
 * screen position after the zoom change. Returns the SAME `view` reference
 * (no-op) when the clamp leaves zoom unchanged (min/max edge, §15) — so
 * repeatedly zooming out at the floor (or in at the ceiling) never drifts
 * `camera` by floating-point noise.
 */
export function anchoredZoom(
  view: FormalView,
  board: PixelSize,
  pointerScreen: BoardPoint,
  candidateZoom: number,
  clamp: (zoom: number) => number = clampManualZoom,
): FormalView {
  const newZoom = clamp(candidateZoom)
  if (newZoom === view.zoom) {
    // Hands-on follow-up 2 (§8) — even when zoom itself doesn't change (already
    // at the floor/ceiling), a zoom attempt is still a View operation that
    // must recover a camera a since-removed contract left out of `[0,1]`.
    // Still returns the SAME reference (no drift) when `camera` was already
    // in bounds, preserving the original no-floating-point-noise guarantee.
    const recovered = clampViewCamera(view.camera)
    if (recovered.x === view.camera.x && recovered.y === view.camera.y) return view
    return { zoom: view.zoom, camera: recovered }
  }
  const anchorBoardPoint = screenToBoard(pointerScreen, view, board)
  const center = viewportCenterPixel(board)
  const cameraPixelPoint: BoardPoint = {
    x: anchorBoardPoint.x - (pointerScreen.x - center.x) / newZoom,
    y: anchorBoardPoint.y - (pointerScreen.y - center.y) / newZoom,
  }
  // Hands-on follow-up 2 (§6) — camera hard bounds now take priority over
  // cursor-anchor preservation: the anchor point may drift out from under
  // the cursor right at the board edge, but `camera` itself can never leave
  // the logical board's `[0,1] x [0,1]` extent.
  const camera = clampViewCamera(pixelToNormalized(cameraPixelPoint, board, view.camera))
  return { zoom: newZoom, camera }
}

/**
 * §7 — wheel input normalization: only the SIGN of a Ctrl+wheel notch is
 * used, never its raw magnitude. Device `deltaY` scales wildly (a mouse
 * notch vs. a trackpad's continuous stream of tiny deltas), so translating
 * magnitude directly into zoom change would make trackpads "run away" much
 * faster than a notched wheel for the same physical gesture. Every consumed
 * wheel event changes zoom by exactly one `ZOOM_WHEEL_FACTOR` step,
 * regardless of `deltaY`'s size — a deliberate per-event clamp.
 */
export function wheelZoomCandidate(currentZoom: number, deltaY: number): number {
  if (deltaY === 0) return currentZoom
  return deltaY < 0 ? currentZoom * ZOOM_WHEEL_FACTOR : currentZoom / ZOOM_WHEEL_FACTOR
}

/** Display-only rounding granularity for the zoom %; `view.zoom` itself is never snapped to this. */
export const ZOOM_DISPLAY_STEP_PERCENT = 5

/**
 * Hands-on fix — `view.zoom` compounds multiplicatively (×1.1 per wheel
 * notch), so a raw `Math.round(zoom * 100)` walks through arbitrary
 * consecutive integers (137%, 138%, 139%...) as a scroll gesture plays out —
 * correct, but visually noisy. This rounds ONLY the displayed percentage to
 * the nearest `ZOOM_DISPLAY_STEP_PERCENT`; `view.zoom` itself keeps full
 * precision for every transform/anchor/clamp computation — there is no
 * second zoom value anywhere, this is a pure formatting function called at
 * render time from the live `view.zoom`, by the wheel/button/slider display
 * alike, so all three always show the identical number.
 */
export function formatZoomPercent(zoom: number): number {
  return Math.round((zoom * 100) / ZOOM_DISPLAY_STEP_PERCENT) * ZOOM_DISPLAY_STEP_PERCENT
}
