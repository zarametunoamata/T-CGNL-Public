/**
 * Stage 9B-3 — deck-name hygiene. Two reusable pieces the Library write paths
 * (create-save / rename / duplicate) and the `.cgnld` name fallback all share,
 * so the collision logic lives in exactly one place.
 *
 *  - {@link canonicalDeckName}: trim; an empty / whitespace-only name becomes
 *    the canonical fallback "新規". No user-facing "pick another name" error.
 *  - {@link resolveUniqueDeckName}: given the names already in the Library,
 *    return one that does not collide — the desired name itself when it is free,
 *    otherwise `<series-base>(k)` with the smallest k ≥ 1 not yet used in that
 *    series (`"名前(1)"` form, no space before the paren).
 *
 * Comparison is on the trimmed, case-sensitive string. No Unicode normalisation
 * and no case-folding — deliberately minimal (spec §5).
 */

/** The name an un-named deck is given before it can be saved / auto-named. */
export const DECK_NAME_FALLBACK = '新規'

/** Trim; blank → {@link DECK_NAME_FALLBACK}. */
export function canonicalDeckName(raw: string | null | undefined): string {
  const trimmed = (raw ?? '').trim()
  return trimmed.length > 0 ? trimmed : DECK_NAME_FALLBACK
}

/**
 * Split a canonical series name: `"Deck(3)"` → `{ base: "Deck", index: 3 }`;
 * anything else (including `"赤(速攻)デッキ"` — the paren is not at the very end
 * wrapping digits) → `{ base: <name>, index: null }`.
 */
function parseSeries(name: string): { base: string; index: number | null } {
  const match = /^(.*)\((\d+)\)$/u.exec(name)
  if (match) {
    const index = Number(match[2])
    if (Number.isInteger(index) && index >= 1) return { base: match[1], index }
  }
  return { base: name, index: null }
}

/**
 * A deck name unique among `existingNames`. `desired` is canonicalised first
 * (blank → "新規"); if it is already taken, the return is `base(k)` for the
 * smallest free `k ≥ 1`, where `base` is `desired` with a trailing `"(n)"`
 * stripped so `"新規(1)"` and `"新規"` share one series.
 *
 * `existingNames` should already exclude the record being written when this is a
 * same-record update / self-rename (so `A → A` stays `A`).
 */
export function resolveUniqueDeckName(
  desired: string | null | undefined,
  existingNames: Iterable<string>,
): string {
  const taken = new Set<string>()
  for (const name of existingNames) taken.add(name.trim())

  const canon = canonicalDeckName(desired)
  if (!taken.has(canon)) return canon

  const { base } = parseSeries(canon)
  for (let k = 1; ; k += 1) {
    const candidate = `${base}(${k})`
    if (!taken.has(candidate)) return candidate
  }
}
