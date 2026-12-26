import type { ReactElement } from 'react'
import { NumericDraftInput } from './numericDraftInput'

/**
 * Builds one numeric field for the Template editor form and {@link LayoutControls}.
 * `onCommit` fires on blur / Enter only — every keystroke stays local as a
 * string draft — so the two editors share the same "draft while typing, commit
 * on blur" behaviour and never push `Number('') === 0` or half-typed values into
 * a Template draft or a Card layout operation.
 */
export function numberField(
  label: string,
  value: number,
  disabled: boolean,
  onCommit: (next: number) => void,
  min?: number,
): ReactElement {
  return (
    <NumericDraftInput
      label={label}
      value={value}
      disabled={disabled}
      onCommit={onCommit}
      min={min}
    />
  )
}

export default numberField
