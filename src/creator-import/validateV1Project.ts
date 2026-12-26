import {
  CREATOR_MAX_LONG_EDGE,
  CREATOR_MAX_SHORT_EDGE,
  isUuidV4,
  isWithinCreatorDimensionLimits,
  MAX_TEMPLATE_TEXT_FIELDS,
  type CreatorCardContent,
  type CreatorCardLayout,
  type CreatorInvariantViolation,
  type CreatorInvariantViolationCode,
  type CreatorProject,
  type CreatorRect,
  type CreatorTextStyle,
} from '../creator'
import { hasOwnKey } from '../creator/record'

/**
 * A dedicated, read-only validator for a v1 `.cgnlp` already parsed into the
 * in-memory shape. It re-checks the Creator invariants that held for `.cgnlp`
 * formatVersion 1 *before* migration, so a malformed v1 archive is rejected as
 * an invalid v1 project rather than reaching (and being blamed on) the
 * v1 -> v2 migration.
 *
 * Scope note: reference-integrity and schema shape are already checked by the
 * import's `crossValidate` / parsers, which run first. This validator focuses
 * on the v1 Creator-model invariants that those steps do not cover — layout
 * selection consistency, layout geometry/style, per-layout fieldId rules, the
 * α text-field limit, the v1 "Card.fields must belong to the active layout"
 * rule, and cross-entity id collisions — but re-states the reference checks so
 * it stands on its own.
 */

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

function isValidLayoutGeometry(layout: CreatorCardLayout): boolean {
  if (
    !Number.isFinite(layout.canvas.width) ||
    !Number.isFinite(layout.canvas.height) ||
    layout.canvas.width <= 0 ||
    layout.canvas.height <= 0 ||
    (layout.canvas.backgroundColor !== null && typeof layout.canvas.backgroundColor !== 'string')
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

function duplicates(values: readonly string[]): Set<string> {
  const seen = new Set<string>()
  const repeated = new Set<string>()
  for (const value of values) {
    if (seen.has(value)) repeated.add(value)
    seen.add(value)
  }
  return repeated
}

/** Layout-category codes → the failure is classified as INVALID_V1_LAYOUT. */
const LAYOUT_VIOLATION_CODES: ReadonlySet<CreatorInvariantViolationCode> = new Set([
  'INVALID_TEMPLATE_LAYOUT',
  'CANVAS_DIMENSIONS_EXCEEDED',
  'INVALID_TEMPLATE_FIELD_ID',
  'DUPLICATE_TEMPLATE_FIELD_ID',
  'INVALID_CARD_LAYOUT_FIELD_ID',
  'DUPLICATE_CARD_LAYOUT_FIELD_ID',
])

export function classifyV1Violations(
  violations: readonly CreatorInvariantViolation[],
): 'INVALID_V1_LAYOUT' | 'INVALID_V1_PROJECT' {
  return violations.length > 0 && violations.every((v) => LAYOUT_VIOLATION_CODES.has(v.code))
    ? 'INVALID_V1_LAYOUT'
    : 'INVALID_V1_PROJECT'
}

function inspectLayoutFieldIds(
  layout: CreatorCardLayout,
  invalidCode: CreatorInvariantViolationCode,
  duplicateCode: CreatorInvariantViolationCode,
  context: string,
  push: (violation: CreatorInvariantViolation) => void,
): void {
  const fieldIds = layout.textFields.map((field) => field.fieldId)
  for (const fieldId of fieldIds) {
    if (!isUuidV4(fieldId)) {
      push({ code: invalidCode, message: `${String(fieldId)} in ${context} is not a UUID v4`, id: fieldId })
    }
  }
  for (const fieldId of duplicates(fieldIds)) {
    push({ code: duplicateCode, message: `${fieldId} is duplicated in ${context}`, id: fieldId })
  }
}

function inspectCanvasDimensions(
  canvas: { readonly width: number; readonly height: number },
  context: string,
  id: string | undefined,
  push: (violation: CreatorInvariantViolation) => void,
): void {
  const { width, height } = canvas
  if (
    Number.isFinite(width) &&
    Number.isFinite(height) &&
    width > 0 &&
    height > 0 &&
    !isWithinCreatorDimensionLimits(width, height)
  ) {
    push({
      code: 'CANVAS_DIMENSIONS_EXCEEDED',
      message: `${context} canvas ${width}x${height} exceeds the ${CREATOR_MAX_LONG_EDGE}x${CREATOR_MAX_SHORT_EDGE} limit`,
      id,
    })
  }
}

function activeLayout(project: CreatorProject, card: CreatorCardContent): CreatorCardLayout | null {
  if (
    card.useTemplate &&
    card.templateId !== null &&
    card.customLayout === null &&
    hasOwnKey(project.templates, card.templateId)
  ) {
    return project.templates[card.templateId]
  }
  if (!card.useTemplate && card.templateId === null && card.customLayout !== null) {
    return card.customLayout
  }
  return null
}

export function validateV1Project(
  project: CreatorProject,
): readonly CreatorInvariantViolation[] {
  const violations: CreatorInvariantViolation[] = []
  const push = (violation: CreatorInvariantViolation): void => {
    violations.push(violation)
  }

  const cardIds = Object.values(project.cardContents).map((card) => card.cardContentId)

  for (const card of Object.values(project.cardContents)) {
    if (card.imageAssetId !== null && !hasOwnKey(project.assets, card.imageAssetId)) {
      push({
        code: 'MISSING_ASSET_REFERENCE',
        message: `${String(card.cardContentId)} references a missing Asset`,
        id: card.cardContentId,
      })
    }
    if (card.templateId !== null && !hasOwnKey(project.templates, card.templateId)) {
      push({
        code: 'MISSING_TEMPLATE_REFERENCE',
        message: `${String(card.cardContentId)} references a missing Template`,
        id: card.cardContentId,
      })
    }

    const hasNoLayout =
      card.useTemplate === false && card.templateId === null && card.customLayout === null
    const usesTemplate =
      card.useTemplate === true && card.templateId !== null && card.customLayout === null
    const usesCustomLayout =
      card.useTemplate === false && card.templateId === null && card.customLayout !== null
    if (
      (!hasNoLayout && !usesTemplate && !usesCustomLayout) ||
      (card.customLayout !== null && !isValidLayoutGeometry(card.customLayout))
    ) {
      push({
        code: 'INVALID_CARD_LAYOUT_SELECTION',
        message: `${String(card.cardContentId)} has an inconsistent Template/custom layout selection`,
        id: card.cardContentId,
      })
    }

    if (card.customLayout !== null) {
      inspectLayoutFieldIds(
        card.customLayout,
        'INVALID_CARD_LAYOUT_FIELD_ID',
        'DUPLICATE_CARD_LAYOUT_FIELD_ID',
        `${String(card.cardContentId)} customLayout`,
        push,
      )
      inspectCanvasDimensions(
        card.customLayout.canvas,
        `${String(card.cardContentId)} customLayout`,
        card.cardContentId,
        push,
      )
      if (card.customLayout.textFields.length > MAX_TEMPLATE_TEXT_FIELDS) {
        push({
          code: 'INVALID_CARD_LAYOUT_FIELD_ID',
          message: `${String(card.cardContentId)} customLayout has ${card.customLayout.textFields.length} text fields, over the ${MAX_TEMPLATE_TEXT_FIELDS} limit`,
          id: card.cardContentId,
        })
      }
    }

    // v1 rule — a Card's field values must belong to its active layout.
    const layout = activeLayout(project, card)
    if (layout) {
      const layoutFieldIds = new Set<string>(layout.textFields.map((field) => field.fieldId))
      for (const fieldId of Object.keys(card.fields)) {
        if (!layoutFieldIds.has(fieldId)) {
          push({
            code: 'UNKNOWN_CARD_FIELD',
            message: `${String(card.cardContentId)} has a value for ${fieldId}, which its active layout does not place`,
            id: card.cardContentId,
          })
        }
      }
    } else if (Object.keys(card.fields).length > 0) {
      push({
        code: 'UNKNOWN_CARD_FIELD',
        message: `${String(card.cardContentId)} has field values but no active layout`,
        id: card.cardContentId,
      })
    }
  }

  const templateIds = Object.values(project.templates).map((template) => template.templateId)
  const distinctFieldIds = new Set<string>()
  for (const template of Object.values(project.templates)) {
    if (!isValidLayoutGeometry(template)) {
      push({
        code: 'INVALID_TEMPLATE_LAYOUT',
        message: `${String(template.templateId)} has invalid layout geometry or style values`,
        id: template.templateId,
      })
    }
    if (template.textFields.length > MAX_TEMPLATE_TEXT_FIELDS) {
      push({
        code: 'INVALID_TEMPLATE_LAYOUT',
        message: `${String(template.templateId)} has ${template.textFields.length} text fields, over the ${MAX_TEMPLATE_TEXT_FIELDS} limit`,
        id: template.templateId,
      })
    }
    inspectCanvasDimensions(
      template.canvas,
      `Template ${String(template.templateId)}`,
      template.templateId,
      push,
    )
    inspectLayoutFieldIds(
      template,
      'INVALID_TEMPLATE_FIELD_ID',
      'DUPLICATE_TEMPLATE_FIELD_ID',
      `Template ${String(template.templateId)}`,
      push,
    )
    for (const field of template.textFields) distinctFieldIds.add(field.fieldId)
  }
  for (const card of Object.values(project.cardContents)) {
    for (const field of card.customLayout?.textFields ?? []) distinctFieldIds.add(field.fieldId)
  }

  const assetIds = Object.values(project.assets).map((asset) => asset.assetId)
  const allEntityIds = [
    project.projectId,
    ...cardIds,
    ...assetIds,
    ...templateIds,
    ...distinctFieldIds,
  ]
  for (const id of duplicates(allEntityIds)) {
    push({ code: 'DUPLICATE_ID', message: `${id} is reused by multiple Creator entities`, id })
  }

  return Object.freeze(violations.map((violation) => Object.freeze(violation)))
}
