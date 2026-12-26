import {
  isWithinCreatorDimensionLimits,
  MAX_ASSET_BYTES,
  readImageDimensions,
  type CreatorImageMediaType,
  type ImageDimensions,
} from '../../creator'

/** A PNG or JPEG binary that has been read, sniffed, and hashed for Creator. */
export interface PreparedImageAsset {
  readonly bytes: Uint8Array
  readonly mediaType: CreatorImageMediaType
  /** Lowercase 64-character hex SHA-256 of {@link bytes}. */
  readonly hash: string
  readonly fileName: string
  /** Pixel dimensions read straight from the header (already dimension-gated). */
  readonly dimensions: ImageDimensions
}

export type ImageAssetErrorCode =
  | 'ASSET_TOO_LARGE'
  | 'EMPTY_FILE'
  | 'UNSUPPORTED_IMAGE'
  | 'MALFORMED_IMAGE_HEADER'
  | 'IMAGE_DIMENSIONS_EXCEEDED'
  | 'READ_FAILED'
  | 'HASH_FAILED'

export interface ImageAssetError {
  readonly code: ImageAssetErrorCode
  readonly message: string
}

export type PrepareImageAssetResult =
  | { readonly ok: true; readonly asset: PreparedImageAsset }
  | { readonly ok: false; readonly error: ImageAssetError }

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const

/** Detects the media type from the leading bytes, never from a filename or a declared type. */
export function sniffImageMediaType(bytes: Uint8Array): CreatorImageMediaType | undefined {
  if (
    bytes.length >= PNG_SIGNATURE.length &&
    PNG_SIGNATURE.every((value, index) => bytes[index] === value)
  ) {
    return 'image/png'
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg'
  }
  return undefined
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  if (typeof globalThis.crypto?.subtle?.digest !== 'function') {
    throw new Error('Web Crypto SHA-256 is unavailable')
  }
  const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes.slice().buffer)
  return [...new Uint8Array(digest)]
    .map((value) => value.toString(16).padStart(2, '0'))
    .join('')
}

function fallbackName(mediaType: CreatorImageMediaType): string {
  return mediaType === 'image/png' ? 'image.png' : 'image.jpg'
}

/**
 * Reads an image file, verifies it is really PNG or JPEG from its own bytes, and
 * computes the real SHA-256 the Stage 2 export hash gate will re-check. Nothing
 * is registered here; the caller decides whether to adopt the result.
 */
export async function prepareImageAsset(file: Blob): Promise<PrepareImageAssetResult> {
  // Single-Asset ceiling — checked from the Blob size *before* any read, so an
  // oversized binary is never buffered, decoded or hashed. Shared by every
  // caller (ordinary Card-editor image add and Bulk Image import alike), so a
  // Project the normal UI builds can always still be written as `.cgnlp`.
  if (typeof file.size === 'number' && file.size > MAX_ASSET_BYTES) {
    return {
      ok: false,
      error: {
        code: 'ASSET_TOO_LARGE',
        message: `The image is ${file.size} bytes, over the ${MAX_ASSET_BYTES}-byte single-Asset limit`,
      },
    }
  }

  let bytes: Uint8Array
  try {
    bytes = new Uint8Array(await file.arrayBuffer())
  } catch {
    return { ok: false, error: { code: 'READ_FAILED', message: 'The image file could not be read' } }
  }
  if (bytes.byteLength === 0) {
    return { ok: false, error: { code: 'EMPTY_FILE', message: 'The image file is empty' } }
  }

  const mediaType = sniffImageMediaType(bytes)
  if (mediaType === undefined) {
    return {
      ok: false,
      error: { code: 'UNSUPPORTED_IMAGE', message: 'Only PNG and JPEG images are supported' },
    }
  }

  // Dimension gate straight from the header, before any decode path.
  const dimensions = readImageDimensions(bytes)
  if (dimensions === null) {
    return {
      ok: false,
      error: { code: 'MALFORMED_IMAGE_HEADER', message: 'The image header could not be read' },
    }
  }
  if (!isWithinCreatorDimensionLimits(dimensions.width, dimensions.height)) {
    return {
      ok: false,
      error: {
        code: 'IMAGE_DIMENSIONS_EXCEEDED',
        message: `The image is ${dimensions.width}x${dimensions.height}, exceeding the Creator dimension limit`,
      },
    }
  }

  let hash: string
  try {
    hash = await sha256Hex(bytes)
  } catch {
    return {
      ok: false,
      error: { code: 'HASH_FAILED', message: 'The image SHA-256 could not be computed' },
    }
  }

  const name =
    file instanceof File && file.name.trim().length > 0 ? file.name.trim() : fallbackName(mediaType)
  return { ok: true, asset: { bytes, mediaType, hash, fileName: name, dimensions } }
}
