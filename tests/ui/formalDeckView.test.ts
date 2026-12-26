import { describe, expect, it } from 'vitest'
import {
  CARD_RATIO_HEIGHT,
  CARD_RATIO_WIDTH,
  DEFAULT_CARD_WIDTH_RATIO,
  MIN_RESIZE_CARD_WIDTH_PX,
  boxForCenterAndSize,
  cardSizeFromWidth,
  centerFromTopLeft,
  clampCardWidth,
  clampRotatedVisualTopLeft,
  clampTopLeft,
  createDefaultFormalDeckView,
  deriveCardHeight,
  deriveCardPixelSize,
  maxCardWidthForBoard,
} from '../../src/ui/formalDeckView'

const BOARD = { width: 1600, height: 900 }

describe('formalDeckView — pure math (Stage 8B)', () => {
  it('derives height from width at exactly 63:88', () => {
    expect(deriveCardHeight(63)).toBeCloseTo(88, 10)
    expect(deriveCardHeight(126)).toBeCloseTo(176, 10)
    const size = cardSizeFromWidth(200)
    expect(size.width / size.height).toBeCloseTo(CARD_RATIO_WIDTH / CARD_RATIO_HEIGHT, 10)
  })

  it('the default view is centered, unselected, and at the default ratio', () => {
    const view = createDefaultFormalDeckView()
    expect(view.center).toEqual({ x: 0.5, y: 0.5 })
    expect(view.selected).toBe(false)
    expect(view.cardWidthRatio).toBe(DEFAULT_CARD_WIDTH_RATIO)
  })

  describe('deriveCardPixelSize — board-relative rendering', () => {
    it('is exactly cardWidthRatio * board.width when that fits the board height', () => {
      const size = deriveCardPixelSize(0.1, BOARD)
      expect(size.width).toBeCloseTo(0.1 * BOARD.width, 6)
      expect(size.width / size.height).toBeCloseTo(CARD_RATIO_WIDTH / CARD_RATIO_HEIGHT, 6)
    })

    it('scales UP when the board grows, at the same ratio', () => {
      const small = deriveCardPixelSize(0.1, { width: 800, height: 450 })
      const large = deriveCardPixelSize(0.1, { width: 1600, height: 900 })
      expect(large.width).toBeCloseTo(small.width * 2, 6)
    })

    it('scales DOWN when the board shrinks, at the same ratio', () => {
      const large = deriveCardPixelSize(0.1, { width: 1600, height: 900 })
      const small = deriveCardPixelSize(0.1, { width: 800, height: 450 })
      expect(small.width).toBeCloseTo(large.width / 2, 6)
    })

    it('caps by height so the box never exceeds a short/wide board', () => {
      const size = deriveCardPixelSize(0.5, { width: 1600, height: 200 }) // 0.5*1600=800 would be far taller than 200
      expect(size.height).toBeLessThanOrEqual(200 + 0.001)
      expect(size.width / size.height).toBeCloseTo(CARD_RATIO_WIDTH / CARD_RATIO_HEIGHT, 6)
    })

    it('falls back to a fixed minimum on a zero-size board rather than NaN', () => {
      const size = deriveCardPixelSize(0.1, { width: 0, height: 0 })
      expect(Number.isNaN(size.width)).toBe(false)
      expect(size.width).toBeGreaterThan(0)
    })

    it('never renders a negative width from a degenerate ratio', () => {
      const size = deriveCardPixelSize(-1, BOARD)
      expect(size.width).toBeGreaterThanOrEqual(0)
    })
  })

  describe('boxForCenterAndSize', () => {
    it('centers the given size on the given normalized point', () => {
      const size = { width: 100, height: 140 }
      const rect = boxForCenterAndSize({ x: 0.25, y: 0.75 }, size, BOARD)
      expect(rect.left).toBeCloseTo(0.25 * BOARD.width - 50, 6)
      expect(rect.top).toBeCloseTo(0.75 * BOARD.height - 70, 6)
      expect(rect.width).toBe(100)
      expect(rect.height).toBe(140)
    })
  })

  describe('boundary clamp', () => {
    const size = { width: 100, height: 140 }

    it('leaves an in-bounds top-left untouched', () => {
      expect(clampTopLeft(200, 300, size, BOARD)).toEqual({ left: 200, top: 300 })
    })

    it('clamps a negative (off-the-top-left) candidate to 0', () => {
      expect(clampTopLeft(-50, -80, size, BOARD)).toEqual({ left: 0, top: 0 })
    })

    it('clamps an over-the-bottom-right candidate so the whole box stays on board', () => {
      const clamped = clampTopLeft(BOARD.width, BOARD.height, size, BOARD)
      expect(clamped.left).toBe(BOARD.width - size.width)
      expect(clamped.top).toBe(BOARD.height - size.height)
    })

    it('centerFromTopLeft/clampTopLeft round-trip: the clamped box never exceeds the board', () => {
      const clamped = clampTopLeft(-999, 999, size, BOARD)
      const center = centerFromTopLeft(clamped.left, clamped.top, size, BOARD)
      const rect = boxForCenterAndSize(center, size, BOARD)
      expect(rect.left).toBeGreaterThanOrEqual(-0.001)
      expect(rect.top).toBeGreaterThanOrEqual(-0.001)
      expect(rect.left + rect.width).toBeLessThanOrEqual(BOARD.width + 0.001)
      expect(rect.top + rect.height).toBeLessThanOrEqual(BOARD.height + 0.001)
    })
  })

  describe('resize-drag clamp', () => {
    it('never allows a width below MIN_RESIZE_CARD_WIDTH_PX', () => {
      expect(clampCardWidth(1, BOARD)).toBe(MIN_RESIZE_CARD_WIDTH_PX)
      expect(clampCardWidth(-500, BOARD)).toBe(MIN_RESIZE_CARD_WIDTH_PX)
    })

    it('never allows the resulting box to exceed the board (width- or height-limited)', () => {
      const maxWidth = maxCardWidthForBoard(BOARD)
      const clamped = clampCardWidth(100000, BOARD)
      expect(clamped).toBe(maxWidth)
      const height = deriveCardHeight(clamped)
      expect(clamped).toBeLessThanOrEqual(BOARD.width)
      expect(height).toBeLessThanOrEqual(BOARD.height)
    })

    it('is tighter on a short board (height-limited) than a wide one', () => {
      const wide = maxCardWidthForBoard({ width: 2000, height: 2000 })
      const short = maxCardWidthForBoard({ width: 2000, height: 300 })
      expect(short).toBeLessThan(wide)
    })

    it('never returns a max below MIN_RESIZE_CARD_WIDTH_PX even on a tiny board', () => {
      expect(maxCardWidthForBoard({ width: 50, height: 50 })).toBeGreaterThanOrEqual(MIN_RESIZE_CARD_WIDTH_PX)
    })
  })

  /**
   * B-3 — official contract: `MIN_RESIZE_CARD_WIDTH_PX` bounds the manual
   * resize GESTURE (`clampCardWidth`/`maxCardWidthForBoard`) only. Responsive
   * rendering (`deriveCardPixelSize`) has no such floor — on a small enough
   * board it may, and should, return a width under that minimum.
   */
  describe('B-3 — the gesture minimum is not a responsive-rendering floor', () => {
    const narrowBoard = { width: 375, height: 210.9375 }

    it('deriveCardPixelSize may render narrower than MIN_RESIZE_CARD_WIDTH_PX on a small enough board', () => {
      const size = deriveCardPixelSize(0.08, narrowBoard)
      expect(size.width).toBeLessThan(MIN_RESIZE_CARD_WIDTH_PX)
      expect(size.width).toBeGreaterThan(0)
      expect(size.width / size.height).toBeCloseTo(CARD_RATIO_WIDTH / CARD_RATIO_HEIGHT, 6)
    })

    it('clampCardWidth (the gesture clamp) still enforces the floor on that same small board', () => {
      expect(clampCardWidth(1, narrowBoard)).toBe(MIN_RESIZE_CARD_WIDTH_PX)
    })
  })

  /**
   * Stage 8C B-3 — a 90°/270° Board Card's VISUAL footprint is wider (and
   * shorter) than its own unrotated hit box, since it rotates around the
   * hit box's own center at 100%/100% of it. This SECOND clamp constrains
   * `left`/`top` further so that rotated visual — not just the hit box —
   * stays fully on the (overflow-clipping) board.
   */
  describe('Stage 8C B-3 — clampRotatedVisualTopLeft (rotation-aware edge clamp)', () => {
    const size = { width: 63, height: 88 }
    const board = { width: 800, height: 450 }

    it('is a no-op at 0° and 180° — the visual footprint equals the hit box there', () => {
      expect(clampRotatedVisualTopLeft(0, 100, 200, size, board)).toEqual({ left: 100, top: 200 })
      expect(clampRotatedVisualTopLeft(180, 100, 200, size, board)).toEqual({ left: 100, top: 200 })
    })

    it('leaves a well-clear-of-any-edge candidate untouched at 90°/270°', () => {
      expect(clampRotatedVisualTopLeft(90, 400, 200, size, board)).toEqual({ left: 400, top: 200 })
      expect(clampRotatedVisualTopLeft(270, 400, 200, size, board)).toEqual({ left: 400, top: 200 })
    })

    it('at the left edge, pushes left by exactly (height - width) / 2 — 12.5px for a 63x88 card', () => {
      const extra = (size.height - size.width) / 2
      expect(extra).toBeCloseTo(12.5, 10)
      expect(clampRotatedVisualTopLeft(90, 0, 200, size, board).left).toBeCloseTo(extra, 10)
      expect(clampRotatedVisualTopLeft(270, 0, 200, size, board).left).toBeCloseTo(extra, 10)
    })

    it('at the right edge, keeps the rotated visual right edge exactly at the board width', () => {
      const atHitBoxRightEdge = board.width - size.width
      for (const rotation of [90, 270]) {
        const clamped = clampRotatedVisualTopLeft(rotation, atHitBoxRightEdge, 200, size, board)
        const visualRight = clamped.left + (size.width + size.height) / 2
        expect(visualRight).toBeCloseTo(board.width, 6)
      }
    })

    it('the resulting VISUAL rect (not just the hit box) stays fully on-board at every edge, for both 90° and 270°', () => {
      for (const rotation of [90, 270]) {
        for (const candidateLeft of [-999, 0, 400, board.width - size.width, 9999]) {
          const hitBox = clampTopLeft(candidateLeft, 0, size, board)
          const { left } = clampRotatedVisualTopLeft(rotation, hitBox.left, hitBox.top, size, board)
          const centerX = left + size.width / 2
          const visualLeft = centerX - size.height / 2
          const visualRight = centerX + size.height / 2
          expect(visualLeft).toBeGreaterThanOrEqual(-0.001)
          expect(visualRight).toBeLessThanOrEqual(board.width + 0.001)
        }
      }
    })

    it('never produces NaN, even on a board too small to avoid all overlap', () => {
      const tinyBoard = { width: 50, height: 50 }
      const result = clampRotatedVisualTopLeft(90, 0, 0, size, tinyBoard)
      expect(Number.isNaN(result.left)).toBe(false)
      expect(Number.isNaN(result.top)).toBe(false)
    })
  })
})
