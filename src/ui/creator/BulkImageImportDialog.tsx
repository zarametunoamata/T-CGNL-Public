import { useEffect, useRef, useState, type ReactElement } from 'react'

interface BulkImageImportDialogProps {
  /** Number of image candidates dropped. */
  readonly count: number
  /** An import is running; every control is disabled until it settles. */
  readonly busy: boolean
  /** Start the import with the chosen "縦横比に合わせる" option. */
  readonly onConfirm: (fitToAspectRatio: boolean) => void
  /** Abort: a complete no-op, no Card / Asset created. */
  readonly onCancel: () => void
}

const FIT_LABEL = '画像の縦横比に合わせてカードサイズを調整する'

/**
 * The Bulk Image D&D confirmation. In-app modal (not `window.confirm`) because
 * it carries a checkbox. Minimal a11y: `role="dialog"` + `aria-modal`, initial
 * focus on the primary action, Escape = cancel.
 */
export function BulkImageImportDialog({
  count,
  busy,
  onConfirm,
  onCancel,
}: BulkImageImportDialogProps): ReactElement {
  const [fit, setFit] = useState(true)
  const confirmRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    confirmRef.current?.focus()
  }, [])

  const title = count === 1 ? 'この画像を読み込みますか？' : `${count}枚の画像を読み込みますか？`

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
        aria-labelledby="creator-bulk-image-title"
      >
        <h2 id="creator-bulk-image-title" className="creator-modal-title">
          {title}
        </h2>
        <label className="creator-checkbox creator-modal-body">
          <input
            type="checkbox"
            checked={fit}
            disabled={busy}
            onChange={(event) => setFit(event.target.checked)}
          />
          {FIT_LABEL}
        </label>
        <div className="creator-modal-actions">
          <button type="button" disabled={busy} onClick={onCancel}>
            キャンセル
          </button>
          <button ref={confirmRef} type="button" disabled={busy} onClick={() => onConfirm(fit)}>
            読み込む
          </button>
        </div>
      </div>
    </div>
  )
}

export default BulkImageImportDialog
