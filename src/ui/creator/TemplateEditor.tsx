import { useEffect, useRef, useState, type ReactElement } from 'react'
import { MAX_PROJECT_FIELDS, MAX_TEMPLATE_TEXT_FIELDS } from '../../creator'
import type {
  CardContentId,
  CreatorCardContent,
  CreatorFieldDefinitionList,
  CreatorTemplate,
  FieldId,
} from '../../creator'
import { CardThumbnail } from './CardThumbnail'
import type { CreatorViewContext } from './creatorViewContext'
import { numberField } from './numberField'
import { PreviewDockControls, type PreviewDockSize } from './PreviewDock'
import { useTouchLayout } from '../useTouchLayout'
import {
  addSessionFieldDefinition,
  createSessionCardFromTemplate,
  renameSessionFieldDefinition,
  setSessionDefaultTemplate,
  updateSessionTemplate,
} from './creatorSession'
import {
  defaultTemplateFieldDraft,
  draftToUpdateInput,
  templateDraftsEqual,
  templateSignature,
  templateToDraft,
  type TemplateDraft,
  type TemplateFieldDraft,
} from './templateDefaults'

interface TemplateEditorProps {
  readonly ctx: CreatorViewContext
  readonly template: CreatorTemplate
  /**
   * Reports whether the local draft holds un-applied changes. CreatorApp owns
   * this flag as part of the Creator's unified unsaved state; the editor only
   * observes its own draft.
   */
  readonly onDraftDirtyChange: (dirty: boolean) => void
}

const numberInput = numberField

interface TemplateFormProps {
  readonly template: CreatorTemplate
  readonly fieldDefinitions: CreatorFieldDefinitionList
  readonly busy: boolean
  readonly onApply: (input: ReturnType<typeof draftToUpdateInput>) => void
  readonly onRenameField: (fieldId: FieldId, label: string) => void
  readonly onCreateField: () => void
  readonly onDraftDirtyChange: (dirty: boolean) => void
}

/** Remounted (via `key`) whenever the canonical Template geometry changes, so the draft re-seeds. */
function TemplateForm({
  template,
  fieldDefinitions,
  busy,
  onApply,
  onRenameField,
  onCreateField,
  onDraftDirtyChange,
}: TemplateFormProps): ReactElement {
  const [seed] = useState<TemplateDraft>(() => templateToDraft(template))
  const [draft, setDraft] = useState<TemplateDraft>(seed)
  const dirty = !templateDraftsEqual(draft, seed)

  // Per-fieldId geometry kept while a Field is toggled off, so turning it back
  // on restores the user's layout instead of a default. Draft-local; reset on
  // remount (Template switch). `seededIds` marks Fields already accounted for,
  // so only a Field that appears *after* mount (from "項目を追加") auto-places.
  const [retained, setRetained] = useState<ReadonlyMap<string, TemplateFieldDraft>>(() => new Map())
  const seededIds = useRef<Set<string>>(
    new Set(fieldDefinitions.map((definition) => definition.fieldId)),
  )

  useEffect(() => {
    onDraftDirtyChange(dirty)
  }, [dirty, onDraftDirtyChange])
  useEffect(() => {
    return () => onDraftDirtyChange(false)
  }, [onDraftDirtyChange])

  // Reconcile the draft with the Project Field list (an input that changes
  // outside this form — Card List edits, or our own "項目を追加"): drop
  // placements whose Field was deleted elsewhere, and auto-place a Field that
  // was just created here.
  useEffect(() => {
    const knownIds = new Set(fieldDefinitions.map((definition) => definition.fieldId))
    setDraft((current) => {
      const kept = current.fields.filter((field) => knownIds.has(field.fieldId))
      const inDraft = new Set(kept.map((field) => field.fieldId))
      const additions: TemplateFieldDraft[] = []
      for (const definition of fieldDefinitions) {
        if (
          !inDraft.has(definition.fieldId) &&
          !retained.has(definition.fieldId) &&
          !seededIds.current.has(definition.fieldId) &&
          kept.length + additions.length < MAX_TEMPLATE_TEXT_FIELDS
        ) {
          seededIds.current.add(definition.fieldId)
          additions.push(
            defaultTemplateFieldDraft(
              current.canvasWidth,
              current.canvasHeight,
              definition.fieldId,
              kept.length + additions.length,
            ),
          )
        }
      }
      if (kept.length === current.fields.length && additions.length === 0) return current
      return { ...current, fields: [...kept, ...additions] }
    })
  }, [fieldDefinitions, retained])

  function patch(next: Partial<TemplateDraft>): void {
    setDraft((current) => ({ ...current, ...next }))
  }

  function patchFieldById(fieldId: string, next: Partial<TemplateFieldDraft>): void {
    setDraft((current) => ({
      ...current,
      fields: current.fields.map((field) =>
        field.fieldId === fieldId ? { ...field, ...next } : field,
      ),
    }))
  }

  const placedCount = draft.fields.length
  const atCap = placedCount >= MAX_TEMPLATE_TEXT_FIELDS

  function toggleField(fieldId: FieldId, on: boolean): void {
    if (on) {
      setDraft((current) => {
        if (current.fields.length >= MAX_TEMPLATE_TEXT_FIELDS) return current
        const restored =
          retained.get(fieldId) ??
          defaultTemplateFieldDraft(
            current.canvasWidth,
            current.canvasHeight,
            fieldId,
            current.fields.length,
          )
        return { ...current, fields: [...current.fields, { ...restored, fieldId }] }
      })
      return
    }
    const placed = draft.fields.find((field) => field.fieldId === fieldId)
    if (placed) setRetained((prev) => new Map(prev).set(fieldId, placed))
    setDraft((current) => ({
      ...current,
      fields: current.fields.filter((field) => field.fieldId !== fieldId),
    }))
  }

  return (
    <div className="creator-template-form">
      <label>
        テンプレート名
        <input
          type="text"
          value={draft.name}
          disabled={busy}
          onChange={(event) => patch({ name: event.target.value })}
        />
      </label>

      <fieldset>
        <legend>キャンバス</legend>
        {numberInput('幅', draft.canvasWidth, busy, (v) => patch({ canvasWidth: v }), 1)}
        {numberInput('高さ', draft.canvasHeight, busy, (v) => patch({ canvasHeight: v }), 1)}
        <label className="creator-checkbox">
          <input
            type="checkbox"
            checked={draft.transparent}
            disabled={busy}
            onChange={(event) => patch({ transparent: event.target.checked })}
          />
          背景を透明にする
        </label>
        {draft.transparent ? null : (
          <label className="creator-number">
            背景色
            <input
              type="text"
              value={draft.backgroundColor}
              disabled={busy}
              onChange={(event) => patch({ backgroundColor: event.target.value })}
            />
          </label>
        )}
      </fieldset>

      <fieldset>
        <legend>画像枠</legend>
        <label className="creator-checkbox">
          <input
            type="checkbox"
            checked={draft.imageEnabled}
            disabled={busy}
            onChange={(event) => patch({ imageEnabled: event.target.checked })}
          />
          画像枠を使う
        </label>
        {draft.imageEnabled ? (
          <>
            {numberInput('x', draft.imageX, busy, (v) => patch({ imageX: v }))}
            {numberInput('y', draft.imageY, busy, (v) => patch({ imageY: v }))}
            {numberInput('w', draft.imageWidth, busy, (v) => patch({ imageWidth: v }), 1)}
            {numberInput('h', draft.imageHeight, busy, (v) => patch({ imageHeight: v }), 1)}
            <label className="creator-number">
              合わせ方
              <select
                value={draft.imageFit}
                disabled={busy}
                onChange={(event) =>
                  patch({ imageFit: event.target.value === 'contain' ? 'contain' : 'cover' })
                }
              >
                <option value="cover">全体を覆う</option>
                <option value="contain">全体を表示</option>
              </select>
            </label>
          </>
        ) : null}
      </fieldset>

      <fieldset>
        <legend>カード名</legend>
        <label className="creator-checkbox">
          <input
            type="checkbox"
            checked={draft.nameEnabled}
            disabled={busy}
            onChange={(event) => patch({ nameEnabled: event.target.checked })}
          />
          カード名を表示
        </label>
        {draft.nameEnabled ? (
          <>
            {numberInput('x', draft.nameX, busy, (v) => patch({ nameX: v }))}
            {numberInput('y', draft.nameY, busy, (v) => patch({ nameY: v }))}
            {numberInput('w', draft.nameWidth, busy, (v) => patch({ nameWidth: v }), 1)}
            {numberInput('h', draft.nameHeight, busy, (v) => patch({ nameHeight: v }), 1)}
            {numberInput('文字サイズ', draft.nameFontSize, busy, (v) => patch({ nameFontSize: v }), 1)}
          </>
        ) : null}
      </fieldset>

      <fieldset>
        <legend>文字項目</legend>
        {fieldDefinitions.length === 0 ? (
          <p className="creator-meta">「項目を追加」で最初の項目を作成できます。</p>
        ) : (
          fieldDefinitions.map((definition) => {
            const placed = draft.fields.find((field) => field.fieldId === definition.fieldId)
            const row =
              placed ??
              retained.get(definition.fieldId) ??
              defaultTemplateFieldDraft(
                draft.canvasWidth,
                draft.canvasHeight,
                definition.fieldId,
                draft.fields.length,
              )
            const on = placed !== undefined
            const disabled = busy || !on
            return (
              <div className="creator-template-field" key={definition.fieldId}>
                <label className="creator-checkbox">
                  <input
                    type="checkbox"
                    checked={on}
                    disabled={busy || (!on && atCap)}
                    onChange={(event) => toggleField(definition.fieldId, event.target.checked)}
                  />
                  表示
                </label>
                <label className="creator-number">
                  ラベル
                  <input
                    type="text"
                    value={definition.label}
                    disabled={busy}
                    onChange={(event) => onRenameField(definition.fieldId, event.target.value)}
                  />
                </label>
                {numberInput('x', row.x, disabled, (v) =>
                  patchFieldById(definition.fieldId, { x: v }),
                )}
                {numberInput('y', row.y, disabled, (v) =>
                  patchFieldById(definition.fieldId, { y: v }),
                )}
                {numberInput('w', row.width, disabled, (v) =>
                  patchFieldById(definition.fieldId, { width: v }), 1,
                )}
                {numberInput('h', row.height, disabled, (v) =>
                  patchFieldById(definition.fieldId, { height: v }), 1,
                )}
                {numberInput('文字サイズ', row.fontSize, disabled, (v) =>
                  patchFieldById(definition.fieldId, { fontSize: v }), 1,
                )}
              </div>
            )
          })
        )}
        <button
          type="button"
          disabled={busy || atCap || fieldDefinitions.length >= MAX_PROJECT_FIELDS}
          onClick={onCreateField}
        >
          項目を追加
        </button>
        {atCap ? (
          <p className="creator-meta">表示できる項目は最大 {MAX_TEMPLATE_TEXT_FIELDS} 件です。</p>
        ) : null}
      </fieldset>

      <button
        type="button"
        className="creator-primary creator-apply"
        onClick={() => onApply(draftToUpdateInput(draft, fieldDefinitions))}
        disabled={busy}
      >
        テンプレートの変更を適用
      </button>
    </div>
  )
}

/**
 * Edits one Template's visual structure plus its Project-level roles (default
 * Template, and spawning a Card from it). Card-specific data is never shown
 * here. The 文字項目 group lists every Project Field with a 表示 checkbox;
 * geometry lives in the draft (applied on "適用"), Field labels are renamed
 * immediately as Project data.
 */
export function TemplateEditor({
  ctx,
  template,
  onDraftDirtyChange,
}: TemplateEditorProps): ReactElement {
  const { project } = ctx.session
  const { busy } = ctx
  const isDefault = template.templateId === project.defaultTemplateId
  const touchLayout = useTouchLayout()
  const [previewSize, setPreviewSize] = useState<PreviewDockSize>('small')

  // A throwaway Card used only to render a structural preview of this Template
  // through the shared renderer. It is never added to the project.
  const previewCard: CreatorCardContent = {
    cardContentId: `template-preview-${template.templateId}` as CardContentId,
    name: '',
    imageAssetId: null,
    fields: {},
    templateId: template.templateId,
    useTemplate: true,
    customLayout: null,
  }

  function applyEdit(input: ReturnType<typeof draftToUpdateInput>): void {
    if (busy) return
    const result = updateSessionTemplate(ctx.session, template.templateId, input, ctx.runtime)
    if (ctx.applyResult(result) && result.ok && result.changed) {
      ctx.setFeedback({ kind: 'ok', message: 'テンプレートを更新しました' })
    }
  }

  function renameField(fieldId: FieldId, label: string): void {
    if (busy) return
    if (label.trim().length === 0) return
    ctx.applyResult(renameSessionFieldDefinition(ctx.session, fieldId, label))
  }

  function createField(): void {
    if (busy) return
    ctx.applyResult(addSessionFieldDefinition(ctx.session, '', ctx.runtime))
  }

  function toggleDefault(): void {
    if (busy) return
    ctx.applyResult(
      setSessionDefaultTemplate(ctx.session, isDefault ? null : template.templateId),
    )
  }

  function makeCard(): void {
    if (busy) return
    const result = createSessionCardFromTemplate(ctx.session, template.templateId, ctx.runtime)
    if (ctx.applyResult(result) && result.ok) {
      const order = result.session.project.cardOrder
      const created = order[order.length - 1]
      if (created) {
        ctx.navigate({ kind: 'editor', target: { kind: 'card', cardContentId: created } })
      }
    }
  }

  return (
    <section className="creator-templates creator-template-editor" aria-label="Template editor">
      <h2>テンプレートを編集</h2>

      <div className="creator-template-actions">
        <span data-testid="template-default-state">{isDefault ? '★ デフォルト' : ''}</span>
        <button type="button" disabled={busy} onClick={toggleDefault}>
          {isDefault ? 'デフォルトを解除' : 'デフォルトに設定'}
        </button>
        <button type="button" disabled={busy} onClick={makeCard}>
          このテンプレートでカード作成
        </button>
      </div>

      <div
        className="creator-template-preview"
        aria-label="Template preview"
        data-dock={touchLayout ? previewSize : undefined}
      >
        <CardThumbnail project={project} card={previewCard} size={120} />
        {touchLayout ? (
          <>
            <PreviewDockControls size={previewSize} onResize={setPreviewSize} />
            <p className="creator-meta">変更は「適用」後に反映されます</p>
          </>
        ) : null}
      </div>

      <TemplateForm
        key={templateSignature(template)}
        template={template}
        fieldDefinitions={project.fieldDefinitions}
        busy={busy}
        onApply={applyEdit}
        onRenameField={renameField}
        onCreateField={createField}
        onDraftDirtyChange={onDraftDirtyChange}
      />
    </section>
  )
}

export default TemplateEditor
