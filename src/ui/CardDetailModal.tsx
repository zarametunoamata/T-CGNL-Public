import type { CardFace, InstanceId } from '../core'
import type { CgnldRuntimeAsset } from '../import'
import { RuntimeAssetImage } from './RuntimeAssetImage'
import { CARD_BORDER_COLORS, type CardBorderMode, type FrontDisplayMode } from './formalSettings'

export interface CardDetailModalProps {
  readonly instanceId: InstanceId
  readonly name: string
  readonly face: CardFace
  readonly frontDisplayMode: FrontDisplayMode
  readonly frontRuntimeAsset: CgnldRuntimeAsset | undefined
  readonly cardBackImage: CgnldRuntimeAsset | undefined
  readonly cardBackColor: string
  readonly cardBorderMode: CardBorderMode
  readonly onClose: () => void
}

/**
 * Main Stage 8H — Card Detail, a minimal view-only overlay opened by
 * double-clicking a Board Card. Rendered as a further sibling next to
 * `FormalSettingsModal`/Deck Browse (never nested inside the deck layer's
 * own pointer-handling subtree), so — exactly like those two — its
 * `position: fixed` backdrop structurally covers the whole board at the
 * browser's own hit-testing level with no `stopPropagation` of its own
 * needed, and its backdrop has no click handler at all (§12 of the request:
 * existing modal behavior never closes on a backdrop click, so this doesn't
 * introduce a new one).
 *
 * §7/§10 — every displayed value is a prop resolved by `FormalPlaySurface`
 * straight from Core/Import-Export state (`table.boardCards`/
 * `cardInstances`/`cardContents`/`runtimeAssets`) and `settings` for THIS
 * instant's render; this component holds no Card data of its own, so a Face
 * Flip or any other Core change is reflected the next time its parent
 * re-renders — there is nothing here to go stale on its own. §8 — only
 * fields that already exist on `CardContent`/`BoardCardState` are shown; no
 * new schema field is introduced for this Stage.
 */
export function CardDetailModal({
  name,
  face,
  frontDisplayMode,
  frontRuntimeAsset,
  cardBackImage,
  cardBackColor,
  cardBorderMode,
  onClose,
}: CardDetailModalProps) {
  return (
    <div className="formal-card-detail-backdrop" data-testid="formal-card-detail">
      <div className="formal-card-detail" role="dialog" aria-modal="true" aria-label="カード詳細">
        <header className="formal-card-detail-header">
          <strong>{name}</strong>
          <button
            type="button"
            className="formal-card-detail-close"
            data-testid="formal-card-detail-close"
            onClick={onClose}
          >
            閉じる
          </button>
        </header>
        <div
          className="formal-card-detail-surface"
          data-testid="formal-card-detail-surface"
          style={{
            borderColor: CARD_BORDER_COLORS[cardBorderMode],
            ...(face === 'back' && !cardBackImage ? { background: cardBackColor } : {}),
          }}
        >
          {/* §10 — mirrors the Board Card's own front/back presentation exactly (Stage 8E §38), never a separate rule. */}
          {face === 'front' ? (
            frontDisplayMode === 'IMAGE' && frontRuntimeAsset ? (
              <RuntimeAssetImage asset={frontRuntimeAsset} alt={name} fallback={<strong>{name}</strong>} />
            ) : (
              <strong>{name}</strong>
            )
          ) : cardBackImage ? (
            <RuntimeAssetImage asset={cardBackImage} alt="" fallback={null} />
          ) : null}
        </div>
        <p className="formal-card-detail-face" data-testid="formal-card-detail-face">
          {face === 'front' ? '表' : '裏'}
        </p>
      </div>
    </div>
  )
}
