import {
  asCardContentId,
  asCreatorAssetId,
  asFieldId,
  asProjectId,
  asTemplateId,
  isUuidV4,
  type CardContentId,
  type CreatorCanvas,
  type CreatorCardContent,
  type CreatorCardLayout,
  type CreatorFieldDefinition,
  type CreatorImageSlot,
  type CreatorNameField,
  type CreatorRect,
  type CreatorTemplate,
  type CreatorAssetId,
  type CreatorTextField,
  type CreatorTextStyle,
  type ProjectId,
  type TemplateId,
} from '../creator'
import { CgnlpImportIssue, importIssue } from './errors'
import {
  CGNLP_SUPPORTED_IMPORT_FORMAT_VERSIONS,
  type SupportedCreatorImageMediaType,
} from './model'

const HORIZONTAL_ALIGNS = ['left', 'center', 'right'] as const
const VERTICAL_ALIGNS = ['top', 'middle', 'bottom'] as const
const IMAGE_FITS = ['cover', 'contain'] as const
const IMAGE_MEDIA_TYPES = ['image/png', 'image/jpeg'] as const
const SHA256_PATTERN = /^[0-9a-f]{64}$/u

export interface ParsedProjectMeta {
  /** The `.cgnlp` container version this archive declares (1 or 2). */
  readonly formatVersion: 1 | 2
  readonly projectId: ProjectId
  readonly projectName: string
  readonly createdAt: string
  readonly updatedAt: string
  readonly creatorVersion: string
  readonly revision: number
  readonly notes: string
  /** v2 only; a v1 archive normalizes to `null`. */
  readonly defaultTemplateId: TemplateId | null
}

/** One Project Field definition parsed from `fields.json` (v2). */
export type ParsedFieldDefinition = CreatorFieldDefinition

export interface ParsedCards {
  readonly cardOrder: readonly CardContentId[]
  readonly cards: readonly CreatorCardContent[]
}

export interface ParsedDeckEntry {
  readonly cardContentId: CardContentId
  readonly count: number
}

export interface ParsedDeck {
  readonly entries: readonly ParsedDeckEntry[]
  readonly order: readonly CardContentId[]
}

export interface ParsedAsset {
  readonly assetId: CreatorAssetId
  readonly fileName: string
  readonly mediaType: SupportedCreatorImageMediaType
  readonly hash: string
  readonly declaredPath: string
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function readField(object: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(object, key) ? object[key] : undefined
}

function decodeUtf8(bytes: Uint8Array, entry: string): string {
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    return text.startsWith('\uFEFF') ? text.slice(1) : text
  } catch {
    importIssue('MALFORMED_JSON', `${entry} is not valid UTF-8`, { entry })
  }
}

export function parseJsonEntry(bytes: Uint8Array, entry: string): unknown {
  try {
    return JSON.parse(decodeUtf8(bytes, entry)) as unknown
  } catch (error) {
    if (error instanceof CgnlpImportIssue) throw error
    importIssue('MALFORMED_JSON', `${entry} is not valid JSON`, { entry })
  }
}

function reqObject(value: unknown, entry: string, what: string): Record<string, unknown> {
  if (!isPlainObject(value)) importIssue('INVALID_SCHEMA', `${what} must be a JSON object`, { entry })
  return value
}

function reqArray(value: unknown, entry: string, what: string): unknown[] {
  if (!Array.isArray(value)) importIssue('INVALID_SCHEMA', `${what} must be a JSON array`, { entry })
  return value
}

function reqString(value: unknown, entry: string, what: string): string {
  if (typeof value !== 'string') importIssue('INVALID_SCHEMA', `${what} must be a string`, { entry })
  return value
}

function reqNonEmptyString(value: unknown, entry: string, what: string): string {
  const text = reqString(value, entry, what)
  if (text.length === 0) importIssue('INVALID_SCHEMA', `${what} must not be empty`, { entry })
  return text
}

function reqFiniteNumber(value: unknown, entry: string, what: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    importIssue('INVALID_SCHEMA', `${what} must be a finite number`, { entry })
  }
  return value
}

function reqBoolean(value: unknown, entry: string, what: string): boolean {
  if (typeof value !== 'boolean') importIssue('INVALID_SCHEMA', `${what} must be a boolean`, { entry })
  return value
}

function reqEnum<T extends string>(
  value: unknown,
  allowed: readonly T[],
  entry: string,
  what: string,
): T {
  if (typeof value !== 'string' || !allowed.includes(value as T)) {
    importIssue('INVALID_SCHEMA', `${what} must be one of: ${allowed.join(', ')}`, { entry })
  }
  return value as T
}

function reqUuid<T>(
  value: unknown,
  make: (raw: string) => T,
  entry: string,
  what: string,
): T {
  const text = reqString(value, entry, what)
  try {
    return make(text)
  } catch {
    importIssue('INVALID_ID', `${what} is not a UUID v4: ${text}`, { entry })
  }
}

function reqSafeInteger(value: unknown, min: number, entry: string, what: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min) {
    importIssue('INVALID_SCHEMA', `${what} must be a safe integer >= ${min}`, { entry })
  }
  return value
}

function parseRect(value: unknown, entry: string, what: string): CreatorRect {
  const object = reqObject(value, entry, what)
  return {
    x: reqFiniteNumber(readField(object, 'x'), entry, `${what}.x`),
    y: reqFiniteNumber(readField(object, 'y'), entry, `${what}.y`),
    width: reqFiniteNumber(readField(object, 'width'), entry, `${what}.width`),
    height: reqFiniteNumber(readField(object, 'height'), entry, `${what}.height`),
  }
}

function parseStyle(value: unknown, entry: string, what: string): CreatorTextStyle {
  const object = reqObject(value, entry, what)
  return {
    fontSize: reqFiniteNumber(readField(object, 'fontSize'), entry, `${what}.fontSize`),
    minFontSize: reqFiniteNumber(readField(object, 'minFontSize'), entry, `${what}.minFontSize`),
    fontFamily: reqNonEmptyString(readField(object, 'fontFamily'), entry, `${what}.fontFamily`),
    fontWeight: reqFiniteNumber(readField(object, 'fontWeight'), entry, `${what}.fontWeight`),
    color: reqNonEmptyString(readField(object, 'color'), entry, `${what}.color`),
    horizontalAlign: reqEnum(
      readField(object, 'horizontalAlign'),
      HORIZONTAL_ALIGNS,
      entry,
      `${what}.horizontalAlign`,
    ),
    verticalAlign: reqEnum(
      readField(object, 'verticalAlign'),
      VERTICAL_ALIGNS,
      entry,
      `${what}.verticalAlign`,
    ),
    wrap: reqBoolean(readField(object, 'wrap'), entry, `${what}.wrap`),
    autoShrink: reqBoolean(readField(object, 'autoShrink'), entry, `${what}.autoShrink`),
  }
}

function parseCanvas(value: unknown, entry: string, what: string): CreatorCanvas {
  const object = reqObject(value, entry, what)
  const backgroundColor = readField(object, 'backgroundColor')
  if (backgroundColor !== null && typeof backgroundColor !== 'string') {
    importIssue('INVALID_SCHEMA', `${what}.backgroundColor must be a string or null`, { entry })
  }
  return {
    width: reqFiniteNumber(readField(object, 'width'), entry, `${what}.width`),
    height: reqFiniteNumber(readField(object, 'height'), entry, `${what}.height`),
    backgroundColor,
  }
}

function parseImageSlot(value: unknown, entry: string, what: string): CreatorImageSlot | null {
  if (value === null || value === undefined) return null
  const object = reqObject(value, entry, what)
  return {
    bounds: parseRect(readField(object, 'bounds'), entry, `${what}.bounds`),
    fit: reqEnum(readField(object, 'fit'), IMAGE_FITS, entry, `${what}.fit`),
  }
}

function parseNameField(value: unknown, entry: string, what: string): CreatorNameField | null {
  if (value === null || value === undefined) return null
  const object = reqObject(value, entry, what)
  return {
    bounds: parseRect(readField(object, 'bounds'), entry, `${what}.bounds`),
    style: parseStyle(readField(object, 'style'), entry, `${what}.style`),
  }
}

/**
 * Every distinct legacy `name` label seen for a `fieldId` while parsing a v1
 * `.cgnlp`, so the migration path can promote them to Project Field
 * definitions and detect same-`fieldId`, different-label conflicts.
 */
export type V1FieldLabelCollector = Map<string, Set<string>>

/**
 * Parses a layout. Model v2: a text field placement is `{fieldId, bounds,
 * style}` only. When `collectLabels` is supplied, each placement's legacy
 * `name` string (v1 `.cgnlp`) is required and recorded there by `fieldId`.
 */
function parseLayout(
  value: unknown,
  entry: string,
  what: string,
  collectLabels?: V1FieldLabelCollector,
): CreatorCardLayout {
  const object = reqObject(value, entry, what)
  const textFields: CreatorTextField[] = reqArray(
    readField(object, 'textFields'),
    entry,
    `${what}.textFields`,
  ).map((raw, index) => {
    const field = reqObject(raw, entry, `${what}.textFields[${index}]`)
    const fieldId = reqUuid(
      readField(field, 'fieldId'),
      asFieldId,
      entry,
      `${what}.textFields[${index}].fieldId`,
    )
    if (collectLabels) {
      const label = reqString(
        readField(field, 'name'),
        entry,
        `${what}.textFields[${index}].name`,
      )
      const labels = collectLabels.get(fieldId) ?? new Set<string>()
      labels.add(label)
      collectLabels.set(fieldId, labels)
    }
    return {
      fieldId,
      bounds: parseRect(readField(field, 'bounds'), entry, `${what}.textFields[${index}].bounds`),
      style: parseStyle(readField(field, 'style'), entry, `${what}.textFields[${index}].style`),
    }
  })
  return {
    canvas: parseCanvas(readField(object, 'canvas'), entry, `${what}.canvas`),
    imageSlot: parseImageSlot(readField(object, 'imageSlot'), entry, `${what}.imageSlot`),
    nameField: parseNameField(readField(object, 'nameField'), entry, `${what}.nameField`),
    textFields,
  }
}

export function parseProjectMeta(bytes: Uint8Array): ParsedProjectMeta {
  const entry = 'project.json'
  const object = reqObject(parseJsonEntry(bytes, entry), entry, 'project.json')

  const rawFormatVersion = readField(object, 'formatVersion')
  if (
    typeof rawFormatVersion !== 'number' ||
    !CGNLP_SUPPORTED_IMPORT_FORMAT_VERSIONS.includes(rawFormatVersion as 1 | 2)
  ) {
    importIssue(
      'UNSUPPORTED_FORMAT_VERSION',
      `Only .cgnlp formatVersion ${CGNLP_SUPPORTED_IMPORT_FORMAT_VERSIONS.join(' or ')} is supported`,
      { entry },
    )
  }
  const formatVersion = rawFormatVersion as 1 | 2

  const rawDefaultTemplateId = readField(object, 'defaultTemplateId')
  const defaultTemplateId =
    rawDefaultTemplateId === null || rawDefaultTemplateId === undefined
      ? null
      : reqUuid(rawDefaultTemplateId, asTemplateId, entry, 'defaultTemplateId')

  const projectId = reqUuid(readField(object, 'projectId'), asProjectId, entry, 'projectId')

  const rawName = readField(object, 'projectName')
  if (typeof rawName !== 'string' || rawName.trim().length === 0) {
    importIssue('INVALID_PROJECT_NAME', 'projectName must be a confirmed non-empty string', {
      entry,
    })
  }

  const createdAt = reqNonEmptyString(readField(object, 'createdAt'), entry, 'createdAt')
  if (Number.isNaN(Date.parse(createdAt))) {
    importIssue('INVALID_SCHEMA', 'createdAt must be an ISO-compatible date string', { entry })
  }
  const updatedAt = reqNonEmptyString(readField(object, 'updatedAt'), entry, 'updatedAt')
  if (Number.isNaN(Date.parse(updatedAt))) {
    importIssue('INVALID_SCHEMA', 'updatedAt must be an ISO-compatible date string', { entry })
  }

  const creatorVersion = reqNonEmptyString(
    readField(object, 'creatorVersion'),
    entry,
    'creatorVersion',
  )
  const revision = reqSafeInteger(readField(object, 'revision'), 1, entry, 'revision')
  const notes = reqString(readField(object, 'notes'), entry, 'notes')

  return {
    formatVersion,
    projectId,
    projectName: rawName,
    createdAt,
    updatedAt,
    creatorVersion,
    revision,
    notes,
    defaultTemplateId,
  }
}

/** Parses `fields.json` (v2). Labels may be empty, matching the Creator UI. */
export function parseFields(bytes: Uint8Array): ParsedFieldDefinition[] {
  const entry = 'fields.json'
  const object = reqObject(parseJsonEntry(bytes, entry), entry, 'fields.json')
  return reqArray(readField(object, 'fields'), entry, 'fields').map((raw, index) => {
    const field = reqObject(raw, entry, `fields[${index}]`)
    return {
      fieldId: reqUuid(
        readField(field, 'fieldId'),
        asFieldId,
        entry,
        `fields[${index}].fieldId`,
      ),
      label: reqString(readField(field, 'label'), entry, `fields[${index}].label`),
    }
  })
}

export function parseTemplates(
  bytes: Uint8Array,
  collectLabels?: V1FieldLabelCollector,
): CreatorTemplate[] {
  const entry = 'templates.json'
  const object = reqObject(parseJsonEntry(bytes, entry), entry, 'templates.json')
  return reqArray(readField(object, 'templates'), entry, 'templates').map((raw, index) => {
    const template = reqObject(raw, entry, `templates[${index}]`)
    const templateId = reqUuid(
      readField(template, 'templateId'),
      asTemplateId,
      entry,
      `templates[${index}].templateId`,
    )
    const name = reqString(readField(template, 'name'), entry, `templates[${index}].name`)
    return {
      templateId,
      name,
      ...parseLayout(template, entry, `templates[${index}]`, collectLabels),
    }
  })
}

export function parseCards(
  bytes: Uint8Array,
  collectLabels?: V1FieldLabelCollector,
): ParsedCards {
  const entry = 'cards.json'
  const object = reqObject(parseJsonEntry(bytes, entry), entry, 'cards.json')

  const cardOrder = reqArray(readField(object, 'cardOrder'), entry, 'cardOrder').map((raw, index) =>
    reqUuid(raw, asCardContentId, entry, `cardOrder[${index}]`),
  )

  const cards = reqArray(readField(object, 'cards'), entry, 'cards').map((raw, index) => {
    const card = reqObject(raw, entry, `cards[${index}]`)
    const cardContentId = reqUuid(
      readField(card, 'cardContentId'),
      asCardContentId,
      entry,
      `cards[${index}].cardContentId`,
    )
    const name = reqString(readField(card, 'name'), entry, `cards[${index}].name`)

    const rawImageAssetId = readField(card, 'imageAssetId')
    const imageAssetId =
      rawImageAssetId === null || rawImageAssetId === undefined
        ? null
        : reqUuid(rawImageAssetId, asCreatorAssetId, entry, `cards[${index}].imageAssetId`)

    const rawTemplateId = readField(card, 'templateId')
    const templateId =
      rawTemplateId === null || rawTemplateId === undefined
        ? null
        : reqUuid(rawTemplateId, asTemplateId, entry, `cards[${index}].templateId`)

    const useTemplate = reqBoolean(
      readField(card, 'useTemplate'),
      entry,
      `cards[${index}].useTemplate`,
    )

    const rawCustomLayout = readField(card, 'customLayout')
    const customLayout =
      rawCustomLayout === null || rawCustomLayout === undefined
        ? null
        : parseLayout(rawCustomLayout, entry, `cards[${index}].customLayout`, collectLabels)

    const rawFields = reqObject(readField(card, 'fields'), entry, `cards[${index}].fields`)
    const fields = Object.create(null) as Record<string, string>
    for (const key of Object.keys(rawFields)) {
      if (!isUuidV4(key)) {
        importIssue('INVALID_ID', `cards[${index}].fields key is not a UUID v4: ${key}`, { entry })
      }
      fields[key] = reqString(rawFields[key], entry, `cards[${index}].fields.${key}`)
    }

    return { cardContentId, name, imageAssetId, fields, templateId, useTemplate, customLayout }
  })

  return { cardOrder, cards }
}

export function parseDeck(bytes: Uint8Array): ParsedDeck {
  const entry = 'deck.json'
  const object = reqObject(parseJsonEntry(bytes, entry), entry, 'deck.json')

  const entries = reqArray(readField(object, 'entries'), entry, 'entries').map((raw, index) => {
    const deckEntry = reqObject(raw, entry, `entries[${index}]`)
    return {
      cardContentId: reqUuid(
        readField(deckEntry, 'cardContentId'),
        asCardContentId,
        entry,
        `entries[${index}].cardContentId`,
      ),
      count: reqSafeInteger(readField(deckEntry, 'count'), 0, entry, `entries[${index}].count`),
    }
  })

  const order = reqArray(readField(object, 'order'), entry, 'order').map((raw, index) =>
    reqUuid(raw, asCardContentId, entry, `order[${index}]`),
  )

  return { entries, order }
}

export function parseAssets(bytes: Uint8Array): ParsedAsset[] {
  const entry = 'assets.json'
  const object = reqObject(parseJsonEntry(bytes, entry), entry, 'assets.json')
  return reqArray(readField(object, 'assets'), entry, 'assets').map((raw, index) => {
    const asset = reqObject(raw, entry, `assets[${index}]`)
    const assetId = reqUuid(
      readField(asset, 'assetId'),
      asCreatorAssetId,
      entry,
      `assets[${index}].assetId`,
    )
    const fileName = reqNonEmptyString(
      readField(asset, 'fileName'),
      entry,
      `assets[${index}].fileName`,
    )
    const mediaType = reqEnum(
      readField(asset, 'mediaType'),
      IMAGE_MEDIA_TYPES,
      entry,
      `assets[${index}].mediaType`,
    )
    const hash = reqString(readField(asset, 'hash'), entry, `assets[${index}].hash`)
    if (!SHA256_PATTERN.test(hash)) {
      importIssue(
        'INVALID_SCHEMA',
        `assets[${index}].hash must be a 64-character lowercase hex SHA-256`,
        { entry },
      )
    }
    const declaredPath = reqNonEmptyString(
      readField(asset, 'path'),
      entry,
      `assets[${index}].path`,
    )
    return { assetId, fileName, mediaType, hash, declaredPath }
  })
}
