import {
  asCardContentId,
  asCreatorAssetId,
  asFieldId,
  asProjectId,
  asTemplateId,
  isUuidV4,
  type CardContentId,
  type CreatorAssetId,
  type FieldId,
  type TemplateId,
} from './ids'
import {
  CREATOR_PROJECT_FORMAT_VERSION,
  MAX_PROJECT_FIELDS,
  freezeCreatorProject,
  wholeImageCardLayout,
  type CreatorAsset,
  type CreatorCanvas,
  type CreatorCardContent,
  type CreatorCardLayout,
  type CreatorImageMediaType,
  type CreatorImageSlot,
  type CreatorNameField,
  type CreatorProject,
  type CreatorTextField,
  type CreatorTextStyle,
  type CreatorRect,
} from './model'
import { resolveNewFieldLabel } from './fieldLabel'
import { createRecord, hasOwnKey, withRecordEntry, withoutRecordEntry } from './record'
import {
  inspectCreatorProject,
  type CreatorInvariantViolation,
} from './validation'

export interface CreatorRuntime {
  readonly createUuid: () => string
  readonly now: () => Date
}

export interface CreateCreatorProjectInput {
  readonly creatorVersion: string
}

/**
 * A text field placement supplied to {@link AddTemplateOperation}. Model v2:
 * `name` is the label to assign to the newly created Project Field; the stored
 * Template only keeps `{fieldId, bounds, style}`.
 */
export interface NewCreatorTextField {
  readonly name: string
  readonly bounds: CreatorRect
  readonly style: CreatorTextStyle
}

export interface NewCreatorTemplate {
  readonly name: string
  readonly canvas: CreatorCanvas
  readonly imageSlot: CreatorImageSlot | null
  readonly nameField: CreatorNameField | null
  readonly textFields: readonly NewCreatorTextField[]
}

/**
 * A text field placement in an {@link UpdateTemplateOperation}. Model v2:
 * - a `fieldId` that is an existing Project Field places that Field; if `name`
 *   differs from its current label, the Project Field is renamed.
 * - omit `fieldId` (or pass an unknown one) to create a fresh Project Field
 *   labelled `name` and place it.
 * Removing a placement never deletes the Project Field or its Card values.
 */
export interface UpdateCreatorTextField {
  readonly fieldId?: FieldId
  readonly name: string
  readonly bounds: CreatorRect
  readonly style: CreatorTextStyle
}

export interface UpdateCreatorTemplateInput {
  readonly name: string
  readonly canvas: CreatorCanvas
  readonly imageSlot: CreatorImageSlot | null
  readonly nameField: CreatorNameField | null
  readonly textFields: readonly UpdateCreatorTextField[]
}

export interface AddCardContentOperation {
  readonly type: 'addCardContent'
}

export interface DeleteCardContentOperation {
  readonly type: 'deleteCardContent'
  readonly cardContentId: CardContentId
}

export interface SetDeckEntryCountOperation {
  readonly type: 'setDeckEntryCount'
  readonly cardContentId: CardContentId
  readonly count: number
}

export interface AddTemplateOperation {
  readonly type: 'addTemplate'
  readonly template: NewCreatorTemplate
}

export interface UpdateTemplateOperation {
  readonly type: 'updateTemplate'
  readonly templateId: TemplateId
  readonly template: UpdateCreatorTemplateInput
}

export interface DeleteTemplateOperation {
  readonly type: 'deleteTemplate'
  readonly templateId: TemplateId
}

export interface SetCardTemplateOperation {
  readonly type: 'setCardTemplate'
  readonly cardContentId: CardContentId
  /** null selects the "no layout" state (useTemplate false, templateId null). */
  readonly templateId: TemplateId | null
}

/**
 * Model v2 — replaces a Card's own visual layout. Whatever appearance state the
 * Card was in, it ends in the individual-layout state: `useTemplate` false,
 * `templateId` null, `customLayout` set to the supplied layout. This is the
 * auto-detach the Card appearance editor issues on the first real layout change;
 * the caller is expected to pass the Card's *current resolved* layout with its
 * edit already applied, so the appearance does not jump.
 */
export interface UpdateCardLayoutOperation {
  readonly type: 'updateCardLayout'
  readonly cardContentId: CardContentId
  readonly layout: CreatorCardLayout
}

export interface SetCardImageAssetOperation {
  readonly type: 'setCardImageAsset'
  readonly cardContentId: CardContentId
  /** null clears the image reference. */
  readonly imageAssetId: CreatorAssetId | null
}

export interface SetCardFieldValueOperation {
  readonly type: 'setCardFieldValue'
  readonly cardContentId: CardContentId
  readonly fieldId: FieldId
  readonly value: string
}

export interface RegisterAssetOperation {
  readonly type: 'registerAsset'
  readonly fileName: string
  readonly mediaType: CreatorImageMediaType
  readonly hash: string
}

export interface ReorderCardContentsOperation {
  readonly type: 'reorderCardContents'
  readonly cardContentIds: readonly CardContentId[]
}

export interface ReorderDeckOperation {
  readonly type: 'reorderDeck'
  readonly cardContentIds: readonly CardContentId[]
}

/** Model v2 — sets (or clears with `null`) the Template applied to new Cards. */
export interface SetDefaultTemplateOperation {
  readonly type: 'setDefaultTemplate'
  readonly templateId: TemplateId | null
}

/** Model v2 — adds a Project-wide Field definition; a fresh `fieldId` is generated. */
export interface AddFieldDefinitionOperation {
  readonly type: 'addFieldDefinition'
  readonly label: string
}

/** Model v2 — renames a Project Field. The `fieldId` (and every reference) is kept. */
export interface RenameFieldDefinitionOperation {
  readonly type: 'renameFieldDefinition'
  readonly fieldId: FieldId
  readonly label: string
}

/**
 * Model v2 — deletes a Project Field. Cascades: every Card value and every
 * Template / customLayout placement of that `fieldId` is removed too. (The UI
 * confirmation described in v0.3 §5.3 is a caller concern, not modelled here.)
 */
export interface DeleteFieldDefinitionOperation {
  readonly type: 'deleteFieldDefinition'
  readonly fieldId: FieldId
}

/**
 * Model v2 — creates a fresh Card already bound to `templateId`. The new Card is
 * empty (no name, no image, no Field values), has deck count 0, and is appended
 * to `cardOrder` only. It never touches `defaultTemplateId`.
 */
export interface CreateCardFromTemplateOperation {
  readonly type: 'createCardFromTemplate'
  readonly templateId: TemplateId
}

/**
 * Copies a Card's full content (name, image, Field values, layout selection and
 * any customLayout) into a new Card. The copy starts with deck count 0 and is
 * appended to `cardOrder`; `deck.order` and `defaultTemplateId` are untouched.
 */
export interface DuplicateCardContentOperation {
  readonly type: 'duplicateCardContent'
  readonly cardContentId: CardContentId
}

/**
 * Model v2 — creates a new Template from a Card's current *visual* structure
 * (canvas, image slot, name field, Project Field placements, styles). It copies
 * no Card-specific data (name, image, Field values, count, ids) and always
 * issues a brand new `templateId`. A no-template Card yields a Template whose
 * image slot is the whole canvas.
 *
 * `name` is an optional user-supplied Template name: when given it is trimmed
 * and must be non-blank (a blank one fails with `INVALID_TEMPLATE` and changes
 * nothing); when omitted the name is derived from the Card's name.
 */
export interface CreateTemplateFromCardOperation {
  readonly type: 'createTemplateFromCard'
  readonly cardContentId: CardContentId
  readonly name?: string
}

export type CreatorOperation =
  | AddCardContentOperation
  | DeleteCardContentOperation
  | SetDeckEntryCountOperation
  | AddTemplateOperation
  | UpdateTemplateOperation
  | DeleteTemplateOperation
  | SetCardTemplateOperation
  | UpdateCardLayoutOperation
  | SetCardImageAssetOperation
  | SetCardFieldValueOperation
  | RegisterAssetOperation
  | ReorderCardContentsOperation
  | ReorderDeckOperation
  | SetDefaultTemplateOperation
  | AddFieldDefinitionOperation
  | RenameFieldDefinitionOperation
  | DeleteFieldDefinitionOperation
  | CreateCardFromTemplateOperation
  | CreateTemplateFromCardOperation
  | DuplicateCardContentOperation

export type CreatorOperationErrorCode =
  | 'INVALID_INPUT_STATE'
  | 'ID_GENERATION_FAILED'
  | 'CARD_CONTENT_NOT_FOUND'
  | 'INVALID_DECK_ENTRY_COUNT'
  | 'INVALID_CARD_ORDER'
  | 'INVALID_DECK_ORDER'
  | 'TEMPLATE_NOT_FOUND'
  | 'TEMPLATE_IN_USE'
  | 'INVALID_TEMPLATE'
  | 'INVALID_CARD_LAYOUT'
  | 'INVALID_ASSET'
  | 'INVALID_CARD_FIELD'
  | 'FIELD_DEFINITION_NOT_FOUND'
  | 'FIELD_LIMIT_REACHED'
  | 'INVALID_FIELD_DEFINITION'
  | 'NO_STATE_CHANGE'
  | 'INVARIANT_VIOLATION'
  | 'INTERNAL_CREATOR_ERROR'

export interface CreatorOperationError {
  readonly code: CreatorOperationErrorCode
  readonly message: string
  readonly invariantViolations?: readonly CreatorInvariantViolation[]
}

export type CreatorOperationOutcome =
  | { readonly type: 'cardContentAdded'; readonly cardContentId: CardContentId }
  | { readonly type: 'cardContentDeleted'; readonly cardContentId: CardContentId }
  | {
      readonly type: 'deckEntryCountSet'
      readonly cardContentId: CardContentId
      readonly count: number
    }
  | { readonly type: 'templateAdded'; readonly templateId: TemplateId }
  | { readonly type: 'templateUpdated'; readonly templateId: TemplateId }
  | { readonly type: 'templateDeleted'; readonly templateId: TemplateId }
  | {
      readonly type: 'cardTemplateSet'
      readonly cardContentId: CardContentId
      readonly templateId: TemplateId | null
    }
  | { readonly type: 'cardLayoutUpdated'; readonly cardContentId: CardContentId }
  | {
      readonly type: 'cardImageAssetSet'
      readonly cardContentId: CardContentId
      readonly imageAssetId: CreatorAssetId | null
    }
  | {
      readonly type: 'cardFieldValueSet'
      readonly cardContentId: CardContentId
      readonly fieldId: FieldId
    }
  | {
      readonly type: 'assetRegistered'
      readonly assetId: CreatorAssetId
      readonly reused: boolean
    }
  | { readonly type: 'cardContentsReordered' }
  | { readonly type: 'deckReordered' }
  | { readonly type: 'defaultTemplateSet'; readonly templateId: TemplateId | null }
  | { readonly type: 'fieldDefinitionAdded'; readonly fieldId: FieldId }
  | { readonly type: 'fieldDefinitionRenamed'; readonly fieldId: FieldId }
  | { readonly type: 'fieldDefinitionDeleted'; readonly fieldId: FieldId }
  | {
      readonly type: 'cardCreatedFromTemplate'
      readonly cardContentId: CardContentId
      readonly templateId: TemplateId
    }
  | {
      readonly type: 'templateCreatedFromCard'
      readonly templateId: TemplateId
      readonly cardContentId: CardContentId
    }
  | {
      readonly type: 'cardContentDuplicated'
      readonly cardContentId: CardContentId
      readonly sourceCardContentId: CardContentId
    }

export interface CreatorOperationSuccess {
  readonly ok: true
  readonly state: CreatorProject
  readonly outcome: CreatorOperationOutcome
}

export interface CreatorOperationFailure {
  readonly ok: false
  /** The exact input reference; failed operations never expose partial state. */
  readonly state: CreatorProject
  readonly error: CreatorOperationError
}

export type CreatorOperationResult = CreatorOperationSuccess | CreatorOperationFailure

const defaultRuntime: CreatorRuntime = {
  createUuid: () => {
    const cryptoApi = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto
    if (!cryptoApi?.randomUUID) {
      throw new Error('crypto.randomUUID is unavailable')
    }
    return cryptoApi.randomUUID()
  },
  now: () => new Date(),
}

function runtimeWithDefaults(runtime?: Partial<CreatorRuntime>): CreatorRuntime {
  return {
    createUuid: runtime?.createUuid ?? defaultRuntime.createUuid,
    now: runtime?.now ?? defaultRuntime.now,
  }
}

function frozenOutcome(outcome: CreatorOperationOutcome): CreatorOperationOutcome {
  return Object.freeze({ ...outcome })
}

function failure(
  state: CreatorProject,
  code: CreatorOperationErrorCode,
  message: string,
  invariantViolations?: readonly CreatorInvariantViolation[],
): CreatorOperationFailure {
  return Object.freeze({
    ok: false,
    state,
    error: Object.freeze({ code, message, invariantViolations }),
  })
}

function success(
  inputState: CreatorProject,
  candidateState: CreatorProject,
  outcome: CreatorOperationOutcome,
): CreatorOperationResult {
  const frozenState = freezeCreatorProject(candidateState)
  const violations = inspectCreatorProject(frozenState)
  if (violations.length > 0) {
    return failure(
      inputState,
      'INVARIANT_VIOLATION',
      'The operation would produce an invalid CreatorProject',
      violations,
    )
  }

  return Object.freeze({ ok: true, state: frozenState, outcome: frozenOutcome(outcome) })
}

function unchangedSuccess(
  state: CreatorProject,
  outcome: CreatorOperationOutcome,
): CreatorOperationSuccess {
  return Object.freeze({ ok: true, state, outcome: frozenOutcome(outcome) })
}

function allIds(project: CreatorProject): Set<string> {
  const ids = new Set<string>([
    project.projectId,
    ...Object.keys(project.cardContents),
    ...Object.keys(project.assets),
    ...Object.keys(project.templates),
  ])
  for (const definition of project.fieldDefinitions) ids.add(definition.fieldId)
  return ids
}

function generatedUuid(runtime: CreatorRuntime, usedIds: Set<string>): string | null {
  const value = runtime.createUuid()
  return isUuidV4(value) && !usedIds.has(value) ? value : null
}

function sameOrder(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((id, index) => id === right[index])
}

function isExactPermutation(
  current: readonly CardContentId[],
  candidate: readonly CardContentId[],
): boolean {
  if (candidate.length !== current.length || new Set(candidate).size !== candidate.length) {
    return false
  }
  const currentIds = new Set(current)
  return candidate.every((id) => currentIds.has(id))
}

function deckOrderMatchesEntries(
  state: CreatorProject,
  candidate: readonly CardContentId[],
): boolean {
  const occurrences = new Map<CardContentId, number>()
  for (const id of candidate) {
    if (!hasOwnKey(state.cardContents, id)) return false
    occurrences.set(id, (occurrences.get(id) ?? 0) + 1)
  }
  return Object.values(state.deck.entries).every(
    (entry) => (occurrences.get(entry.cardContentId) ?? 0) === entry.count,
  )
}

function addCardContent(
  state: CreatorProject,
  runtime: CreatorRuntime,
): CreatorOperationResult {
  const value = generatedUuid(runtime, allIds(state))
  if (value === null) {
    return failure(state, 'ID_GENERATION_FAILED', 'Could not generate a unique UUID v4')
  }
  const cardContentId = asCardContentId(value)
  // Model v2 — a plain new Card adopts the Project default Template if one is set.
  const usesDefaultTemplate = state.defaultTemplateId !== null
  const card: CreatorCardContent = {
    cardContentId,
    name: '',
    imageAssetId: null,
    fields: createRecord(),
    templateId: usesDefaultTemplate ? state.defaultTemplateId : null,
    useTemplate: usesDefaultTemplate,
    customLayout: null,
  }

  return success(
    state,
    {
      ...state,
      cardContents: withRecordEntry(state.cardContents, cardContentId, card),
      deck: {
        ...state.deck,
        entries: withRecordEntry(state.deck.entries, cardContentId, {
          cardContentId,
          count: 0,
        }),
      },
      cardOrder: [...state.cardOrder, cardContentId],
    },
    { type: 'cardContentAdded', cardContentId },
  )
}

function deleteCardContent(
  state: CreatorProject,
  operation: DeleteCardContentOperation,
): CreatorOperationResult {
  if (!hasOwnKey(state.cardContents, operation.cardContentId)) {
    return failure(
      state,
      'CARD_CONTENT_NOT_FOUND',
      `${String(operation.cardContentId)} is not registered`,
    )
  }

  return success(
    state,
    {
      ...state,
      cardContents: withoutRecordEntry(state.cardContents, operation.cardContentId),
      deck: {
        entries: withoutRecordEntry(state.deck.entries, operation.cardContentId),
        order: state.deck.order.filter((id) => id !== operation.cardContentId),
      },
      cardOrder: state.cardOrder.filter((id) => id !== operation.cardContentId),
    },
    { type: 'cardContentDeleted', cardContentId: operation.cardContentId },
  )
}

function setDeckEntryCount(
  state: CreatorProject,
  operation: SetDeckEntryCountOperation,
): CreatorOperationResult {
  if (!hasOwnKey(state.deck.entries, operation.cardContentId)) {
    return failure(
      state,
      'CARD_CONTENT_NOT_FOUND',
      `${String(operation.cardContentId)} has no DeckEntry`,
    )
  }
  if (!Number.isSafeInteger(operation.count) || operation.count < 0) {
    return failure(
      state,
      'INVALID_DECK_ENTRY_COUNT',
      'DeckEntry count must be a non-negative safe integer',
    )
  }

  const currentCount = state.deck.entries[operation.cardContentId].count
  if (currentCount === operation.count) {
    return failure(state, 'NO_STATE_CHANGE', 'DeckEntry already has that count')
  }

  const order = [...state.deck.order]
  if (operation.count > currentCount) {
    const copies = Array.from(
      { length: operation.count - currentCount },
      () => operation.cardContentId,
    )
    const lastIndex = order.lastIndexOf(operation.cardContentId)
    order.splice(lastIndex < 0 ? order.length : lastIndex + 1, 0, ...copies)
  } else {
    for (let remaining = currentCount - operation.count; remaining > 0; remaining -= 1) {
      const lastIndex = order.lastIndexOf(operation.cardContentId)
      if (lastIndex < 0) {
        return failure(
          state,
          'INVALID_INPUT_STATE',
          'DeckEntry count does not match deck.order',
        )
      }
      order.splice(lastIndex, 1)
    }
  }

  return success(
    state,
    {
      ...state,
      deck: {
        entries: withRecordEntry(state.deck.entries, operation.cardContentId, {
          cardContentId: operation.cardContentId,
          count: operation.count,
        }),
        order,
      },
    },
    {
      type: 'deckEntryCountSet',
      cardContentId: operation.cardContentId,
      count: operation.count,
    },
  )
}

function addTemplate(
  state: CreatorProject,
  operation: AddTemplateOperation,
  runtime: CreatorRuntime,
): CreatorOperationResult {
  if (!Array.isArray(operation.template.textFields)) {
    return failure(state, 'INVALID_TEMPLATE', 'Template textFields must be an array')
  }

  const usedIds = allIds(state)
  const templateValue = generatedUuid(runtime, usedIds)
  if (templateValue === null) {
    return failure(state, 'ID_GENERATION_FAILED', 'Could not generate a unique Template UUID v4')
  }
  usedIds.add(templateValue)

  const textFields: CreatorTextField[] = []
  const addedDefinitions: { readonly fieldId: FieldId; readonly label: string }[] = []
  for (const field of operation.template.textFields) {
    if (typeof field.name !== 'string') {
      return failure(state, 'INVALID_TEMPLATE', 'Each Template text field needs a string label')
    }
    const fieldValue = generatedUuid(runtime, usedIds)
    if (fieldValue === null) {
      return failure(state, 'ID_GENERATION_FAILED', 'Could not generate a unique field UUID v4')
    }
    usedIds.add(fieldValue)
    const fieldId = asFieldId(fieldValue)
    // Model v2 — the label is promoted to a new Project Field; the placement
    // keeps only geometry.
    addedDefinitions.push({ fieldId, label: field.name })
    textFields.push({ fieldId, bounds: field.bounds, style: field.style })
  }

  const templateId = asTemplateId(templateValue)
  return success(
    state,
    {
      ...state,
      fieldDefinitions: [...state.fieldDefinitions, ...addedDefinitions],
      templates: withRecordEntry(state.templates, templateId, {
        name: operation.template.name,
        canvas: operation.template.canvas,
        imageSlot: operation.template.imageSlot,
        nameField: operation.template.nameField,
        templateId,
        textFields,
      }),
    },
    { type: 'templateAdded', templateId },
  )
}

function deleteTemplate(
  state: CreatorProject,
  operation: DeleteTemplateOperation,
): CreatorOperationResult {
  if (!hasOwnKey(state.templates, operation.templateId)) {
    return failure(
      state,
      'TEMPLATE_NOT_FOUND',
      `${String(operation.templateId)} is not registered`,
    )
  }
  if (Object.values(state.cardContents).some((card) => card.templateId === operation.templateId)) {
    return failure(
      state,
      'TEMPLATE_IN_USE',
      `${String(operation.templateId)} is referenced by a CardContent`,
    )
  }

  // Model v2 — deleting the default Template resets defaultTemplateId to null;
  // it is never re-pointed at another Template.
  const nextDefaultTemplateId =
    state.defaultTemplateId === operation.templateId ? null : state.defaultTemplateId

  return success(
    state,
    {
      ...state,
      defaultTemplateId: nextDefaultTemplateId,
      templates: withoutRecordEntry(state.templates, operation.templateId),
    },
    { type: 'templateDeleted', templateId: operation.templateId },
  )
}

/** Geometry-only signature of a Template layout (Model v2 — no Field labels). */
function templateShape(template: {
  readonly name: string
  readonly canvas: CreatorCanvas
  readonly imageSlot: CreatorImageSlot | null
  readonly nameField: CreatorNameField | null
  readonly textFields: readonly CreatorTextField[]
}): string {
  return JSON.stringify({
    name: template.name,
    canvas: {
      width: template.canvas.width,
      height: template.canvas.height,
      backgroundColor: template.canvas.backgroundColor,
    },
    imageSlot: template.imageSlot
      ? { bounds: template.imageSlot.bounds, fit: template.imageSlot.fit }
      : null,
    nameField: template.nameField
      ? { bounds: template.nameField.bounds, style: template.nameField.style }
      : null,
    textFields: template.textFields.map((field) => ({
      fieldId: field.fieldId,
      bounds: field.bounds,
      style: field.style,
    })),
  })
}

function updateTemplate(
  state: CreatorProject,
  operation: UpdateTemplateOperation,
  runtime: CreatorRuntime,
): CreatorOperationResult {
  const current = hasOwnKey(state.templates, operation.templateId)
    ? state.templates[operation.templateId]
    : null
  if (current === null) {
    return failure(
      state,
      'TEMPLATE_NOT_FOUND',
      `${String(operation.templateId)} is not registered`,
    )
  }
  if (!Array.isArray(operation.template.textFields)) {
    return failure(state, 'INVALID_TEMPLATE', 'Template textFields must be an array')
  }

  const usedIds = allIds(state)
  const knownFieldIds = new Set<string>(
    state.fieldDefinitions.map((definition) => definition.fieldId),
  )
  const keptFieldIds = new Set<string>()
  const nextTextFields: CreatorTextField[] = []
  /** fieldId -> desired label, from this update. */
  const labelUpdates = new Map<string, string>()
  const addedDefinitions: { readonly fieldId: FieldId; readonly label: string }[] = []

  for (const field of operation.template.textFields) {
    if (typeof field.name !== 'string') {
      return failure(state, 'INVALID_TEMPLATE', 'Each Template text field needs a string label')
    }
    let fieldId: string
    if (field.fieldId !== undefined && knownFieldIds.has(field.fieldId)) {
      if (keptFieldIds.has(field.fieldId)) {
        return failure(state, 'INVALID_TEMPLATE', 'A fieldId is repeated in the update')
      }
      fieldId = field.fieldId
    } else {
      const generated = generatedUuid(runtime, usedIds)
      if (generated === null) {
        return failure(state, 'ID_GENERATION_FAILED', 'Could not generate a unique field UUID v4')
      }
      usedIds.add(generated)
      fieldId = generated
      addedDefinitions.push({ fieldId: asFieldId(fieldId), label: field.name })
    }
    keptFieldIds.add(fieldId)
    labelUpdates.set(fieldId, field.name)
    nextTextFields.push({ fieldId: asFieldId(fieldId), bounds: field.bounds, style: field.style })
  }

  // Model v2 — reconcile Project Field labels: rename existing definitions this
  // update re-labelled, append the ones it created. Removing a placement never
  // removes a Project Field (that is a separate, explicit operation).
  const nextFieldDefinitions = [
    ...state.fieldDefinitions.map((definition) => {
      const label = labelUpdates.get(definition.fieldId)
      return label !== undefined && label !== definition.label
        ? { fieldId: definition.fieldId, label }
        : definition
    }),
    ...addedDefinitions,
  ]

  const nextTemplate = {
    name: operation.template.name,
    canvas: operation.template.canvas,
    imageSlot: operation.template.imageSlot,
    nameField: operation.template.nameField,
    templateId: operation.templateId,
    textFields: nextTextFields,
  }

  const fieldDefinitionsUnchanged =
    JSON.stringify(state.fieldDefinitions) === JSON.stringify(nextFieldDefinitions)
  if (fieldDefinitionsUnchanged && templateShape(current) === templateShape(nextTemplate)) {
    return failure(state, 'NO_STATE_CHANGE', 'Template already has that definition')
  }

  return success(
    state,
    {
      ...state,
      fieldDefinitions: nextFieldDefinitions,
      templates: withRecordEntry(state.templates, operation.templateId, nextTemplate),
    },
    { type: 'templateUpdated', templateId: operation.templateId },
  )
}

function setCardTemplate(
  state: CreatorProject,
  operation: SetCardTemplateOperation,
): CreatorOperationResult {
  const card = hasOwnKey(state.cardContents, operation.cardContentId)
    ? state.cardContents[operation.cardContentId]
    : null
  if (card === null) {
    return failure(
      state,
      'CARD_CONTENT_NOT_FOUND',
      `${String(operation.cardContentId)} is not registered`,
    )
  }
  if (
    operation.templateId !== null &&
    !hasOwnKey(state.templates, operation.templateId)
  ) {
    return failure(
      state,
      'TEMPLATE_NOT_FOUND',
      `${String(operation.templateId)} is not registered`,
    )
  }

  const nextUseTemplate = operation.templateId !== null
  if (
    card.useTemplate === nextUseTemplate &&
    card.templateId === operation.templateId &&
    card.customLayout === null
  ) {
    return failure(state, 'NO_STATE_CHANGE', 'CardContent already has that layout selection')
  }

  // Model v2 — Field values are Project-scoped and Template-independent, so
  // switching (or clearing) the layout never discards Card Field values.
  return success(
    state,
    {
      ...state,
      cardContents: withRecordEntry(state.cardContents, operation.cardContentId, {
        ...card,
        useTemplate: nextUseTemplate,
        templateId: operation.templateId,
        customLayout: null,
      }),
    },
    {
      type: 'cardTemplateSet',
      cardContentId: operation.cardContentId,
      templateId: operation.templateId,
    },
  )
}

/** A stable string over a layout's editable geometry / style, ignoring names. */
function layoutShape(layout: CreatorCardLayout): string {
  return templateShape({
    name: '',
    canvas: layout.canvas,
    imageSlot: layout.imageSlot,
    nameField: layout.nameField,
    textFields: layout.textFields,
  })
}

function isLayoutInput(value: unknown): value is CreatorCardLayout {
  if (typeof value !== 'object' || value === null) return false
  const candidate = value as Record<string, unknown>
  return (
    typeof candidate.canvas === 'object' &&
    candidate.canvas !== null &&
    Array.isArray(candidate.textFields) &&
    (candidate.imageSlot === null ||
      (typeof candidate.imageSlot === 'object' && candidate.imageSlot !== undefined)) &&
    (candidate.nameField === null ||
      (typeof candidate.nameField === 'object' && candidate.nameField !== undefined))
  )
}

function updateCardLayout(
  state: CreatorProject,
  operation: UpdateCardLayoutOperation,
): CreatorOperationResult {
  const card = hasOwnKey(state.cardContents, operation.cardContentId)
    ? state.cardContents[operation.cardContentId]
    : null
  if (card === null) {
    return failure(
      state,
      'CARD_CONTENT_NOT_FOUND',
      `${String(operation.cardContentId)} is not registered`,
    )
  }
  if (!isLayoutInput(operation.layout)) {
    return failure(
      state,
      'INVALID_CARD_LAYOUT',
      'A Card layout needs a canvas, an imageSlot or null, a nameField or null, and a textFields array',
    )
  }

  const nextLayout: CreatorCardLayout = {
    canvas: operation.layout.canvas,
    imageSlot: operation.layout.imageSlot,
    nameField: operation.layout.nameField,
    textFields: operation.layout.textFields,
  }

  // A Card already in the individual-layout state whose layout would not change
  // is a no-op: an appearance editor that opens and closes without a real edit
  // must not detach a Template or bump the revision.
  const alreadyCustom =
    !card.useTemplate && card.templateId === null && card.customLayout !== null
  if (alreadyCustom && layoutShape(card.customLayout as CreatorCardLayout) === layoutShape(nextLayout)) {
    return failure(state, 'NO_STATE_CHANGE', 'The Card layout is unchanged')
  }

  // Model v2 — Field values are Project-scoped, so replacing the layout (and
  // detaching any Template) never touches the Card's Field values.
  return success(
    state,
    {
      ...state,
      cardContents: withRecordEntry(state.cardContents, operation.cardContentId, {
        ...card,
        useTemplate: false,
        templateId: null,
        customLayout: nextLayout,
      }),
    },
    { type: 'cardLayoutUpdated', cardContentId: operation.cardContentId },
  )
}

function setCardImageAsset(
  state: CreatorProject,
  operation: SetCardImageAssetOperation,
): CreatorOperationResult {
  const card = hasOwnKey(state.cardContents, operation.cardContentId)
    ? state.cardContents[operation.cardContentId]
    : null
  if (card === null) {
    return failure(
      state,
      'CARD_CONTENT_NOT_FOUND',
      `${String(operation.cardContentId)} is not registered`,
    )
  }
  if (
    operation.imageAssetId !== null &&
    !hasOwnKey(state.assets, operation.imageAssetId)
  ) {
    return failure(
      state,
      'INVALID_ASSET',
      `${String(operation.imageAssetId)} is not a registered Asset`,
    )
  }
  if (card.imageAssetId === operation.imageAssetId) {
    return failure(state, 'NO_STATE_CHANGE', 'CardContent already references that Asset')
  }

  return success(
    state,
    {
      ...state,
      cardContents: withRecordEntry(state.cardContents, operation.cardContentId, {
        ...card,
        imageAssetId: operation.imageAssetId,
      }),
    },
    {
      type: 'cardImageAssetSet',
      cardContentId: operation.cardContentId,
      imageAssetId: operation.imageAssetId,
    },
  )
}

function setCardFieldValue(
  state: CreatorProject,
  operation: SetCardFieldValueOperation,
): CreatorOperationResult {
  const card = hasOwnKey(state.cardContents, operation.cardContentId)
    ? state.cardContents[operation.cardContentId]
    : null
  if (card === null) {
    return failure(
      state,
      'CARD_CONTENT_NOT_FOUND',
      `${String(operation.cardContentId)} is not registered`,
    )
  }
  if (typeof operation.value !== 'string') {
    return failure(state, 'INVALID_INPUT_STATE', 'A Card field value must be a string')
  }
  // Model v2 — a Card may hold a value for any Project Field, whether or not
  // its active layout places it.
  const known = state.fieldDefinitions.some(
    (definition) => definition.fieldId === operation.fieldId,
  )
  if (!known) {
    return failure(
      state,
      'INVALID_CARD_FIELD',
      `${String(operation.fieldId)} is not a Project Field`,
    )
  }
  const current = hasOwnKey(card.fields, operation.fieldId)
    ? card.fields[operation.fieldId]
    : undefined
  if (current === operation.value) {
    return failure(state, 'NO_STATE_CHANGE', 'The Card field already has that value')
  }

  return success(
    state,
    {
      ...state,
      cardContents: withRecordEntry(state.cardContents, operation.cardContentId, {
        ...card,
        fields: withRecordEntry(card.fields, operation.fieldId, operation.value),
      }),
    },
    {
      type: 'cardFieldValueSet',
      cardContentId: operation.cardContentId,
      fieldId: operation.fieldId,
    },
  )
}

function registerAsset(
  state: CreatorProject,
  operation: RegisterAssetOperation,
  runtime: CreatorRuntime,
): CreatorOperationResult {
  if (
    operation.fileName.length === 0 ||
    operation.hash.length === 0 ||
    (operation.mediaType !== 'image/png' && operation.mediaType !== 'image/jpeg')
  ) {
    return failure(
      state,
      'INVALID_ASSET',
      'Asset requires a file name, hash, and PNG or JPEG media type',
    )
  }

  const existing = Object.values(state.assets).find((asset) => asset.hash === operation.hash)
  if (existing) {
    return unchangedSuccess(state, {
      type: 'assetRegistered',
      assetId: existing.assetId,
      reused: true,
    })
  }

  const value = generatedUuid(runtime, allIds(state))
  if (value === null) {
    return failure(state, 'ID_GENERATION_FAILED', 'Could not generate a unique Asset UUID v4')
  }
  const assetId = asCreatorAssetId(value)
  const asset: CreatorAsset = {
    assetId,
    fileName: operation.fileName,
    mediaType: operation.mediaType,
    hash: operation.hash,
  }

  return success(
    state,
    { ...state, assets: withRecordEntry(state.assets, assetId, asset) },
    { type: 'assetRegistered', assetId, reused: false },
  )
}

function reorderCardContents(
  state: CreatorProject,
  operation: ReorderCardContentsOperation,
): CreatorOperationResult {
  if (
    !Array.isArray(operation.cardContentIds) ||
    !isExactPermutation(state.cardOrder, operation.cardContentIds)
  ) {
    return failure(
      state,
      'INVALID_CARD_ORDER',
      'cardOrder must contain every CardContentId exactly once',
    )
  }
  if (sameOrder(state.cardOrder, operation.cardContentIds)) {
    return failure(state, 'NO_STATE_CHANGE', 'cardOrder already has that order')
  }
  return success(
    state,
    { ...state, cardOrder: operation.cardContentIds },
    { type: 'cardContentsReordered' },
  )
}

function reorderDeck(
  state: CreatorProject,
  operation: ReorderDeckOperation,
): CreatorOperationResult {
  if (
    !Array.isArray(operation.cardContentIds) ||
    !deckOrderMatchesEntries(state, operation.cardContentIds)
  ) {
    return failure(
      state,
      'INVALID_DECK_ORDER',
      'deck.order must match every DeckEntry count and contain no unknown CardContentId',
    )
  }
  if (sameOrder(state.deck.order, operation.cardContentIds)) {
    return failure(state, 'NO_STATE_CHANGE', 'deck.order already has that order')
  }
  return success(
    state,
    { ...state, deck: { ...state.deck, order: operation.cardContentIds } },
    { type: 'deckReordered' },
  )
}

function setDefaultTemplate(
  state: CreatorProject,
  operation: SetDefaultTemplateOperation,
): CreatorOperationResult {
  if (
    operation.templateId !== null &&
    !hasOwnKey(state.templates, operation.templateId)
  ) {
    return failure(
      state,
      'TEMPLATE_NOT_FOUND',
      `${String(operation.templateId)} is not registered`,
    )
  }
  if (state.defaultTemplateId === operation.templateId) {
    return failure(state, 'NO_STATE_CHANGE', 'defaultTemplateId already has that value')
  }
  return success(
    state,
    { ...state, defaultTemplateId: operation.templateId },
    { type: 'defaultTemplateSet', templateId: operation.templateId },
  )
}

function addFieldDefinition(
  state: CreatorProject,
  operation: AddFieldDefinitionOperation,
  runtime: CreatorRuntime,
): CreatorOperationResult {
  if (typeof operation.label !== 'string') {
    return failure(state, 'INVALID_FIELD_DEFINITION', 'A Project Field label must be a string')
  }
  // α ver.1 — at most MAX_PROJECT_FIELDS Project Fields. A project imported with
  // more still loads (no hard invariant); it just cannot gain another.
  if (state.fieldDefinitions.length >= MAX_PROJECT_FIELDS) {
    return failure(
      state,
      'FIELD_LIMIT_REACHED',
      `A Project may have at most ${MAX_PROJECT_FIELDS} Fields`,
    )
  }
  // Stage 9C-3: a blank / whitespace-only label auto-becomes `メモ<n>` (smallest
  // free number in this Project). A non-blank label is kept verbatim.
  const label = resolveNewFieldLabel(
    operation.label,
    state.fieldDefinitions.map((definition) => definition.label),
  )
  const value = generatedUuid(runtime, allIds(state))
  if (value === null) {
    return failure(state, 'ID_GENERATION_FAILED', 'Could not generate a unique field UUID v4')
  }
  const fieldId = asFieldId(value)
  return success(
    state,
    { ...state, fieldDefinitions: [...state.fieldDefinitions, { fieldId, label }] },
    { type: 'fieldDefinitionAdded', fieldId },
  )
}

function renameFieldDefinition(
  state: CreatorProject,
  operation: RenameFieldDefinitionOperation,
): CreatorOperationResult {
  const current = state.fieldDefinitions.find(
    (definition) => definition.fieldId === operation.fieldId,
  )
  if (!current) {
    return failure(
      state,
      'FIELD_DEFINITION_NOT_FOUND',
      `${String(operation.fieldId)} is not a Project Field`,
    )
  }
  if (typeof operation.label !== 'string') {
    return failure(state, 'INVALID_FIELD_DEFINITION', 'A Project Field label must be a string')
  }
  if (current.label === operation.label) {
    return failure(state, 'NO_STATE_CHANGE', 'The Project Field already has that label')
  }
  return success(
    state,
    {
      ...state,
      fieldDefinitions: state.fieldDefinitions.map((definition) =>
        definition.fieldId === operation.fieldId
          ? { fieldId: definition.fieldId, label: operation.label }
          : definition,
      ),
    },
    { type: 'fieldDefinitionRenamed', fieldId: operation.fieldId },
  )
}

function stripLayoutField(
  layout: CreatorCardLayout,
  fieldId: string,
): CreatorCardLayout {
  return {
    ...layout,
    textFields: layout.textFields.filter((field) => field.fieldId !== fieldId),
  }
}

function deleteFieldDefinition(
  state: CreatorProject,
  operation: DeleteFieldDefinitionOperation,
): CreatorOperationResult {
  const exists = state.fieldDefinitions.some(
    (definition) => definition.fieldId === operation.fieldId,
  )
  if (!exists) {
    return failure(
      state,
      'FIELD_DEFINITION_NOT_FOUND',
      `${String(operation.fieldId)} is not a Project Field`,
    )
  }

  const cardContents = createRecord(
    Object.entries(state.cardContents).map(([key, card]) => {
      const nextFields = Object.entries(card.fields).filter(
        ([fieldId]) => fieldId !== operation.fieldId,
      )
      const nextCustomLayout =
        card.customLayout &&
        card.customLayout.textFields.some((field) => field.fieldId === operation.fieldId)
          ? stripLayoutField(card.customLayout, operation.fieldId)
          : card.customLayout
      if (
        nextFields.length === Object.keys(card.fields).length &&
        nextCustomLayout === card.customLayout
      ) {
        return [key, card]
      }
      return [key, { ...card, fields: createRecord(nextFields), customLayout: nextCustomLayout }]
    }),
  )

  const templates = createRecord(
    Object.entries(state.templates).map(([key, template]) => {
      if (!template.textFields.some((field) => field.fieldId === operation.fieldId)) {
        return [key, template]
      }
      return [
        key,
        {
          ...template,
          textFields: template.textFields.filter((field) => field.fieldId !== operation.fieldId),
        },
      ]
    }),
  )

  return success(
    state,
    {
      ...state,
      fieldDefinitions: state.fieldDefinitions.filter(
        (definition) => definition.fieldId !== operation.fieldId,
      ),
      cardContents,
      templates,
    },
    { type: 'fieldDefinitionDeleted', fieldId: operation.fieldId },
  )
}

function createCardFromTemplate(
  state: CreatorProject,
  operation: CreateCardFromTemplateOperation,
  runtime: CreatorRuntime,
): CreatorOperationResult {
  if (!hasOwnKey(state.templates, operation.templateId)) {
    return failure(
      state,
      'TEMPLATE_NOT_FOUND',
      `${String(operation.templateId)} is not registered`,
    )
  }
  const value = generatedUuid(runtime, allIds(state))
  if (value === null) {
    return failure(state, 'ID_GENERATION_FAILED', 'Could not generate a unique UUID v4')
  }
  const cardContentId = asCardContentId(value)
  // Model v2 — the Card starts bound to the chosen Template regardless of the
  // Project default; `defaultTemplateId` is not touched.
  const card: CreatorCardContent = {
    cardContentId,
    name: '',
    imageAssetId: null,
    fields: createRecord(),
    templateId: operation.templateId,
    useTemplate: true,
    customLayout: null,
  }

  return success(
    state,
    {
      ...state,
      cardContents: withRecordEntry(state.cardContents, cardContentId, card),
      deck: {
        ...state.deck,
        entries: withRecordEntry(state.deck.entries, cardContentId, {
          cardContentId,
          count: 0,
        }),
      },
      cardOrder: [...state.cardOrder, cardContentId],
    },
    { type: 'cardCreatedFromTemplate', cardContentId, templateId: operation.templateId },
  )
}

/** The Card's current visual layout: its Template, its customLayout, or a
 * whole-canvas image slot for a no-template Card. Geometry/style only. */
function visualLayoutOfCard(
  state: CreatorProject,
  card: CreatorCardContent,
): CreatorCardLayout {
  if (card.useTemplate && card.templateId !== null && hasOwnKey(state.templates, card.templateId)) {
    const template = state.templates[card.templateId]
    return {
      canvas: template.canvas,
      imageSlot: template.imageSlot,
      nameField: template.nameField,
      textFields: template.textFields,
    }
  }
  if (!card.useTemplate && card.templateId === null && card.customLayout !== null) {
    return card.customLayout
  }
  return wholeImageCardLayout()
}

function templateNameFromCard(cardName: string, existingNames: ReadonlySet<string>): string {
  const trimmed = cardName.trim()
  const base = trimmed.length > 0 ? `${trimmed} のテンプレート` : '新しいテンプレート'
  if (!existingNames.has(base)) return base
  for (let suffix = 2; ; suffix += 1) {
    const candidate = `${base} (${suffix})`
    if (!existingNames.has(candidate)) return candidate
  }
}

function createTemplateFromCard(
  state: CreatorProject,
  operation: CreateTemplateFromCardOperation,
  runtime: CreatorRuntime,
): CreatorOperationResult {
  const card = hasOwnKey(state.cardContents, operation.cardContentId)
    ? state.cardContents[operation.cardContentId]
    : null
  if (card === null) {
    return failure(
      state,
      'CARD_CONTENT_NOT_FOUND',
      `${String(operation.cardContentId)} is not registered`,
    )
  }
  let name: string
  if (operation.name !== undefined) {
    const trimmed = operation.name.trim()
    if (trimmed.length === 0) {
      return failure(state, 'INVALID_TEMPLATE', 'Template name must not be blank')
    }
    name = trimmed
  } else {
    const existingNames = new Set(
      Object.values(state.templates).map((template) => template.name),
    )
    name = templateNameFromCard(card.name, existingNames)
  }

  const value = generatedUuid(runtime, allIds(state))
  if (value === null) {
    return failure(state, 'ID_GENERATION_FAILED', 'Could not generate a unique Template UUID v4')
  }
  const templateId = asTemplateId(value)
  const layout = visualLayoutOfCard(state, card)

  return success(
    state,
    {
      ...state,
      templates: withRecordEntry(state.templates, templateId, {
        templateId,
        name,
        canvas: layout.canvas,
        imageSlot: layout.imageSlot,
        nameField: layout.nameField,
        textFields: layout.textFields,
      }),
    },
    { type: 'templateCreatedFromCard', templateId, cardContentId: operation.cardContentId },
  )
}

function duplicateCardContent(
  state: CreatorProject,
  operation: DuplicateCardContentOperation,
  runtime: CreatorRuntime,
): CreatorOperationResult {
  const source = hasOwnKey(state.cardContents, operation.cardContentId)
    ? state.cardContents[operation.cardContentId]
    : null
  if (source === null) {
    return failure(
      state,
      'CARD_CONTENT_NOT_FOUND',
      `${String(operation.cardContentId)} is not registered`,
    )
  }
  const value = generatedUuid(runtime, allIds(state))
  if (value === null) {
    return failure(state, 'ID_GENERATION_FAILED', 'Could not generate a unique UUID v4')
  }
  const cardContentId = asCardContentId(value)
  const copy: CreatorCardContent = {
    cardContentId,
    name: source.name,
    imageAssetId: source.imageAssetId,
    fields: createRecord(Object.entries(source.fields)),
    templateId: source.templateId,
    useTemplate: source.useTemplate,
    customLayout: source.customLayout,
  }

  return success(
    state,
    {
      ...state,
      cardContents: withRecordEntry(state.cardContents, cardContentId, copy),
      deck: {
        ...state.deck,
        entries: withRecordEntry(state.deck.entries, cardContentId, {
          cardContentId,
          count: 0,
        }),
      },
      cardOrder: [...state.cardOrder, cardContentId],
    },
    {
      type: 'cardContentDuplicated',
      cardContentId,
      sourceCardContentId: operation.cardContentId,
    },
  )
}

export function createCreatorProject(
  input: CreateCreatorProjectInput,
  runtime?: Partial<CreatorRuntime>,
): CreatorProject {
  const resolvedRuntime = runtimeWithDefaults(runtime)
  const projectIdValue = resolvedRuntime.createUuid()
  if (!isUuidV4(projectIdValue)) {
    throw new Error('Could not generate a Project UUID v4')
  }
  const createdAt = resolvedRuntime.now().toISOString()
  const project = freezeCreatorProject({
    formatVersion: CREATOR_PROJECT_FORMAT_VERSION,
    projectId: asProjectId(projectIdValue),
    projectName: null,
    createdAt,
    updatedAt: null,
    creatorVersion: input.creatorVersion,
    revision: 1,
    notes: '',
    defaultTemplateId: null,
    fieldDefinitions: [],
    cardContents: createRecord(),
    deck: { entries: createRecord(), order: [] },
    assets: createRecord(),
    templates: createRecord(),
    cardOrder: [],
  })
  const violations = inspectCreatorProject(project)
  if (violations.length > 0) {
    throw new Error('Could not create a valid Creator Project')
  }
  return project
}

/** The only public entry point for formal changes to an existing CreatorProject. */
export function applyCreatorOperation(
  state: CreatorProject,
  operation: CreatorOperation,
  runtime?: Partial<CreatorRuntime>,
): CreatorOperationResult {
  const inputViolations = inspectCreatorProject(state)
  if (inputViolations.length > 0) {
    return failure(
      state,
      'INVALID_INPUT_STATE',
      'Cannot apply an operation to an invalid CreatorProject',
      inputViolations,
    )
  }

  const resolvedRuntime = runtimeWithDefaults(runtime)
  try {
    switch (operation.type) {
      case 'addCardContent':
        return addCardContent(state, resolvedRuntime)
      case 'deleteCardContent':
        return deleteCardContent(state, operation)
      case 'setDeckEntryCount':
        return setDeckEntryCount(state, operation)
      case 'addTemplate':
        return addTemplate(state, operation, resolvedRuntime)
      case 'updateTemplate':
        return updateTemplate(state, operation, resolvedRuntime)
      case 'deleteTemplate':
        return deleteTemplate(state, operation)
      case 'setCardTemplate':
        return setCardTemplate(state, operation)
      case 'updateCardLayout':
        return updateCardLayout(state, operation)
      case 'setCardImageAsset':
        return setCardImageAsset(state, operation)
      case 'setCardFieldValue':
        return setCardFieldValue(state, operation)
      case 'registerAsset':
        return registerAsset(state, operation, resolvedRuntime)
      case 'reorderCardContents':
        return reorderCardContents(state, operation)
      case 'reorderDeck':
        return reorderDeck(state, operation)
      case 'setDefaultTemplate':
        return setDefaultTemplate(state, operation)
      case 'addFieldDefinition':
        return addFieldDefinition(state, operation, resolvedRuntime)
      case 'renameFieldDefinition':
        return renameFieldDefinition(state, operation)
      case 'deleteFieldDefinition':
        return deleteFieldDefinition(state, operation)
      case 'createCardFromTemplate':
        return createCardFromTemplate(state, operation, resolvedRuntime)
      case 'createTemplateFromCard':
        return createTemplateFromCard(state, operation, resolvedRuntime)
      case 'duplicateCardContent':
        return duplicateCardContent(state, operation, resolvedRuntime)
      default:
        return failure(
          state,
          'INTERNAL_CREATOR_ERROR',
          'Unsupported Creator operation',
        )
    }
  } catch {
    return failure(
      state,
      'INTERNAL_CREATOR_ERROR',
      'Creator operation failed without changing the input state',
    )
  }
}
