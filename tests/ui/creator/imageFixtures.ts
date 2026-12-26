/**
 * Minimal but structurally valid PNG / JPEG byte arrays for tests: enough of a
 * real header for the Creator dimension gate (`readImageDimensions`) to parse
 * width/height, with a customisable tail so distinct fixtures hash differently.
 */

function be32(value: number): number[] {
  return [(value >>> 24) & 0xff, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff]
}

export function pngBytes(width = 4, height = 4, tail: readonly number[] = [1, 2, 3, 4]): Uint8Array {
  return new Uint8Array([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, // signature
    0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52, // IHDR length + type
    ...be32(width), ...be32(height), 0x08, 0x02, 0x00, 0x00, 0x00, // IHDR data
    ...tail,
  ])
}

export function jpegBytes(width = 4, height = 4, tail: readonly number[] = [1, 2, 3]): Uint8Array {
  return new Uint8Array([
    0xff, 0xd8, // SOI
    0xff, 0xc0, 0x00, 0x11, 0x08, // SOF0 marker + length + precision
    (height >> 8) & 0xff, height & 0xff,
    (width >> 8) & 0xff, width & 0xff,
    0x03, 0x01, 0x22, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01, // components
    ...tail,
  ])
}

export function pngFile(name = 'art.png', width = 4, height = 4): File {
  const bytes = pngBytes(width, height, [name.charCodeAt(0)])
  return new File([bytes.slice().buffer as ArrayBuffer], name, { type: 'image/png' })
}
