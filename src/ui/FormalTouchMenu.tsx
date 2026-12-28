import type { ReactNode } from 'react'

export interface FormalTouchMenuProps {
  /** What the menu acts on, e.g. the Card's name. */
  readonly title: string
  /** Accessible name and test id of the item list — the same values the pointer-anchored PC menu uses. */
  readonly menuLabel: string
  readonly testId: string
  readonly onClose: () => void
  readonly children: ReactNode
}

/**
 * Phase 4-A — the touch-layout frame for a Card/Deck menu. It is centred in the
 * viewport instead of anchored to a pointer, so no item can end up off-screen,
 * and it always names its target and offers an explicit close button.
 *
 * The backdrop closes on `click`, never on `pointerdown`: closing on the way
 * down would remove the backdrop before the tap finishes, and the same tap
 * could then activate whatever sits underneath. Pointer events are kept from
 * bubbling so the board never treats a tap here as a blank-board tap.
 */
export function FormalTouchMenu({ title, menuLabel, testId, onClose, children }: FormalTouchMenuProps) {
  return (
    <div
      className="formal-touch-menu-backdrop"
      data-testid="formal-touch-menu-backdrop"
      onPointerDown={(event) => event.stopPropagation()}
      onDoubleClick={(event) => event.stopPropagation()}
      onContextMenu={(event) => {
        event.preventDefault()
        event.stopPropagation()
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <div className="formal-touch-menu" role="dialog" aria-modal="true" aria-label={`${title}の操作`}>
        <header className="formal-touch-menu-header">
          <strong data-testid="formal-touch-menu-title">{title}</strong>
          <button type="button" data-testid="formal-touch-menu-close" onClick={onClose}>
            閉じる
          </button>
        </header>
        <div className="formal-touch-menu-items" role="menu" aria-label={menuLabel} data-testid={testId}>
          {children}
        </div>
      </div>
    </div>
  )
}
