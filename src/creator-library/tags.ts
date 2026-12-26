/**
 * Normalises a set of Library tags: trim each, drop empties, drop duplicates,
 * keep first-seen order. Tags live on Library metadata only — never on the
 * `.cgnlp` schema or `CreatorProject` — so this is the single place their shape
 * is enforced. The editing UI arrives in Stage 8-4C.
 */
export function normalizeDeckLibraryTags(tags: readonly string[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const raw of tags) {
    const tag = typeof raw === 'string' ? raw.trim() : ''
    if (tag.length === 0 || seen.has(tag)) continue
    seen.add(tag)
    out.push(tag)
  }
  return out
}
