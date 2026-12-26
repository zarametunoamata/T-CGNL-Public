import {
  inspectCreatorProject,
  isWithinCreatorDimensionLimits,
  readImageDimensions,
  CREATOR_PROJECT_FORMAT_VERSION,
  type CreatorAsset,
  type CreatorAssetId,
  type CreatorCardContent,
  type CreatorDeckEntry,
  type CreatorFieldDefinition,
  type CreatorProject,
  type CreatorTemplate,
} from '../creator'
import { freezeCreatorProject } from '../creator/model'
import { createRecord } from '../creator/record'
import { readCgnlpArchive } from './archive'
import { CgnlpImportIssue, importIssue } from './errors'
import { migrateV1ToV2 } from './migrateV1ToV2'
import { classifyV1Violations, validateV1Project } from './validateV1Project'
import type {
  CgnlpImportFailure,
  CgnlpImportResult,
  CgnlpImportSource,
  SupportedCreatorImageMediaType,
} from './model'
import {
  parseAssets,
  parseCards,
  parseDeck,
  parseFields,
  parseProjectMeta,
  parseTemplates,
  type ParsedAsset,
  type ParsedCards,
  type ParsedDeck,
  type ParsedProjectMeta,
  type V1FieldLabelCollector,
} from './schema'

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const

function failure(issue: CgnlpImportIssue): CgnlpImportFailure {
  return Object.freeze({ ok: false, error: issue.detail })
}

function requireEntry(fileBytes: ReadonlyMap<string, Uint8Array>, name: string): Uint8Array {
  const bytes = fileBytes.get(name)
  if (!bytes) importIssue('MISSING_REQUIRED_ENTRY', `Missing required entry: ${name}`, { entry: name })
  return bytes
}

function assetExtension(mediaType: SupportedCreatorImageMediaType): string {
  return mediaType === 'image/png' ? 'png' : 'jpg'
}

function sniffImageMediaType(bytes: Uint8Array): SupportedCreatorImageMediaType | undefined {
  if (bytes.length >= PNG_SIGNATURE.length && PNG_SIGNATURE.every((v, i) => bytes[i] === v)) {
    return 'image/png'
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg'
  }
  return undefined
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  if (typeof globalThis.crypto?.subtle?.digest !== 'function') {
    importIssue('INTERNAL_IMPORT_ERROR', 'Web Crypto SHA-256 is unavailable in this runtime')
  }
  const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes.slice().buffer)
  return [...new Uint8Array(digest)].map((value) => value.toString(16).padStart(2, '0')).join('')
}

function crossValidate(
  templates: readonly CreatorTemplate[],
  cards: ParsedCards,
  deck: ParsedDeck,
  assets: readonly ParsedAsset[],
): void {
  const templateIds = new Set<string>()
  for (const template of templates) {
    if (templateIds.has(template.templateId)) {
      importIssue('INVALID_SCHEMA', `Duplicate templateId: ${String(template.templateId)}`, {
        entry: 'templates.json',
      })
    }
    templateIds.add(template.templateId)
  }

  const assetIds = new Set<string>()
  for (const asset of assets) {
    if (assetIds.has(asset.assetId)) {
      importIssue('INVALID_SCHEMA', `Duplicate assetId: ${String(asset.assetId)}`, {
        entry: 'assets.json',
      })
    }
    assetIds.add(asset.assetId)
  }

  const cardIds = new Set<string>()
  for (const card of cards.cards) {
    if (cardIds.has(card.cardContentId)) {
      importIssue('INVALID_SCHEMA', `Duplicate cardContentId: ${String(card.cardContentId)}`, {
        entry: 'cards.json',
      })
    }
    cardIds.add(card.cardContentId)
  }

  const cardOrderSet = new Set<string>()
  for (const id of cards.cardOrder) {
    if (cardOrderSet.has(id)) {
      importIssue('BROKEN_REFERENCE', `cardOrder contains a duplicate: ${String(id)}`, {
        entry: 'cards.json',
      })
    }
    cardOrderSet.add(id)
    if (!cardIds.has(id)) {
      importIssue('BROKEN_REFERENCE', `cardOrder references an unknown card: ${String(id)}`, {
        entry: 'cards.json',
      })
    }
  }
  for (const id of cardIds) {
    if (!cardOrderSet.has(id)) {
      importIssue('BROKEN_REFERENCE', `card ${id} is missing from cardOrder`, { entry: 'cards.json' })
    }
  }

  for (const card of cards.cards) {
    if (card.imageAssetId !== null && !assetIds.has(card.imageAssetId)) {
      importIssue(
        'BROKEN_REFERENCE',
        `card ${String(card.cardContentId)} references an unknown Asset`,
        { entry: 'cards.json', assetId: String(card.imageAssetId) },
      )
    }
    if (card.templateId !== null && !templateIds.has(card.templateId)) {
      importIssue(
        'BROKEN_REFERENCE',
        `card ${String(card.cardContentId)} references an unknown Template`,
        { entry: 'cards.json' },
      )
    }
  }

  const entryIds = new Set<string>()
  for (const entry of deck.entries) {
    if (entryIds.has(entry.cardContentId)) {
      importIssue('INVALID_SCHEMA', `Duplicate deck entry: ${String(entry.cardContentId)}`, {
        entry: 'deck.json',
      })
    }
    entryIds.add(entry.cardContentId)
    if (!cardIds.has(entry.cardContentId)) {
      importIssue(
        'BROKEN_REFERENCE',
        `deck entry references an unknown card: ${String(entry.cardContentId)}`,
        { entry: 'deck.json' },
      )
    }
  }
  for (const id of cardIds) {
    if (!entryIds.has(id)) {
      importIssue('BROKEN_REFERENCE', `card ${id} has no deck entry`, { entry: 'deck.json' })
    }
  }

  const occurrences = new Map<string, number>()
  for (const id of deck.order) {
    if (!cardIds.has(id)) {
      importIssue('BROKEN_REFERENCE', `deck.order references an unknown card: ${String(id)}`, {
        entry: 'deck.json',
      })
    }
    occurrences.set(id, (occurrences.get(id) ?? 0) + 1)
  }
  for (const entry of deck.entries) {
    const seen = occurrences.get(entry.cardContentId) ?? 0
    if (seen !== entry.count) {
      importIssue(
        'DECK_ORDER_MISMATCH',
        `card ${String(entry.cardContentId)} occurs ${seen} times in deck.order but count is ${entry.count}`,
        { entry: 'deck.json' },
      )
    }
  }
}

async function verifyAssetBinaries(
  assets: readonly ParsedAsset[],
  fileBytes: ReadonlyMap<string, Uint8Array>,
): Promise<Map<CreatorAssetId, Uint8Array>> {
  const verified = new Map<CreatorAssetId, Uint8Array>()
  for (const asset of assets) {
    const expectedPath = `assets/${String(asset.assetId)}.${assetExtension(asset.mediaType)}`
    if (asset.declaredPath !== expectedPath) {
      importIssue(
        'ASSET_PATH_MISMATCH',
        `assets.json path "${asset.declaredPath}" does not match the expected "${expectedPath}"`,
        { entry: 'assets.json', assetId: String(asset.assetId) },
      )
    }

    const bytes = fileBytes.get(expectedPath)
    if (!bytes) {
      importIssue('MISSING_ASSET_BINARY', `Missing Asset binary: ${expectedPath}`, {
        entry: expectedPath,
        assetId: String(asset.assetId),
      })
    }

    const detected = sniffImageMediaType(bytes)
    if (detected === undefined) {
      importIssue('UNSUPPORTED_IMAGE_FORMAT', `${expectedPath} is not a PNG or JPEG image`, {
        entry: expectedPath,
        assetId: String(asset.assetId),
      })
    }
    if (detected !== asset.mediaType) {
      importIssue(
        'ASSET_MIME_MISMATCH',
        `${expectedPath} declares ${asset.mediaType} but the bytes are ${detected}`,
        { entry: expectedPath, assetId: String(asset.assetId) },
      )
    }

    // Dimension gate from the image header — before any decode path — so an
    // imported oversized Asset can never reach createImageBitmap in the preview.
    const dimensions = readImageDimensions(bytes)
    if (dimensions === null) {
      importIssue('MALFORMED_IMAGE_HEADER', `${expectedPath} has an unreadable image header`, {
        entry: expectedPath,
        assetId: String(asset.assetId),
      })
    }
    if (!isWithinCreatorDimensionLimits(dimensions.width, dimensions.height)) {
      importIssue(
        'ASSET_DIMENSIONS_EXCEEDED',
        `${expectedPath} is ${dimensions.width}x${dimensions.height}, exceeding the Creator dimension limit`,
        { entry: expectedPath, assetId: String(asset.assetId) },
      )
    }

    if ((await sha256Hex(bytes)) !== asset.hash) {
      importIssue('ASSET_HASH_MISMATCH', `${expectedPath} SHA-256 does not match assets.json`, {
        entry: expectedPath,
        assetId: String(asset.assetId),
      })
    }

    verified.set(asset.assetId, bytes.slice())
  }
  return verified
}

function buildCandidate(
  meta: ParsedProjectMeta,
  fieldDefinitions: readonly CreatorFieldDefinition[],
  templates: readonly CreatorTemplate[],
  cards: ParsedCards,
  deck: ParsedDeck,
  assets: readonly ParsedAsset[],
): CreatorProject {
  const cardContents = createRecord<CreatorCardContent>(
    cards.cards.map((card) => [String(card.cardContentId), card]),
  )
  const templateRegistry = createRecord<CreatorTemplate>(
    templates.map((template) => [String(template.templateId), template]),
  )
  const assetRegistry = createRecord<CreatorAsset>(
    assets.map((asset) => [
      String(asset.assetId),
      {
        assetId: asset.assetId,
        fileName: asset.fileName,
        mediaType: asset.mediaType,
        hash: asset.hash,
      },
    ]),
  )
  const deckEntries = createRecord<CreatorDeckEntry>(
    deck.entries.map((entry) => [
      String(entry.cardContentId),
      { cardContentId: entry.cardContentId, count: entry.count },
    ]),
  )

  return {
    formatVersion: CREATOR_PROJECT_FORMAT_VERSION,
    projectId: meta.projectId,
    projectName: meta.projectName,
    createdAt: meta.createdAt,
    updatedAt: meta.updatedAt,
    creatorVersion: meta.creatorVersion,
    revision: meta.revision,
    notes: meta.notes,
    defaultTemplateId: meta.defaultTemplateId,
    fieldDefinitions: [...fieldDefinitions],
    cardContents,
    deck: { entries: deckEntries, order: deck.order },
    assets: assetRegistry,
    templates: templateRegistry,
    cardOrder: cards.cardOrder,
  }
}

/**
 * Safely reads a `.cgnlp` archive and restores it as a deeply frozen Model v2
 * CreatorProject plus an isolated Asset binary store. A `formatVersion 1`
 * archive is validated and then migrated to v2 in memory (v0.3 §21–§25); a
 * `formatVersion 2` archive is read directly. A failure never exposes a
 * partial project and never rewrites the source.
 */
export async function importCgnlp(source: CgnlpImportSource): Promise<CgnlpImportResult> {
  try {
    const { fileBytes } = await readCgnlpArchive(source)

    const meta = parseProjectMeta(requireEntry(fileBytes, 'project.json'))
    const deck = parseDeck(requireEntry(fileBytes, 'deck.json'))
    const assets = parseAssets(requireEntry(fileBytes, 'assets.json'))

    let frozen: CreatorProject
    if (meta.formatVersion === 2) {
      const fieldDefinitions = parseFields(requireEntry(fileBytes, 'fields.json'))
      const templates = parseTemplates(requireEntry(fileBytes, 'templates.json'))
      const cards = parseCards(requireEntry(fileBytes, 'cards.json'))

      crossValidate(templates, cards, deck, assets)

      frozen = freezeCreatorProject(
        buildCandidate(meta, fieldDefinitions, templates, cards, deck, assets),
      )
      const violations = inspectCreatorProject(frozen)
      if (violations.length > 0) {
        return failure(
          new CgnlpImportIssue(
            'INVALID_NORMALIZED_PROJECT',
            'The restored CreatorProject fails Model v2 validation',
            { violations },
          ),
        )
      }
    } else {
      // v1 flow (v0.3 §21):
      //   parse v1 -> schema/reference crossValidate -> dedicated v1 invariant
      //   validation -> migrate v1 -> v2 -> v2 invariant validation.
      const labels: V1FieldLabelCollector = new Map()
      const templates = parseTemplates(requireEntry(fileBytes, 'templates.json'), labels)
      const cards = parseCards(requireEntry(fileBytes, 'cards.json'), labels)

      crossValidate(templates, cards, deck, assets)

      const intermediate = freezeCreatorProject(
        buildCandidate(meta, [], templates, cards, deck, assets),
      )

      // A malformed v1 archive is rejected here, before migration, so a v1
      // invalidity is never mis-classified as a migration failure.
      const v1Violations = validateV1Project(intermediate)
      if (v1Violations.length > 0) {
        return failure(
          new CgnlpImportIssue(
            classifyV1Violations(v1Violations),
            'The archive fails Creator v1 validation and cannot be migrated',
            { violations: v1Violations },
          ),
        )
      }

      const migrated = migrateV1ToV2(intermediate, labels)
      if (!migrated.ok) return failure(migrated.error)

      const violations = inspectCreatorProject(migrated.project)
      if (violations.length > 0) {
        return failure(
          new CgnlpImportIssue(
            'INVALID_NORMALIZED_PROJECT',
            'The migrated CreatorProject fails Model v2 validation',
            { violations },
          ),
        )
      }
      frozen = migrated.project
    }

    const assetBytes = await verifyAssetBinaries(assets, fileBytes)

    return Object.freeze({ ok: true, project: frozen, assets: assetBytes })
  } catch (error) {
    if (error instanceof CgnlpImportIssue) return failure(error)
    return failure(
      new CgnlpImportIssue('INTERNAL_IMPORT_ERROR', 'The .cgnlp import failed unexpectedly'),
    )
  }
}
