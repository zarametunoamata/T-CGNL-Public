import { useEffect, useRef, type ReactElement } from 'react'
import {
  REPLACEMENT_PROMPT_MESSAGE,
  REPLACEMENT_PROMPT_TITLE,
} from './creatorSessionReplacement'

interface ReplacementSaveDialogProps {
  /** A save-then-switch is running; every choice is disabled until it settles. */
  readonly busy: boolean
  /** Save the current deck to the Library, then continue the pending switch. */
  readonly onSave: () => void
  /** Continue the pending switch without saving. */
  readonly onDiscard: () => void
  /** Abort: stay on the current deck, no changes. */
  readonly onCancel: () => void
}

/**
 * The three-way "unsaved deck" prompt for a whole-session replacement. In-app
 * modal (not `window.confirm`) because it offers "保存する". Minimal a11y:
 * `role="dialog"` + `aria-modal`, an initial focus, and Escape = cancel.
 */
export function ReplacementSaveDialog({
  busy,
  onSave,
  onDiscard,
  onCancel,
}: ReplacementSaveDialogProps): ReactElement {
  const saveButtonRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    saveButtonRef.current?.focus()
  }, [])

  return (
    <div
      className="creator-modal-backdrop"
      onKeyDown={(event) => {
        if (event.key === 'Escape' && !busy) onCancel()
      }}
    >
      <div
        className="creator-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="creator-replacement-title"
        aria-describedby="creator-replacement-body"
      >
        <h2 id="creator-replacement-title" className="creator-modal-title">
          {REPLACEMENT_PROMPT_TITLE}
        </h2>
        <p id="creator-replacement-body" className="creator-modal-body">
          {REPLACEMENT_PROMPT_MESSAGE}
        </p>
        <div className="creator-modal-actions">
          <button ref={saveButtonRef} type="button" disabled={busy} onClick={onSave}>
            保存する
          </button>
          <button type="button" disabled={busy} onClick={onDiscard}>
            保存しない
          </button>
          <button type="button" disabled={busy} onClick={onCancel}>
            キャンセル
          </button>
        </div>
      </div>
    </div>
  )
}

export default ReplacementSaveDialog
