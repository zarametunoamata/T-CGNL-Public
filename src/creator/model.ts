import type {
  CardContentId,
  CreatorAssetId,
  FieldId,
  ProjectId,
  TemplateId,
} from './ids'
import { createRecord } from './record'

export const CREATOR_PROJECT_FORMAT_VERSION = 2 as const
/** α ver.1 limit; the array-based model can be raised to the planned future limit later. */
export const MAX_TEMPLATE_TEXT_FIELDS = 5
/**
 * α ver.1 limit on Project Field definitions. Enforced by `addFieldDefinition`
 * (a 6th add is refused); NOT a hard project invariant, so a `.cgnlp` that
 * already holds more than this still loads — it just cannot gain more Fields.
 */
export const MAX_PROJECT_FIELDS = 5

/**
 * Canvas a Card renders on when it has no Template and no custom layout — the
 * single source of truth shared by the renderer fallback and the
 * "no-template Card → whole-canvas image Template" operation.
 */
export const CREATOR_FALLBACK_CANVAS_WIDTH = 744
export const CREATOR_FALLBACK_CANVAS_HEIGHT = 1039

/**
 * A Project-wide Field definition (Model v2). The `fieldId` is the stable
 * identity used as the key of {@link CreatorCardContent.fields} and referenced
 * by {@link CreatorTextField.fieldId}; `label` is the display name and can be
 * renamed without changing the `fieldId`. Templates no longer own the label.
 */
export interface CreatorFieldDefinition {
  readonly fieldId: FieldId
  readonly label: string
}

export type CreatorFieldDefinitionList = readonly CreatorFieldDefinition[]

export type CreatorImageMediaType = 'image/png' | 'image/jpeg'

export interface CreatorRect {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

export interface CreatorCanvas {
  readonly width: number
  readonly height: number
  /** null represents a transparent canvas. */
  readonly backgroundColor: string | null
}

export interface CreatorImageSlot {
  readonly bounds: CreatorRect
  readonly fit: 'cover' | 'contain'
}

export interface CreatorTextStyle {
  readonly fontSize: number
  readonly minFontSize: number
  readonly fontFamily: string
  readonly fontWeight: number
  readonly color: string
  readonly horizontalAlign: 'left' | 'center' | 'right'
  readonly verticalAlign: 'top' | 'middle' | 'bottom'
  readonly wrap: boolean
  readonly autoShrink: boolean
}

export interface CreatorNameField {
  readonly bounds: CreatorRect
  readonly style: CreatorTextStyle
}

/**
 * A text field placement inside a layout (Model v2). It holds only the drawing
 * definition for a Project Field: which `fieldId` to render and where/how. The
 * human-facing label lives on the Project {@link CreatorFieldDefinition}.
 */
export interface CreatorTextField {
  readonly fieldId: FieldId
  readonly bounds: CreatorRect
  readonly style: CreatorTextStyle
}

export interface CreatorCardLayout {
  readonly canvas: CreatorCanvas
  readonly imageSlot: CreatorImageSlot | null
  readonly nameField: CreatorNameField | null
  readonly textFields: readonly CreatorTextField[]
}

export interface CreatorTemplate extends CreatorCardLayout {
  readonly templateId: TemplateId
  readonly name: string
}

export interface CreatorCardContent {
  readonly cardContentId: CardContentId
  readonly name: string
  readonly imageAssetId: CreatorAssetId | null
  /**
   * Card-specific values keyed by a Project {@link CreatorFieldDefinition}
   * `fieldId`. Independent of any Template: a Card keeps its Field values even
   * with no active layout. Missing values are omitted.
   */
  readonly fields: Readonly<Record<string, string>>
  /** Set only while useTemplate is true; individual layouts do not retain it. */
  readonly templateId: TemplateId | null
  readonly useTemplate: boolean
  /** Set only while useTemplate is false and templateId is null. */
  readonly customLayout: CreatorCardLayout | null
}

export interface CreatorDeckEntry {
  readonly cardContentId: CardContentId
  readonly count: number
}

export interface CreatorDeck {
  readonly entries: Readonly<Record<string, CreatorDeckEntry>>
  /** Index 0 is the deck top. Duplicate CardContentIds are expected. */
  readonly order: readonly CardContentId[]
}

export interface CreatorAsset {
  readonly assetId: CreatorAssetId
  readonly fileName: string
  readonly mediaType: CreatorImageMediaType
  /** Content hash metadata only; Stage 1 does not calculate or verify it. */
  readonly hash: string
}

export type CreatorCardContentRegistry = Readonly<Record<string, CreatorCardContent>>
export type CreatorAssetRegistry = Readonly<Record<string, CreatorAsset>>
export type CreatorTemplateRegistry = Readonly<Record<string, CreatorTemplate>>

export interface CreatorProject {
  readonly formatVersion: typeof CREATOR_PROJECT_FORMAT_VERSION
  readonly projectId: ProjectId
  /** null means the project has not received a persisted name yet. */
  readonly projectName: string | null
  readonly createdAt: string
  /** Updated only by a future successful explicit-save workflow. */
  readonly updatedAt: string | null
  readonly creatorVersion: string
  readonly revision: number
  readonly notes: string
  /**
   * Model v2: the Template applied automatically to a Card created by the plain
   * `addCardContent` operation. `null` means new Cards start with no layout.
   * A non-null value must reference an existing Template.
   */
  readonly defaultTemplateId: TemplateId | null
  /**
   * Model v2: Project-wide Field definitions, in display order. Each `fieldId`
   * is unique. Card values (`CardContent.fields`) and Template placements
   * (`CreatorTextField.fieldId`) reference these.
   */
  readonly fieldDefinitions: CreatorFieldDefinitionList
  readonly cardContents: CreatorCardContentRegistry
  readonly deck: CreatorDeck
  readonly assets: CreatorAssetRegistry
  readonly templates: CreatorTemplateRegistry
  /** Creator management order, distinct from deck.order. */
  readonly cardOrder: readonly CardContentId[]
}

/** Resolves the display label for a `fieldId`, or `undefined` if it is not a Project Field. */
export function findFieldLabel(
  fieldDefinitions: CreatorFieldDefinitionList,
  fieldId: string,
): string | undefined {
  return fieldDefinitions.find((definition) => definition.fieldId === fieldId)?.label
}

function freezeRect(rect: CreatorRect): CreatorRect {
  return Object.freeze({ ...rect })
}

function freezeStyle(style: CreatorTextStyle): CreatorTextStyle {
  return Object.freeze({ ...style })
}

function freezeNameField(field: CreatorNameField | null): CreatorNameField | null {
  return field
    ? Object.freeze({ bounds: freezeRect(field.bounds), style: freezeStyle(field.style) })
    : null
}

function freezeImageSlot(slot: CreatorImageSlot | null): CreatorImageSlot | null {
  return slot ? Object.freeze({ bounds: freezeRect(slot.bounds), fit: slot.fit }) : null
}

function freezeTextField(field: CreatorTextField): CreatorTextField {
  return Object.freeze({
    fieldId: field.fieldId,
    bounds: freezeRect(field.bounds),
    style: freezeStyle(field.style),
  })
}

function freezeLayout(layout: CreatorCardLayout): CreatorCardLayout {
  return Object.freeze({
    canvas: Object.freeze({ ...layout.canvas }),
    imageSlot: freezeImageSlot(layout.imageSlot),
    nameField: freezeNameField(layout.nameField),
    textFields: Object.freeze(layout.textFields.map(freezeTextField)),
  })
}

/**
 * The concrete layout a Card resolves to when it has no Template and no custom
 * layout: its own image fills the whole fallback canvas, with no card-name or
 * Field overlays. Single source of truth for the "no template" appearance — the
 * renderer fallback, the "no-template Card → Template" operation, and the Card
 * appearance editor all read it, and it is the base an auto-detach copies into
 * `customLayout`. A fresh frozen object is returned on every call.
 */
export function wholeImageCardLayout(): CreatorCardLayout {
  return freezeLayout({
    canvas: {
      width: CREATOR_FALLBACK_CANVAS_WIDTH,
      height: CREATOR_FALLBACK_CANVAS_HEIGHT,
      backgroundColor: '#ffffff',
    },
    imageSlot: {
      bounds: {
        x: 0,
        y: 0,
        width: CREATOR_FALLBACK_CANVAS_WIDTH,
        height: CREATOR_FALLBACK_CANVAS_HEIGHT,
      },
      fit: 'cover',
    },
    nameField: null,
    textFields: [],
  })
}

/** Creates an isolated, deeply frozen snapshot for public Creator results. */
export function freezeCreatorProject(project: CreatorProject): CreatorProject {
  const cardContents = createRecord(
    Object.entries(project.cardContents).map(([key, card]) => [
      key,
      Object.freeze({
        ...card,
        fields: Object.freeze(createRecord(Object.entries(card.fields))),
        customLayout: card.customLayout ? freezeLayout(card.customLayout) : null,
      }),
    ]),
  )
  const deckEntries = createRecord(
    Object.entries(project.deck.entries).map(([key, entry]) => [
      key,
      Object.freeze({ ...entry }),
    ]),
  )
  const assets = createRecord(
    Object.entries(project.assets).map(([key, asset]) => [key, Object.freeze({ ...asset })]),
  )
  const templates = createRecord(
    Object.entries(project.templates).map(([key, template]) => {
      const layout = freezeLayout(template)
      return [key, Object.freeze({ ...layout, templateId: template.templateId, name: template.name })]
    }),
  )

  const fieldDefinitions = Object.freeze(
    project.fieldDefinitions.map((definition) =>
      Object.freeze({ fieldId: definition.fieldId, label: definition.label }),
    ),
  )

  return Object.freeze({
    ...project,
    fieldDefinitions,
    cardContents: Object.freeze(cardContents),
    deck: Object.freeze({
      entries: Object.freeze(deckEntries),
      order: Object.freeze([...project.deck.order]),
    }),
    assets: Object.freeze(assets),
    templates: Object.freeze(templates),
    cardOrder: Object.freeze([...project.cardOrder]),
  })
}
