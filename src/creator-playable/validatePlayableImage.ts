import { isWithinCreatorDimensionLimits, readImageDimensions } from '../creator'
import type { PlayableDeckBuildError } from './model'

export interface ValidatedFinishedPng {
  readonly bytes: Uint8Array
  readonly width: number
  readonly height: number
  readonly sha256: string
}

export type ValidateFinishedPngResult =
  | { readonly ok: true; readonly result: ValidatedFinishedPng }
  | { readonly ok: false; readonly error: PlayableDeckBuildError }

/**
 * Re-verifies a finished-card PNG from its own final bytes rather than trusting
 * the Renderer's Blob at face value. Checks, in order: declared MIME
 * `image/png`, a real PNG signature + IHDR (via the same header parser the
 * Creator/Main dimension gates use — malformed headers are rejected there),
 * the shared Creator/Main dimension limit, and finally the real SHA-256 of
 * these exact bytes (never a source Asset's hash).
 */
export async function validateFinishedPng(
  blob: Blob,
  sha256: (bytes: Uint8Array) => Promise<string>,
): Promise<ValidateFinishedPngResult> {
  if (blob.type !== 'image/png') {
    return {
      ok: false,
      error: {
        code: 'PNG_INVALID',
        message: `Finished render MIME was "${blob.type || '(none)'}", not image/png`,
      },
    }
  }

  let bytes: Uint8Array
  try {
    bytes = new Uint8Array(await blob.arrayBuffer())
  } catch {
    return { ok: false, error: { code: 'PNG_INVALID', message: 'Finished PNG bytes could not be read' } }
  }

  const dimensions = readImageDimensions(bytes)
  if (dimensions === null) {
    return {
      ok: false,
      error: { code: 'PNG_INVALID', message: 'Finished bytes are not a valid PNG (signature/IHDR)' },
    }
  }
  if (!isWithinCreatorDimensionLimits(dimensions.width, dimensions.height)) {
    return {
      ok: false,
      error: {
        code: 'PNG_DIMENSIONS_EXCEEDED',
        message: `Finished PNG is ${dimensions.width}x${dimensions.height}, exceeding the Creator/Main dimension limit`,
      },
    }
  }

  let hash: string
  try {
    hash = await sha256(bytes)
  } catch {
    return { ok: false, error: { code: 'HASH_FAILED', message: 'Finished PNG SHA-256 could not be computed' } }
  }

  return {
    ok: true,
    result: { bytes, width: dimensions.width, height: dimensions.height, sha256: hash },
  }
}
