import { useEffect, useRef, useState, type ReactElement } from 'react'

export interface NumericDraftInputProps {
  readonly label: string
  readonly value: number
  readonly disabled: boolean
  /** Fires on blur / Enter only, never while typing. */
  readonly onCommit: (next: number) => void
  /**
   * Smallest value this input will commit. A parsed value below `min` is treated
   * as a rejected edit and the field snaps back to the last committed value —
   * this is only a presentation guard against obviously-broken drafts (0 / -1
   * canvas size, 0 font size); the real geometry / style validity stays with the
   * domain operation and the Template draft.
   */
  readonly min?: number
}

function format(value: number): string {
  return Number.isFinite(value) ? String(value) : ''
}

/** Parses an in-progress draft. `null` for anything that is not a finite number (incl. "", "-", "."). */
function parseDraft(draft: string): number | null {
  const trimmed = draft.trim()
  if (
    trimmed === '' ||
    trimmed === '-' ||
    trimmed === '+' ||
    trimmed === '.' ||
    trimmed === '-.' ||
    trimmed === '+.'
  ) {
    return null
  }
  const parsed = Number(trimmed)
  return Number.isFinite(parsed) ? parsed : null
}

/**
 * A labelled numeric input that keeps the *typed string* local and only pushes a
 * committed number outward on blur / Enter. Clearing the field, or a partial
 * value like "-" or "", is held as typed and never sent onward, so editing
 * "744" down to "" and back up to "1200" makes exactly one meaningful change on
 * blur — not a burst of intermediate commits (which, in the Card appearance
 * editor, would detach a Card from its Template far too early, and would try to
 * commit `Number('') === 0`). An unparseable or out-of-`min` value on commit is
 * discarded and the field snaps back to the last committed value; Escape also
 * cancels the current draft. An externally changed `value` (Card / Template
 * switch, Cancel, Apply re-seed) re-seeds the draft, but a re-render that does
 * not change `value` leaves an in-progress draft untouched.
 *
 * Used through the {@link numberField} factory by the Template editor form and
 * {@link LayoutControls}.
 */
export function NumericDraftInput({
  label,
  value,
  disabled,
  onCommit,
  min,
}: NumericDraftInputProps): ReactElement {
  const [draft, setDraft] = useState<string>(() => format(value))
  const syncedValue = useRef<number>(value)

  useEffect(() => {
    if (!Object.is(value, syncedValue.current)) {
      syncedValue.current = value
      setDraft(format(value))
    }
  }, [value])

  function commit(): void {
    const parsed = parseDraft(draft)
    if (parsed === null || (min !== undefined && parsed < min)) {
      setDraft(format(value))
      return
    }
    if (Object.is(parsed, value)) {
      setDraft(format(value)) // normalise "0744" -> "744" without a redundant commit
      return
    }
    syncedValue.current = parsed
    onCommit(parsed)
  }

  return (
    <label className="creator-number">
      {label}
      <input
        type="text"
        inputMode="numeric"
        value={draft}
        disabled={disabled}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.preventDefault()
            commit()
          } else if (event.key === 'Escape') {
            setDraft(format(value))
          }
        }}
      />
    </label>
  )
}

export default NumericDraftInput
