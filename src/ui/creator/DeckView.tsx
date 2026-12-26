import { useState, type ReactElement } from 'react'
import type { CardContentId } from '../../creator'
import { CardPreview } from './CardPreview'
import { CardThumbnail } from './CardThumbnail'
import type { CreatorViewContext } from './creatorViewContext'
import type { CardPngRenderer } from './renderer'

interface DeckViewProps {
  readonly ctx: CreatorViewContext
  readonly renderPng?: CardPngRenderer
}

/**
 * Read-only whole-deck view. It shows every Card with deck count > 0, repeated
 * count times, in the current `deck.order`. No reordering, no drag & drop — just
 * "what does the finished deck look like" plus a jump into a Card's editor.
 *
 * Thumbnails and the enlarged preview go through the one shared render pipeline
 * (`resolveCardLayout` → `planCardRender` → decode cache → `rasterizePlan`), so
 * a Card's finished image / Field text / name / Template all show here exactly
 * as they do in the Card list and the editor Preview.
 */
interface ExpandedSelection {
  /** The Project the enlarged Card belongs to; a replacement invalidates it. */
  readonly projectId: string
  readonly cardContentId: CardContentId
}

export function DeckView({ ctx, renderPng }: DeckViewProps): ReactElement {
  const { project } = ctx.session
  const [selection, setSelection] = useState<ExpandedSelection | null>(null)

  // The enlarged selection is owned by "this Card in this Project", not by a
  // bare id. Drop it the moment it stops being valid — a different Project was
  // loaded while this view stayed mounted (even if that Project happens to have
  // a Card with the same id), or the Card was deleted from another view.
  // Adjusting state during render (React's documented pattern); it converges in
  // one pass because the next render sees `selection === null`.
  const expandedCard =
    selection !== null && selection.projectId === project.projectId
      ? project.cardContents[selection.cardContentId]
      : undefined
  if (
    selection !== null &&
    (selection.projectId !== project.projectId || expandedCard === undefined)
  ) {
    setSelection(null)
  }

  const order =
    project.deck.order.length > 0
      ? project.deck.order
      : project.cardOrder.flatMap((id) => {
          const count = project.deck.entries[id]?.count ?? 0
          return Array.from({ length: count }, () => id)
        })

  const total = order.length

  return (
    <section className="creator-deck-view" aria-label="Deck view">
      <h2>デッキを見る</h2>
      <p className="creator-meta" data-testid="deck-view-total">
        合計 {total} 枚
      </p>

      {total === 0 ? (
        <p className="creator-empty">デッキに入っているカードがありません。</p>
      ) : (
        <ol className="creator-deck-grid">
          {order.map((id, index) => {
            const card = project.cardContents[id]
            if (!card) return null
            const label = card.name.trim().length > 0 ? card.name : '（無名カード）'
            return (
              <li key={`${id}-${index}`}>
                <button
                  type="button"
                  className="creator-deck-cell"
                  aria-label={`${label}（${index + 1}枚目）`}
                  disabled={ctx.busy}
                  onClick={() =>
                    setSelection({ projectId: project.projectId, cardContentId: id })
                  }
                >
                  <CardThumbnail project={project} card={card} assets={ctx.session.assets} />
                  <span className="creator-card-name">{label}</span>
                </button>
              </li>
            )
          })}
        </ol>
      )}

      {expandedCard && selection ? (
        <div className="creator-deck-expanded" aria-label="Expanded card">
          <CardPreview
            project={project}
            card={expandedCard}
            assets={ctx.session.assets}
            busy={ctx.busy}
            renderPng={renderPng}
            onFeedback={(next) => ctx.setFeedback(next)}
          />
          <button
            type="button"
            disabled={ctx.busy}
            onClick={() =>
              ctx.navigate({
                kind: 'editor',
                target: { kind: 'card', cardContentId: selection.cardContentId },
              })
            }
          >
            このカードを編集
          </button>
          <button type="button" disabled={ctx.busy} onClick={() => setSelection(null)}>
            閉じる
          </button>
        </div>
      ) : null}
    </section>
  )
}

export default DeckView
