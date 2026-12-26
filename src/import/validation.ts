import { asAssetId, asContentId, type AssetId, type CardContent, type ContentId } from '../core'
import { isSafeArchivePath, type CgnldArchiveContents } from './archive'
import { importIssue } from './errors'
import type { NormalizedCgnldAsset, NormalizedCgnldPackage } from './model'

type JsonObject = Record<string, unknown>

function isJsonObject(value: unknown): value is JsonObject {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function ownValue(object: JsonObject, key: string): unknown {
  return Object.hasOwn(object, key) ? object[key] : undefined
}

function parseJson(bytes: Uint8Array, entryName: string): unknown {
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    return JSON.parse(text.startsWith('\uFEFF') ? text.slice(1) : text) as unknown
  } catch {
    importIssue('MALFORMED_JSON', `Malformed UTF-8 JSON: ${entryName}`, { entryName })
  }
}

function nonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

function isSha256(value: string): boolean {
  return /^[0-9a-f]{64}$/u.test(value)
}

function isImageMimeType(value: string): boolean {
  return /^image\/[A-Za-z0-9!#$%&'*+.^_`|~-]+$/iu.test(value)
}

function validateManifest(
  raw: unknown,
  archive: CgnldArchiveContents,
): { readonly deckName: string; readonly assets: readonly NormalizedCgnldAsset[] } {
  if (!isJsonObject(raw)) {
    importIssue('INVALID_MANIFEST', 'manifest.json must contain an object')
  }
  if (ownValue(raw, 'formatId') !== 'cgnl-deck') {
    importIssue('INVALID_FORMAT_ID', 'manifest.formatId must be "cgnl-deck"')
  }
  if (ownValue(raw, 'formatVersion') !== 1) {
    importIssue('UNSUPPORTED_FORMAT_VERSION', 'Only .cgnld formatVersion 1 is supported')
  }

  const deckName = ownValue(raw, 'deckName')
  if (!nonEmptyString(deckName)) {
    importIssue('INVALID_DECK_NAME', 'manifest.deckName must be a non-whitespace string')
  }

  const rawAssets = ownValue(raw, 'assets')
  if (!Array.isArray(rawAssets)) {
    importIssue('INVALID_MANIFEST', 'manifest.assets must be an array')
  }

  const assets: NormalizedCgnldAsset[] = []
  const assetIds = new Set<string>()
  for (const rawAsset of rawAssets) {
    if (!isJsonObject(rawAsset)) {
      importIssue('INVALID_ASSET', 'Every manifest asset must be an object')
    }

    const rawAssetId = ownValue(rawAsset, 'assetId')
    const kind = ownValue(rawAsset, 'kind')
    const path = ownValue(rawAsset, 'path')
    const mimeType = ownValue(rawAsset, 'mimeType')
    const sha256 = ownValue(rawAsset, 'sha256')
    if (
      !nonEmptyString(rawAssetId) ||
      kind !== 'image' ||
      !nonEmptyString(path) ||
      !nonEmptyString(mimeType) ||
      !nonEmptyString(sha256) ||
      !isImageMimeType(mimeType) ||
      !isSha256(sha256) ||
      !isSafeArchivePath(path) ||
      !path.startsWith('assets/') ||
      path.endsWith('/')
    ) {
      importIssue('INVALID_ASSET', 'Asset fields, metadata format, or package path are invalid')
    }
    if (assetIds.has(rawAssetId)) {
      importIssue('DUPLICATE_ASSET_ID', `Duplicate assetId: ${rawAssetId}`)
    }
    assetIds.add(rawAssetId)
    if (!archive.files.has(path)) {
      importIssue('MISSING_ASSET_FILE', `Missing asset file: ${path}`, { entryName: path })
    }

    assets.push(
      Object.freeze({
        assetId: asAssetId(rawAssetId),
        kind,
        path,
        mimeType,
        sha256,
      }),
    )
  }

  return Object.freeze({ deckName, assets: Object.freeze(assets) })
}

function validateCards(
  raw: unknown,
  knownAssetIds: ReadonlySet<string>,
): readonly CardContent[] {
  if (!isJsonObject(raw) || !Array.isArray(ownValue(raw, 'cards'))) {
    importIssue('INVALID_CARD', 'cards.json must contain a cards array')
  }

  const rawCards = ownValue(raw, 'cards') as unknown[]
  const contents: CardContent[] = []
  const contentIds = new Set<string>()
  for (const rawCard of rawCards) {
    if (!isJsonObject(rawCard)) {
      importIssue('INVALID_CARD', 'Every card must be an object')
    }

    const rawContentId = ownValue(rawCard, 'contentId')
    const name = ownValue(rawCard, 'name')
    const images = ownValue(rawCard, 'images')
    const primaryImageIndex = ownValue(rawCard, 'primaryImageIndex')
    if (!nonEmptyString(rawContentId) || !Array.isArray(images)) {
      importIssue('INVALID_CARD', 'Card contentId and images are invalid')
    }
    if (!nonEmptyString(name)) {
      importIssue('INVALID_CARD_NAME', `Card name is invalid: ${String(rawContentId)}`)
    }
    if (contentIds.has(rawContentId)) {
      importIssue('DUPLICATE_CONTENT_ID', `Duplicate contentId: ${rawContentId}`)
    }
    contentIds.add(rawContentId)

    if (!images.every((assetId): assetId is string => nonEmptyString(assetId))) {
      importIssue('INVALID_CARD', `Card images must contain assetId strings: ${rawContentId}`)
    }
    for (const assetId of images) {
      if (!knownAssetIds.has(assetId)) {
        importIssue(
          'BROKEN_ASSET_REFERENCE',
          `Card ${rawContentId} references unknown asset ${assetId}`,
        )
      }
    }

    let imageAssetId: AssetId | undefined
    if (images.length === 0) {
      if (primaryImageIndex !== null) {
        importIssue(
          'INVALID_PRIMARY_IMAGE_INDEX',
          `Card ${rawContentId} must use null primaryImageIndex without images`,
        )
      }
    } else {
      if (
        !Number.isInteger(primaryImageIndex) ||
        (primaryImageIndex as number) < 0 ||
        (primaryImageIndex as number) >= images.length
      ) {
        importIssue(
          'INVALID_PRIMARY_IMAGE_INDEX',
          `Card ${rawContentId} has an invalid primaryImageIndex`,
        )
      }
      imageAssetId = asAssetId(images[primaryImageIndex as number])
    }

    const content: CardContent = imageAssetId
      ? {
          contentId: asContentId(rawContentId),
          name,
          imageAssetId,
          notes: Object.freeze([]),
        }
      : {
          contentId: asContentId(rawContentId),
          name,
          notes: Object.freeze([]),
        }
    contents.push(Object.freeze(content))
  }

  return Object.freeze(contents)
}

function validateDeck(raw: unknown, knownContentIds: ReadonlySet<string>): readonly ContentId[] {
  if (!isJsonObject(raw) || !Array.isArray(ownValue(raw, 'entries'))) {
    importIssue('INVALID_DECK', 'deck.json must contain an entries array')
  }

  const rawEntries = ownValue(raw, 'entries') as unknown[]
  const entries: ContentId[] = []
  for (const rawContentId of rawEntries) {
    if (!nonEmptyString(rawContentId)) {
      importIssue('INVALID_DECK', 'Every deck entry must be a contentId string')
    }
    if (!knownContentIds.has(rawContentId)) {
      importIssue('BROKEN_DECK_REFERENCE', `Deck references unknown content ${rawContentId}`)
    }
    entries.push(asContentId(rawContentId))
  }
  return Object.freeze(entries)
}

export function normalizeCgnldArchive(
  archive: CgnldArchiveContents,
): NormalizedCgnldPackage {
  const manifestBytes = archive.jsonBytes.get('manifest.json')
  const cardsBytes = archive.jsonBytes.get('cards.json')
  const deckBytes = archive.jsonBytes.get('deck.json')
  if (!manifestBytes || !cardsBytes || !deckBytes) {
    importIssue('MISSING_REQUIRED_ENTRY', 'A required JSON entry could not be read')
  }

  const manifest = validateManifest(parseJson(manifestBytes, 'manifest.json'), archive)
  const assetIds = new Set(manifest.assets.map((asset) => String(asset.assetId)))
  const cardContents = validateCards(parseJson(cardsBytes, 'cards.json'), assetIds)
  const contentIds = new Set(cardContents.map((content) => String(content.contentId)))
  const deckEntries = validateDeck(parseJson(deckBytes, 'deck.json'), contentIds)

  return Object.freeze({
    deckName: manifest.deckName,
    assets: manifest.assets,
    cardContents,
    deckEntries,
  })
}
