import { useCallback, useEffect, useRef, useState, type ReactElement } from 'react'
import { MAX_PROJECT_FIELDS, MAX_TEMPLATE_TEXT_FIELDS, wholeImageCardLayout } from '../../creator'
import type { CreatorCardContent, CreatorCardLayout, CreatorTextField, FieldId } from '../../creator'
import { CardPreview } from './CardPreview'
import type { CreatorViewContext } from './creatorViewContext'
import type { PreviewDock } from './PreviewDock'
import {
  addSessionFieldDefinition,
  renameSessionFieldDefinition,
  updateSessionCardLayout,
} from './creatorSession'
import { LayoutControls } from './LayoutControls'
import type { CardPngRenderer } from './renderer'
import { resolveCardLayout } from './renderer'
import { defaultLayoutTextField } from './templateDefaults'

interface CardAppearanceEditorProps {
  readonly ctx: CreatorViewContext
  readonly card: CreatorCardContent
  /** Reports whether the appearance draft holds un-applied changes. */
  readonly onDraftDirtyChange: (dirty: boolean) => void
  /**
   * Registers an imperative "apply the draft now" for the parent (Stage 9C-5:
   * "このカードからテンプレートを作成" applies first). Returns whether the session
   * now reflects the draft — `true` when there was nothing to apply or the apply
   * committed, `false` when the apply was rejected. Called with `null` on unmount.
   */
  readonly onRegisterApply?: (apply: (() => boolean) | null) => void
  readonly renderPng?: CardPngRenderer
  readonly previewDock?: PreviewDock
}

/** Stable string over a layout's editable geometry, ignoring textField order. */
function layoutShape(layout: CreatorCardLayout): string {
  return JSON.stringify({
    canvas: layout.canvas,
    imageSlot: layout.imageSlot,
    nameField: layout.nameField,
    textFields: [...layout.textFields]
      .sort((a, b) => a.fieldId.localeCompare(b.fieldId))
      .map((field) => ({ fieldId: field.fieldId, bounds: field.bounds, style: field.style })),
  })
}

/**
 * The Card's "look" editor: a local appearance draft seeded from the Card's
 * current resolved layout, edited through the shared {@link LayoutControls} with
 * a live Preview, and committed only by "見た目の変更を適用". Card *data* (name,
 * image, Field values) is never part of this draft; Project Field create /
 * rename are immediate Project edits. Applying is the point a Template-using or
 * no-template Card detaches into its own `customLayout`.
 *
 * Remounted (via `key={card.cardContentId}` in the parent) on a Card switch, so
 * an un-applied draft never leaks to another Card.
 */
export function CardAppearanceEditor({
  ctx,
  card,
  onDraftDirtyChange,
  onRegisterApply,
  renderPng,
  previewDock,
}: CardAppearanceEditorProps): ReactElement {
  const { project } = ctx.session
  const { busy } = ctx
  const resolved = resolveCardLayout(project, card) ?? wholeImageCardLayout()

  const [seed] = useState<CreatorCardLayout>(resolved)
  const [draft, setDraft] = useState<CreatorCardLayout>(seed)
  const dirty = layoutShape(draft) !== layoutShape(resolved)

  useEffect(() => {
    onDraftDirtyChange(dirty)
  }, [dirty, onDraftDirtyChange])
  useEffect(() => {
    return () => onDraftDirtyChange(false)
  }, [onDraftDirtyChange])

  // Reconcile the draft's placements with the Project Field list: drop entries
  // whose Field was deleted elsewhere; place a Field that was just created here
  // ("項目を追加"). Fields present at mount are left as the seed had them.
  const seededIds = useRef<Set<string>>(
    new Set(project.fieldDefinitions.map((definition) => definition.fieldId)),
  )
  useEffect(() => {
    const known = new Set(project.fieldDefinitions.map((definition) => definition.fieldId))
    setDraft((current) => {
      const kept = current.textFields.filter((field) => known.has(field.fieldId))
      const inDraft = new Set(kept.map((field) => field.fieldId))
      const additions: CreatorTextField[] = []
      for (const definition of project.fieldDefinitions) {
        if (
          !inDraft.has(definition.fieldId) &&
          !seededIds.current.has(definition.fieldId) &&
          kept.length + additions.length < MAX_TEMPLATE_TEXT_FIELDS
        ) {
          seededIds.current.add(definition.fieldId)
          additions.push(
            defaultLayoutTextField(current, definition.fieldId, kept.length + additions.length),
          )
        }
      }
      if (kept.length === current.textFields.length && additions.length === 0) return current
      return { ...current, textFields: [...kept, ...additions] }
    })
  }, [project.fieldDefinitions])

  function renameField(fieldId: FieldId, label: string): void {
    if (busy || label.trim().length === 0) return
    ctx.applyResult(renameSessionFieldDefinition(ctx.session, fieldId, label))
  }

  function createField(): void {
    if (busy) return
    if (project.fieldDefinitions.length >= MAX_PROJECT_FIELDS) return
    ctx.applyResult(addSessionFieldDefinition(ctx.session, '', ctx.runtime))
  }

  const applyDraft = useCallback((): boolean => {
    if (!dirty) return true
    if (busy) return false
    return ctx.applyResult(updateSessionCardLayout(ctx.session, card.cardContentId, draft))
  }, [busy, dirty, ctx, card.cardContentId, draft])

  useEffect(() => {
    onRegisterApply?.(applyDraft)
    return () => onRegisterApply?.(null)
  }, [onRegisterApply, applyDraft])

  return (
    <section className="creator-layout-editor" aria-label="Card appearance">
      <h3>見た目</h3>
      <LayoutControls
        layout={draft}
        fieldDefinitions={project.fieldDefinitions}
        busy={busy}
        onChange={setDraft}
        onRenameField={renameField}
        onCreateField={createField}
      />
      <button
        type="button"
        className="creator-primary creator-apply"
        disabled={busy || !dirty}
        onClick={() => {
          applyDraft()
        }}
      >
        見た目の変更を適用
      </button>
      <CardPreview
        project={project}
        card={card}
        assets={ctx.session.assets}
        busy={busy}
        renderPng={renderPng}
        layoutOverride={draft}
        dock={previewDock}
        onFeedback={(next) => ctx.setFeedback(next)}
      />
    </section>
  )
}

export default CardAppearanceEditor
