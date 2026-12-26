/**
 * Decode lifecycle for a Card's referenced image. The preview renders on any
 * state; only `ready` (with every required asset present) permits a finished
 * PNG export.
 */
export type DecodeState =
  | { readonly status: 'idle' }
  | { readonly status: 'pending' }
  | { readonly status: 'ready'; readonly images: ReadonlyMap<string, ImageBitmap> }
  | { readonly status: 'error'; readonly message: string }

export type ExportImageBlock =
  | 'IMAGE_DECODE_PENDING'
  | 'IMAGE_DECODE_FAILED'
  | 'REQUIRED_IMAGE_UNAVAILABLE'

export type ExportImageAvailability =
  | { readonly ok: true }
  | { readonly ok: false; readonly code: ExportImageBlock; readonly message: string }

/**
 * The single source of truth for "may this plan be exported as a finished PNG?".
 * Used both for the disabled state of the Export button and inside the click
 * handler, so a stale UI, a synchronous click, or a programmatic call cannot
 * bypass it.
 *
 * - no image ops required -> always exportable
 * - decode idle/pending    -> IMAGE_DECODE_PENDING
 * - decode failed          -> IMAGE_DECODE_FAILED
 * - decode ready but a required asset is missing -> REQUIRED_IMAGE_UNAVAILABLE
 */
export function checkExportImages(
  requiredAssetIds: readonly string[],
  decode: DecodeState,
): ExportImageAvailability {
  if (requiredAssetIds.length === 0) return { ok: true }
  if (decode.status === 'idle' || decode.status === 'pending') {
    return { ok: false, code: 'IMAGE_DECODE_PENDING', message: 'the card image is still decoding' }
  }
  if (decode.status === 'error') {
    return { ok: false, code: 'IMAGE_DECODE_FAILED', message: decode.message }
  }
  const missing = requiredAssetIds.filter((id) => !decode.images.has(id))
  if (missing.length > 0) {
    return {
      ok: false,
      code: 'REQUIRED_IMAGE_UNAVAILABLE',
      message: `a required image is not available (${missing.length})`,
    }
  }
  return { ok: true }
}
