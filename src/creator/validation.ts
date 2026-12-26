import { isUuidV4, type CardContentId } from './ids'
import {
  CREATOR_MAX_LONG_EDGE,
  CREATOR_MAX_SHORT_EDGE,
  isWithinCreatorDimensionLimits,
} from './imageDimensions'
import {
  CREATOR_PROJECT_FORMAT_VERSION,
  MAX_TEMPLATE_TEXT_FIELDS,
  type CreatorCardLayout,
  type CreatorProject,
  type CreatorRect,
  type CreatorTemplate,
  type CreatorTextStyle,
} from './model'
import { hasOwnKey } from './record'

export type CreatorInvariantViolationCode =
  | 'INVALID_FORMAT_VERSION'
  | 'INVALID_PROJECT_ID'
  | 'INVALID_PROJECT_METADATA'
  | 'INVALID_PROJECT_NAME'
  | 'DUPLICATE_ID'
  | 'INVALID_FIELD_DEFINITION_ID'
  | 'DUPLICATE_FIELD_DEFINITION_ID'
  | 'INVALID_FIELD_DEFINITION_LABEL'
  | 'INVALID_DEFAULT_TEMPLATE'
  | 'MISSING_FIELD_DEFINITION'
  | 'CARD_CONTENT_KEY_MISMATCH'
  | 'INVALID_CARD_CONTENT_ID'
  | 'DUPLICATE_CARD_CONTENT_ID'
  | 'DECK_ENTRY_KEY_MISMATCH'
  | 'INVALID_DECK_ENTRY_COUNT'
  | 'MISSING_DECK_ENTRY'
  | 'ORPHAN_DECK_ENTRY'
  | 'CARD_ORDER_DUPLICATE'
  | 'CARD_ORDER_UNKNOWN_CONTENT'
  | 'CARD_ORDER_MISSING_CONTENT'
  | 'DECK_ORDER_UNKNOWN_CONTENT'
  | 'DECK_ORDER_COUNT_MISMATCH'
  | 'ASSET_KEY_MISMATCH'
  | 'INVALID_ASSET_ID'
  | 'DUPLICATE_ASSET_ID'
  | 'DUPLICATE_ASSET_HASH'
  | 'INVALID_ASSET_METADATA'
  | 'MISSING_ASSET_REFERENCE'
  | 'TEMPLATE_KEY_MISMATCH'
  | 'INVALID_TEMPLATE_ID'
  | 'DUPLICATE_TEMPLATE_ID'
  | 'INVALID_TEMPLATE_LAYOUT'
  | 'CANVAS_DIMENSIONS_EXCEEDED'
  | 'INVALID_TEMPLATE_FIELD_ID'
  | 'DUPLICATE_TEMPLATE_FIELD_ID'
  | 'MISSING_TEMPLATE_REFERENCE'
  | 'INVALID_CARD_LAYOUT_SELECTION'
  | 'INVALID_CARD_LAYOUT_FIELD_ID'
  | 'DUPLICATE_CARD_LAYOUT_FIELD_ID'
  | 'UNKNOWN_CARD_FIELD'

export interface CreatorInvariantViolation {
  readonly code: CreatorInvariantViolationCode
  readonly message: string
  readonly id?: string
}

function add(
  violations: CreatorInvariantViolation[],
  code: CreatorInvariantViolationCode,
  message: string,
  id?: string,
): void {
  violations.push({ code, message, id })
}

function duplicates(values: readonly string[]): Set<string> {
  const seen = new Set<string>()
  const repeated = new Set<string>()
  for (const value of values) {
    if (seen.has(value)) repeated.add(value)
    seen.add(value)
  }
  return repeated
}

function isFiniteRect(rect: CreatorRect): boolean {
  return (
    Number.isFinite(rect.x) &&
    Number.isFinite(rect.y) &&
    Number.isFinite(rect.width) &&
    Number.isFinite(rect.height) &&
    rect.width > 0 &&
    rect.height > 0
  )
}

function isValidTextStyle(style: CreatorTextStyle): boolean {
  return (
    Number.isFinite(style.fontSize) &&
    style.fontSize > 0 &&
    Number.isFinite(style.minFontSize) &&
    style.minFontSize > 0 &&
    style.minFontSize <= style.fontSize &&
    Number.isFinite(style.fontWeight) &&
    style.fontWeight > 0 &&
    style.fontFamily.length > 0 &&
    style.color.length > 0 &&
    ['left', 'center', 'right'].includes(style.horizontalAlign) &&
    ['top', 'middle', 'bottom'].includes(style.verticalAlign) &&
    typeof style.wrap === 'boolean' &&
    typeof style.autoShrink === 'boolean'
  )
}

function isValidLayout(layout: CreatorCardLayout): boolean {
  if (
    !Number.isFinite(layout.canvas.width) ||
    !Number.isFinite(layout.canvas.height) ||
    layout.canvas.width <= 0 ||
    layout.canvas.height <= 0 ||
    (layout.canvas.backgroundColor !== null &&
      typeof layout.canvas.backgroundColor !== 'string')
  ) {
    return false
  }
  if (
    layout.imageSlot &&
    (!isFiniteRect(layout.imageSlot.bounds) ||
      (layout.imageSlot.fit !== 'cover' && layout.imageSlot.fit !== 'contain'))
  ) {
    return false
  }
  if (
    layout.nameField &&
    (!isFiniteRect(layout.nameField.bounds) || !isValidTextStyle(layout.nameField.style))
  ) {
    return false
  }
  if (layout.textFields.length > MAX_TEMPLATE_TEXT_FIELDS) return false
  return layout.textFields.every(
    (field) => isFiniteRect(field.bounds) && isValidTextStyle(field.style),
  )
}

/**
 * Shared fieldId check for any single layout (a Template or a CardContent
 * customLayout). Model v2: every placed `fieldId` is a UUID v4, no `fieldId`
 * repeats *within this one layout*, and every `fieldId` refers to a Project
 * {@link CreatorFieldDefinition}. Placing the same Project Field in two
 * different layouts is expected and allowed.
 */
function inspectLayoutFieldIds(
  layout: CreatorCardLayout,
  invalidCode: CreatorInvariantViolationCode,
  duplicateCode: CreatorInvariantViolationCode,
  context: string,
  knownFieldIds: ReadonlySet<string>,
  violations: CreatorInvariantViolation[],
): void {
  const fieldIds = layout.textFields.map((field) => field.fieldId)
  for (const fieldId of fieldIds) {
    if (!isUuidV4(fieldId)) {
      add(
        violations,
        invalidCode,
        `${String(fieldId)} in ${context} is not a UUID v4 fieldId`,
        fieldId,
      )
    } else if (!knownFieldIds.has(fieldId)) {
      add(
        violations,
        'MISSING_FIELD_DEFINITION',
        `${String(fieldId)} placed in ${context} is not a Project Field`,
        fieldId,
      )
    }
  }
  for (const fieldId of duplicates(fieldIds)) {
    add(violations, duplicateCode, `${fieldId} is duplicated in ${context}`, fieldId)
  }
}

/**
 * Adds a CANVAS_DIMENSIONS_EXCEEDED violation when a canvas is finite and
 * positive but larger than the Creator α pixel limits. Non-finite / non-positive
 * canvases are already reported as an invalid layout, so they are skipped here.
 */
function inspectCanvasDimensions(
  canvas: { readonly width: number; readonly height: number },
  context: string,
  id: string | undefined,
  violations: CreatorInvariantViolation[],
): void {
  const { width, height } = canvas
  if (
    Number.isFinite(width) &&
    Number.isFinite(height) &&
    width > 0 &&
    height > 0 &&
    !isWithinCreatorDimensionLimits(width, height)
  ) {
    add(
      violations,
      'CANVAS_DIMENSIONS_EXCEEDED',
      `${context} canvas ${width}x${height} exceeds the ${CREATOR_MAX_LONG_EDGE}x${CREATOR_MAX_SHORT_EDGE} Creator limit`,
      id,
    )
  }
}

function inspectTemplate(
  template: CreatorTemplate,
  knownFieldIds: ReadonlySet<string>,
  violations: CreatorInvariantViolation[],
): void {
  if (!isValidLayout(template)) {
    add(
      violations,
      'INVALID_TEMPLATE_LAYOUT',
      `${String(template.templateId)} has invalid layout geometry or style values`,
      template.templateId,
    )
  }
  inspectCanvasDimensions(
    template.canvas,
    `Template ${String(template.templateId)}`,
    template.templateId,
    violations,
  )

  inspectLayoutFieldIds(
    template,
    'INVALID_TEMPLATE_FIELD_ID',
    'DUPLICATE_TEMPLATE_FIELD_ID',
    `Template ${String(template.templateId)}`,
    knownFieldIds,
    violations,
  )
}

export function inspectCreatorProject(
  project: CreatorProject,
): readonly CreatorInvariantViolation[] {
  const violations: CreatorInvariantViolation[] = []

  if (project.formatVersion !== CREATOR_PROJECT_FORMAT_VERSION) {
    add(
      violations,
      'INVALID_FORMAT_VERSION',
      `Creator Project formatVersion must be ${CREATOR_PROJECT_FORMAT_VERSION}`,
    )
  }
  if (!isUuidV4(project.projectId)) {
    add(violations, 'INVALID_PROJECT_ID', 'projectId must be a UUID v4', project.projectId)
  }

  // Model v2 — Project Field definitions (the authoritative Field labels).
  const fieldDefinitionIds = project.fieldDefinitions.map((definition) => definition.fieldId)
  const knownFieldIds = new Set<string>()
  for (const definition of project.fieldDefinitions) {
    if (!isUuidV4(definition.fieldId)) {
      add(
        violations,
        'INVALID_FIELD_DEFINITION_ID',
        `${String(definition.fieldId)} is not a UUID v4 fieldId`,
        definition.fieldId,
      )
    } else {
      knownFieldIds.add(definition.fieldId)
    }
    if (typeof definition.label !== 'string') {
      add(
        violations,
        'INVALID_FIELD_DEFINITION_LABEL',
        `Field ${String(definition.fieldId)} label must be a string`,
        definition.fieldId,
      )
    }
  }
  for (const fieldId of duplicates(fieldDefinitionIds)) {
    add(
      violations,
      'DUPLICATE_FIELD_DEFINITION_ID',
      `${fieldId} is defined more than once in fieldDefinitions`,
      fieldId,
    )
  }

  // Model v2 — the optional default Template must reference an existing Template.
  if (
    project.defaultTemplateId !== null &&
    !hasOwnKey(project.templates, project.defaultTemplateId)
  ) {
    add(
      violations,
      'INVALID_DEFAULT_TEMPLATE',
      `defaultTemplateId ${String(project.defaultTemplateId)} is not a registered Template`,
      project.defaultTemplateId,
    )
  }
  if (
    project.projectName !== null &&
    (typeof project.projectName !== 'string' || project.projectName.trim().length === 0)
  ) {
    add(
      violations,
      'INVALID_PROJECT_NAME',
      'projectName must be null or a non-whitespace string once confirmed',
      project.projectId,
    )
  }
  if (
    !Number.isSafeInteger(project.revision) ||
    project.revision < 1 ||
    project.creatorVersion.length === 0 ||
    Number.isNaN(Date.parse(project.createdAt)) ||
    (project.updatedAt !== null && Number.isNaN(Date.parse(project.updatedAt)))
  ) {
    add(
      violations,
      'INVALID_PROJECT_METADATA',
      'Creator metadata must contain a positive revision, version, and ISO-compatible timestamps',
    )
  }

  const cardIds = Object.values(project.cardContents).map((card) => card.cardContentId)
  const cardIdSet = new Set<string>(cardIds)
  for (const [key, card] of Object.entries(project.cardContents)) {
    if (key !== card.cardContentId) {
      add(
        violations,
        'CARD_CONTENT_KEY_MISMATCH',
        `CardContent key ${key} does not match ${String(card.cardContentId)}`,
        card.cardContentId,
      )
    }
    if (!isUuidV4(card.cardContentId)) {
      add(
        violations,
        'INVALID_CARD_CONTENT_ID',
        `${String(card.cardContentId)} is not a UUID v4`,
        card.cardContentId,
      )
    }
    if (card.imageAssetId !== null && !hasOwnKey(project.assets, card.imageAssetId)) {
      add(
        violations,
        'MISSING_ASSET_REFERENCE',
        `${String(card.cardContentId)} references a missing Asset`,
        card.cardContentId,
      )
    }
    if (card.templateId !== null && !hasOwnKey(project.templates, card.templateId)) {
      add(
        violations,
        'MISSING_TEMPLATE_REFERENCE',
        `${String(card.cardContentId)} references a missing Template`,
        card.cardContentId,
      )
    }
    const hasNoLayout =
      card.useTemplate === false && card.templateId === null && card.customLayout === null
    const usesTemplate =
      card.useTemplate === true && card.templateId !== null && card.customLayout === null
    const usesCustomLayout =
      card.useTemplate === false && card.templateId === null && card.customLayout !== null
    if (
      (!hasNoLayout && !usesTemplate && !usesCustomLayout) ||
      (card.customLayout !== null && !isValidLayout(card.customLayout))
    ) {
      add(
        violations,
        'INVALID_CARD_LAYOUT_SELECTION',
        `${String(card.cardContentId)} has an inconsistent Template/custom layout selection`,
        card.cardContentId,
      )
    }
    if (card.customLayout !== null) {
      inspectLayoutFieldIds(
        card.customLayout,
        'INVALID_CARD_LAYOUT_FIELD_ID',
        'DUPLICATE_CARD_LAYOUT_FIELD_ID',
        `${String(card.cardContentId)} customLayout`,
        knownFieldIds,
        violations,
      )
      inspectCanvasDimensions(
        card.customLayout.canvas,
        `${String(card.cardContentId)} customLayout`,
        card.cardContentId,
        violations,
      )
    }

    // Model v2 — a Card keeps its Field values independent of any layout; every
    // key must be a Project Field.
    for (const fieldId of Object.keys(card.fields)) {
      if (!knownFieldIds.has(fieldId)) {
        add(
          violations,
          'UNKNOWN_CARD_FIELD',
          `${String(card.cardContentId)} has a value for ${fieldId}, which is not a Project Field`,
          card.cardContentId,
        )
      }
    }
  }
  for (const id of duplicates(cardIds)) {
    add(violations, 'DUPLICATE_CARD_CONTENT_ID', `${id} is duplicated`, id)
  }

  for (const [key, entry] of Object.entries(project.deck.entries)) {
    if (key !== entry.cardContentId) {
      add(
        violations,
        'DECK_ENTRY_KEY_MISMATCH',
        `DeckEntry key ${key} does not match ${String(entry.cardContentId)}`,
        entry.cardContentId,
      )
    }
    if (!Number.isSafeInteger(entry.count) || entry.count < 0) {
      add(
        violations,
        'INVALID_DECK_ENTRY_COUNT',
        `${String(entry.cardContentId)} count must be a non-negative safe integer`,
        entry.cardContentId,
      )
    }
    if (!cardIdSet.has(entry.cardContentId)) {
      add(
        violations,
        'ORPHAN_DECK_ENTRY',
        `${String(entry.cardContentId)} has no matching CardContent`,
        entry.cardContentId,
      )
    }
  }
  for (const cardId of cardIds) {
    if (!hasOwnKey(project.deck.entries, cardId)) {
      add(
        violations,
        'MISSING_DECK_ENTRY',
        `${String(cardId)} has no matching DeckEntry`,
        cardId,
      )
    }
  }

  for (const id of duplicates(project.cardOrder)) {
    add(violations, 'CARD_ORDER_DUPLICATE', `${id} is duplicated in cardOrder`, id)
  }
  for (const id of project.cardOrder) {
    if (!cardIdSet.has(id)) {
      add(
        violations,
        'CARD_ORDER_UNKNOWN_CONTENT',
        `${String(id)} in cardOrder is unknown`,
        id,
      )
    }
  }
  const cardOrderSet = new Set<string>(project.cardOrder)
  for (const id of cardIds) {
    if (!cardOrderSet.has(id)) {
      add(
        violations,
        'CARD_ORDER_MISSING_CONTENT',
        `${String(id)} is missing from cardOrder`,
        id,
      )
    }
  }

  const deckOccurrences = new Map<CardContentId, number>()
  for (const id of project.deck.order) {
    if (!cardIdSet.has(id)) {
      add(
        violations,
        'DECK_ORDER_UNKNOWN_CONTENT',
        `${String(id)} in deck.order is unknown`,
        id,
      )
      continue
    }
    deckOccurrences.set(id, (deckOccurrences.get(id) ?? 0) + 1)
  }
  for (const cardId of cardIds) {
    const entry = hasOwnKey(project.deck.entries, cardId)
      ? project.deck.entries[cardId]
      : null
    if (entry && (deckOccurrences.get(cardId) ?? 0) !== entry.count) {
      add(
        violations,
        'DECK_ORDER_COUNT_MISMATCH',
        `${String(cardId)} occurs ${deckOccurrences.get(cardId) ?? 0} times but count is ${entry.count}`,
        cardId,
      )
    }
  }

  const assetIds = Object.values(project.assets).map((asset) => asset.assetId)
  const assetHashes = Object.values(project.assets).map((asset) => asset.hash)
  for (const [key, asset] of Object.entries(project.assets)) {
    if (key !== asset.assetId) {
      add(
        violations,
        'ASSET_KEY_MISMATCH',
        `Asset key ${key} does not match ${String(asset.assetId)}`,
        asset.assetId,
      )
    }
    if (!isUuidV4(asset.assetId)) {
      add(
        violations,
        'INVALID_ASSET_ID',
        `${String(asset.assetId)} is not a UUID v4`,
        asset.assetId,
      )
    }
    if (
      asset.fileName.length === 0 ||
      asset.hash.length === 0 ||
      (asset.mediaType !== 'image/png' && asset.mediaType !== 'image/jpeg')
    ) {
      add(
        violations,
        'INVALID_ASSET_METADATA',
        `${String(asset.assetId)} has invalid fileName, mediaType, or hash metadata`,
        asset.assetId,
      )
    }
  }
  for (const id of duplicates(assetIds)) {
    add(violations, 'DUPLICATE_ASSET_ID', `${id} is duplicated`, id)
  }
  for (const hash of duplicates(assetHashes)) {
    add(
      violations,
      'DUPLICATE_ASSET_HASH',
      `Asset hash ${hash} is duplicated instead of reusing one Asset`,
      hash,
    )
  }

  const templateIds = Object.values(project.templates).map((template) => template.templateId)
  for (const [key, template] of Object.entries(project.templates)) {
    if (key !== template.templateId) {
      add(
        violations,
        'TEMPLATE_KEY_MISMATCH',
        `Template key ${key} does not match ${String(template.templateId)}`,
        template.templateId,
      )
    }
    if (!isUuidV4(template.templateId)) {
      add(
        violations,
        'INVALID_TEMPLATE_ID',
        `${String(template.templateId)} is not a UUID v4`,
        template.templateId,
      )
    }
    // Model v2: two Templates placing the same Project fieldId is expected —
    // only intra-Template duplicates and unknown fieldIds are violations.
    inspectTemplate(template, knownFieldIds, violations)
  }
  for (const id of duplicates(templateIds)) {
    add(violations, 'DUPLICATE_TEMPLATE_ID', `${id} is duplicated`, id)
  }

  const allEntityIds = [
    project.projectId,
    ...cardIds,
    ...assetIds,
    ...templateIds,
    ...fieldDefinitionIds,
  ]
  for (const id of duplicates(allEntityIds)) {
    add(violations, 'DUPLICATE_ID', `${id} is reused by multiple Creator entities`, id)
  }

  return Object.freeze(violations.map((violation) => Object.freeze(violation)))
}

export function isCreatorProjectValid(project: CreatorProject): boolean {
  return inspectCreatorProject(project).length === 0
}
