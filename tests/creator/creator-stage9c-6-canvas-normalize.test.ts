import { describe, expect, it } from 'vitest'
import {
  CREATOR_MAX_LONG_EDGE,
  CREATOR_MAX_SHORT_EDGE,
  IMAGE_CARD_LONG_EDGE,
  isWithinCreatorDimensionLimits,
  normalizeCanvasFromImageDimensions,
} from '../../src/creator'

/**
 * Stage 9C-6 — `normalizeCanvasFromImageDimensions`: the one deterministic rule
 * for a bulk image-drop card's canvas when "縦横比に合わせる" is on. Long edge
 * fixed at 1039, aspect ratio preserved, integer, minimum 1px, always inside the
 * Creator dimension limits.
 */

describe('normalizeCanvasFromImageDimensions', () => {
  it('§5 a 744×1039 source stays 744×1039', () => {
    expect(normalizeCanvasFromImageDimensions(744, 1039)).toEqual({ width: 744, height: 1039 })
  })

  it('§6 a 1000×1400 portrait → long edge 1039, ratio kept (742×1039)', () => {
    expect(normalizeCanvasFromImageDimensions(1000, 1400)).toEqual({ width: 742, height: 1039 })
  })

  it('§7 a 1920×1080 landscape → 1039×584 (deterministic round)', () => {
    expect(normalizeCanvasFromImageDimensions(1920, 1080)).toEqual({ width: 1039, height: 584 })
  })

  it('§8 a square source → 1039×1039', () => {
    expect(normalizeCanvasFromImageDimensions(600, 600)).toEqual({ width: 1039, height: 1039 })
    expect(normalizeCanvasFromImageDimensions(1, 1)).toEqual({ width: 1039, height: 1039 })
  })

  it('the long edge is exactly IMAGE_CARD_LONG_EDGE (1039) on either axis', () => {
    expect(IMAGE_CARD_LONG_EDGE).toBe(1039)
    const landscape = normalizeCanvasFromImageDimensions(4000, 1000)
    expect(Math.max(landscape.width, landscape.height)).toBe(1039)
    const portrait = normalizeCanvasFromImageDimensions(1000, 4000)
    expect(Math.max(portrait.width, portrait.height)).toBe(1039)
  })

  it('guarantees at least 1px on the short edge for an extreme ratio', () => {
    const sliver = normalizeCanvasFromImageDimensions(1, 3000)
    expect(sliver.width).toBeGreaterThanOrEqual(1)
    expect(sliver.height).toBe(1039)
    expect(Number.isInteger(sliver.width)).toBe(true)
  })

  it('clamps non-finite / non-positive inputs instead of producing garbage', () => {
    for (const bad of [
      [0, 100],
      [-5, 100],
      [Number.NaN, 100],
      [100, Number.POSITIVE_INFINITY],
    ] as const) {
      const out = normalizeCanvasFromImageDimensions(bad[0], bad[1])
      expect(out.width).toBeGreaterThanOrEqual(1)
      expect(out.height).toBeGreaterThanOrEqual(1)
      expect(Number.isInteger(out.width) && Number.isInteger(out.height)).toBe(true)
    }
  })

  it('is deterministic and always within the Creator limits', () => {
    for (const [w, h] of [
      [744, 1039],
      [1000, 1400],
      [1920, 1080],
      [37, 4096],
      [4096, 37],
    ] as const) {
      const a = normalizeCanvasFromImageDimensions(w, h)
      const b = normalizeCanvasFromImageDimensions(w, h)
      expect(a).toEqual(b)
      expect(isWithinCreatorDimensionLimits(a.width, a.height)).toBe(true)
      expect(Math.max(a.width, a.height)).toBeLessThanOrEqual(CREATOR_MAX_LONG_EDGE)
      expect(Math.min(a.width, a.height)).toBeLessThanOrEqual(CREATOR_MAX_SHORT_EDGE)
    }
  })
})
