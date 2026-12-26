import { describe, expect, it } from 'vitest'
import { readCgnldImageDimensions } from '../../src/import/assets'
import { readImageDimensions } from '../../src/creator/imageDimensions'

function be32(value: number): number[] {
  return [(value >>> 24) & 0xff, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff]
}

function png(width: number, height: number, opts: { ihdrLength?: number; truncateTo?: number } = {}): Uint8Array {
  const bytes = [
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    ...be32(opts.ihdrLength ?? 13),
    0x49, 0x48, 0x44, 0x52,
    ...be32(width), ...be32(height),
    0x08, 0x02, 0x00, 0x00, 0x00,
  ]
  return new Uint8Array(opts.truncateTo === undefined ? bytes : bytes.slice(0, opts.truncateTo))
}

function jpeg(parts: Array<{ marker: number; body?: number[]; standalone?: boolean; rawLength?: number }>): Uint8Array {
  const out: number[] = [0xff, 0xd8, 0xff]
  let first = true
  for (const p of parts) {
    if (!first) out.push(0xff)
    first = false
    out.push(p.marker)
    if (p.standalone) continue
    const body = p.body ?? []
    const len = p.rawLength ?? body.length + 2
    out.push((len >> 8) & 0xff, len & 0xff, ...body)
  }
  return new Uint8Array(out)
}

function sof(width: number, height: number, marker = 0xc0) {
  return { marker, body: [0x08, (height >> 8) & 0xff, height & 0xff, (width >> 8) & 0xff, width & 0xff, 0x01, 0x01, 0x11, 0x00] }
}

const PNG_CASES: Array<[string, Uint8Array]> = [
  ['png valid', png(640, 480)],
  ['png ihdr length 12', png(640, 480, { ihdrLength: 12 })],
  ['png ihdr length 25', png(640, 480, { ihdrLength: 25 })],
  ['png truncated', png(640, 480, { truncateTo: 19 })],
  ['png width 0', png(0, 480)],
  ['png height 0', png(640, 0)],
  ['png junk', new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])],
]

const JPEG_CASES: Array<[string, Uint8Array]> = [
  ['jpeg valid sof0', jpeg([sof(320, 240)])],
  ['jpeg app0 then sof', jpeg([{ marker: 0xe0, body: [1, 2, 3, 4] }, sof(100, 50)])],
  ['jpeg eoi then sof', jpeg([{ marker: 0xd9, standalone: true }, sof(10, 10)])],
  ['jpeg sos then sof', jpeg([{ marker: 0xda, body: [1, 1, 0] }, sof(10, 10)])],
  ['jpeg tem then sof', jpeg([{ marker: 0x01, standalone: true }, sof(64, 48)])],
  ['jpeg rst then sof', jpeg([{ marker: 0xd3, standalone: true }, sof(70, 90)])],
  ['jpeg truncated marker', new Uint8Array([0xff, 0xd8, 0xff])],
  ['jpeg truncated length', new Uint8Array([0xff, 0xd8, 0xff, 0xc0, 0x00])],
  ['jpeg segment length < 2', jpeg([{ marker: 0xe0, rawLength: 1 }, sof(10, 10)])],
  ['jpeg sof too short', jpeg([{ marker: 0xc0, body: [8, 0, 10, 0] }])],
  ['jpeg sof length past buffer', jpeg([{ marker: 0xc0, rawLength: 200, body: [8, 0, 10, 0, 10, 1] }])],
  ['jpeg sof width 0', jpeg([sof(0, 10)])],
  ['jpeg sof height 0', jpeg([sof(10, 0)])],
  ['jpeg junk', new Uint8Array([0xff, 0xd8, 0x00, 0x00, 0x00])],
]

/** The effective decision: does this header yield a usable positive dimension? */
function creatorAccepts(bytes: Uint8Array): boolean {
  return readImageDimensions(bytes) !== null
}

function bodyAccepts(bytes: Uint8Array, mime: 'image/png' | 'image/jpeg'): boolean {
  const dims = readCgnldImageDimensions(bytes, mime)
  return dims !== undefined && dims.width > 0 && dims.height > 0
}

describe('Creator image header parser vs body src/import parser — differential', () => {
  it.each(PNG_CASES)('PNG: %s — same accept/reject and same dimensions', (_name, bytes) => {
    const creator = readImageDimensions(bytes)
    const body = readCgnldImageDimensions(bytes, 'image/png')
    expect(creatorAccepts(bytes)).toBe(bodyAccepts(bytes, 'image/png'))
    if (creator !== null && body !== undefined && body.width > 0 && body.height > 0) {
      expect(creator).toEqual(body)
    }
  })

  it.each(JPEG_CASES)('JPEG: %s — same accept/reject and same dimensions', (_name, bytes) => {
    const creator = readImageDimensions(bytes)
    const body = readCgnldImageDimensions(bytes, 'image/jpeg')
    expect(creatorAccepts(bytes)).toBe(bodyAccepts(bytes, 'image/jpeg'))
    if (creator !== null && body !== undefined && body.width > 0 && body.height > 0) {
      expect(creator).toEqual(body)
    }
  })
})
