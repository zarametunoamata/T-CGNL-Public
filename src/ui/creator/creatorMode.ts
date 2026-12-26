import type { CardContentId, TemplateId } from '../../creator'

/**
 * The one explicit "which screen am I on" value for the Creator. Stage 8-3
 * replaces the old implicit mix of `selectedCardId` + `selectedTemplateId` +
 * panel flags with this single tagged union so every screen transition is a
 * deliberate mode change.
 */
export type CreatorEditorTarget =
  | { readonly kind: 'card'; readonly cardContentId: CardContentId }
  | { readonly kind: 'template'; readonly templateId: TemplateId }

/**
 * Which view a Card editor was opened from, so its "back" returns there
 * (Stage 9B-6). Fixed at the moment the editor is entered — never recomputed
 * from the live mode. Optional / only meaningful for a `card` target; absent is
 * treated as `'card-list'` (the historical behaviour, and the right default for
 * a Template editor).
 */
export type CardEditReturnView = 'card-list' | 'deck-view'

export type CreatorMode =
  | { readonly kind: 'deck-list' }
  | { readonly kind: 'card-list' }
  | {
      readonly kind: 'editor'
      readonly target: CreatorEditorTarget
      readonly returnTo?: CardEditReturnView
    }
  | { readonly kind: 'deck-view' }

export const INITIAL_CREATOR_MODE: CreatorMode = { kind: 'deck-list' }

/** A short, user-facing label for the current mode (used by the navigation bar). */
export function describeCreatorMode(mode: CreatorMode): string {
  switch (mode.kind) {
    case 'deck-list':
      return 'デッキ一覧'
    case 'card-list':
      return 'カード一覧'
    case 'deck-view':
      return 'デッキを見る'
    case 'editor':
      return mode.target.kind === 'card' ? 'カードを編集中' : 'テンプレートを編集中'
  }
}
