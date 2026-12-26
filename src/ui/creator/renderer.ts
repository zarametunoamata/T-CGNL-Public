import {
  CREATOR_FALLBACK_CANVAS_HEIGHT,
  CREATOR_FALLBACK_CANVAS_WIDTH,
  wholeImageCardLayout,
} from '../../creator'
import type {
  CreatorCardContent,
  CreatorCardLayout,
  CreatorProject,
  CreatorRect,
  CreatorTextStyle,
} from '../../creator'

/** Canvas used when a Card has no Template and no custom layout (shared with the Creator model). */
export const FALLBACK_CANVAS_WIDTH = CREATOR_FALLBACK_CANVAS_WIDTH
export const FALLBACK_CANVAS_HEIGHT = CREATOR_FALLBACK_CANVAS_HEIGHT

export type CardRenderOp =
  | {
      readonly kind: 'image'
      readonly assetId: string
      readonly bounds: CreatorRect
      readonly fit: 'cover' | 'contain'
    }
  | {
      readonly kind: 'text'
      readonly role: 'name' | 'field'
      readonly fieldId: string | null
      readonly text: string
      readonly bounds: CreatorRect
      readonly style: CreatorTextStyle
    }

/** A pure, canvas-free description of what to draw for one Card. */
export interface CardRenderPlan {
  readonly width: number
  readonly height: number
  readonly background: string | null
  readonly hasLayout: boolean
  readonly ops: readonly CardRenderOp[]
}

export interface PlanCardRenderInput {
  readonly cardName: string
  readonly fields: Readonly<Record<string, string>>
  readonly imageAssetId: string | null
  readonly layout: CreatorCardLayout | null
}

/** Resolves the layout a Card renders with: its Template, its custom layout, or none. */
export function resolveCardLayout(
  project: CreatorProject,
  card: CreatorCardContent,
): CreatorCardLayout | null {
  if (card.useTemplate && card.templateId !== null) {
    const template = project.templates[card.templateId]
    return template ?? null
  }
  if (!card.useTemplate && card.templateId === null && card.customLayout !== null) {
    return card.customLayout
  }
  return null
}

/**
 * Builds the render plan.
 *
 * Model v2 — a Card with no layout (`useTemplate=false`, `templateId=null`,
 * `customLayout=null`) means "no Template: the Card's own image is the finished
 * card". That appearance is resolved from {@link wholeImageCardLayout} (the
 * shared no-template SSOT), not re-hardcoded here: the image fills the whole
 * fallback canvas and nothing else — no Card name, no Project Field values — is
 * drawn on top. `hasLayout` still reports whether the Card had an explicit
 * Template / custom layout, so callers can tell the two apart.
 */
export function planCardRender(input: PlanCardRenderInput): CardRenderPlan {
  const hasLayout = input.layout !== null
  const layout = input.layout ?? wholeImageCardLayout()
  const ops: CardRenderOp[] = []

  if (layout.imageSlot !== null && input.imageAssetId !== null) {
    ops.push({
      kind: 'image',
      assetId: input.imageAssetId,
      bounds: layout.imageSlot.bounds,
      fit: layout.imageSlot.fit,
    })
  }

  if (layout.nameField !== null && input.cardName.trim().length > 0) {
    ops.push({
      kind: 'text',
      role: 'name',
      fieldId: null,
      text: input.cardName,
      bounds: layout.nameField.bounds,
      style: layout.nameField.style,
    })
  }

  for (const field of layout.textFields) {
    const value = input.fields[field.fieldId] ?? ''
    if (value.trim().length === 0) continue
    ops.push({
      kind: 'text',
      role: 'field',
      fieldId: field.fieldId,
      text: value,
      bounds: field.bounds,
      style: field.style,
    })
  }

  return {
    width: layout.canvas.width,
    height: layout.canvas.height,
    background: layout.canvas.backgroundColor,
    hasLayout,
    ops,
  }
}

/** Rect an image is drawn into so it keeps its aspect ratio inside `bounds`. */
export function computeImageDrawRect(
  bounds: CreatorRect,
  naturalWidth: number,
  naturalHeight: number,
  fit: 'cover' | 'contain',
): CreatorRect {
  if (naturalWidth <= 0 || naturalHeight <= 0) return bounds
  const scaleX = bounds.width / naturalWidth
  const scaleY = bounds.height / naturalHeight
  const scale = fit === 'cover' ? Math.max(scaleX, scaleY) : Math.min(scaleX, scaleY)
  const width = naturalWidth * scale
  const height = naturalHeight * scale
  return {
    x: bounds.x + (bounds.width - width) / 2,
    y: bounds.y + (bounds.height - height) / 2,
    width,
    height,
  }
}

function naturalImageSize(image: CanvasImageSource): { width: number; height: number } {
  const candidate = image as {
    naturalWidth?: number
    naturalHeight?: number
    width?: number | { baseVal: number }
    height?: number | { baseVal: number }
  }
  const width =
    candidate.naturalWidth ??
    (typeof candidate.width === 'number' ? candidate.width : candidate.width?.baseVal) ??
    0
  const height =
    candidate.naturalHeight ??
    (typeof candidate.height === 'number' ? candidate.height : candidate.height?.baseVal) ??
    0
  return { width, height }
}

function wrapLines(
  context: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
): string[] {
  const paragraphs = text.split('\n')
  if (!Number.isFinite(maxWidth)) return paragraphs

  const lines: string[] = []
  for (const paragraph of paragraphs) {
    const words = paragraph.split(/(\s+)/u).filter((token) => token.length > 0)
    let current = ''
    for (const word of words) {
      const candidate = current + word
      if (context.measureText(candidate).width <= maxWidth || current.length === 0) {
        current = candidate
      } else {
        lines.push(current.trimEnd())
        current = word.trimStart()
      }
    }
    lines.push(current.trimEnd())
  }
  return lines.length > 0 ? lines : ['']
}

function drawTextOp(
  context: CanvasRenderingContext2D,
  op: Extract<CardRenderOp, { kind: 'text' }>,
): void {
  const { bounds, style } = op
  context.save()
  context.beginPath()
  context.rect(bounds.x, bounds.y, bounds.width, bounds.height)
  context.clip()

  context.textBaseline = 'top'
  context.textAlign = style.horizontalAlign
  context.fillStyle = style.color

  let fontSize = style.fontSize
  const applyFont = (size: number): void => {
    context.font = `${style.fontWeight} ${size}px ${style.fontFamily}`
  }
  applyFont(fontSize)
  let lines = wrapLines(context, op.text, style.wrap ? bounds.width : Number.POSITIVE_INFINITY)

  if (style.autoShrink) {
    const widest = (): number =>
      lines.reduce((max, line) => Math.max(max, context.measureText(line).width), 0)
    while (
      fontSize > style.minFontSize &&
      (widest() > bounds.width || lines.length * fontSize * 1.2 > bounds.height)
    ) {
      fontSize = Math.max(style.minFontSize, fontSize - 1)
      applyFont(fontSize)
      lines = wrapLines(context, op.text, style.wrap ? bounds.width : Number.POSITIVE_INFINITY)
    }
  }

  const lineHeight = fontSize * 1.2
  const blockHeight = lines.length * lineHeight
  const startY =
    style.verticalAlign === 'top'
      ? bounds.y
      : style.verticalAlign === 'bottom'
        ? bounds.y + bounds.height - blockHeight
        : bounds.y + (bounds.height - blockHeight) / 2
  const anchorX =
    style.horizontalAlign === 'left'
      ? bounds.x
      : style.horizontalAlign === 'right'
        ? bounds.x + bounds.width
        : bounds.x + bounds.width / 2

  lines.forEach((line, index) => {
    context.fillText(line, anchorX, startY + index * lineHeight)
  })
  context.restore()
}

/** Executes a plan against a real 2D context. Missing images are skipped, not fatal. */
export function rasterizePlan(
  plan: CardRenderPlan,
  context: CanvasRenderingContext2D,
  images: ReadonlyMap<string, CanvasImageSource>,
): void {
  context.save()
  context.clearRect(0, 0, plan.width, plan.height)
  if (plan.background !== null) {
    context.fillStyle = plan.background
    context.fillRect(0, 0, plan.width, plan.height)
  }

  for (const op of plan.ops) {
    if (op.kind === 'image') {
      const image = images.get(op.assetId)
      if (image === undefined) continue
      const natural = naturalImageSize(image)
      context.save()
      context.beginPath()
      context.rect(op.bounds.x, op.bounds.y, op.bounds.width, op.bounds.height)
      context.clip()
      const rect = computeImageDrawRect(op.bounds, natural.width, natural.height, op.fit)
      context.drawImage(image, rect.x, rect.y, rect.width, rect.height)
      context.restore()
    } else {
      drawTextOp(context, op)
    }
  }
  context.restore()
}

export interface RenderTargetCanvas {
  width: number
  height: number
  getContext(contextId: '2d'): CanvasRenderingContext2D | null
  toBlob?(callback: (blob: Blob | null) => void, type?: string): void
  convertToBlob?(options?: { type?: string }): Promise<Blob>
}

export type RenderPngErrorCode =
  | 'RENDER_CONTEXT_UNAVAILABLE'
  | 'RENDER_FAILED'
  | 'PNG_EXPORT_FAILED'
  | 'REQUIRED_IMAGE_UNAVAILABLE'

export type RenderPngResult =
  | { readonly ok: true; readonly blob: Blob }
  | { readonly ok: false; readonly error: { readonly code: RenderPngErrorCode; readonly message: string } }

export interface RenderPngInput {
  readonly plan: CardRenderPlan
  readonly images: ReadonlyMap<string, CanvasImageSource>
  readonly createCanvas?: (width: number, height: number) => RenderTargetCanvas
  /**
   * Strict mode for finished PNG output: every image op in the plan must have a
   * matching entry in `images`, otherwise the render fails instead of silently
   * dropping the image (which is only acceptable for the best-effort preview).
   */
  readonly requireAllImages?: boolean
}

/** AssetIds of every image op in a plan, de-duplicated. */
export function requiredImageAssetIds(plan: CardRenderPlan): string[] {
  return [
    ...new Set(
      plan.ops.flatMap((op) => (op.kind === 'image' ? [op.assetId] : [])),
    ),
  ]
}

/** Injectable renderer entry point (real one is {@link renderCardToPngBlob}). */
export type CardPngRenderer = (input: RenderPngInput) => Promise<RenderPngResult>

function defaultCreateCanvas(width: number, height: number): RenderTargetCanvas {
  if (typeof document === 'undefined') {
    throw new Error('document is unavailable')
  }
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  return canvas
}

async function canvasToPngBlob(canvas: RenderTargetCanvas): Promise<Blob | null> {
  if (typeof canvas.convertToBlob === 'function') {
    return canvas.convertToBlob({ type: 'image/png' })
  }
  if (typeof canvas.toBlob === 'function') {
    return new Promise<Blob | null>((resolve) => {
      canvas.toBlob!((blob) => resolve(blob), 'image/png')
    })
  }
  throw new Error('canvas cannot encode a Blob')
}

/** Renders a plan to a PNG Blob. The standard Creator render output is always PNG. */
export async function renderCardToPngBlob(input: RenderPngInput): Promise<RenderPngResult> {
  if (input.requireAllImages) {
    const missing = requiredImageAssetIds(input.plan).filter((id) => !input.images.has(id))
    if (missing.length > 0) {
      return {
        ok: false,
        error: {
          code: 'REQUIRED_IMAGE_UNAVAILABLE',
          message: `The plan requires ${missing.length} image(s) that are not available`,
        },
      }
    }
  }

  const make = input.createCanvas ?? defaultCreateCanvas
  let context: CanvasRenderingContext2D | null
  let canvas: RenderTargetCanvas
  try {
    canvas = make(input.plan.width, input.plan.height)
    context = canvas.getContext('2d')
  } catch {
    return {
      ok: false,
      error: { code: 'RENDER_CONTEXT_UNAVAILABLE', message: 'A 2D canvas context is unavailable' },
    }
  }
  if (context === null) {
    return {
      ok: false,
      error: { code: 'RENDER_CONTEXT_UNAVAILABLE', message: 'A 2D canvas context is unavailable' },
    }
  }

  try {
    rasterizePlan(input.plan, context, input.images)
  } catch {
    return { ok: false, error: { code: 'RENDER_FAILED', message: 'The card could not be drawn' } }
  }

  try {
    const blob = await canvasToPngBlob(canvas)
    if (blob === null) {
      return { ok: false, error: { code: 'PNG_EXPORT_FAILED', message: 'PNG encoding produced no data' } }
    }
    return { ok: true, blob }
  } catch {
    return { ok: false, error: { code: 'PNG_EXPORT_FAILED', message: 'PNG encoding failed' } }
  }
}
