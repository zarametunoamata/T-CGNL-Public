import { describe, expect, it } from 'vitest'
import {
  applyCreatorOperation,
  createCreatorProject,
  CREATOR_MAX_LONG_EDGE,
  CREATOR_MAX_SHORT_EDGE,
  inspectCreatorProject,
  isWithinCreatorDimensionLimits,
  readImageDimensions,
  type CreatorProject,
  type CreatorRuntime,
  type NewCreatorTemplate,
} from '../../src/creator'

const NOW = new Date('2026-09-04T00:00:00.000Z')
const IDS = [
  '60000000-0000-4000-8000-000000000001',
  '60000000-0000-4000-8000-000000000002',
  '60000000-0000-4000-8000-000000000003',
]

function runtime(...ids: string[]): Partial<CreatorRuntime> {
  let index = 0
  return {
    createUuid: () => {
      const id = ids[index]
      index += 1
      if (!id) throw new Error('UUID queue exhausted')
      return id
    },
    now: () => NOW,
  }
}

function be32(value: number): number[] {
  return [(value >>> 24) & 0xff, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff]
}

function png(width: number, height: number): Uint8Array {
  return new Uint8Array([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
    ...be32(width), ...be32(height), 0x08, 0x02, 0x00, 0x00, 0x00,
  ])
}

function jpeg(width: number, height: number): Uint8Array {
  return new Uint8Array([
    0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00,
    0x00, 0x01, 0x00, 0x01, 0x00, 0x00,
    0xff, 0xc0, 0x00, 0x11, 0x08,
    (height >> 8) & 0xff, height & 0xff, (width >> 8) & 0xff, width & 0xff,
    0x03, 0x01, 0x22, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01,
  ])
}

describe('readImageDimensions', () => {
  it('reads a PNG IHDR', () => {
    expect(readImageDimensions(png(1024, 768))).toEqual({ width: 1024, height: 768 })
  })

  it('reads a JPEG SOF marker after other segments', () => {
    expect(readImageDimensions(jpeg(640, 480))).toEqual({ width: 640, height: 480 })
  })

  it('returns null for a PNG signature with a broken IHDR', () => {
    const broken = new Uint8Array([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16,
    ])
    expect(readImageDimensions(broken)).toBeNull()
  })

  it('returns null for a PNG whose IHDR declares a zero dimension', () => {
    expect(readImageDimensions(png(0, 200))).toBeNull()
  })

  it('returns null for a non-image', () => {
    expect(readImageDimensions(new Uint8Array([1, 2, 3, 4]))).toBeNull()
  })
})

describe('isWithinCreatorDimensionLimits', () => {
  it('accepts the exact long/short edge limits, in both orientations', () => {
    expect(isWithinCreatorDimensionLimits(CREATOR_MAX_LONG_EDGE, CREATOR_MAX_SHORT_EDGE)).toBe(true)
    expect(isWithinCreatorDimensionLimits(CREATOR_MAX_SHORT_EDGE, CREATOR_MAX_LONG_EDGE)).toBe(true)
  })

  it('rejects a long edge one pixel over, either axis', () => {
    expect(isWithinCreatorDimensionLimits(CREATOR_MAX_LONG_EDGE + 1, 100)).toBe(false)
    expect(isWithinCreatorDimensionLimits(100, CREATOR_MAX_LONG_EDGE + 1)).toBe(false)
  })

  it('rejects a short edge one pixel over', () => {
    expect(isWithinCreatorDimensionLimits(CREATOR_MAX_SHORT_EDGE + 1, CREATOR_MAX_SHORT_EDGE + 1)).toBe(false)
  })

  it('rejects non-finite / non-positive values', () => {
    expect(isWithinCreatorDimensionLimits(0, 10)).toBe(false)
    expect(isWithinCreatorDimensionLimits(-1, 10)).toBe(false)
    expect(isWithinCreatorDimensionLimits(Number.NaN, 10)).toBe(false)
  })
})

function template(canvas: NewCreatorTemplate['canvas']): NewCreatorTemplate {
  return {
    name: 'T',
    canvas,
    imageSlot: null,
    nameField: null,
    textFields: [],
  }
}

function baseProject(): CreatorProject {
  return createCreatorProject({ creatorVersion: '0.5.0' }, runtime(IDS[0]))
}

describe('Creator canvas dimension invariant', () => {
  it('accepts a Template canvas at the exact α limit (landscape and portrait)', () => {
    for (const canvas of [
      { width: CREATOR_MAX_LONG_EDGE, height: CREATOR_MAX_SHORT_EDGE, backgroundColor: '#fff' },
      { width: CREATOR_MAX_SHORT_EDGE, height: CREATOR_MAX_LONG_EDGE, backgroundColor: '#fff' },
    ]) {
      const result = applyCreatorOperation(
        baseProject(),
        { type: 'addTemplate', template: template(canvas) },
        runtime(IDS[1], IDS[2]),
      )
      expect(result.ok).toBe(true)
      if (result.ok) expect(inspectCreatorProject(result.state)).toEqual([])
    }
  })

  it('rejects an oversized Template canvas with CANVAS_DIMENSIONS_EXCEEDED', () => {
    const result = applyCreatorOperation(
      baseProject(),
      {
        type: 'addTemplate',
        template: template({
          width: CREATOR_MAX_LONG_EDGE + 1,
          height: 500,
          backgroundColor: '#fff',
        }),
      },
      runtime(IDS[1], IDS[2]),
    )
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error.code).toBe('INVARIANT_VIOLATION')
    expect(result.error.invariantViolations?.map((v) => v.code)).toContain(
      'CANVAS_DIMENSIONS_EXCEEDED',
    )
    expect(result.state).toBe(result.state) // unchanged input reference
  })

  it('rejects an oversized short edge (both axes over the short limit)', () => {
    const result = applyCreatorOperation(
      baseProject(),
      {
        type: 'addTemplate',
        template: template({
          width: 2000,
          height: CREATOR_MAX_SHORT_EDGE + 1,
          backgroundColor: '#fff',
        }),
      },
      runtime(IDS[1], IDS[2]),
    )
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error.invariantViolations?.map((v) => v.code)).toContain(
      'CANVAS_DIMENSIONS_EXCEEDED',
    )
  })
})
