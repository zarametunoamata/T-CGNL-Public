import { useEffect, type ReactElement } from 'react'
import type { TemplateId } from '../../creator'
import { CardEditor } from './CardEditor'
import type { CreatorEditorTarget } from './creatorMode'
import type { CreatorViewContext } from './creatorViewContext'
import { TemplateEditor } from './TemplateEditor'
import type { CardPngRenderer } from './renderer'

interface EditorViewProps {
  readonly ctx: CreatorViewContext
  readonly target: CreatorEditorTarget
  readonly imageName: string | null
  readonly onPickImage: (file: Blob) => void
  readonly onRemoveImage: () => void
  /** Un-guarded return to the card list when the edited target has vanished. */
  readonly onTargetMissing: () => void
  /** Reports the Template editor's draft-dirty state up to CreatorApp. */
  readonly onTemplateDraftDirtyChange: (dirty: boolean) => void
  /** Switch straight to the Template editor on a Template just made from a Card (Stage 9C-5). */
  readonly onEditTemplate?: (templateId: TemplateId) => void
  readonly renderPng?: CardPngRenderer
}

/**
 * The single editor mode. It renders the Card editor or the Template editor
 * depending on `target`. If the target has been deleted out from under it
 * (e.g. from another view), it routes safely back to the card list instead of
 * crashing.
 */
export function EditorView({
  ctx,
  target,
  imageName,
  onPickImage,
  onRemoveImage,
  onTargetMissing,
  onTemplateDraftDirtyChange,
  onEditTemplate,
  renderPng,
}: EditorViewProps): ReactElement {
  const { project } = ctx.session
  const card = target.kind === 'card' ? project.cardContents[target.cardContentId] : undefined
  const template = target.kind === 'template' ? project.templates[target.templateId] : undefined
  const missing =
    (target.kind === 'card' && card === undefined) ||
    (target.kind === 'template' && template === undefined)

  useEffect(() => {
    if (missing) onTargetMissing()
  }, [missing, onTargetMissing])

  if (missing) {
    return (
      <section className="creator-editor" aria-label="Editor">
        <p className="creator-empty">
          編集していた対象がなくなりました。カード一覧に戻ります。
        </p>
      </section>
    )
  }

  if (target.kind === 'card' && card) {
    return (
      <CardEditor
        ctx={ctx}
        card={card}
        imageName={imageName}
        onPickImage={onPickImage}
        onRemoveImage={onRemoveImage}
        onDraftDirtyChange={onTemplateDraftDirtyChange}
        onEditNewTemplate={onEditTemplate}
        renderPng={renderPng}
      />
    )
  }

  if (target.kind === 'template' && template) {
    return (
      <TemplateEditor
        ctx={ctx}
        template={template}
        onDraftDirtyChange={onTemplateDraftDirtyChange}
      />
    )
  }

  return <section className="creator-editor" aria-label="Editor" />
}

export default EditorView
