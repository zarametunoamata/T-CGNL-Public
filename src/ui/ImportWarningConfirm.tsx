import type { CgnldImportWarning } from '../import'
import { describeCgnldImportWarning } from './mainImportCgnld'

export interface ImportConfirmState {
  readonly warnings: readonly CgnldImportWarning[]
}

interface ImportWarningConfirmProps {
  /** Non-null while a recoverable-warning `.cgnld` awaits the Continue / Cancel decision. */
  readonly confirm: ImportConfirmState | null
  /** True while a prepare or commit is in flight — disables both buttons. */
  readonly pending: boolean
  readonly onContinue: () => void
  readonly onCancel: () => void
}

/**
 * Stage 7 recoverable-warning confirmation panel, shared by the Formal and
 * Developer play surfaces. Renders nothing when there is nothing to confirm.
 * Plain wording per warning, with the raw code shown for α verification; an
 * unmapped code falls back to a generic line (never throws).
 */
export function ImportWarningConfirm({
  confirm,
  pending,
  onContinue,
  onCancel,
}: ImportWarningConfirmProps) {
  if (!confirm) return null
  return (
    <section
      className="import-warning-confirm"
      role="dialog"
      aria-modal="true"
      aria-label="Import 警告の確認"
      data-testid="import-warning-confirm"
    >
      <p className="import-warning-count" data-testid="import-warning-count">
        警告 {confirm.warnings.length} 件
      </p>
      <ul className="import-warning-list">
        {confirm.warnings.map((warning, index) => (
          <li key={`${warning.assetId}-${index}`} className="import-warning-item">
            <span className="import-warning-asset" data-testid="import-warning-asset">
              {warning.path}
            </span>
            <span className="import-warning-code" data-testid="import-warning-code">
              {warning.code}
            </span>
            <span className="import-warning-text">
              {describeCgnldImportWarning(warning.code)}
            </span>
          </li>
        ))}
      </ul>
      <div className="import-warning-actions">
        <button
          type="button"
          className="secondary"
          data-testid="import-warning-cancel"
          disabled={pending}
          onClick={onCancel}
        >
          キャンセル
        </button>
        <button type="button" disabled={pending} onClick={onContinue}>
          このまま続行
        </button>
      </div>
    </section>
  )
}
