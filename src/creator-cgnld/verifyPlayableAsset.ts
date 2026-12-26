import { isWithinCreatorDimensionLimits, readImageDimensions } from '../creator'
import type { PlayableImageAsset, PlayableImageMediaType } from '../creator-playable/model'
import { CGNLD_IMPORT_LIMITS } from '../import/model'
import type { CgnldExportError } from './model'

export interface VerifiedPlayableAsset {
  readonly assetId: string
  readonly mediaType: PlayableImageMediaType
  readonly sha256: string
  readonly width: number
  readonly height: number
  /** The exact snapshot every check below ran against — also what gets written to the archive. */
  readonly bytes: Uint8Array
}

export type VerifyPlayableAssetResult =
  | { readonly ok: true; readonly result: VerifiedPlayableAsset }
  | { readonly ok: false; readonly error: CgnldExportError }

function fail(code: CgnldExportError['code'], message: string, assetId: string): VerifyPlayableAssetResult {
  return { ok: false, error: { code, message, assetId } }
}

/**
 * Re-verifies one Playable Asset from its own bytes before it is ever trusted
 * as `.cgnld` archive content. Stage 5.5's `bytes`/`sha256`/`width`/`height`
 * metadata is never copied into the manifest unchecked.
 *
 * TOCTOU defense: `asset.bytes` is copied into `snapshot` first, and every
 * later step (size, signature, dimensions, hash) runs against that same
 * snapshot — including the bytes eventually written to the archive — so a
 * runtime mutation of the original `Uint8Array` after this call started cannot
 * change what gets hashed or what gets written.
 */
export async function verifyPlayableAsset(
  asset: PlayableImageAsset,
  sha256: (bytes: Uint8Array) => Promise<string>,
): Promise<VerifyPlayableAssetResult> {
  const snapshot = asset.bytes.slice()

  if (asset.mediaType !== 'image/png') {
    return fail(
      'ASSET_MIME_MISMATCH',
      `Playable Asset ${asset.assetId} declares ${String(asset.mediaType)}, not image/png`,
      asset.assetId,
    )
  }

  if (snapshot.byteLength > CGNLD_IMPORT_LIMITS.maxEntryUncompressedBytes) {
    return fail(
      'ASSET_TOO_LARGE',
      `Playable Asset ${asset.assetId} is ${snapshot.byteLength} bytes, over the ${CGNLD_IMPORT_LIMITS.maxEntryUncompressedBytes}-byte single-entry limit`,
      asset.assetId,
    )
  }

  const dimensions = readImageDimensions(snapshot)
  if (dimensions === null) {
    return fail(
      'ASSET_PNG_INVALID',
      `Playable Asset ${asset.assetId} bytes are not a valid PNG (signature/IHDR)`,
      asset.assetId,
    )
  }

  if (dimensions.width !== asset.width || dimensions.height !== asset.height) {
    return fail(
      'ASSET_DIMENSIONS_MISMATCH',
      `Playable Asset ${asset.assetId} actual dimensions ${dimensions.width}x${dimensions.height} do not match stored ${asset.width}x${asset.height}`,
      asset.assetId,
    )
  }

  if (!isWithinCreatorDimensionLimits(dimensions.width, dimensions.height)) {
    return fail(
      'ASSET_DIMENSIONS_EXCEEDED',
      `Playable Asset ${asset.assetId} is ${dimensions.width}x${dimensions.height}, exceeding the Main/Creator dimension limit`,
      asset.assetId,
    )
  }

  let hash: string
  try {
    hash = await sha256(snapshot)
  } catch {
    return fail(
      'SERIALIZE_FAILED',
      `Playable Asset ${asset.assetId} SHA-256 could not be computed`,
      asset.assetId,
    )
  }
  if (hash !== asset.sha256) {
    return fail(
      'ASSET_HASH_MISMATCH',
      `Playable Asset ${asset.assetId} actual SHA-256 does not match its stored hash`,
      asset.assetId,
    )
  }

  return {
    ok: true,
    result: {
      assetId: asset.assetId,
      mediaType: 'image/png',
      sha256: hash,
      width: dimensions.width,
      height: dimensions.height,
      bytes: snapshot,
    },
  }
}
