import type { AssetId } from '../core'
import { decodeBrowserImage } from './browserImageDecoder'
import type { CgnldArchiveContents } from './archive'
import {
  CGNLD_IMAGE_LIMITS,
  type CgnldImageDecoder,
  type CgnldImageDimensions,
  type CgnldImportWarning,
  type CgnldRuntimeAsset,
  type CgnldRuntimeAssetRegistry,
  type NormalizedCgnldAsset,
  type SupportedCgnldImageMimeType,
} from './model'

const PNG_SIGNATURE = Object.freeze([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const JPEG_START_OF_FRAME_MARKERS = new Set([
  0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf,
])

interface AssetValidationResult {
  readonly warnings: readonly CgnldImportWarning[]
  readonly runtimeAssets: CgnldRuntimeAssetRegistry
}

function hasPrefix(bytes: Uint8Array, prefix: readonly number[]): boolean {
  return bytes.length >= prefix.length && prefix.every((value, index) => bytes[index] === value)
}

export function sniffCgnldImageMimeType(
  bytes: Uint8Array,
): SupportedCgnldImageMimeType | undefined {
  if (hasPrefix(bytes, PNG_SIGNATURE)) return 'image/png'
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg'
  }
  return undefined
}

function readPngDimensions(bytes: Uint8Array): CgnldImageDimensions | undefined {
  if (!hasPrefix(bytes, PNG_SIGNATURE) || bytes.length < 24) return undefined
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (
    view.getUint32(8, false) !== 13 ||
    bytes[12] !== 0x49 ||
    bytes[13] !== 0x48 ||
    bytes[14] !== 0x44 ||
    bytes[15] !== 0x52
  ) {
    return undefined
  }
  return { width: view.getUint32(16, false), height: view.getUint32(20, false) }
}

function readJpegDimensions(bytes: Uint8Array): CgnldImageDimensions | undefined {
  if (sniffCgnldImageMimeType(bytes) !== 'image/jpeg') return undefined

  let offset = 2
  while (offset < bytes.length) {
    while (offset < bytes.length && bytes[offset] !== 0xff) offset += 1
    while (offset < bytes.length && bytes[offset] === 0xff) offset += 1
    if (offset >= bytes.length) return undefined

    const marker = bytes[offset]
    offset += 1
    if (marker === 0xd9 || marker === 0xda) return undefined
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue
    if (offset + 2 > bytes.length) return undefined

    const segmentLength = bytes[offset] * 0x100 + bytes[offset + 1]
    if (segmentLength < 2 || offset + segmentLength > bytes.length) return undefined
    if (JPEG_START_OF_FRAME_MARKERS.has(marker)) {
      if (segmentLength < 8) return undefined
      const height = bytes[offset + 3] * 0x100 + bytes[offset + 4]
      const width = bytes[offset + 5] * 0x100 + bytes[offset + 6]
      return { width, height }
    }
    offset += segmentLength
  }
  return undefined
}

export function readCgnldImageDimensions(
  bytes: Uint8Array,
  mimeType: SupportedCgnldImageMimeType,
): CgnldImageDimensions | undefined {
  return mimeType === 'image/png' ? readPngDimensions(bytes) : readJpegDimensions(bytes)
}

function validDimensions(dimensions: CgnldImageDimensions): boolean {
  return (
    Number.isSafeInteger(dimensions.width) &&
    Number.isSafeInteger(dimensions.height) &&
    dimensions.width > 0 &&
    dimensions.height > 0
  )
}

export function exceedsCgnldImageDimensions(dimensions: CgnldImageDimensions): boolean {
  const longSide = Math.max(dimensions.width, dimensions.height)
  const shortSide = Math.min(dimensions.width, dimensions.height)
  return (
    longSide > CGNLD_IMAGE_LIMITS.maxLongSidePixels ||
    shortSide > CGNLD_IMAGE_LIMITS.maxShortSidePixels
  )
}

async function sha256(bytes: Uint8Array): Promise<string> {
  if (typeof globalThis.crypto?.subtle?.digest !== 'function') {
    throw new Error('Web Crypto SHA-256 is unavailable')
  }
  const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes.slice().buffer)
  return [...new Uint8Array(digest)]
    .map((value) => value.toString(16).padStart(2, '0'))
    .join('')
}

function warning(
  code: CgnldImportWarning['code'],
  asset: NormalizedCgnldAsset,
  details: Omit<Partial<CgnldImportWarning>, 'code' | 'assetId' | 'path'> = {},
): CgnldImportWarning {
  return Object.freeze({ code, assetId: asset.assetId, path: asset.path, ...details })
}

function createRuntimeAssetRegistry(
  assets: readonly CgnldRuntimeAsset[],
): CgnldRuntimeAssetRegistry {
  const registry = Object.create(null) as Record<string, CgnldRuntimeAsset>
  for (const asset of assets) {
    Object.defineProperty(registry, asset.assetId, {
      value: asset,
      enumerable: true,
      configurable: false,
      writable: false,
    })
  }
  return Object.freeze(registry)
}

function hasWarningsForAsset(
  warnings: readonly CgnldImportWarning[],
  assetId: AssetId,
): boolean {
  return warnings.some((item) => item.assetId === assetId)
}

export async function validateCgnldAssets(
  assets: readonly NormalizedCgnldAsset[],
  archive: CgnldArchiveContents,
  decodeImage: CgnldImageDecoder = decodeBrowserImage,
): Promise<AssetValidationResult> {
  const warnings: CgnldImportWarning[] = []
  const runtimeAssets: CgnldRuntimeAsset[] = []

  for (const asset of assets) {
    const archiveBytes = archive.fileBytes.get(asset.path)
    if (!archiveBytes) continue
    const bytes = archiveBytes.slice()

    const detectedMimeType = sniffCgnldImageMimeType(bytes)
    const declaredSupported = asset.mimeType === 'image/png' || asset.mimeType === 'image/jpeg'
    if (!declaredSupported || detectedMimeType === undefined) {
      warnings.push(
        warning('ASSET_UNSUPPORTED_IMAGE_FORMAT', asset, {
          declaredMimeType: asset.mimeType,
          detectedMimeType,
        }),
      )
    }
    if (detectedMimeType !== undefined && detectedMimeType !== asset.mimeType) {
      warnings.push(
        warning('ASSET_MIME_MISMATCH', asset, {
          declaredMimeType: asset.mimeType,
          detectedMimeType,
        }),
      )
    }
    if ((await sha256(bytes)) !== asset.sha256) {
      warnings.push(warning('ASSET_HASH_MISMATCH', asset))
    }

    if (detectedMimeType === undefined) continue
    const headerDimensions = readCgnldImageDimensions(bytes, detectedMimeType)
    if (!headerDimensions || !validDimensions(headerDimensions)) {
      warnings.push(
        warning('ASSET_DECODE_FAILED', asset, {
          declaredMimeType: asset.mimeType,
          detectedMimeType,
        }),
      )
      continue
    }
    if (exceedsCgnldImageDimensions(headerDimensions)) {
      warnings.push(
        warning('ASSET_DIMENSIONS_EXCEEDED', asset, {
          declaredMimeType: asset.mimeType,
          detectedMimeType,
          ...headerDimensions,
        }),
      )
      continue
    }
    if (hasWarningsForAsset(warnings, asset.assetId)) continue

    let decodedDimensions: CgnldImageDimensions
    try {
      decodedDimensions = await decodeImage(bytes.slice(), detectedMimeType)
    } catch {
      warnings.push(
        warning('ASSET_DECODE_FAILED', asset, {
          declaredMimeType: asset.mimeType,
          detectedMimeType,
        }),
      )
      continue
    }

    if (
      !validDimensions(decodedDimensions) ||
      decodedDimensions.width !== headerDimensions.width ||
      decodedDimensions.height !== headerDimensions.height
    ) {
      warnings.push(
        warning('ASSET_DECODE_FAILED', asset, {
          declaredMimeType: asset.mimeType,
          detectedMimeType,
          width: decodedDimensions.width,
          height: decodedDimensions.height,
        }),
      )
      continue
    }
    if (exceedsCgnldImageDimensions(decodedDimensions)) {
      warnings.push(
        warning('ASSET_DIMENSIONS_EXCEEDED', asset, {
          declaredMimeType: asset.mimeType,
          detectedMimeType,
          ...decodedDimensions,
        }),
      )
      continue
    }

    runtimeAssets.push(
      Object.freeze({
        assetId: asset.assetId,
        mimeType: detectedMimeType,
        ...decodedDimensions,
        bytes,
      }),
    )
  }

  return Object.freeze({
    warnings: Object.freeze(warnings),
    runtimeAssets: createRuntimeAssetRegistry(runtimeAssets),
  })
}
