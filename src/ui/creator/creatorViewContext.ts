import type { CardContentId, CreatorRuntime } from '../../creator'
import type { CreatorMode } from './creatorMode'
import type { CreatorSession, CreatorSessionEditResult } from './creatorSession'

export interface CreatorFeedback {
  readonly kind: 'ok' | 'error'
  readonly message: string
}

/**
 * Everything a mode View needs to read the current project and make formal
 * changes, without any View ever touching a `CreatorProject` object directly.
 * `applyResult` funnels every session-wrapper result through CreatorApp's
 * compare-and-swap commit + feedback handling.
 */
export interface CreatorViewContext {
  readonly session: CreatorSession
  readonly runtime?: Partial<CreatorRuntime>
  readonly busy: boolean
  /** Commit a session-wrapper result (or report its error); returns whether it committed. */
  readonly applyResult: (result: CreatorSessionEditResult) => boolean
  readonly setFeedback: (feedback: CreatorFeedback | null) => void
  readonly navigate: (mode: CreatorMode) => void
  /**
   * Session-scoped UI selection: the card the Card list toolbar's 編集 / 複製 /
   * 削除 act on. Survives an editor round-trip (opening a card editor selects
   * it), so it is owned by CreatorApp, not the Card list View.
   */
  readonly selectedCardId: CardContentId | null
  readonly selectCard: (cardContentId: CardContentId | null) => void
}
