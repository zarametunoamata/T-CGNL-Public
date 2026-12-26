import { describe, expect, it } from 'vitest'
import { readImageDimensions } from '../../src/creator'

function be32(value: number): number[] {
  return [(value >>> 24) & 0xff, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff]
}

/** PNG: 8-byte signature + one IHDR chunk. `ihdrLength` defaults to the correct 13. */
function png(
  width: number,
  height: number,
  { ihdrLength = 13, truncateTo }: { ihdrLength?: number; truncateTo?: number } = {},
): Uint8Array {
  const bytes = [
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    ...be32(ihdrLength),
    0x49, 0x48, 0x44, 0x52,
    ...be32(width), ...be32(height),
    0x08, 0x02, 0x00, 0x00, 0x00,
  ]
  return new Uint8Array(truncateTo === undefined ? bytes : bytes.slice(0, truncateTo))
}

interface JpegSegment {
  marker: number
  /** Body bytes after the 2-byte length; length is written as body.length + 2. */
  body?: number[]
  /** Standalone markers carry no length/body. */
  standalone?: boolean
  /** Override the encoded length field (for truncated-length fixtures). */
  rawLength?: number
}

function jpeg(segments: JpegSegment[], { trailing = [] as number[] } = {}): Uint8Array {
  const out: number[] = [0xff, 0xd8, 0xff] // SOI + leading 0xff of the first marker
  let first = true
  for (const seg of segments) {
    if (!first) out.push(0xff)
    first = false
    out.push(seg.marker)
    if (seg.standalone) continue
    const body = seg.body ?? []
    const len = seg.rawLength ?? body.length + 2
    out.push((len >> 8) & 0xff, len & 0xff, ...body)
  }
  out.push(...trailing)
  return new Uint8Array(out)
}

const SOF0 = 0xc0
/** A valid SOF0 body: precision + height(2) + width(2) + 1 component (3 bytes). */
function sofBody(width: number, height: number): number[] {
  return [
    0x08,
    (height >> 8) & 0xff, height & 0xff,
    (width >> 8) & 0xff, width & 0xff,
    0x01, 0x01, 0x11, 0x00,
  ]
}

describe('Creator PNG header parser', () => {
  it('reads a well-formed IHDR', () => {
    expect(readImageDimensions(png(800, 600))).toEqual({ width: 800, height: 600 })
  })

  it('accepts an IHDR chunk length of exactly 13', () => {
    expect(readImageDimensions(png(1, 1, { ihdrLength: 13 }))).toEqual({ width: 1, height: 1 })
  })

  it('rejects an IHDR chunk length other than 13', () => {
    expect(readImageDimensions(png(800, 600, { ihdrLength: 12 }))).toBeNull()
    expect(readImageDimensions(png(800, 600, { ihdrLength: 25 }))).toBeNull()
  })

  it('rejects a truncated IHDR', () => {
    expect(readImageDimensions(png(800, 600, { truncateTo: 20 }))).toBeNull()
  })

  it('rejects a zero width', () => {
    expect(readImageDimensions(png(0, 600))).toBeNull()
  })

  it('rejects a zero height', () => {
    expect(readImageDimensions(png(800, 0))).toBeNull()
  })

  it('rejects a wrong chunk type where IHDR should be', () => {
    const bytes = png(800, 600)
    bytes[13] = 0x44 // corrupt 'IHDR'
    expect(readImageDimensions(bytes)).toBeNull()
  })
})

describe('Creator JPEG header parser', () => {
  it('reads a well-formed SOF0', () => {
    expect(readImageDimensions(jpeg([{ marker: SOF0, body: sofBody(640, 480) }]))).toEqual({
      width: 640,
      height: 480,
    })
  })

  it('reads a SOF after an APP0 segment', () => {
    expect(
      readImageDimensions(
        jpeg([
          { marker: 0xe0, body: [0x4a, 0x46, 0x49, 0x46, 0x00, 1, 1, 0, 0, 1, 0, 1, 0, 0] },
          { marker: SOF0, body: sofBody(320, 200) },
        ]),
      ),
    ).toEqual({ width: 320, height: 200 })
  })

  it('does not read a SOF that appears after EOI', () => {
    expect(
      readImageDimensions(jpeg([{ marker: 0xd9, standalone: true }, { marker: SOF0, body: sofBody(10, 10) }])),
    ).toBeNull()
  })

  it('does not read a SOF that appears after SOS', () => {
    expect(
      readImageDimensions(
        jpeg([
          { marker: 0xda, body: [0x01, 0x01, 0x00] },
          { marker: SOF0, body: sofBody(10, 10) },
        ]),
      ),
    ).toBeNull()
  })

  it('skips a TEM (FF01) standalone marker and reads the following SOF', () => {
    expect(
      readImageDimensions(
        jpeg([{ marker: 0x01, standalone: true }, { marker: SOF0, body: sofBody(48, 64) }]),
      ),
    ).toEqual({ width: 48, height: 64 })
  })

  it('reads a SOF in a header containing RST markers', () => {
    expect(
      readImageDimensions(
        jpeg([
          { marker: 0xd0, standalone: true },
          { marker: 0xd7, standalone: true },
          { marker: SOF0, body: sofBody(96, 128) },
        ]),
      ),
    ).toEqual({ width: 96, height: 128 })
  })

  it('rejects a truncated marker (0xff with no id)', () => {
    expect(readImageDimensions(new Uint8Array([0xff, 0xd8, 0xff]))).toBeNull()
  })

  it('rejects a truncated segment length', () => {
    // SOF marker followed by only one length byte.
    expect(readImageDimensions(new Uint8Array([0xff, 0xd8, 0xff, SOF0, 0x00]))).toBeNull()
  })

  it('rejects a segment length below 2', () => {
    expect(
      readImageDimensions(jpeg([{ marker: 0xe0, rawLength: 1, body: [] }, { marker: SOF0, body: sofBody(10, 10) }])),
    ).toBeNull()
  })

  it('rejects a SOF segment shorter than the minimum', () => {
    expect(readImageDimensions(jpeg([{ marker: SOF0, body: [0x08, 0, 10, 0] }]))).toBeNull()
  })

  it('rejects a SOF whose declared length runs past the buffer', () => {
    expect(
      readImageDimensions(jpeg([{ marker: SOF0, rawLength: 200, body: sofBody(10, 10) }])),
    ).toBeNull()
  })

  it('rejects a SOF with a zero dimension', () => {
    expect(readImageDimensions(jpeg([{ marker: SOF0, body: sofBody(0, 10) }]))).toBeNull()
    expect(readImageDimensions(jpeg([{ marker: SOF0, body: sofBody(10, 0) }]))).toBeNull()
  })

  it('rejects a non-JPEG / malformed input', () => {
    expect(readImageDimensions(new Uint8Array([0xff, 0xd8, 0x00, 0x00]))).toBeNull()
    expect(readImageDimensions(new Uint8Array([1, 2, 3, 4, 5]))).toBeNull()
  })
})
