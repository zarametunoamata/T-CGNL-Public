import type { ReactElement } from 'react'
import { describeCreatorMode, type CreatorMode } from './creatorMode'

interface CreatorNavigationProps {
  readonly mode: CreatorMode
  readonly busy: boolean
  /** Name of the Creator project currently being worked on (the "selected deck"). */
  readonly projectName: string | null
  readonly onNavigate: (mode: CreatorMode) => void
}

/**
 * Navigation reflects the real hierarchy, not three peer tabs:
 *
 * - `deck-list` is the Deck Library — the place a deck is *chosen*. It shows no
 *   workspace navigation of its own (that lives on the Library screen).
 * - `card-list` / `deck-view` are two *views of the one selected deck*: a back
 *   link to the Library, the deck's name, and a two-way view selector.
 * - `editor` is a sub-screen of the selected deck: a plain back link to the
 *   view it was opened from (card list, or the deck view since Stage 9B-6),
 *   no view selector.
 */
export function CreatorNavigation({
  mode,
  busy,
  projectName,
  onNavigate,
}: CreatorNavigationProps): ReactElement | null {
  if (mode.kind === 'deck-list') {
    return null
  }

  const deckLabel =
    projectName !== null && projectName.trim().length > 0 ? projectName : '（名称未設定のデッキ）'

  if (mode.kind === 'editor') {
    // Back returns to the view this editor was opened from (Stage 9B-6). Only a
    // card editor records a `deck-view` origin; a Template editor always came
    // from the card list.
    const backView =
      mode.target.kind === 'card' && mode.returnTo === 'deck-view' ? 'deck-view' : 'card-list'
    const backLabel = backView === 'deck-view' ? '← デッキを見る' : '← カード一覧'
    return (
      <nav className="creator-nav" aria-label="Creator navigation">
        <button
          type="button"
          className="creator-nav-back"
          disabled={busy}
          onClick={() =>
            onNavigate(backView === 'deck-view' ? { kind: 'deck-view' } : { kind: 'card-list' })
          }
        >
          {backLabel}
        </button>
        <span className="creator-nav-current" aria-current="page">
          {describeCreatorMode(mode)}
        </span>
      </nav>
    )
  }

  // card-list or deck-view — two views of the same selected deck. The selector
  // is a real two-choice radio group (not two peer buttons): one framed
  // control, the active half filled with a rounded indicator, both labels
  // always visible. Re-selecting the current side is a no-op — it never
  // re-navigates or resets anything.
  const activeView: 'card-list' | 'deck-view' = mode.kind === 'deck-view' ? 'deck-view' : 'card-list'
  const selectView = (next: 'card-list' | 'deck-view'): void => {
    if (next === activeView) return
    onNavigate({ kind: next })
  }

  return (
    <nav className="creator-nav" aria-label="Creator navigation">
      <button
        type="button"
        className="creator-nav-back"
        disabled={busy}
        onClick={() => onNavigate({ kind: 'deck-list' })}
      >
        ← デッキ一覧
      </button>
      <span className="creator-nav-deck">
        選択中のデッキ: <strong>{deckLabel}</strong>
      </span>
      <div
        className="creator-view-toggle"
        role="radiogroup"
        aria-label="表示切替"
        data-active={activeView}
      >
        <label
          className="creator-view-toggle-option"
          data-selected={activeView === 'card-list' ? 'true' : undefined}
        >
          <input
            type="radio"
            name="creator-view"
            className="creator-view-toggle-input"
            checked={activeView === 'card-list'}
            disabled={busy}
            onChange={() => selectView('card-list')}
          />
          <span className="creator-view-toggle-label">カード一覧</span>
        </label>
        <label
          className="creator-view-toggle-option"
          data-selected={activeView === 'deck-view' ? 'true' : undefined}
        >
          <input
            type="radio"
            name="creator-view"
            className="creator-view-toggle-input"
            checked={activeView === 'deck-view'}
            disabled={busy}
            onChange={() => selectView('deck-view')}
          />
          <span className="creator-view-toggle-label">デッキを見る</span>
        </label>
      </div>
    </nav>
  )
}

export default CreatorNavigation
