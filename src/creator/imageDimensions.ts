/**
 * Pixel-dimension limits for Creator α ver.1, aligned with the body import
 * ceilings. Orientation is irrelevant: the long edge and short edge are each
 * capped, whichever axis they fall on.
 *
 *   max(width, height) <= CREATOR_MAX_LONG_EDGE
 *   min(width, height) <= CREATOR_MAX_SHORT_EDGE
 *
 * The same numbers gate Template/customLayout canvases, freshly registered
 * image Assets, and Assets restored from an imported `.cgnlp`.
 */
export const CREATOR_MAX_LONG_EDGE = 2640
export const CREATOR_MAX_SHORT_EDGE = 1890

export interface ImageDimensions {
  readonly width: number
  readonly height: number
}

/** The logical canvas long edge a bulk image-drop card is normalised to. */
export const IMAGE_CARD_LONG_EDGE = 1039

/**
 * The logical card-canvas size for a bulk image-drop card whose "縦横比に合わせる"
 * option is on: the source picture's aspect ratio, scaled so the long edge is
 * {@link IMAGE_CARD_LONG_EDGE}. Deterministic, integer, minimum 1px, and well
 * inside the Creator dimension limits. Non-finite / non-positive inputs are
 * clamped to 1 first so the result is always valid.
 */
export function normalizeCanvasFromImageDimensions(
  width: number,
  height: number,
): ImageDimensions {
  const w = Number.isFinite(width) && width > 0 ? width : 1
  const h = Number.isFinite(height) && height > 0 ? height : 1
  if (w >= h) {
    return {
      width: IMAGE_CARD_LONG_EDGE,
      height: Math.max(1, Math.round((h / w) * IMAGE_CARD_LONG_EDGE)),
    }
  }
  return {
    width: Math.max(1, Math.round((w / h) * IMAGE_CARD_LONG_EDGE)),
    height: IMAGE_CARD_LONG_EDGE,
  }
}

/** True when `width`/`height` are finite, positive, and inside the α limits. */
export function isWithinCreatorDimensionLimits(width: number, height: number): boolean {
  if (
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    width <= 0 ||
    height <= 0
  ) {
    return false
  }
  const longEdge = Math.max(width, height)
  const shortEdge = Math.min(width, height)
  return longEdge <= CREATOR_MAX_LONG_EDGE && shortEdge <= CREATOR_MAX_SHORT_EDGE
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const

/**
 * PNG width/height from the IHDR chunk. Matches the body `src/import/assets.ts`
 * parser: the signature, an IHDR chunk-length field of exactly 13, the `IHDR`
 * type, and at least 24 bytes. Additionally rejects a zero dimension.
 */
function readPngDimensions(bytes: Uint8Array): ImageDimensions | null {
  if (bytes.length < 24) return null
  if (!PNG_SIGNATURE.every((value, index) => bytes[index] === value)) return null
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (
    view.getUint32(8, false) !== 13 || // IHDR chunk length must be 13
    bytes[12] !== 0x49 ||
    bytes[13] !== 0x48 ||
    bytes[14] !== 0x44 ||
    bytes[15] !== 0x52 // 'IHDR'
  ) {
    return null
  }
  const width = view.getUint32(16, false)
  const height = view.getUint32(20, false)
  if (width === 0 || height === 0) return null
  return { width, height }
}

const JPEG_SOF_MARKERS = new Set([
  0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf,
])

/**
 * JPEG width/height from the first SOF marker. Mirrors the body
 * `src/import/assets.ts` scanner: stop at EOI (`FFD9`) and SOS (`FFDA`), treat
 * TEM (`FF01`) and RST0..7 as standalone (no length), require a full 2-byte
 * segment length that stays in bounds, and require a SOF segment of at least 8
 * bytes. Additionally rejects a zero dimension.
 */
function readJpegDimensions(bytes: Uint8Array): ImageDimensions | null {
  if (bytes.length < 3 || bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes[2] !== 0xff) {
    return null
  }

  let offset = 2
  while (offset < bytes.length) {
    while (offset < bytes.length && bytes[offset] !== 0xff) offset += 1
    while (offset < bytes.length && bytes[offset] === 0xff) offset += 1
    if (offset >= bytes.length) return null

    const marker = bytes[offset]
    offset += 1
    if (marker === 0xd9 || marker === 0xda) return null // EOI / SOS: no SOF was found
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue // TEM / RSTn standalone
    if (offset + 2 > bytes.length) return null

    const segmentLength = bytes[offset] * 0x100 + bytes[offset + 1]
    if (segmentLength < 2 || offset + segmentLength > bytes.length) return null

    if (JPEG_SOF_MARKERS.has(marker)) {
      if (segmentLength < 8) return null
      const height = bytes[offset + 3] * 0x100 + bytes[offset + 4]
      const width = bytes[offset + 5] * 0x100 + bytes[offset + 6]
      if (width === 0 || height === 0) return null
      return { width, height }
    }
    offset += segmentLength
  }
  return null
}

/**
 * Reads pixel dimensions straight from a PNG IHDR chunk or a JPEG SOF marker,
 * without decoding the image. Returns `null` when the header is not a
 * recognisable PNG/JPEG or its dimension fields are malformed.
 */
export function readImageDimensions(bytes: Uint8Array): ImageDimensions | null {
  return readPngDimensions(bytes) ?? readJpegDimensions(bytes)
}
