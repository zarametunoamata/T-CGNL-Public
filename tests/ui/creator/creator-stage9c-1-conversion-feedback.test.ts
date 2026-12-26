import { describe, expect, it } from 'vitest'
import { playableConversionMessage } from '../../../src/ui/creator/playableConversionMessage'

/**
 * Stage 9C-1 — "convert this deck for the app" failures show a Japanese hint the
 * user can act on, with the technical code kept in parentheses for a report.
 */

describe('playableConversionMessage', () => {
  it('§14 image-related codes point the user at the card image', () => {
    for (const code of [
      'ASSET_MISSING',
      'IMAGE_DECODE_FAILED',
      'PNG_INVALID',
      'CARD_RENDER_FAILED',
      'ASSET_HASH_MISMATCH',
      'ASSET_DIMENSIONS_EXCEEDED',
      'ASSET_TOO_LARGE',
    ]) {
      const message = playableConversionMessage(code)
      expect(message).toContain('カード画像を確認してください。')
      expect(message).toContain(`（${code}）`)
    }
  })

  it('§14 broken-reference codes say the data is corrupt', () => {
    for (const code of ['UNKNOWN_CARD', 'INVALID_CONTENT_ID', 'INVALID_ASSET_ID']) {
      expect(playableConversionMessage(code)).toBe(
        `カードまたは画像データが壊れています。（${code}）`,
      )
    }
  })

  it('§14 structural codes point at the deck contents', () => {
    for (const code of ['INVALID_PROJECT', 'INVALID_PLAYABLE_DECK', 'INVALID_CARD_NAME']) {
      expect(playableConversionMessage(code)).toBe(`デッキの内容を確認してください。（${code}）`)
    }
  })

  it('§15 an unknown code falls back to the generic line, keeping the code', () => {
    expect(playableConversionMessage('SOMETHING_NEW')).toBe(
      'このデッキを本体用に変換できませんでした。（SOMETHING_NEW）',
    )
  })

  it('§16 note — INVALID_CARD_NAME is still mapped (defensively), but Stage 9C-1 makes a plain blank name unreachable via buildPlayableDeck (see playable-card-names.test.ts)', () => {
    expect(playableConversionMessage('INVALID_CARD_NAME')).toContain('デッキの内容を確認してください。')
  })
})
