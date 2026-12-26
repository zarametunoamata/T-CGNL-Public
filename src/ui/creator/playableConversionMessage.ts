/**
 * Stage 9C-1 — a user-facing Japanese message for a "convert this deck for the
 * app" failure (the Stage 5.5 `buildPlayableDeck` → Stage 6 `serializePlayableDeck`
 * pipeline, used by both "プレイ用ファイルを出力" and Deck Library → "このデッキで遊ぶ").
 *
 * Only the failures a user can actually act on are mapped to a specific hint;
 * everything else falls back to the generic line. The technical code is always
 * appended in parentheses so a bug report still carries it.
 */

const IMAGE_CODES = new Set<string>([
  'ASSET_MISSING',
  'IMAGE_DECODE_FAILED',
  'PNG_INVALID',
  'PNG_DIMENSIONS_EXCEEDED',
  'CARD_RENDER_FAILED',
  'ASSET_PNG_INVALID',
  'ASSET_MIME_MISMATCH',
  'ASSET_HASH_MISMATCH',
  'ASSET_DIMENSIONS_MISMATCH',
  'ASSET_DIMENSIONS_EXCEEDED',
  'ASSET_TOO_LARGE',
])

const BROKEN_REFERENCE_CODES = new Set<string>([
  'UNKNOWN_CARD',
  'INVALID_CONTENT_ID',
  'INVALID_ASSET_ID',
])

const STRUCTURE_CODES = new Set<string>([
  'INVALID_PROJECT',
  'INVALID_PLAYABLE_DECK',
  'INVALID_CARD_NAME',
])

/** Maps a build/serialize/direct-play failure `code` to a Japanese feedback string. */
export function playableConversionMessage(code: string): string {
  if (IMAGE_CODES.has(code)) {
    return `カード画像を確認してください。（${code}）`
  }
  if (BROKEN_REFERENCE_CODES.has(code)) {
    return `カードまたは画像データが壊れています。（${code}）`
  }
  if (STRUCTURE_CODES.has(code)) {
    return `デッキの内容を確認してください。（${code}）`
  }
  return `このデッキを本体用に変換できませんでした。（${code}）`
}
