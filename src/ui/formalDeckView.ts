/**
 * Stage 8B — the Formal Deck's visual position, size and selection. This is
 * deliberately App-owned VIEW state, not Core: it never changes `TableState`
 * (Core's `deck.position` / `deck.cardSize` stay exactly what `registerDeck`
 * set them to) and it never touches Developer Mode. Both position AND size
 * are stored as fractions of the current board's content box, not page/window
 * pixels — so the Deck is truly board-relative: it scales with the board on
 * every resize, never a fixed pixel value that only shrinks reactively when
 * it no longer fits.
 */

/** A fraction of the board's current width/height, each in [0, 1]. */
export interface NormalizedPoint {
  readonly x: number
  readonly y: number
}

export interface PixelSize {
  readonly width: number
  readonly height: number
}

export interface PixelRect {
  readonly left: number
  readonly top: number
  readonly width: number
  readonly height: number
}

export interface FormalDeckView {
  /** The deck box's center, as a fraction of the board's content box. */
  readonly center: NormalizedPoint
  /**
   * The shared card width, as a fraction of the board's CURRENT width — the
   * single size SSOT for the Deck box and every Board Card. A window resize
   * never touches this number, but because it's a fraction (not a pixel
   * count) the RENDERED pixel size still scales with the board on every
   * resize — see `deriveCardPixelSize`.
   */
  readonly cardWidthRatio: number
  readonly selected: boolean
}

/** The one card aspect ratio Stage 8B ever renders at. */
export const CARD_RATIO_WIDTH = 63
export const CARD_RATIO_HEIGHT = 88

/**
 * B-3 — a MANUAL RESIZE GESTURE minimum, not a responsive-rendering floor: the
 * smallest width a user can configure by dragging the resize handle on the
 * board they're currently looking at, small enough to still read the deck
 * label and reach the handle. `cardWidthRatio` (the persisted, board-relative
 * size) has no such floor — a window/board shrink is free to render the Deck
 * narrower than this on a small enough board; see `deriveCardPixelSize`.
 */
export const MIN_RESIZE_CARD_WIDTH_PX = 63
/** A resize drag can never make either dimension exceed this fraction of the board. */
export const MAX_CARD_BOARD_FRACTION = 0.6
/** The starting relative size for a freshly loaded deck (≈126px on a 1600px-wide board). */
export const DEFAULT_CARD_WIDTH_RATIO = 0.08

export function deriveCardHeight(width: number): number {
  return (width * CARD_RATIO_HEIGHT) / CARD_RATIO_WIDTH
}

export function cardSizeFromWidth(width: number): PixelSize {
  return { width, height: deriveCardHeight(width) }
}

export function createDefaultFormalDeckView(): FormalDeckView {
  return {
    center: { x: 0.5, y: 0.5 },
    cardWidthRatio: DEFAULT_CARD_WIDTH_RATIO,
    selected: false,
  }
}

function isPositiveSize(size: PixelSize): boolean {
  return size.width > 0 && size.height > 0
}

/**
 * The largest card width a resize DRAG may reach on a board of the given
 * size — whichever of the width- or height-derived cap is tighter, so the
 * resulting box (at the 63:88 ratio) never exceeds `MAX_CARD_BOARD_FRACTION`
 * of either board dimension. Never below `MIN_RESIZE_CARD_WIDTH_PX`, even on
 * a very small board. Both bounds apply to the GESTURE only (what a user can
 * newly configure on the board they're looking at right now) — they play no
 * part in how the persisted `cardWidthRatio` renders on a later, differently
 * sized board; see `deriveCardPixelSize`, which has no such floor.
 */
export function maxCardWidthForBoard(board: PixelSize): number {
  const byWidth = board.width * MAX_CARD_BOARD_FRACTION
  const byHeight = (board.height * MAX_CARD_BOARD_FRACTION * CARD_RATIO_WIDTH) / CARD_RATIO_HEIGHT
  return Math.max(MIN_RESIZE_CARD_WIDTH_PX, Math.min(byWidth, byHeight))
}

export function clampCardWidth(
  width: number,
  board: PixelSize,
  minWidth: number = MIN_RESIZE_CARD_WIDTH_PX,
): number {
  const max = maxCardWidthForBoard(board)
  return Math.min(Math.max(width, minWidth), max)
}

/**
 * The size actually rendered — and shared by every Board Card. Width is
 * `cardWidthRatio` of the board's CURRENT width, so it scales up and down
 * with every resize (never a fixed pixel that only shrinks when it stops
 * fitting); the one exception is a height cap, so an unusually short/wide
 * board can never make the box taller than the board itself — the Deck
 * always fits, always at 63:88.
 *
 * B-3 — deliberately no `MIN_RESIZE_CARD_WIDTH_PX` floor here: that constant
 * bounds the manual resize GESTURE, not responsive rendering. On a small
 * enough board this can and should return a width under 63px — proportional
 * board-relative scaling wins over that gesture minimum. The only floor here
 * is the degenerate-board fallback below (board not measured yet).
 */
export function deriveCardPixelSize(cardWidthRatio: number, board: PixelSize): PixelSize {
  if (!isPositiveSize(board)) return cardSizeFromWidth(MIN_RESIZE_CARD_WIDTH_PX)
  const widthFromRatio = cardWidthRatio * board.width
  const widthCapByHeight = (board.height * CARD_RATIO_WIDTH) / CARD_RATIO_HEIGHT
  return cardSizeFromWidth(Math.max(0, Math.min(widthFromRatio, widthCapByHeight)))
}

/** A pixel box of the given size, centered on a normalized point of the board. */
export function boxForCenterAndSize(
  center: NormalizedPoint,
  size: PixelSize,
  board: PixelSize,
): PixelRect {
  if (!isPositiveSize(board)) return { left: 0, top: 0, width: size.width, height: size.height }
  return {
    left: center.x * board.width - size.width / 2,
    top: center.y * board.height - size.height / 2,
    width: size.width,
    height: size.height,
  }
}

/** Clamp a candidate top-left (px) so the whole box stays within the board. */
export function clampTopLeft(
  left: number,
  top: number,
  size: PixelSize,
  board: PixelSize,
): { readonly left: number; readonly top: number } {
  if (!isPositiveSize(board)) return { left, top }
  const maxLeft = Math.max(0, board.width - size.width)
  const maxTop = Math.max(0, board.height - size.height)
  return {
    left: Math.min(Math.max(left, 0), maxLeft),
    top: Math.min(Math.max(top, 0), maxTop),
  }
}

/**
 * Stage 8C B-3 — at 90°/270° a Board Card's VISUAL (rotated) footprint is
 * `size.height` wide and `size.width` tall, pivoting around the same center
 * as its unrotated hit box (the visual surface rotates in place, at
 * 100%/100% of that box). For a portrait card (`height > width`, this app's
 * only shape), that visual footprint hangs out past the hit box's left/right
 * edges by `(height - width) / 2` on each side, and is inset from its
 * top/bottom by the same amount. `.formal-board` clips overflow (the Play
 * Area contract — never relaxed for this), so a hit box `clampTopLeft`
 * already placed fully on-board can still have its ROTATED visual clipped
 * at the board edge. This computes how much further `left`/`top` must be
 * constrained so the visual ALSO stays fully on-board — the hit box itself
 * keeps its own unrotated `size` throughout, only its placement is nudged.
 * Written generically (not assuming which side is longer) so it degrades to
 * a no-op if a future card shape were ever landscape. A no-op at 0°/180°:
 * the visual footprint equals the hit box there.
 *
 * `rotation` is a plain number (not Core's `CardRotation` type) so this
 * module never needs a Core import — it only ever cares whether the value
 * is 90 or 270.
 */
export function clampRotatedVisualTopLeft(
  rotation: number,
  left: number,
  top: number,
  size: PixelSize,
  board: PixelSize,
): { readonly left: number; readonly top: number } {
  if (rotation !== 90 && rotation !== 270) return { left, top }
  const { width, height } = size
  const minLeft = (height - width) / 2
  const maxLeft = Math.max(minLeft, board.width - (width + height) / 2)
  const minTop = (width - height) / 2
  const maxTop = Math.max(minTop, board.height - (width + height) / 2)
  return {
    left: Math.min(Math.max(left, minLeft), maxLeft),
    top: Math.min(Math.max(top, minTop), maxTop),
  }
}

/** The normalized center a (board-clamped) pixel top-left corresponds to. */
export function centerFromTopLeft(
  left: number,
  top: number,
  size: PixelSize,
  board: PixelSize,
): NormalizedPoint {
  if (!isPositiveSize(board)) return { x: 0.5, y: 0.5 }
  return {
    x: (left + size.width / 2) / board.width,
    y: (top + size.height / 2) / board.height,
  }
}
