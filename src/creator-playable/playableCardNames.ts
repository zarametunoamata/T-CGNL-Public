/**
 * Playable-only Card-name fallback (Stage 9C-1).
 *
 * The Creator lets a Card name be blank; the Main / `.cgnld` boundary requires
 * every Card name to be non-blank after trim. This resolver — used only while
 * building a Playable Deck, never written back to the Creator session or the
 * `.cgnlp` — gives each blank-named Card a placeholder `(n)` so a card can be
 * played from its image alone without the user being forced to type a name.
 *
 * It is deliberately separate from `deckNameResolver` (which names Projects /
 * Decks): different boundary, different collision set, different scheme.
 *
 * Contract:
 *  - Only a Card whose name is empty after `String.prototype.trim` gets a
 *    placeholder. A non-blank name is passed through byte-for-byte (including
 *    surrounding whitespace — Stage 6 already accepts that).
 *  - The placeholder is `(k)` for the smallest positive integer `k` not already
 *    taken by another Playable Card's real trimmed name that itself looks like
 *    `(k)`, nor by an earlier placeholder assigned in this pass.
 *  - Deterministic in the given order: the same ordered `(id, name)` list always
 *    yields the same result, so re-building the same session's same deck order
 *    produces identical placeholders.
 *  - Pure: the input array and its entries are never mutated.
 *
 * `count === 0` Cards never reach a Playable build (they are not in
 * `deck.order`), so the caller simply does not pass them here.
 */

const PLACEHOLDER_PATTERN = /^\((\d+)\)$/

export interface PlayableCardNameInput {
  readonly cardContentId: string
  readonly name: string
}

/**
 * @param orderedCards the unique Playable Cards in their canonical build order
 *   (the dedup of `deck.order`).
 * @returns a map from `cardContentId` to the name the Playable Deck should use.
 */
export function resolvePlayableCardNames(
  orderedCards: readonly PlayableCardNameInput[],
): ReadonlyMap<string, string> {
  // Every `(k)` already claimed by a real Card name is reserved so a placeholder
  // can never shadow a name the user actually typed.
  const reservedNumbers = new Set<number>()
  for (const card of orderedCards) {
    const trimmed = card.name.trim()
    if (trimmed.length === 0) continue
    const match = PLACEHOLDER_PATTERN.exec(trimmed)
    if (match) reservedNumbers.add(Number(match[1]))
  }

  const resolved = new Map<string, string>()
  let nextCandidate = 1
  for (const card of orderedCards) {
    if (card.name.trim().length > 0) {
      resolved.set(card.cardContentId, card.name)
      continue
    }
    while (reservedNumbers.has(nextCandidate)) nextCandidate += 1
    reservedNumbers.add(nextCandidate)
    resolved.set(card.cardContentId, `(${nextCandidate})`)
    nextCandidate += 1
  }
  return resolved
}
