import { findFieldLabel } from '../../creator'
import type {
  CreatorCardLayout,
  CreatorFieldDefinitionList,
  CreatorRect,
  CreatorTemplate,
  CreatorTextField,
  CreatorTextStyle,
  FieldId,
  NewCreatorTemplate,
  UpdateCreatorTemplateInput,
} from '../../creator'

/** A Stage-1-valid text style used as the base for every Template field the UI creates. */
export const DEFAULT_TEXT_STYLE: CreatorTextStyle = Object.freeze({
  fontSize: 28,
  minFontSize: 12,
  fontFamily: 'sans-serif',
  fontWeight: 400,
  color: '#111111',
  horizontalAlign: 'left',
  verticalAlign: 'top',
  wrap: true,
  autoShrink: true,
})

/**
 * Default geometry for a text-field placement — one shared source so neither
 * editor sprouts its own magic numbers. `index` fans successive placements down
 * the canvas.
 */
export function defaultTextFieldBounds(
  canvasWidth: number,
  canvasHeight: number,
  index: number,
): CreatorRect {
  return {
    x: 48,
    y: Math.min(
      Math.max(0, canvasHeight - 320) + index * 60,
      Math.max(0, canvasHeight - 48),
    ),
    width: Math.max(1, canvasWidth - 96),
    height: 48,
  }
}

/**
 * Default placement for a text-field the Card appearance editor adds to a layout.
 * `index` is the position in the layout's `textFields`.
 */
export function defaultLayoutTextField(
  layout: CreatorCardLayout,
  fieldId: FieldId,
  index: number,
): CreatorTextField {
  return {
    fieldId,
    bounds: defaultTextFieldBounds(layout.canvas.width, layout.canvas.height, index),
    style: { ...DEFAULT_TEXT_STYLE },
  }
}

/** Default draft row for a Project Field the Template editor turns on for the first time. */
export function defaultTemplateFieldDraft(
  canvasWidth: number,
  canvasHeight: number,
  fieldId: FieldId,
  index: number,
): TemplateFieldDraft {
  const bounds = defaultTextFieldBounds(canvasWidth, canvasHeight, index)
  return {
    fieldId,
    x: bounds.x,
    y: bounds.y,
    width: bounds.width,
    height: bounds.height,
    fontSize: DEFAULT_TEXT_STYLE.fontSize,
  }
}

export const DEFAULT_CANVAS_WIDTH = 744
export const DEFAULT_CANVAS_HEIGHT = 1039

/** The Template the "New template" button creates. */
export function createDefaultTemplateInput(name = 'Standard Card'): NewCreatorTemplate {
  return {
    name,
    canvas: {
      width: DEFAULT_CANVAS_WIDTH,
      height: DEFAULT_CANVAS_HEIGHT,
      backgroundColor: '#ffffff',
    },
    imageSlot: {
      bounds: { x: 48, y: 48, width: DEFAULT_CANVAS_WIDTH - 96, height: 520 },
      fit: 'cover',
    },
    nameField: {
      bounds: { x: 48, y: 588, width: DEFAULT_CANVAS_WIDTH - 96, height: 84 },
      style: { ...DEFAULT_TEXT_STYLE, fontSize: 40, fontWeight: 700, horizontalAlign: 'center' },
    },
    textFields: [],
  }
}

/** The user-facing name of the Template every new Project is seeded with. */
export const INITIAL_PROJECT_TEMPLATE_NAME = 'Standard Card'

/**
 * The single Template a brand-new Project starts with, so "what a Template is
 * and that it applies to Cards" is visible from the first screen. Unlike the
 * "New template" preset above, its image slot is near-full-bleed (a small even
 * margin, not a top strip), so a fresh Card does not look like the artwork only
 * fills the top half. A slim name band is overlaid near the bottom without
 * shrinking the image. Final layout tooling comes with a later Editor pass.
 */
export function createInitialProjectTemplateInput(
  name = INITIAL_PROJECT_TEMPLATE_NAME,
): NewCreatorTemplate {
  const margin = 24
  return {
    name,
    canvas: {
      width: DEFAULT_CANVAS_WIDTH,
      height: DEFAULT_CANVAS_HEIGHT,
      backgroundColor: '#ffffff',
    },
    imageSlot: {
      bounds: {
        x: margin,
        y: margin,
        width: DEFAULT_CANVAS_WIDTH - margin * 2,
        height: DEFAULT_CANVAS_HEIGHT - margin * 2,
      },
      fit: 'cover',
    },
    nameField: {
      bounds: {
        x: 48,
        y: DEFAULT_CANVAS_HEIGHT - 132,
        width: DEFAULT_CANVAS_WIDTH - 96,
        height: 84,
      },
      style: { ...DEFAULT_TEXT_STYLE, fontSize: 40, fontWeight: 700, horizontalAlign: 'center' },
    },
    textFields: [],
  }
}

export interface TemplateFieldDraft {
  /** Always an existing Project Field — the Template editor only places, never invents, Fields. */
  readonly fieldId: FieldId
  x: number
  y: number
  width: number
  height: number
  fontSize: number
}

export interface TemplateDraft {
  name: string
  canvasWidth: number
  canvasHeight: number
  transparent: boolean
  backgroundColor: string
  imageEnabled: boolean
  imageX: number
  imageY: number
  imageWidth: number
  imageHeight: number
  imageFit: 'cover' | 'contain'
  nameEnabled: boolean
  nameX: number
  nameY: number
  nameWidth: number
  nameHeight: number
  nameFontSize: number
  fields: TemplateFieldDraft[]
}

/**
 * A stable string that changes whenever the canonical Template's editable
 * geometry changes — the generated fieldIds Apply issues, and a wholesale
 * replacement by Import under the same templateId. Used as the TemplateForm
 * remount key so the draft re-seeds from canonical. Project Field *labels* are
 * deliberately excluded: they are renamed through their own immediate operation,
 * and a rename must not remount the form and discard in-progress geometry.
 */
export function templateSignature(template: CreatorTemplate): string {
  return JSON.stringify({
    id: template.templateId,
    name: template.name,
    canvas: template.canvas,
    imageSlot: template.imageSlot,
    nameField: template.nameField,
    textFields: template.textFields.map((field) => ({
      fieldId: field.fieldId,
      bounds: field.bounds,
      style: field.style,
    })),
  })
}

export function templateToDraft(template: CreatorTemplate): TemplateDraft {
  return {
    name: template.name,
    canvasWidth: template.canvas.width,
    canvasHeight: template.canvas.height,
    transparent: template.canvas.backgroundColor === null,
    backgroundColor: template.canvas.backgroundColor ?? '#ffffff',
    imageEnabled: template.imageSlot !== null,
    imageX: template.imageSlot?.bounds.x ?? 48,
    imageY: template.imageSlot?.bounds.y ?? 48,
    imageWidth: template.imageSlot?.bounds.width ?? DEFAULT_CANVAS_WIDTH - 96,
    imageHeight: template.imageSlot?.bounds.height ?? 520,
    imageFit: template.imageSlot?.fit ?? 'cover',
    nameEnabled: template.nameField !== null,
    nameX: template.nameField?.bounds.x ?? 48,
    nameY: template.nameField?.bounds.y ?? 588,
    nameWidth: template.nameField?.bounds.width ?? DEFAULT_CANVAS_WIDTH - 96,
    nameHeight: template.nameField?.bounds.height ?? 84,
    nameFontSize: template.nameField?.style.fontSize ?? 40,
    fields: template.textFields.map((field) => ({
      fieldId: field.fieldId,
      x: field.bounds.x,
      y: field.bounds.y,
      width: field.bounds.width,
      height: field.bounds.height,
      fontSize: field.style.fontSize,
    })),
  }
}

export function draftToUpdateInput(
  draft: TemplateDraft,
  fieldDefinitions: CreatorFieldDefinitionList,
): UpdateCreatorTemplateInput {
  return {
    name: draft.name,
    canvas: {
      width: draft.canvasWidth,
      height: draft.canvasHeight,
      backgroundColor: draft.transparent ? null : draft.backgroundColor,
    },
    imageSlot: draft.imageEnabled
      ? {
          bounds: {
            x: draft.imageX,
            y: draft.imageY,
            width: draft.imageWidth,
            height: draft.imageHeight,
          },
          fit: draft.imageFit,
        }
      : null,
    nameField: draft.nameEnabled
      ? {
          bounds: {
            x: draft.nameX,
            y: draft.nameY,
            width: draft.nameWidth,
            height: draft.nameHeight,
          },
          style: {
            ...DEFAULT_TEXT_STYLE,
            fontSize: draft.nameFontSize,
            fontWeight: 700,
            horizontalAlign: 'center',
          },
        }
      : null,
    textFields: draft.fields.map((field) => ({
      fieldId: field.fieldId,
      name: findFieldLabel(fieldDefinitions, field.fieldId) ?? '',
      bounds: { x: field.x, y: field.y, width: field.width, height: field.height },
      style: { ...DEFAULT_TEXT_STYLE, fontSize: field.fontSize },
    })),
  }
}

/**
 * Semantic equality of two Template drafts: they produce the same
 * {@link UpdateCreatorTemplateInput}. Used to tell whether the Template editor
 * still holds un-applied changes, so editing a value and then restoring it
 * returns the draft to "clean". Field labels are not part of a draft, so an
 * empty `fieldDefinitions` is fine here — only geometry / placement is compared.
 */
export function templateDraftsEqual(a: TemplateDraft, b: TemplateDraft): boolean {
  return (
    JSON.stringify(draftToUpdateInput(a, [])) === JSON.stringify(draftToUpdateInput(b, []))
  )
}
