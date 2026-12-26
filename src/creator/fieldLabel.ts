/**
 * Stage 9C-3 — a newly added Project Field may be left unnamed. This resolves
 * the label the Field should carry:
 *
 *  - a non-blank input (after `String.prototype.trim`) is taken **verbatim** —
 *    no extra normalisation is applied here, the caller's existing trim / save
 *    contract stands
 *  - a blank / whitespace-only input becomes `メモ<n>` for the smallest positive
 *    integer `n` not already used by an existing Field whose label is exactly
 *    `メモ<n>` in canonical form
 *
 * "Canonical" is a literal `メモ` followed by a base-10 positive integer with no
 * leading zero: `メモ1`, `メモ2`, `メモ10` are reserved; `メモ01`, `メモ0`,
 * `メモ-1`, `メモ 1`, `メモ1a`, `memo1` are ordinary distinct labels. A number
 * counts as reserved whether it was auto-generated or typed by hand.
 *
 * Numbering is per call, from the labels passed in — callers pass the labels of
 * one Project's Fields, so it never crosses Projects.
 */

const AUTO_FIELD_LABEL_PREFIX = 'メモ'
const CANONICAL_AUTO_FIELD_LABEL = /^メモ([1-9]\d*)$/

export function resolveNewFieldLabel(
  rawLabel: string,
  existingLabels: readonly string[],
): string {
  if (rawLabel.trim().length > 0) return rawLabel

  const reserved = new Set<number>()
  for (const label of existingLabels) {
    const match = CANONICAL_AUTO_FIELD_LABEL.exec(label)
    if (match) reserved.add(Number(match[1]))
  }

  let next = 1
  while (reserved.has(next)) next += 1
  return `${AUTO_FIELD_LABEL_PREFIX}${next}`
}
