import { useCallback, useEffect, useRef, useState, type ReactElement } from 'react'
import { findFieldLabel } from '../../creator'
import type { CreatorCardContent, TemplateId } from '../../creator'
import { CardAppearanceEditor } from './CardAppearanceEditor'
import type { CreatorViewContext } from './creatorViewContext'
import {
  createSessionTemplateFromCard,
  setSessionCardFieldValue,
  setSessionCardName,
  setSessionCardTemplate,
} from './creatorSession'
import type { PreviewDockSize } from './PreviewDock'
import type { CardPngRenderer } from './renderer'
import { resolveCardLayout } from './renderer'
import { useTouchLayout } from '../useTouchLayout'

interface CardEditorProps {
  readonly ctx: CreatorViewContext
  readonly card: CreatorCardContent
  readonly imageName: string | null
  readonly onPickImage: (file: Blob) => void
  readonly onRemoveImage: () => void
  /** Reports whether the Card appearance draft holds un-applied changes. */
  readonly onDraftDirtyChange?: (dirty: boolean) => void
  /**
   * Open the Template editor on a freshly created Template (Stage 9C-5). Bypasses
   * the leave-draft guard — the caller has already handled any dirty appearance
   * draft — and clears the draft-dirty flag as it switches mode.
   */
  readonly onEditNewTemplate?: (templateId: TemplateId) => void
  readonly renderPng?: CardPngRenderer
}

const CUSTOM_LAYOUT_VALUE = '__custom__'
const NO_TEMPLATE_VALUE = ''

const DISCARD_CUSTOM_FOR_TEMPLATE = '個別設定を破棄して、このテンプレートを適用しますか？'
const DISCARD_CUSTOM_FOR_WHOLE_IMAGE = '個別設定を破棄して、画像をそのまま表示しますか？'
const DISCARD_APPEARANCE_DRAFT = '編集中の見た目を破棄しますか？'

/** `window.confirm` where available (jsdom / SSR safe), defaulting to "yes". */
function confirmDialog(message: string): boolean {
  if (typeof window === 'undefined' || typeof window.confirm !== 'function') return true
  return window.confirm(message)
}

/**
 * Edits one Card. Card *data* — name, image, Project-Field values — commits
 * immediately as before. The Card's *appearance* is edited in a local draft (see
 * {@link CardAppearanceEditor}) and only reaches the session via "見た目の変更を
 * 適用"; that Apply is the point a Template-using / no-template Card detaches
 * into its own `customLayout`. Deck composition (count / order) stays in the
 * Card list.
 */
export function CardEditor({
  ctx,
  card,
  imageName,
  onPickImage,
  onRemoveImage,
  onDraftDirtyChange,
  onEditNewTemplate,
  renderPng,
}: CardEditorProps): ReactElement {
  const { project } = ctx.session
  const { busy } = ctx
  const templates = Object.values(project.templates)
  const layout = resolveCardLayout(project, card)
  // Re-seed the appearance draft whenever the Card's *committed* resolved layout
  // changes (Template switch, Apply, a Template edited elsewhere) — but not while
  // the local draft is being edited, since that never changes `layout`.
  const appearanceKey = `${card.cardContentId}:${JSON.stringify(layout ?? 'none')}`

  // Suggested name for a Template made from this Card — only a hint. The Card's
  // name is never baked into the Template itself (only its name-field structure).
  const suggestedTemplateName =
    card.name.trim().length > 0 ? `${card.name.trim()} のテンプレート` : '新しいテンプレート'
  const [templateName, setTemplateName] = useState('')
  const [appearanceDirty, setAppearanceDirty] = useState(false)
  // Held here because the appearance editor below is remounted on every Apply.
  const touchLayout = useTouchLayout()
  const [previewSize, setPreviewSize] = useState<PreviewDockSize>('small')
  // Set while "このカードからテンプレートを作成" waits for an auto-Applied appearance
  // draft to reach the committed session before it builds the Template.
  const pendingMakeTemplateRef = useRef<{ name: string | undefined } | null>(null)
  const applyAppearanceRef = useRef<(() => boolean) | null>(null)
  const registerApplyAppearance = useCallback((apply: (() => boolean) | null): void => {
    applyAppearanceRef.current = apply
  }, [])

  function reportAppearanceDirty(dirty: boolean): void {
    setAppearanceDirty(dirty)
    onDraftDirtyChange?.(dirty)
  }

  const appearanceValue =
    card.customLayout !== null
      ? CUSTOM_LAYOUT_VALUE
      : (card.templateId ?? NO_TEMPLATE_VALUE)

  function chooseAppearance(value: string): void {
    if (busy) return
    if (value === appearanceValue) return
    // "個別設定" only ever reflects the current state; it is not user-selectable.
    if (value === CUSTOM_LAYOUT_VALUE) return

    // Switching the used appearance is an explicit state transition — discard any
    // un-applied appearance draft first (asked once, here).
    if (appearanceDirty && !confirmDialog(DISCARD_APPEARANCE_DRAFT)) return

    const leavingCustom = card.customLayout !== null
    if (value === NO_TEMPLATE_VALUE) {
      if (leavingCustom && !confirmDialog(DISCARD_CUSTOM_FOR_WHOLE_IMAGE)) return
      ctx.applyResult(setSessionCardTemplate(ctx.session, card.cardContentId, null))
      return
    }
    if (leavingCustom && !confirmDialog(DISCARD_CUSTOM_FOR_TEMPLATE)) return
    ctx.applyResult(
      setSessionCardTemplate(ctx.session, card.cardContentId, value as TemplateId),
    )
  }

  /**
   * Build the Template from the Card's *committed* resolved appearance and carry
   * straight into its editor. Never reads an un-applied draft: the domain op
   * (`createTemplateFromCard`) uses committed state, and {@link makeTemplateFromCard}
   * Applies a dirty draft first.
   */
  function createTemplateNow(nameArg: string | undefined): void {
    const knownTemplateIds = new Set(Object.keys(ctx.session.project.templates))
    const result = createSessionTemplateFromCard(
      ctx.session,
      card.cardContentId,
      nameArg,
      ctx.runtime,
    )
    // On failure the Card (and any already-committed appearance Apply) is left
    // exactly as it is — no navigation, no partial Template.
    if (!(ctx.applyResult(result) && result.ok)) return

    ctx.setFeedback({ kind: 'ok', message: 'テンプレートを作成しました' })
    setTemplateName('')

    const createdId = Object.keys(result.session.project.templates).find(
      (id) => !knownTemplateIds.has(id),
    )
    if (createdId && onEditNewTemplate) {
      onEditNewTemplate(createdId as TemplateId)
    }
  }

  function makeTemplateFromCard(): void {
    if (busy) return

    // Distinguish "nothing typed" from "only whitespace typed":
    //   ""      -> omit the name; the operation derives one from the Card.
    //   "   "   -> pass it through verbatim; the operation trims it, sees a
    //              blank string and fails with INVALID_TEMPLATE.
    const nameArg = templateName === '' ? undefined : templateName

    // Stage 9C-5 follow-up 1 — an un-applied appearance draft is what the user
    // sees, so Apply it first, then build the Template from that now-committed
    // appearance. If the Apply is rejected, stop here (feedback already shown);
    // if it succeeds, `createTemplateNow` runs from the effect once the applied
    // session is live (a separate commit, so a later Template failure never
    // rolls the Apply back).
    if (appearanceDirty) {
      const applied = applyAppearanceRef.current?.() ?? true
      if (!applied) return
      pendingMakeTemplateRef.current = { name: nameArg }
      return
    }

    createTemplateNow(nameArg)
  }

  // Once the auto-Applied appearance draft has landed (dirty back to false),
  // build the pending Template from the now-committed session. The effect
  // re-runs on the post-Apply render, so `createTemplateNow` sees the fresh ctx.
  useEffect(() => {
    if (pendingMakeTemplateRef.current && !appearanceDirty) {
      const { name } = pendingMakeTemplateRef.current
      pendingMakeTemplateRef.current = null
      createTemplateNow(name)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [appearanceDirty])

  return (
    <section className="creator-editor" aria-label="Card editor">
      <h2>カードを編集</h2>

      <label>
        カード名
        <input
          type="text"
          value={card.name}
          disabled={busy}
          onChange={(event) =>
            ctx.applyResult(setSessionCardName(ctx.session, card.cardContentId, event.target.value))
          }
        />
      </label>

      <div className="creator-image" aria-label="Card image">
        <label className="creator-file">
          画像
          <input
            type="file"
            accept=".png,.jpg,.jpeg,image/png,image/jpeg"
            disabled={busy}
            onChange={(event) => {
              const file = event.target.files?.[0]
              event.target.value = ''
              if (file) onPickImage(file)
            }}
          />
        </label>
        {imageName ? (
          <>
            <span className="creator-meta" data-testid="card-image-name">
              {imageName}
            </span>
            <button type="button" disabled={busy} onClick={onRemoveImage}>
              画像を削除
            </button>
          </>
        ) : (
          <span className="creator-meta">画像なし</span>
        )}
      </div>

      <label className="creator-layout">
        テンプレート
        <select
          value={appearanceValue}
          disabled={busy}
          onChange={(event) => chooseAppearance(event.target.value)}
        >
          <option value={NO_TEMPLATE_VALUE}>テンプレートを使用しない（画像をそのまま表示）</option>
          {card.customLayout !== null ? (
            <option value={CUSTOM_LAYOUT_VALUE}>個別設定</option>
          ) : null}
          {templates.map((template) => (
            <option key={template.templateId} value={template.templateId}>
              {(template.name || '（無名テンプレート）') +
                (template.templateId === project.defaultTemplateId ? ' ★' : '')}
            </option>
          ))}
        </select>
      </label>

      <div className="creator-make-template">
        <label>
          新しいテンプレート名
          <input
            type="text"
            value={templateName}
            placeholder={suggestedTemplateName}
            disabled={busy}
            onChange={(event) => setTemplateName(event.target.value)}
          />
        </label>
        <button type="button" disabled={busy} onClick={makeTemplateFromCard}>
          このカードからテンプレートを作成
        </button>
      </div>

      {project.fieldDefinitions.length > 0 ? (
        <div className="creator-fields" role="group" aria-label="Card fields">
          {project.fieldDefinitions.map((definition) => (
            <label key={definition.fieldId}>
              {findFieldLabel(project.fieldDefinitions, definition.fieldId) || '（無名の項目）'}
              <input
                type="text"
                value={card.fields[definition.fieldId] ?? ''}
                disabled={busy}
                onChange={(event) =>
                  ctx.applyResult(
                    setSessionCardFieldValue(
                      ctx.session,
                      card.cardContentId,
                      definition.fieldId,
                      event.target.value,
                    ),
                  )
                }
              />
            </label>
          ))}
        </div>
      ) : (
        <p className="creator-empty">項目がありません。「カード一覧」で項目を追加できます。</p>
      )}

      <p className="creator-meta" data-testid="card-editor-layout-kind">
        {layout === null
          ? 'テンプレートを使用しない（画像をそのまま表示）'
          : card.customLayout !== null
            ? '個別設定'
            : (project.templates[card.templateId ?? '']?.name ?? 'テンプレート')}
      </p>

      <CardAppearanceEditor
        key={appearanceKey}
        ctx={ctx}
        card={card}
        onDraftDirtyChange={reportAppearanceDirty}
        onRegisterApply={registerApplyAppearance}
        renderPng={renderPng}
        previewDock={touchLayout ? { size: previewSize, onResize: setPreviewSize } : undefined}
      />
    </section>
  )
}

export default CardEditor
